/**
 * Trips: auto-cut from location (overnight away from the home city), merged
 * with booking legs (flight / train / hotel) and manual back-fills.
 * Cancelled bookings never light anything up; a past booking whose dates show
 * the owner at home is skipped too.
 */
import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { addDays, bjParts, daysBetween } from '../../platform/time.js';
import { cityById, nearestCity, type City } from './gazetteer.js';
import { placesOf } from './privacy.js';

export interface TripRow {
  id: string;
  title: string;
  title_from_owner: number;
  start_date: string;
  end_date: string;
  city_id: string;
  origin: 'auto' | 'mail' | 'manual';
  hidden: number;
  auto_key: string | null;
  version: number;
}

export interface LegRow {
  id: string;
  trip_id: string | null;
  mode: 'flight' | 'train' | 'hotel';
  code: string;
  from_city_id: string | null;
  to_city_id: string;
  from_label: string;
  to_label: string;
  depart_at: number;
  arrive_at: number | null;
  status: 'booked' | 'cancelled';
  source_key: string;
}

const DEFAULT_HOME = 'shenzhen';
const bjDate = (ms: number) => bjParts(ms).date;

export function homeCity(ctx: AppContext, ownerId: string): City {
  const home = placesOf(ctx, ownerId).find((p) => p.kind === 'home') ?? placesOf(ctx, ownerId).find((p) => p.kind === 'dorm');
  return (home && nearestCity(home.lat, home.lng, 120)) || cityById(DEFAULT_HOME)!;
}

const HOUR = 3_600_000;
/** Time in a city that makes a day count as "away" for trip cutting. */
const AWAY_MS = 4 * HOUR;
/** Time in a city that lights it up on the map. */
export const VISIT_MS = HOUR;

/**
 * Time spent per city per Beijing calendar day. Each point weighs the time
 * until the next one (capped at 2 h), so thinned old days and sparse
 * stationary reports still add up, and a flight gap doesn't count.
 */
export function cityPresence(ctx: AppContext, ownerId: string, from?: string, to?: string): Map<string, Map<string, { city: City; ms: number }>> {
  const rows = ctx.db.all<{ d: string; la: number; lo: number; w: number }>(
    `SELECT date(ts / 1000 + 28800, 'unixepoch') AS d, round(lat, 1) AS la, round(lng, 1) AS lo, SUM(min(COALESCE(next_ts, ts + 60000) - ts, 7200000)) AS w
       FROM (SELECT ts, lat, lng, LEAD(ts) OVER (ORDER BY ts) AS next_ts FROM footprint_points WHERE owner_id = ?)
      GROUP BY d, la, lo ORDER BY d`,
    [ownerId],
  );
  const out = new Map<string, Map<string, { city: City; ms: number }>>();
  for (const r of rows) {
    if ((from && r.d < from) || (to && r.d > to)) continue;
    const city = nearestCity(r.la, r.lo);
    if (!city) continue;
    const day = out.get(r.d) ?? new Map<string, { city: City; ms: number }>();
    const cur = day.get(city.id) ?? { city, ms: 0 };
    cur.ms += r.w;
    day.set(city.id, cur);
    out.set(r.d, day);
  }
  return out;
}

/** Main city per day (most time spent). */
export function dayCities(ctx: AppContext, ownerId: string, from?: string, to?: string): Map<string, City> {
  return new Map([...cityPresence(ctx, ownerId, from, to)].map(([d, m]) => [d, [...m.values()].sort((a, b) => b.ms - a.ms)[0]!.city]));
}

/** The away city of a day, if the owner spent at least four hours outside the home city. */
function awayCity(day: Map<string, { city: City; ms: number }>, homeId: string): City | null {
  const best = [...day.values()].filter((x) => x.city.id !== homeId).sort((a, b) => b.ms - a.ms)[0];
  return best && best.ms >= AWAY_MS ? best.city : null;
}

