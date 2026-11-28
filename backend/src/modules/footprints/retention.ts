/**
 * Retention: precise tracks stay for a year; after that each day is thinned
 * to a rough route (RDP, 25 m) and marked so it is never revisited. One point
 * per half hour is always kept so time-in-city (trips, lit cities) survives.
 */
import type { AppContext } from '../../context.js';
import { simplify } from './geo.js';

export const KEEP_PRECISE_MS = 365 * 86_400_000;
const TOLERANCE_M = 25;
const KEEP_EVERY_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
let lastRun = 0;

export function downsampleOld(ctx: AppContext, ownerId: string, now = ctx.clock.now()): number {
  const cutoff = now - KEEP_PRECISE_MS;
  const days = ctx.db.all<{ d: number }>(
    'SELECT DISTINCT (ts + 28800000) / 86400000 AS d FROM footprint_points WHERE owner_id = ? AND ts < ? AND downsampled = 0',
    [ownerId, cutoff],
  );
  let removed = 0;
  for (const { d } of days) {
    const from = d * DAY_MS - 28_800_000;
    const to = Math.min(from + DAY_MS, cutoff);
    const pts = ctx.db.all<{ ts: number; lat: number; lng: number }>(
      'SELECT ts, lat, lng FROM footprint_points WHERE owner_id = ? AND ts >= ? AND ts < ? AND downsampled = 0 ORDER BY ts',
      [ownerId, from, to],
    );
    const keep = new Set(simplify(pts, TOLERANCE_M).map((i) => pts[i]!.ts));
    let last = -Infinity;
    for (const p of pts) {
      if (keep.has(p.ts) || p.ts - last >= KEEP_EVERY_MS) {
        keep.add(p.ts);
        last = p.ts;
      }
    }
    ctx.db.tx(() => {
      for (const p of pts) {
        if (keep.has(p.ts)) ctx.db.run('UPDATE footprint_points SET downsampled = 1 WHERE owner_id = ? AND ts = ?', [ownerId, p.ts]);
        else removed += ctx.db.run('DELETE FROM footprint_points WHERE owner_id = ? AND ts = ?', [ownerId, p.ts]).changes;
      }
    });
  }
  return removed;
}

/** Called from the minutely loop; does real work at most every 6 hours. */
export function maintainFootprints(ctx: AppContext): void {
  const now = Date.now();
  if (now - lastRun < 6 * 3_600_000) return;
  lastRun = now;
  for (const { owner_id } of ctx.db.all<{ owner_id: string }>('SELECT DISTINCT owner_id FROM footprint_points WHERE downsampled = 0')) downsampleOld(ctx, owner_id);
}
