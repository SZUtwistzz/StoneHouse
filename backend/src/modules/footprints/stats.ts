/** Derived numbers for the atlas: collection, health totals, conversions, milestones, celebrations. */
import type { AppContext } from '../../context.js';
import { addDays, bjParts, daysBetween } from '../../platform/time.js';
import { CITIES, PROVINCES, cityById, countryName, provinceName, type City } from './gazetteer.js';
import { VISIT_MS, cityPresence, homeCity, listTrips } from './trips.js';

export const GOAL_STEPS = 8000;
/** Average adult stride, used only when the phone did not report a distance. */
const STRIDE_M = 0.72;
const FLOOR_M = 3;

export interface HealthDay { day: string; steps: number | null; active: number | null; distanceM: number | null; floors: number | null; estimated: boolean }

/** Device-reported values win over manual ones, per day. */
export function healthDays(ctx: AppContext, ownerId: string, from: string, to: string): Map<string, HealthDay> {
  const rows = ctx.db.all<{ day: string; source: string; steps: number | null; active_minutes: number | null; distance_m: number | null; floors: number | null }>(
    'SELECT day, source, steps, active_minutes, distance_m, floors FROM health_daily WHERE owner_id = ? AND day BETWEEN ? AND ? ORDER BY source',
    [ownerId, from, to],
  );
  const out = new Map<string, HealthDay>();
  for (const r of rows.sort((a, b) => (a.source === 'apple_health' ? 1 : 0) - (b.source === 'apple_health' ? 1 : 0))) {
    const prev = out.get(r.day);
    const steps = r.steps ?? prev?.steps ?? null;
    const reported = r.distance_m ?? (prev && !prev.estimated ? prev.distanceM : null);
    out.set(r.day, {
      day: r.day,
      steps,
      active: r.active_minutes ?? prev?.active ?? null,
      distanceM: reported ?? (steps != null ? Math.round(steps * STRIDE_M) : null),
      floors: r.floors ?? prev?.floors ?? null,
      estimated: reported == null,
    });
  }
  return out;
}

export const stepsLabel = (n: number) => `${n.toLocaleString('en-US')} 步`;
export const kmLabel = (m: number) => `${(m / 1000).toFixed(m >= 100_000 ? 0 : 1)} 公里`;
const bjDate = (ms: number) => bjParts(ms).date;
const md = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;
export const fullDateLabel = (date: string) => `${date.slice(0, 4)} 年 ${md(date)}`;

// ------------------------------------------------------------------ collection

export interface Visited {
  home: City;
  cities: Map<string, { city: City; days: number; firstDate: string }>;
  provinces: Map<string, string>;
  countries: Map<string, string>;
}

export function visited(ctx: AppContext, ownerId: string): Visited {
  const home = homeCity(ctx, ownerId);
  const today = bjDate(ctx.clock.now());
  const cities = new Map<string, { city: City; days: number; firstDate: string }>();
  const add = (city: City, date: string, days = 1) => {
    const cur = cities.get(city.id);
    if (!cur) cities.set(city.id, { city, days, firstDate: date });
    else {
      cur.days += days;
      if (date < cur.firstDate) cur.firstDate = date;
    }
  };
  const covered = new Set<string>();
  for (const [date, day] of cityPresence(ctx, ownerId)) {
    for (const { city, ms } of day.values()) {
      if (ms < VISIT_MS) continue;
      add(city, date);
      covered.add(`${date}|${city.id}`);
    }
  }
  for (const t of listTrips(ctx, ownerId)) {
    if (t.start_date > today) continue;
    const city = cityById(t.city_id);
    if (!city) continue;
    const span = daysBetween(t.start_date, t.end_date) + 1;
    const known = Array.from({ length: span }, (_, i) => covered.has(`${addDays(t.start_date, i)}|${city.id}`)).filter(Boolean).length;
    if (known < span) add(city, t.start_date, span - known);
  }
  const provinces = new Map<string, string>();
  const countries = new Map<string, string>();
  for (const { city, firstDate } of cities.values()) {
    if (city.province && (!provinces.has(city.province) || firstDate < provinces.get(city.province)!)) provinces.set(city.province, firstDate);
    if (!countries.has(city.country) || firstDate < countries.get(city.country)!) countries.set(city.country, firstDate);
  }
  return { home, cities, provinces, countries };
}