function upsertTrip(ctx: AppContext, ownerId: string, t: { key: string; title: string; start: string; end: string; cityId: string; origin: TripRow['origin'] }): string {
  const ex = ctx.db.get<TripRow>('SELECT * FROM footprint_trips WHERE owner_id = ? AND auto_key = ?', [ownerId, t.key]);
  const now = Date.now();
  if (ex) {
    if (ex.start_date !== t.start || ex.end_date !== t.end || (!ex.title_from_owner && ex.title !== t.title)) {
      ctx.db.run('UPDATE footprint_trips SET start_date = ?, end_date = ?, title = CASE WHEN title_from_owner = 1 THEN title ELSE ? END, version = version + 1, updated_at = ? WHERE id = ?', [
        t.start, t.end, t.title, now, ex.id,
      ]);
    }
    return ex.id;
  }
  const id = newId('trip');
  ctx.db.run(
    `INSERT INTO footprint_trips (id, owner_id, title, start_date, end_date, city_id, origin, auto_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, t.title, t.start, t.end, t.cityId, t.origin, t.key, now, now],
  );
  return id;
}

/** Re-derive auto / mail trips and attach legs. Idempotent. */
export function refreshTrips(ctx: AppContext, ownerId: string): void {
  const home = homeCity(ctx, ownerId);
  const presence = cityPresence(ctx, ownerId);
  const keep = new Set<string>();

  // 1. location: consecutive away days (one silent day allowed) spanning a night.
  let group: { start: string; end: string; tally: Map<string, number> } | null = null;
  const flush = () => {
    if (!group || group.start === group.end) return;
    const [cityId] = [...group.tally].sort((a, b) => b[1] - a[1])[0]!;
    const key = `auto:${group.start}:${cityId}`;
    keep.add(key);
    upsertTrip(ctx, ownerId, { key, title: cityById(cityId)!.name, start: group.start, end: group.end, cityId, origin: 'auto' });
  };
  for (const [date, day] of presence) {
    const city = awayCity(day, home.id);
    if (!city) {
      flush();
      group = null;
      continue;
    }
    if (group && daysBetween(group.end, date) <= 2) {
      group.end = date;
      group.tally.set(city.id, (group.tally.get(city.id) ?? 0) + 1);
    } else {
      flush();
      group = { start: date, end: date, tally: new Map([[city.id, 1]]) };
    }
  }
  flush();

  // 2. bookings: attach to a matching trip, else form a mail trip.
  const trips = (withHidden = false) => ctx.db.all<TripRow>(`SELECT * FROM footprint_trips WHERE owner_id = ? ${withHidden ? '' : 'AND hidden = 0'} ORDER BY hidden`, [ownerId]);
  const legs = ctx.db.all<LegRow>('SELECT * FROM footprint_trip_legs WHERE owner_id = ? ORDER BY depart_at', [ownerId]);
  const today = bjDate(ctx.clock.now());
  for (const leg of legs) {
    if (leg.status === 'cancelled') {
      if (leg.trip_id) ctx.db.run('UPDATE footprint_trip_legs SET trip_id = NULL WHERE id = ?', [leg.id]);
      continue;
    }
    const d = bjDate(leg.depart_at);
    const match = (t: TripRow) =>
      (t.city_id === leg.to_city_id && d >= addDays(t.start_date, -2) && d <= t.end_date) ||
      (t.city_id === leg.from_city_id && d >= t.start_date && d <= addDays(t.end_date, 2));
    // A trip the owner hid still claims its bookings, so they don't resurface as a new trip.
    let trip = trips(true).find((t) => t.origin !== 'mail' && match(t)) ?? trips(true).find(match);
    if (!trip && leg.mode !== 'hotel' && leg.to_city_id !== home.id) {
      const atHome = d < today && [0, 1].every((k) => { const day = presence.get(addDays(d, k)); return !!day && !awayCity(day, home.id) && ![...day.values()].some((x) => x.city.id === leg.to_city_id); });
      if (!atHome) {
        const key = `mail:${leg.source_key}`;
        keep.add(key);
        upsertTrip(ctx, ownerId, { key, title: cityById(leg.to_city_id)?.name ?? leg.to_label, start: d, end: d, cityId: leg.to_city_id, origin: 'mail' });
        trip = trips().find((t) => t.auto_key === key);
      }
    }
    if (trip?.auto_key?.startsWith('mail:')) keep.add(trip.auto_key);
    if (trip && trip.id !== leg.trip_id) ctx.db.run('UPDATE footprint_trip_legs SET trip_id = ? WHERE id = ?', [trip.id, leg.id]);
    // A booking-only trip lasts until its hotel check-out / return leg.
    const until = bjDate(leg.arrive_at ?? leg.depart_at);
    if (trip?.origin === 'mail' && until > trip.end_date) ctx.db.run('UPDATE footprint_trips SET end_date = ?, version = version + 1 WHERE id = ?', [until, trip.id]);
  }

  // 3. drop derived trips that no longer hold (owner-touched ones stay).
  for (const t of ctx.db.all<TripRow>("SELECT * FROM footprint_trips WHERE owner_id = ? AND origin IN ('auto','mail')", [ownerId])) {
    if (t.auto_key && !keep.has(t.auto_key) && !t.title_from_owner && !t.hidden) {
      ctx.db.run('UPDATE footprint_trip_legs SET trip_id = NULL WHERE trip_id = ?', [t.id]);
      ctx.db.run('DELETE FROM footprint_trips WHERE id = ?', [t.id]);
    }
  }
}

export function listTrips(ctx: AppContext, ownerId: string, includeHidden = false): TripRow[] {
  return ctx.db.all<TripRow>(`SELECT * FROM footprint_trips WHERE owner_id = ? ${includeHidden ? '' : 'AND hidden = 0'} ORDER BY start_date DESC`, [ownerId]);
}

export function legsOf(ctx: AppContext, tripId: string): LegRow[] {
  return ctx.db.all<LegRow>("SELECT * FROM footprint_trip_legs WHERE trip_id = ? AND status = 'booked' ORDER BY depart_at", [tripId]);
}
