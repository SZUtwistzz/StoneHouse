/** View builders for 足迹 v2. Every number the page shows is computed here. */
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';

const invalid = (message: string) => new AppError(400, 'VALIDATION_FAILED', message, { nextAction: { kind: 'fix_input' } });
import { WEEKDAY_LABEL, addDays, bjMidnight, bjParts, daysBetween, toBjIso } from '../../platform/time.js';
import { agoLabel } from '../shared.js';
import { findCurrentTerm, meetsInWeek, teachingWeek } from '../campus/courses.js';
import { bbox, haversine, hash32, round5, segmentDistance, simplify } from './geo.js';
import { PROVINCES, cityById, countryName, provinceName } from './gazetteer.js';
import { placesOf, zoneAt, zonesOf, type PlaceRow, type Zone } from './privacy.js';
import { detectStays, segmentStayWalks, segmentTrack, trackLength, usable, type Mode, type PointRow, type Segment, type Stay, type TrackPoint } from './stays.js';
import { CATEGORY_LABEL, cachedPlace, categoryOfKind, requestGeocode, type Category } from './geocode.js';
import { GOAL_STEPS, PROVINCES_TOTAL, conversions, fullDateLabel, healthDays, kmLabel, milestones, stepsLabel, visited } from './stats.js';
import { VISIT_MS, cityPresence, legsOf, listTrips, type LegRow, type TripRow } from './trips.js';

const DAY_MS = 86_400_000;
const bjDate = (ms: number) => bjParts(ms).date;
const md = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const durationLabel = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} 小时${min % 60 >= 5 ? ` ${Math.round(min % 60)} 分` : ''}` : `${Math.max(1, Math.round(min))} 分钟`);
const LngLat = z.tuple([z.number(), z.number()]).describe('[lng, lat] WGS-84');
const Bbox = z.tuple([z.number(), z.number(), z.number(), z.number()]).describe('[west, south, east, north]');

function pointsBetween(ctx: AppContext, ownerId: string, from: number, to: number): PointRow[] {
  return ctx.db.all<PointRow>('SELECT ts, lat, lng, accuracy_m, speed_mps, activity FROM footprint_points WHERE owner_id = ? AND ts >= ? AND ts < ? ORDER BY ts', [ownerId, from, to]);
}

// ======================================================================= shared pieces

const SegmentSchema = z.object({
  mode: z.enum(['walk', 'run', 'cycle', 'drive', 'flight']),
  points: z.array(z.tuple([z.number(), z.number(), z.number()])).describe('[minuteOfDay, lng, lat]'),
});
const HaloSchema = z.object({ center: LngLat, radiusM: z.number(), label: z.string() });

function dayTracks(points: PointRow[], stays: Stay[], zones: Zone[]) {
  const hidden = (p: TrackPoint) => !!zoneAt(zones, p.lat, p.lng);
  const crossesHiddenArea = (a: TrackPoint, b: TrackPoint) => {
    if (Math.abs(a.lng - b.lng) > 180) return true;
    const start = { lat: round5(a.lat), lng: round5(a.lng) };
    const end = { lat: round5(b.lat), lng: round5(b.lng) };
    return zones.some(({ place, radiusM }) => {
      // Pick the copy of the private center closest to the edge at the date line.
      const lng = place.lng + 360 * Math.round((start.lng - place.lng) / 360);
      return segmentDistance({ lat: place.lat, lng }, start, end) <= radiusM;
    });
  };
  const travel = segmentTrack(points, stays, hidden);
  const shortWalks = segmentStayWalks(points, stays, hidden, crossesHiddenArea);
  const drawn = shortWalks.length
    ? [...travel, ...shortWalks].sort((a, b) => a.points[0]!.ts - b.points[0]!.ts)
    : travel;
  return { travel, drawn };
}

function segmentView(segments: Segment[], midnight: number, tolerance = 0) {
  return segments.map((s) => {
    const keep = tolerance && !s.preservePoints ? simplify(s.points, tolerance) : s.points.map((_, i) => i);
    return { mode: s.mode, points: keep.map((i) => s.points[i]!).map((p) => [Math.round(((p.ts - midnight) / 60_000) * 10) / 10, round5(p.lng), round5(p.lat)] as [number, number, number]) };
  });
}

interface PoiRow { id: string; name: string; kind: string; lat: number; lng: number; room_prefix: string | null }

function nearestPoi(pois: PoiRow[], lat: number, lng: number, maxM = 150): PoiRow | null {
  let best: PoiRow | null = null;
  let bestD = maxM;
  for (const p of pois) {
    const d = haversine(lat, lng, p.lat, p.lng);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

function nearestPlace(places: PlaceRow[], lat: number, lng: number): PlaceRow | null {
  return places.find((p) => haversine(lat, lng, p.lat, p.lng) <= p.radius_m + 30) ?? null;
}

function courseAt(ctx: AppContext, ownerId: string, date: string, startMin: number, endMin: number, prefix: string | null) {
  if (!prefix) return null;
  const term = findCurrentTerm(ctx, ownerId);
  if (!term) return null;
  const week = teachingWeek(term, date);
  const weekday = bjParts(bjMidnight(date) + 12 * 3_600_000).weekday;
  const rows = ctx.db.all<{ name: string; room: string; start_min: number; end_min: number; week_from: number; week_to: number; parity: 'every' | 'odd' | 'even' }>(
    `SELECT c.name, m.room, m.start_min, m.end_min, m.week_from, m.week_to, m.parity FROM course_meetings m JOIN courses c ON c.id = m.course_id
      WHERE m.owner_id = ? AND m.weekday = ?`,
    [ownerId, weekday],
  );
  const hit = rows.find((m) => m.room.startsWith(prefix) && meetsInWeek(m, week) && m.start_min < endMin && m.end_min > startMin);
  return hit ? { title: hit.name, room: hit.room } : null;
}

// ======================================================================= day

const TRAVEL_LABEL = { walk: '步行', run: '跑步', cycle: '骑行', drive: '乘车', flight: '飞行' } as const;

export const MoveSchema = z.object({
  id: z.string(),
  fromMinute: z.number(),
  toMinute: z.number(),
  timeLabel: z.string(),
  mode: z.enum(['walk', 'run', 'cycle', 'drive', 'flight']),
  modeLabel: z.string(),
  distanceM: z.number().int(),
  distanceLabel: z.string(),
  durationLabel: z.string(),
});

const distLabel = (m: number) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} 米` : `${(m / 1000).toFixed(1)} 公里`);