// ------------------------------------------------------------------ conversions

const DISTANCE_REFS: [string, number][] = [
  ['深圳走到东莞', 60], ['深圳走到广州', 140], ['深圳走到长沙', 800], ['深圳走到武汉', 1100], ['深圳走到上海', 1450], ['深圳走到北京', 2200], ['绕地球一圈', 40_075],
];

export function conversions(yearDistanceM: number, yearFloors: number, lifetimeSteps: number) {
  const km = yearDistanceM / 1000;
  const out: { key: string; label: string; detail: string }[] = [];
  const ref = [...DISTANCE_REFS].reverse().find(([, d]) => km >= d) ?? DISTANCE_REFS[0]!;
  const ratio = km / ref[1];
  out.push({ key: 'distance', label: ratio >= 1 ? `≈ ${ref[0]}${ratio >= 1.5 ? ` ${ratio.toFixed(1)} 次` : ''}` : `${ref[0]}还差 ${Math.round(ref[1] - km)} 公里`, detail: `今年走了 ${kmLabel(yearDistanceM)}` });
  if (yearFloors > 0) {
    const climbed = yearFloors * FLOOR_M;
    const everest = climbed / 8848.86;
    out.push({
      key: 'floors',
      label: everest >= 1 ? `≈ 爬了 ${everest.toFixed(1)} 座珠峰` : `≈ 爬了 ${(climbed / 600).toFixed(1)} 座广州塔`,
      detail: `今年爬了 ${yearFloors.toLocaleString('en-US')} 层楼`,
    });
  }
  const marathons = (lifetimeSteps * STRIDE_M) / 42_195;
  if (marathons >= 1) out.push({ key: 'marathon', label: `≈ 跑完 ${Math.floor(marathons)} 场全程马拉松`, detail: `累计 ${stepsLabel(lifetimeSteps)}` });
  return out;
}

// ------------------------------------------------------------------ milestones

export function milestones(days: HealthDay[], v: Visited, today: string) {
  const sorted = [...days].filter((d) => d.steps != null).sort((a, b) => (a.day < b.day ? -1 : 1));
  const out: { key: string; label: string; detail: string; achieved: boolean; achievedLabel: string | null; progress: number }[] = [];
  let total = 0;
  const crossed = new Map<number, string>();
  const thresholds = [1_000_000, 2_000_000, 5_000_000, 10_000_000];
  for (const d of sorted) {
    total += d.steps!;
    for (const t of thresholds) if (total >= t && !crossed.has(t)) crossed.set(t, d.day);
  }
  const next = thresholds.find((t) => !crossed.has(t));
  for (const t of thresholds) {
    const at = crossed.get(t);
    if (at) out.push({ key: `steps:${t}`, label: `第 ${t / 10_000} 万步`, detail: `累计步数达到 ${t.toLocaleString('en-US')}`, achieved: true, achievedLabel: fullDateLabel(at), progress: 1 });
  }
  if (next) out.push({ key: `steps:${next}`, label: `第 ${next / 10_000} 万步`, detail: `还差 ${(next - total).toLocaleString('en-US')} 步`, achieved: false, achievedLabel: null, progress: total / next });

  const best = sorted.reduce<HealthDay | null>((m, d) => (!m || d.steps! > m.steps! ? d : m), null);
  if (best) out.push({ key: 'best-day', label: '单日最高', detail: stepsLabel(best.steps!), achieved: true, achievedLabel: fullDateLabel(best.day), progress: 1 });

  let run = 0, longest = 0, longestEnd = '', current = 0;
  let prev: string | null = null;
  for (const d of sorted) {
    const hit = d.steps! >= GOAL_STEPS;
    run = hit ? (prev && daysBetween(prev, d.day) === 1 && run > 0 ? run + 1 : 1) : 0;
    if (run > longest) {
      longest = run;
      longestEnd = d.day;
    }
    prev = d.day;
  }
  const byDay = new Map(sorted.map((d) => [d.day, d.steps!]));
  // Today is still in progress: only count it once the goal is met.
  let cursor = (byDay.get(today) ?? 0) >= GOAL_STEPS ? today : addDays(today, -1);
  while ((byDay.get(cursor) ?? 0) >= GOAL_STEPS) {
    current += 1;
    cursor = addDays(cursor, -1);
  }
  if (longest > 0) {
    out.push({ key: 'streak', label: `连续 ${longest} 天达标`, detail: current > 0 ? `正在连续 ${current} 天` : `每天 ${GOAL_STEPS.toLocaleString('en-US')} 步`, achieved: true, achievedLabel: fullDateLabel(longestEnd), progress: 1 });
  }
  const p = v.provinces.size;
  const target = [5, 10, 20, 34].find((n) => n > p) ?? 34;
  out.push({ key: `provinces:${target}`, label: `点亮 ${target} 个省份`, detail: `已点亮 ${p} 个`, achieved: p >= target, achievedLabel: null, progress: Math.min(1, p / target) });
  return out;
}

