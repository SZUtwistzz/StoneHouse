/**
 * Background-location upload from the phone (Overland batches; OwnTracks
 * location messages as a fallback). Only time, position, accuracy and speed
 * are kept — battery, Wi-Fi, device and motion fields are dropped on arrival.
 * Re-sent points are absorbed by the (owner, ts) primary key.
 */
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { syncCelebrations } from './stats.js';
import { refreshTrips } from './trips.js';

const Lng = z.number().min(-180).max(180);
const Lat = z.number().min(-90).max(90);

/** Overland: GeoJSON features; extra properties are ignored. */
export const OverlandBatch = z.object({
  locations: z.array(z.object({
    type: z.literal('Feature').optional(),
    geometry: z.object({ type: z.literal('Point'), coordinates: z.tuple([Lng, Lat]).rest(z.number()) }),
    properties: z.object({
      timestamp: z.string().min(10).max(40),
      horizontal_accuracy: z.number().min(0).max(100_000).optional(),
      speed: z.number().optional(),
    }).passthrough(),
  }).passthrough()).max(1000),
}).passthrough();

/** OwnTracks HTTP mode: one message per request; only `_type: location` is stored. */
export const OwnTracksMessage = z.object({
  _type: z.string(),
  lat: Lat.optional(),
  lon: Lng.optional(),
  tst: z.number().int().optional(),
  acc: z.number().min(0).optional(),
  vel: z.number().optional(),
}).passthrough();

export interface IncomingPoint { ts: number; lat: number; lng: number; accuracy: number | null; speed: number | null }

/** "2017-01-01T10:00:00-0700" → also accept offsets without a colon. */
export function parseStamp(s: string): number {
  return Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

export function fromOverland(body: z.infer<typeof OverlandBatch>): IncomingPoint[] {
  return body.locations.flatMap((f) => {
    const ts = parseStamp(f.properties.timestamp);
    const [lng, lat] = f.geometry.coordinates;
    if (!Number.isFinite(ts)) return [];
    const speed = f.properties.speed;
    return [{ ts, lat, lng, accuracy: f.properties.horizontal_accuracy ?? null, speed: speed != null && speed >= 0 ? speed : null }];
  });
}

export function fromOwnTracks(m: z.infer<typeof OwnTracksMessage>): IncomingPoint[] {
  if (m._type !== 'location' || m.lat == null || m.lon == null || m.tst == null) return [];
  // OwnTracks reports km/h.
  return [{ ts: m.tst * 1000, lat: m.lat, lng: m.lon, accuracy: m.acc ?? null, speed: m.vel != null && m.vel >= 0 ? m.vel / 3.6 : null }];
}

/** Per running app: when each owner's trips were last re-derived, and who is waiting. */
const throttles = new WeakMap<AppContext, { last: Map<string, number>; pending: Set<string> }>();
function throttle(ctx: AppContext) {
  let t = throttles.get(ctx);
  if (!t) throttles.set(ctx, (t = { last: new Map(), pending: new Set() }));
  return t;
}
const REFRESH_EVERY_MS = 10 * 60_000;

/** Store points; returns how many were new. Trips are re-derived at most every ten minutes. */
export function storePoints(ctx: AppContext, ownerId: string, source: 'overland' | 'owntracks', points: IncomingPoint[]): number {
  const now = ctx.clock.now();
  const usable = points.filter((p) => p.ts <= now + 5 * 60_000 && p.ts > Date.UTC(2000, 0, 1) && !(p.lat === 0 && p.lng === 0));
  return ctx.db.tx(() => {
    let added = 0;
    for (const p of usable) {
      added += ctx.db.run(
        `INSERT OR IGNORE INTO footprint_points (owner_id, ts, lat, lng, accuracy_m, speed_mps, source) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ownerId, Math.round(p.ts), Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6, p.accuracy, p.speed, source],
      ).changes;
    }
    if (added) {
      ctx.events.record(ownerId, 'footprint.points', 'footprint', String(added));
      const { last: lastRefresh, pending } = throttle(ctx);
      const last = lastRefresh.get(ownerId) ?? 0;
      if (Date.now() - last >= REFRESH_EVERY_MS) {
        lastRefresh.set(ownerId, Date.now());
        pending.delete(ownerId);
        refreshTrips(ctx, ownerId);
        syncCelebrations(ctx, ownerId);
      } else {
        pending.add(ownerId);
      }
    }
    return added;
  });
}

/** Catch up trips the throttle skipped (called from the maintenance loop). */
export function refreshStaleOwners(ctx: AppContext): void {
  const { last: lastRefresh, pending } = throttle(ctx);
  for (const ownerId of [...pending]) {
    if (Date.now() - (lastRefresh.get(ownerId) ?? 0) < REFRESH_EVERY_MS) continue;
    pending.delete(ownerId);
    lastRefresh.set(ownerId, Date.now());
    ctx.db.tx(() => { refreshTrips(ctx, ownerId); syncCelebrations(ctx, ownerId); });
  }
}