/** One line per trip between two stays: total distance, how long, and the main way of travel. */
function movesOf(segments: Segment[], stays: { startTs: number; endTs: number }[], midnight: number) {
  const bounds = [-Infinity, ...stays.flatMap((x) => [x.startTs, x.endTs]), Infinity];
  const moves: z.infer<typeof MoveSchema>[] = [];
  for (let i = 0; i < bounds.length; i += 2) {
    const from = bounds[i]!;
    const to = bounds[i + 1]!;
    const inGap = segments.filter((sg) => {
      const mid = (sg.points[0]!.ts + sg.points.at(-1)!.ts) / 2;
      return mid > from && mid < to;
    });
    if (!inGap.length) continue;
    const byMode = new Map<Mode, number>();
    for (const sg of inGap) byMode.set(sg.mode, (byMode.get(sg.mode) ?? 0) + trackLength(sg.points));
    const total = [...byMode.values()].reduce((a, b) => a + b, 0);
    if (total < 80) continue;
    const mode = [...byMode].sort((a, b) => b[1] - a[1])[0]![0];
    const a = Math.max(0, (inGap[0]!.points[0]!.ts - midnight) / 60_000);
    const b = Math.min(1439, (inGap.at(-1)!.points.at(-1)!.ts - midnight) / 60_000);
    moves.push({
      id: `move_${Math.round(a * 10)}`,
      fromMinute: Math.round(a * 10) / 10,
      toMinute: Math.round(b * 10) / 10,
      timeLabel: `${hm(a)}–${hm(b)}`,
      mode,
      modeLabel: TRAVEL_LABEL[mode],
      distanceM: Math.round(total),
      distanceLabel: distLabel(total),
      durationLabel: durationLabel(Math.max(1, b - a)),
    });
  }
  return moves;
}

export const StaySchema = z.object({
  id: z.string(),
  startMinute: z.number(),
  endMinute: z.number(),
  timeLabel: z.string(),
  durationLabel: z.string(),
  name: z.string(),
  placeKind: z.enum(['mine', 'geo', 'poi', 'unknown']).describe('mine: 我的地点 · geo: 地图查到的地点 · poi: 本地地点表'),
  category: z.enum(['home', 'school', 'food', 'cafe', 'shop', 'sight', 'park', 'transit', 'hotel', 'work', 'sport', 'health', 'place']),
  categoryLabel: z.string(),
  placeId: z.string().nullable(),
  course: z.object({ title: z.string(), room: z.string() }).nullable(),
  center: LngLat,
  blurred: z.boolean(),
});