// ------------------------------------------------------------------ celebrations

/**
 * Record first-time cities / provinces / countries and passed step milestones.
 * The very first run takes a silent baseline so existing history doesn't
 * all celebrate at once.
 */
export function syncCelebrations(ctx: AppContext, ownerId: string): void {
  const v = visited(ctx, ownerId);
  const today = bjDate(ctx.clock.now());
  const hd = [...healthDays(ctx, ownerId, '2000-01-01', today).values()];
  const total = hd.reduce((n, d) => n + (d.steps ?? 0), 0);
  const order = [...v.cities.values()].sort((a, b) => (a.firstDate < b.firstDate ? -1 : 1));
  const want: { key: string; kind: 'city' | 'province' | 'country' | 'milestone'; label: string; detail: string; cityId: string | null }[] = [];
  order.forEach(({ city, firstDate }, i) => want.push({ key: `city:${city.id}`, kind: 'city', label: `第 ${i + 1} 座城市 · ${city.name}`, detail: fullDateLabel(firstDate), cityId: city.id }));
  for (const [code, date] of v.provinces) {
    const city = order.find((c) => c.city.province === code)?.city ?? null;
    want.push({ key: `province:${code}`, kind: 'province', label: `点亮${provinceName(code)}`, detail: `第 ${[...v.provinces.values()].filter((d) => d <= date).length} 个省份`, cityId: city?.id ?? null });
  }
  for (const [code, date] of v.countries) {
    const city = order.find((c) => c.city.country === code)?.city ?? null;
    want.push({ key: `country:${code}`, kind: 'country', label: `第一次到${countryName(code)}`, detail: fullDateLabel(date), cityId: city?.id ?? null });
  }
  for (const t of [1_000_000, 2_000_000, 5_000_000, 10_000_000]) {
    if (total >= t) want.push({ key: `milestone:steps:${t}`, kind: 'milestone', label: `第 ${t / 10_000} 万步`, detail: `累计步数达到 ${t.toLocaleString('en-US')}`, cityId: null });
  }
  const baseline = !ctx.db.get('SELECT 1 FROM footprint_celebrations WHERE owner_id = ? LIMIT 1', [ownerId]);
  const now = Date.now();
  for (const w of want) {
    ctx.db.run(
      `INSERT OR IGNORE INTO footprint_celebrations (owner_id, key, kind, label, detail, city_id, created_at, acked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [ownerId, w.key, w.kind, w.label, w.detail, w.cityId, now, baseline ? now : null],
    );
  }
}

export const PROVINCES_TOTAL = PROVINCES.length;
export { CITIES };