export const DaySchema = z.object({
  date: z.string(),
  dateLabel: z.string(),
  weekdayLabel: z.string(),
  isToday: z.boolean(),
  nowMinute: z.number().nullable().describe('minute of day for today; null for other days'),
  steps: z.number().int().nullable(),
  stepsLabel: z.string().nullable(),
  goalSteps: z.number().int(),
  goalProgress: z.number().nullable(),
  distanceM: z.number().int().nullable(),
  distanceLabel: z.string().nullable(),
  distanceEstimated: z.boolean(),
  floors: z.number().int().nullable(),
  activeMinutes: z.number().int().nullable(),
  hours: z.array(z.object({ hour: z.number().int(), steps: z.number().int().nullable(), future: z.boolean() })),
  track: z.object({ segments: z.array(SegmentSchema), bbox: Bbox.nullable() }),
  stays: z.array(StaySchema),
  moves: z.array(MoveSchema).describe('the travel between two stays, one line each in the timeline'),
  movedM: z.number().int(),
  movedLabel: z.string(),
  placesCount: z.number().int(),
  halos: z.array(HaloSchema),
  visits: z.array(z.object({ id: z.string(), place: z.string(), detail: z.string(), sourceLabel: z.string() })).describe('name-only visits recorded by hand or Shortcut'),
  prevDate: z.string().nullable(),
  nextDate: z.string().nullable(),
  source: z.object({ label: z.string(), updatedLabel: z.string().nullable() }).nullable(),
});

function stayViews(ctx: AppContext, ownerId: string, date: string, points: PointRow[], places: PlaceRow[], zones: Zone[], pois: PoiRow[]) {
  const midnight = bjMidnight(date);
  const stays = detectStays(points);
  const views = stays.map((s) => {
    const startMinute = (s.startTs - midnight) / 60_000;
    const endMinute = (s.endTs - midnight) / 60_000;
    const zone = zoneAt(zones, s.lat, s.lng);
    const place = zone?.place ?? nearestPlace(places, s.lat, s.lng);
    const poi = place ? null : nearestPoi(pois, s.lat, s.lng);
    const geo = place ? null : cachedPlace(ctx, ownerId, s.lat, s.lng);
    // Not named yet: ask the map in the background (never for home / dorm, which are always "mine").
    if (!place && !geo) requestGeocode(ctx, ownerId, s.lat, s.lng);
    const course = courseAt(ctx, ownerId, date, startMinute, endMinute, poi?.room_prefix ?? null);
    const category: Category = place ? (place.kind === 'custom' ? 'place' : 'home') : geo?.category ?? (poi ? categoryOfKind(poi.kind) : 'place');
    const categoryLabel = place ? (place.kind === 'dorm' ? '宿舍' : place.kind === 'home' ? '家' : '我的地点') : CATEGORY_LABEL[category];
    return {
      id: `stay_${hash32(`${ownerId}:${s.startTs}`).toString(36)}`,
      startMinute: Math.round(startMinute * 10) / 10,
      endMinute: Math.round(endMinute * 10) / 10,
      timeLabel: `${hm(Math.max(0, startMinute))}–${hm(Math.min(1439, endMinute))}`,
      durationLabel: durationLabel(endMinute - startMinute),
      name: place?.name ?? geo?.name ?? poi?.name ?? '未命名地点',
      placeKind: (place ? 'mine' : geo ? 'geo' : poi ? 'poi' : 'unknown') as 'mine' | 'geo' | 'poi' | 'unknown',
      category,
      categoryLabel,
      placeId: place?.id ?? null,
      course,
      center: (zone ? [zone.halo.lng, zone.halo.lat] : [round5(s.lng), round5(s.lat)]) as [number, number],
      blurred: !!zone,
    };
  });
  return { stays, views };
}

function pois(ctx: AppContext): PoiRow[] {
  return ctx.db.all<PoiRow>('SELECT * FROM footprint_pois');
}

function neighbourDate(ctx: AppContext, ownerId: string, date: string, dir: 'prev' | 'next'): string | null {
  const op = dir === 'prev' ? '<' : '>';
  const agg = dir === 'prev' ? 'MAX' : 'MIN';
  const today = bjDate(ctx.clock.now());
  const h = ctx.db.get<{ d: string | null }>(`SELECT ${agg}(day) AS d FROM health_daily WHERE owner_id = ? AND day ${op} ? AND day <= ? AND steps IS NOT NULL`, [ownerId, date, today])?.d ?? null;
  const edge = dir === 'prev' ? bjMidnight(date) : bjMidnight(date) + DAY_MS;
  const ts = ctx.db.get<{ t: number | null }>(`SELECT ${agg}(ts) AS t FROM footprint_points WHERE owner_id = ? AND ts ${dir === 'prev' ? '<' : '>='} ?`, [ownerId, edge])?.t ?? null;
  const p = ts != null ? bjDate(ts) : null;
  const all = [h, p].filter((x): x is string => !!x && x <= today);
  if (!all.length) return null;
  return dir === 'prev' ? all.sort().at(-1)! : all.sort()[0]!;
}

export function dayView(ctx: AppContext, ownerId: string, date: string): z.infer<typeof DaySchema> {
  const now = ctx.clock.now();
  const today = bjDate(now);
  if (date > today) throw invalid('只能查看今天及以前的足迹');
  const isToday = date === today;
  const midnight = bjMidnight(date);
  const nowMinute = isToday ? Math.floor((now - midnight) / 60_000) : null;
  const points = usable(pointsBetween(ctx, ownerId, midnight, isToday ? now + 1 : midnight + DAY_MS));
  const places = placesOf(ctx, ownerId);
  const zones = zonesOf(places);
  const { stays, views } = stayViews(ctx, ownerId, date, points, places, zones, pois(ctx));
  const { travel, drawn: segments } = dayTracks(points, stays, zones);
  const visible = segments.flatMap((s) => s.points);
  const moves = movesOf(travel, stays, midnight);

  const h = healthDays(ctx, ownerId, date, date).get(date);
  const hourRows = ctx.db.all<{ hour: number; source: string; steps: number }>('SELECT hour, source, steps FROM health_hourly WHERE owner_id = ? AND day = ?', [ownerId, date]);
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const pick = hourRows.find((r) => r.hour === hour && r.source === 'apple_health') ?? hourRows.find((r) => r.hour === hour);
    const future = nowMinute != null && hour * 60 > nowMinute;
    return { hour, steps: future ? null : pick?.steps ?? (hourRows.length ? 0 : null), future };
  });
  const visits = ctx.db.all<{ id: string; place: string; detail: string; source: string }>('SELECT id, place, detail, source FROM footprints WHERE owner_id = ? AND visit_date = ? ORDER BY created_at', [ownerId, date]);
  const last = ctx.db.get<{ t: number | null }>('SELECT MAX(ts) AS t FROM footprint_points WHERE owner_id = ?', [ownerId])?.t ?? null;
  const wd = bjParts(midnight + 12 * 3_600_000).weekday;
  return {
    date,
    dateLabel: md(date),
    weekdayLabel: WEEKDAY_LABEL[wd]!,
    isToday,
    nowMinute,
    steps: h?.steps ?? null,
    stepsLabel: h?.steps != null ? stepsLabel(h.steps) : null,
    goalSteps: GOAL_STEPS,
    goalProgress: h?.steps != null ? Math.round((h.steps / GOAL_STEPS) * 1000) / 1000 : null,
    distanceM: h?.distanceM ?? null,
    distanceLabel: h?.distanceM != null ? kmLabel(h.distanceM) : null,
    distanceEstimated: h?.estimated ?? false,
    floors: h?.floors ?? null,
    activeMinutes: h?.active ?? null,
    hours,
    track: { segments: segmentView(segments, midnight), bbox: bbox(visible) },
    stays: views,
    moves,
    movedM: Math.round(moves.reduce((n, m) => n + m.distanceM, 0)),
    movedLabel: kmLabel(moves.reduce((n, m) => n + m.distanceM, 0)),
    placesCount: new Set(views.map((v) => v.name)).size,
    halos: zones.filter((z) => views.some((v) => v.placeId === z.place.id) || points.some((p) => zoneAt([z], p.lat, p.lng))).map((z) => ({ center: [z.halo.lng, z.halo.lat] as [number, number], radiusM: z.halo.radiusM, label: z.halo.label })),
    visits: visits.map((v) => ({ id: v.id, place: v.place, detail: v.detail, sourceLabel: v.source === 'manual' ? '手动记录' : '快捷指令' })),
    prevDate: neighbourDate(ctx, ownerId, date, 'prev'),
    nextDate: isToday ? null : neighbourDate(ctx, ownerId, date, 'next'),
    source: last != null ? { label: '位置记录', updatedLabel: agoLabel(last, now) } : null,
  };
}

// ======================================================================= trips

const ORIGIN_LABEL = { auto: '按位置识别', mail: '来自订票邮件', manual: '手动添加' } as const;
const MODE_LABEL = { flight: '航班', train: '火车', hotel: '酒店' } as const;

const LegSchema = z.object({
  id: z.string(),
  mode: z.enum(['flight', 'train', 'hotel']),
  modeLabel: z.string(),
  code: z.string(),
  fromLabel: z.string(),
  toLabel: z.string(),
  departAt: z.string(),
  departLabel: z.string(),
  arriveLabel: z.string().nullable(),
});

const dtLabel = (ms: number) => {
  const p = bjParts(ms);
  return `${p.month} 月 ${p.day} 日 ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

function legView(l: LegRow): z.infer<typeof LegSchema> {
  return {
    id: l.id, mode: l.mode, modeLabel: MODE_LABEL[l.mode], code: l.code, fromLabel: l.from_label, toLabel: l.to_label,
    departAt: toBjIso(l.depart_at), departLabel: dtLabel(l.depart_at), arriveLabel: l.arrive_at ? dtLabel(l.arrive_at) : null,
  };
}

export const TripSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  rangeLabel: z.string(),
  nights: z.number().int(),
  cityId: z.string(),
  cityName: z.string(),
  regionLabel: z.string().describe('省份或国家'),
  center: LngLat,
  origin: z.enum(['auto', 'mail', 'manual']),
  originLabel: z.string(),
  upcoming: z.boolean(),
  hidden: z.boolean(),
  legs: z.array(LegSchema),
  version: z.number().int(),
});

function rangeLabel(a: string, b: string): string {
  const y = a.slice(0, 4) === b.slice(0, 4) ? '' : `${b.slice(0, 4)} 年 `;
  if (a === b) return `${a.slice(0, 4)} 年 ${md(a)}`;
  return a.slice(0, 7) === b.slice(0, 7) ? `${a.slice(0, 4)} 年 ${md(a)}–${Number(b.slice(8, 10))} 日` : `${a.slice(0, 4)} 年 ${md(a)} – ${y}${md(b)}`;
}

export function tripSummary(ctx: AppContext, t: TripRow): z.infer<typeof TripSummarySchema> {
  const city = cityById(t.city_id);
  const today = bjDate(ctx.clock.now());
  return {
    id: t.id,
    title: t.title,
    startDate: t.start_date,
    endDate: t.end_date,
    rangeLabel: rangeLabel(t.start_date, t.end_date),
    nights: daysBetween(t.start_date, t.end_date),
    cityId: t.city_id,
    cityName: city?.name ?? t.title,
    regionLabel: city ? (city.country === 'CN' ? provinceName(city.province) ?? '中国' : countryName(city.country)) : '',
    center: city ? [city.lng, city.lat] : [0, 0],
    origin: t.origin,
    originLabel: ORIGIN_LABEL[t.origin],
    upcoming: t.start_date > today,
    hidden: !!t.hidden,
    legs: legsOf(ctx, t.id).map(legView),
    version: t.version,
  };
}

export function getTrip(ctx: AppContext, ownerId: string, id: string): TripRow {
  const t = ctx.db.get<TripRow>('SELECT * FROM footprint_trips WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!t) throw Errors.notFound('旅程');
  return t;
}

export const TripDetailSchema = TripSummarySchema.extend({
  days: z.array(z.object({
    date: z.string(),
    dateLabel: z.string(),
    dayIndex: z.number().int(),
    steps: z.number().int().nullable(),
    distanceLabel: z.string().nullable(),
    segments: z.array(SegmentSchema),
    highlights: z.array(z.string()),
  })),
  bbox: Bbox,
  totalSteps: z.number().int().nullable(),
  totalStepsLabel: z.string().nullable(),
});

export function tripDetail(ctx: AppContext, ownerId: string, id: string): z.infer<typeof TripDetailSchema> {
  const t = getTrip(ctx, ownerId, id);
  const summary = tripSummary(ctx, t);
  const places = placesOf(ctx, ownerId);
  const zones = zonesOf(places);
  const allPois = pois(ctx);
  const health = healthDays(ctx, ownerId, t.start_date, t.end_date);
  const span = daysBetween(t.start_date, t.end_date) + 1;
  const all: { lat: number; lng: number }[] = [];
  const days = Array.from({ length: span }, (_, i) => {
    const date = addDays(t.start_date, i);
    const midnight = bjMidnight(date);
    const points = usable(pointsBetween(ctx, ownerId, midnight, midnight + DAY_MS));
    const { stays, views } = stayViews(ctx, ownerId, date, points, places, zones, allPois);
    const { drawn: segments } = dayTracks(points, stays, zones);
    all.push(...segments.flatMap((s) => s.points));
    const h = health.get(date);
    return {
      date,
      dateLabel: md(date),
      dayIndex: i,
      steps: h?.steps ?? null,
      distanceLabel: h?.distanceM != null ? kmLabel(h.distanceM) : null,
      segments: segmentView(segments, midnight, 12),
      highlights: [...new Set(views.filter((v) => v.placeKind === 'poi' || v.placeKind === 'geo').map((v) => v.name))].slice(0, 4),
    };
  });
  const city = cityById(t.city_id);
  const box = bbox(all) ?? (city ? [city.lng - 0.08, city.lat - 0.06, city.lng + 0.08, city.lat + 0.06] as [number, number, number, number] : [0, 0, 0, 0] as [number, number, number, number]);
  const withSteps = days.filter((d) => d.steps != null);
  const total = withSteps.length ? withSteps.reduce((n, d) => n + d.steps!, 0) : null;
  return { ...summary, days, bbox: box, totalSteps: total, totalStepsLabel: total != null ? stepsLabel(total) : null };
}

// ======================================================================= atlas

const CelebrationSchema = z.object({
  key: z.string(),
  kind: z.enum(['city', 'province', 'country', 'milestone']),
  label: z.string(),
  detail: z.string(),
  center: LngLat.nullable(),
});

export const AtlasSchema = z.object({
  home: z.object({ cityId: z.string(), name: z.string() }),
  totals: z.object({
    cities: z.number().int(),
    provinces: z.number().int(),
    provincesTotal: z.number().int(),
    countries: z.number().int(),
    trips: z.number().int(),
    year: z.number().int(),
    yearSteps: z.number().int(),
    yearDistanceM: z.number().int(),
    yearDistanceLabel: z.string(),
    lifetimeSteps: z.number().int(),
  }),
  cities: z.array(z.object({ id: z.string(), name: z.string(), regionLabel: z.string(), center: LngLat, days: z.number().int(), firstDate: z.string(), firstLabel: z.string(), isHome: z.boolean() })),
  provinces: z.array(z.object({ code: z.string(), name: z.string(), lit: z.boolean(), firstDate: z.string().nullable() })),
  countries: z.array(z.object({ code: z.string(), name: z.string(), firstDate: z.string() })),
  trips: z.array(TripSummarySchema),
  arcs: z.array(z.object({ id: z.string(), tripId: z.string(), from: LngLat, to: LngLat, mode: z.enum(['flight', 'train', 'unknown']), upcoming: z.boolean(), roundTrip: z.boolean() })),
  heatmap: z.object({ from: z.string(), to: z.string(), goalSteps: z.number().int(), days: z.array(z.object({ date: z.string(), steps: z.number().int().nullable(), level: z.number().int().min(0).max(4) })) }),
  conversions: z.array(z.object({ key: z.string(), label: z.string(), detail: z.string() })),
  milestones: z.array(z.object({ key: z.string(), label: z.string(), detail: z.string(), achieved: z.boolean(), achievedLabel: z.string().nullable(), progress: z.number() })),
  topPlaces: z.array(z.object({ name: z.string(), kind: z.enum(['mine', 'geo', 'poi']), minutes: z.number().int(), minutesLabel: z.string(), visits: z.number().int() })),
  celebrations: z.array(CelebrationSchema),
});

function level(steps: number | null): number {
  if (!steps) return 0;
  const r = steps / GOAL_STEPS;
  return r < 0.5 ? 1 : r < 1 ? 2 : r < 1.5 ? 3 : 4;
}

/** Where the owner spent time in the window, aggregated by place name. */
function topPlaces(ctx: AppContext, ownerId: string, from: string, to: string, limit = 6) {
  const places = placesOf(ctx, ownerId);
  const zones = zonesOf(places);
  const allPois = pois(ctx);
  const tally = new Map<string, { name: string; kind: 'mine' | 'geo' | 'poi'; minutes: number; visits: number }>();
  const dates = ctx.db.all<{ d: string }>(
    "SELECT DISTINCT date(ts / 1000 + 28800, 'unixepoch') AS d FROM footprint_points WHERE owner_id = ? AND ts >= ? AND ts < ?",
    [ownerId, bjMidnight(from), bjMidnight(to) + DAY_MS],
  );
  for (const { d } of dates) {
    const midnight = bjMidnight(d);
    const { views } = stayViews(ctx, ownerId, d, usable(pointsBetween(ctx, ownerId, midnight, midnight + DAY_MS)), places, zones, allPois);
    for (const v of views) {
      if (v.placeKind === 'unknown') continue;
      const cur = tally.get(v.name) ?? { name: v.name, kind: v.placeKind, minutes: 0, visits: 0 };
      cur.minutes += v.endMinute - v.startMinute;
      cur.visits += 1;
      tally.set(v.name, cur);
    }
  }
  return [...tally.values()].sort((a, b) => b.minutes - a.minutes).slice(0, limit).map((p) => ({ ...p, minutes: Math.round(p.minutes), minutesLabel: durationLabel(p.minutes) }));
}

export function atlasView(ctx: AppContext, ownerId: string): z.infer<typeof AtlasSchema> {
  const today = bjDate(ctx.clock.now());
  const year = Number(today.slice(0, 4));
  const v = visited(ctx, ownerId);
  const allHealth = [...healthDays(ctx, ownerId, '2000-01-01', today).values()];
  const yearHealth = allHealth.filter((d) => d.day.startsWith(String(year)));
  const yearSteps = yearHealth.reduce((n, d) => n + (d.steps ?? 0), 0);
  const yearDistanceM = yearHealth.reduce((n, d) => n + (d.distanceM ?? 0), 0);
  const yearFloors = yearHealth.reduce((n, d) => n + (d.floors ?? 0), 0);
  const lifetimeSteps = allHealth.reduce((n, d) => n + (d.steps ?? 0), 0);
  const trips = listTrips(ctx, ownerId).map((t) => tripSummary(ctx, t));
  const home = v.home;

  type Arc = z.infer<typeof AtlasSchema>['arcs'][number];
  const arcs = trips.flatMap((t): Arc[] => {
    const rows = legsOf(ctx, t.id).filter((l) => l.mode !== 'hotel');
    if (!rows.length) return [{ id: `arc_${t.id}`, tripId: t.id, from: [home.lng, home.lat], to: t.center, mode: 'unknown', upcoming: t.upcoming, roundTrip: false }];
    // A return leg on the same pair folds into its outbound arc.
    const byPair = new Map<string, Arc>();
    for (const l of rows) {
      const a = cityById(l.from_city_id) ?? home;
      const b = cityById(l.to_city_id);
      if (!b || a.id === b.id) continue;
      const pair = [a.id, b.id].sort().join('|') + l.mode;
      const seen = byPair.get(pair);
      if (seen) seen.roundTrip = true;
      else byPair.set(pair, { id: `arc_${l.id}`, tripId: t.id, from: [a.lng, a.lat], to: [b.lng, b.lat], mode: l.mode as 'flight' | 'train', upcoming: t.upcoming, roundTrip: false });
    }
    return [...byPair.values()];
  });

  const from = addDays(today, -364);
  const byDay = new Map(allHealth.map((d) => [d.day, d.steps]));
  const heat = Array.from({ length: 365 }, (_, i) => {
    const date = addDays(from, i);
    const steps = byDay.get(date) ?? null;
    return { date, steps, level: level(steps) };
  });

  const celebrations = ctx.db.all<{ key: string; kind: 'city' | 'province' | 'country' | 'milestone'; label: string; detail: string; city_id: string | null }>(
    'SELECT key, kind, label, detail, city_id FROM footprint_celebrations WHERE owner_id = ? AND acked_at IS NULL ORDER BY created_at, key',
    [ownerId],
  );

  return {
    home: { cityId: home.id, name: home.name },
    totals: {
      cities: v.cities.size,
      provinces: v.provinces.size,
      provincesTotal: PROVINCES_TOTAL,
      countries: v.countries.size,
      trips: trips.filter((t) => !t.upcoming).length,
      year,
      yearSteps,
      yearDistanceM,
      yearDistanceLabel: kmLabel(yearDistanceM),
      lifetimeSteps,
    },
    cities: [...v.cities.values()]
      .sort((a, b) => b.days - a.days)
      .map(({ city, days, firstDate }) => ({
        id: city.id,
        name: city.name,
        regionLabel: city.country === 'CN' ? provinceName(city.province) ?? '中国' : countryName(city.country),
        center: [city.lng, city.lat] as [number, number],
        days,
        firstDate,
        firstLabel: fullDateLabel(firstDate),
        isHome: city.id === home.id,
      })),
    provinces: PROVINCES.map((p) => ({ code: p.code, name: p.name, lit: v.provinces.has(p.code), firstDate: v.provinces.get(p.code) ?? null })),
    countries: [...v.countries].sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([code, firstDate]) => ({ code, name: countryName(code), firstDate })),
    trips,
    arcs,
    heatmap: { from, to: today, goalSteps: GOAL_STEPS, days: heat },
    conversions: conversions(yearDistanceM, yearFloors, lifetimeSteps),
    milestones: milestones(allHealth, v, today),
    topPlaces: topPlaces(ctx, ownerId, addDays(today, -89), today),
    celebrations: celebrations.map((c) => {
      const city = cityById(c.city_id);
      return { key: c.key, kind: c.kind, label: c.label, detail: c.detail, center: city ? ([city.lng, city.lat] as [number, number]) : null };
    }),
  };
}

// ======================================================================= recap

export const RecapSchema = z.object({
  year: z.number().int(),
  title: z.string(),
  steps: z.number().int(),
  stepsLabel: z.string(),
  distanceLabel: z.string(),
  floors: z.number().int(),
  activeDays: z.number().int(),
  bestDay: z.object({ date: z.string(), label: z.string(), stepsLabel: z.string() }).nullable(),
  cities: z.array(z.object({ name: z.string(), center: LngLat, isNew: z.boolean() })),
  newCities: z.number().int(),
  provinces: z.number().int(),
  countries: z.number().int(),
  trips: z.array(z.object({ title: z.string(), rangeLabel: z.string() })),
  topPlaces: z.array(z.object({ name: z.string(), minutesLabel: z.string() })),
  conversions: z.array(z.object({ key: z.string(), label: z.string(), detail: z.string() })),
});

export function recapView(ctx: AppContext, ownerId: string, year: number): z.infer<typeof RecapSchema> {
  const y = String(year);
  const today = bjDate(ctx.clock.now());
  const to = y === today.slice(0, 4) ? today : `${y}-12-31`;
  const health = [...healthDays(ctx, ownerId, `${y}-01-01`, to).values()];
  const steps = health.reduce((n, d) => n + (d.steps ?? 0), 0);
  const distance = health.reduce((n, d) => n + (d.distanceM ?? 0), 0);
  const floors = health.reduce((n, d) => n + (d.floors ?? 0), 0);
  const best = health.filter((d) => d.steps != null).sort((a, b) => b.steps! - a.steps!)[0];
  const v = visited(ctx, ownerId);
  const trips = listTrips(ctx, ownerId).filter((t) => t.start_date.startsWith(y) && t.start_date <= today);
  const ids = new Set([...cityPresence(ctx, ownerId, `${y}-01-01`, to).values()].flatMap((m) => [...m.values()].filter((x) => x.ms >= VISIT_MS).map((x) => x.city.id)).concat(trips.map((t) => t.city_id)));
  const list = [...ids].flatMap((id) => {
    const c = cityById(id);
    return c ? [c] : [];
  });
  const cities = list.map((c) => ({ name: c.name, center: [c.lng, c.lat] as [number, number], isNew: !!v.cities.get(c.id)?.firstDate.startsWith(y) }));
  const provinces = new Set(list.flatMap((c) => (c.province ? [c.province] : [])));
  const countries = new Set(list.map((c) => c.country));
  return {
    year,
    title: `${year} · 我的足迹`,
    steps,
    stepsLabel: stepsLabel(steps),
    distanceLabel: kmLabel(distance),
    floors,
    activeDays: health.filter((d) => (d.steps ?? 0) >= GOAL_STEPS).length,
    bestDay: best ? { date: best.day, label: fullDateLabel(best.day), stepsLabel: stepsLabel(best.steps!) } : null,
    cities,
    newCities: cities.filter((c) => c.isNew).length,
    provinces: provinces.size,
    countries: countries.size,
    trips: trips.map((t) => ({ title: t.title, rangeLabel: rangeLabel(t.start_date, t.end_date) })),
    topPlaces: topPlaces(ctx, ownerId, `${y}-01-01`, to, 3).map((p) => ({ name: p.name, minutesLabel: p.minutesLabel })),
    conversions: conversions(distance, floors, steps).filter((c) => c.key !== 'marathon'),
  };
}
