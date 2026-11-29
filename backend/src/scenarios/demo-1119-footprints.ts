/**
 * 足迹 v2 demo for 2026-11-19 13:40: a campus day up to "now", ten earlier
 * Shenzhen days, trips (Beijing 2025-10 — old enough to be thinned, Tokyo,
 * Chengdu, a Hong Kong day out that is still waiting to be celebrated), an
 * upcoming Shanghai booking, a cancelled Xi'an ticket and a Guilin back-fill.
 * All places, codes and numbers are fictional; coordinates are approximate.
 */
import type { AppContext } from '../context.js';
import { addDays, bjMidnight, daysBetween } from '../platform/time.js';
import { upsertHealthDay, upsertHealthHours } from '../modules/life/routes.js';
import { offset } from '../modules/footprints/geo.js';
import { refreshTrips } from '../modules/footprints/trips.js';
import { syncCelebrations } from '../modules/footprints/stats.js';
import { downsampleOld } from '../modules/footprints/retention.js';

type W = [number, number]; // [lat, lng]

const P = {
  dorm: [22.5296, 113.9375] as W,
  canteen: [22.5311, 113.9351] as W,
  zhili: [22.5352, 113.9337] as W,
  library: [22.5338, 113.9372] as W,
  lake: [22.5378, 113.9361] as W,
  field: [22.5321, 113.9396] as W,
  metro: [22.5431, 113.9385] as W,
  bay: [22.5196, 113.9478] as W,
  houhai: [22.5232, 113.9389] as W,
};

const POIS: [string, string, string, number, number, string | null][] = [
  ['poi_canteen', '南区食堂', 'food', ...P.canteen, null],
  ['poi_zhili', '致理楼', 'school', ...P.zhili, 'N'],
  ['poi_library', '图书馆', 'library', ...P.library, null],
  ['poi_lake', '文山湖', 'park', ...P.lake, null],
  ['poi_field', '田径场', 'sport', ...P.field, null],
  ['poi_metro', '深大地铁站', 'transit', ...P.metro, null],
  ['poi_bay', '深圳湾公园', 'park', ...P.bay, null],
  ['poi_forbidden', '故宫', 'museum', 39.9163, 116.3972, null],
  ['poi_summer', '颐和园', 'park', 39.9999, 116.2755, null],
  ['poi_nanluo', '南锣鼓巷', 'street', 39.9373, 116.4033, null],
  ['poi_sensoji', '浅草寺', 'temple', 35.7148, 139.7967, null],
  ['poi_shibuya', '涩谷十字路口', 'street', 35.6595, 139.7005, null],
  ['poi_gyoen', '新宿御苑', 'park', 35.6852, 139.7100, null],
  ['poi_tower', '东京塔', 'landmark', 35.6586, 139.7454, null],
  ['poi_kuanzhai', '宽窄巷子', 'street', 30.6697, 104.0559, null],
  ['poi_panda', '大熊猫基地', 'park', 30.7327, 104.1460, null],
  ['poi_chunxi', '春熙路', 'street', 30.6555, 104.0811, null],
  ['poi_jinli', '锦里', 'street', 30.6461, 104.0480, null],
  ['poi_tst', '尖沙咀海滨长廊', 'park', 22.2936, 114.1720, null],
  ['poi_star', '天星小轮码头', 'transit', 22.2870, 114.1610, null],
];

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Pt { ts: number; lat: number; lng: number; acc: number; speed: number | null; activity: 'walk' | 'run' | 'cycle' | 'drive' | 'still' }

/** Walks a polyline / stays put, emitting points the way a background logger would. */
class Day {
  pts: Pt[] = [];
  t: number;
  pos: W;
  constructor(date: string, start: W, startMinute: number, private r: () => number) {
    this.t = bjMidnight(date) + startMinute * 60_000;
    this.pos = start;
  }
  private emit(lat: number, lng: number, acc: number, speed: number | null) {
    const activity = speed == null || speed === 0 ? 'still' : speed >= 6 ? 'drive' : speed >= 2.4 ? 'run' : 'walk';
    this.pts.push({ ts: this.t, lat, lng, acc, speed, activity });
  }
  stay(minutes: number, every = 5) {
    const end = this.t + minutes * 60_000;
    while (this.t < end) {
      const j = offset(this.pos[0], this.pos[1], (this.r() - 0.5) * 30, (this.r() - 0.5) * 30);
      this.emit(j.lat, j.lng, 10 + this.r() * 20, 0);
      this.t += every * 60_000;
    }
    this.t = end;
  }
  move(path: W[], speed = 1.3, every = 30) {
    const legs = [this.pos, ...path];
    for (let i = 1; i < legs.length; i++) {
      const [a, b] = [legs[i - 1]!, legs[i]!];
      const dist = Math.hypot((b[0] - a[0]) * 111_000, (b[1] - a[1]) * 111_000 * Math.cos((a[0] * Math.PI) / 180));
      const steps = Math.max(1, Math.round(dist / (speed * every)));
      for (let s = 1; s <= steps; s++) {
        const f = s / steps;
        const n = offset(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, (this.r() - 0.5) * 8, (this.r() - 0.5) * 8);
        this.t += every * 1000;
        this.emit(n.lat, n.lng, 5 + this.r() * 10, speed);
      }
    }
    this.pos = path.at(-1)!;
  }
  /** Jump (flight / long train): no points in between. */
  at(minute: number, pos: W, date?: string) {
    if (date) this.t = bjMidnight(date) + minute * 60_000;
    else this.t = bjMidnight(new Date(this.t + 8 * 3_600_000).toISOString().slice(0, 10)) + minute * 60_000;
    this.pos = pos;
  }
}

const near = (w: W, e: number, n: number): W => {
  const o = offset(w[0], w[1], e, n);
  return [o.lat, o.lng];
};

/** A typical campus day; `cls` = [startMinute, minutes] of a class in 致理楼. */
function campusDay(date: string, r: () => number, cls: [number, number] | null, evening: 'bay' | 'field' | 'dorm'): Pt[] {
  const d = new Day(date, P.dorm, 0, r);
  d.stay(7 * 60 + 30 + Math.round(r() * 20), 10);
  d.move([near(P.dorm, -60, 70), P.canteen]);
  d.stay(25);
  const toLibrary = () => {
    d.move([near(P.canteen, 80, 60), near(P.library, -40, -30), P.library]);
  };
  if (cls && cls[0] < 12 * 60) {
    d.move([near(P.canteen, -20, 120), near(P.zhili, 30, -60), P.zhili]);
    const wait = Math.max(5, cls[0] - Math.round((d.t - bjMidnight(date)) / 60_000));
    d.stay(wait + cls[1]);
    d.move([near(P.zhili, 70, 40), near(P.library, -50, 10), P.library]);
  } else {
    toLibrary();
  }
  d.stay(Math.max(20, 11 * 60 + 40 - Math.round((d.t - bjMidnight(date)) / 60_000)));
  d.move([near(P.library, -30, -60), P.canteen]);
  d.stay(35);
  d.move([near(P.canteen, 50, -40), P.dorm]);
  d.stay(40);
  if (cls && cls[0] >= 12 * 60) {
    d.move([near(P.dorm, 20, 120), near(P.lake, -80, -150), near(P.zhili, 60, 0), P.zhili]);
    const wait = Math.max(5, cls[0] - Math.round((d.t - bjMidnight(date)) / 60_000));
    d.stay(wait + cls[1]);
  }
  d.move([near(P.lake, -40, -40), P.library]);
  d.stay(Math.max(30, 17 * 60 + 30 - Math.round((d.t - bjMidnight(date)) / 60_000)));
  d.move([near(P.library, -20, -80), P.canteen]);
  d.stay(30);
  if (evening === 'bay') {
    d.move([near(P.canteen, 120, 200), P.houhai, near(P.bay, -150, 120), P.bay], 1.4);
    d.stay(55);
    d.move([near(P.bay, -150, 120), P.houhai, near(P.dorm, 100, -250), P.dorm], 1.4);
  } else if (evening === 'field') {
    d.move([near(P.canteen, 140, 20), P.field]);
    d.move([near(P.field, 80, 60), near(P.field, 120, -40), near(P.field, 20, -70), P.field], 2.6);
    d.stay(15);
    d.move([near(P.field, -60, -40), P.dorm]);
  } else {
    d.move([near(P.canteen, 50, -40), P.dorm]);
  }
  d.stay(Math.max(10, 24 * 60 - 1 - Math.round((d.t - bjMidnight(date)) / 60_000)), 15);
  return d.pts.filter((p) => p.ts < bjMidnight(date) + 86_400_000);
}

/** 2026-11-19 up to 13:40: dorm → canteen → library → lake → canteen → dorm → walking to N203. */
function today(r: () => number): Pt[] {
  const date = '2026-11-19';
  const d = new Day(date, P.dorm, 0, r);
  d.stay(7 * 60 + 35, 10);
  d.move([near(P.dorm, -60, 70), P.canteen]);
  d.stay(25);
  d.move([near(P.canteen, 80, 60), near(P.library, -40, -30), P.library]);
  d.stay(11 * 60 + 40 - Math.round((d.t - bjMidnight(date)) / 60_000));
  d.move([near(P.library, 10, 140), near(P.lake, 60, -20), near(P.lake, -70, 30), near(P.lake, -90, -110), near(P.canteen, 30, 140), P.canteen]);
  d.stay(12 * 60 + 35 - Math.round((d.t - bjMidnight(date)) / 60_000));
  d.move([near(P.canteen, 50, -40), P.dorm]);
  d.stay(13 * 60 + 22 - Math.round((d.t - bjMidnight(date)) / 60_000));
  d.move([near(P.dorm, 20, 120), near(P.library, 40, -20), near(P.lake, -80, -150), near(P.zhili, 120, -20)]);
  return d.pts.filter((p) => p.ts <= bjMidnight(date) + (13 * 60 + 40) * 60_000);
}

function tripDay(date: string, r: () => number, hotel: W, stops: W[], startMinute = 9 * 60): Pt[] {
  const d = new Day(date, hotel, 0, r);
  d.stay(startMinute, 20);
  for (const s of stops) {
    const far = Math.abs(s[0] - d.pos[0]) + Math.abs(s[1] - d.pos[1]) > 0.03;
    if (far) d.move([s], 9, 60);
    else d.move([near(d.pos, (r() - 0.5) * 300, (r() - 0.5) * 300), s], 1.2);
    d.stay(50 + Math.round(r() * 70));
  }
  d.move([hotel], 9, 60);
  d.stay(Math.max(10, 24 * 60 - 1 - Math.round((d.t - bjMidnight(date)) / 60_000)), 30);
  return d.pts.filter((p) => p.ts < bjMidnight(date) + 86_400_000);
}

const BEIJING_HOTEL: W = [39.9120, 116.4110];
const TOKYO_HOTEL: W = [35.6938, 139.7034];
const CHENGDU_HOTEL: W = [30.6598, 104.0657];

export function seedFootprints(ctx: AppContext, ownerId: string): void {
  const r = rng(20261119);
  const now = Date.now();
  const at = (iso: string) => Date.parse(iso);
  ctx.db.tx(() => {
    for (const [id, name, kind, lat, lng, prefix] of POIS) {
      ctx.db.run('INSERT OR IGNORE INTO footprint_pois (id, name, kind, lat, lng, room_prefix) VALUES (?, ?, ?, ?, ?, ?)', [id, name, kind, lat, lng, prefix]);
    }
    ctx.db.run(`INSERT INTO footprint_places (id, owner_id, name, lat, lng, radius_m, kind, blur, created_at, updated_at) VALUES ('plc_dorm', ?, '宿舍', ?, ?, 80, 'dorm', 1, ?, ?)`, [
      ownerId, P.dorm[0], P.dorm[1], now, now,
    ]);

    const pts: Pt[] = [];
    // Ten earlier campus days (Mon 15:00 数据库, Tue 09:00 机器学习, Thu 14:00 计网).
    const CLASS: Record<number, [number, number]> = { 1: [15 * 60, 110], 2: [9 * 60, 110], 4: [14 * 60, 95] };
    for (let i = 9; i >= 1; i--) {
      const date = addDays('2026-11-19', -i);
      const wd = ((daysBetween('2026-11-16', date) % 7) + 7) % 7 + 1;
      pts.push(...campusDay(date, r, CLASS[wd] ?? null, date === '2026-11-18' ? 'bay' : wd === 3 || wd === 6 ? 'field' : 'dorm'));
    }
    pts.push(...today(r));
    // Beijing, National Day 2025 (more than a year ago → thinned).
    const bj = [[[39.9163, 116.3972], [39.9373, 116.4033]], [[39.9999, 116.2755]], [[39.9087, 116.3975], [39.9163, 116.3972]], [[39.8822, 116.4066], [39.9373, 116.4033]]] as W[][];
    bj.forEach((stops, i) => pts.push(...tripDay(addDays('2025-10-01', i + 1), r, BEIJING_HOTEL, stops)));
    {
      const d = new Day('2025-10-01', P.dorm, 0, r);
      d.stay(6 * 60, 30);
      d.at(15 * 60, BEIJING_HOTEL);
      d.stay(8 * 60 + 59, 30);
      pts.push(...d.pts);
      const back = new Day('2025-10-05', BEIJING_HOTEL, 0, r);
      back.stay(10 * 60, 30);
      back.at(18 * 60, P.dorm);
      back.stay(5 * 60 + 59, 30);
      pts.push(...back.pts);
    }
    // Tokyo, March 2026.
    const tk = [[[35.7148, 139.7967], [35.7101, 139.8107]], [[35.6852, 139.7100], [35.6595, 139.7005]], [[35.6586, 139.7454]], [[35.7148, 139.7967], [35.6812, 139.7671]]] as W[][];
    tk.forEach((stops, i) => pts.push(...tripDay(addDays('2026-03-12', i + 1), r, TOKYO_HOTEL, stops)));
    {
      const go = new Day('2026-03-12', P.dorm, 0, r);
      go.stay(7 * 60, 30);
      go.at(16 * 60, TOKYO_HOTEL);
      go.stay(7 * 60 + 59, 30);
      pts.push(...go.pts);
      const back = new Day('2026-03-17', TOKYO_HOTEL, 0, r);
      back.stay(9 * 60, 30);
      back.at(17 * 60, P.dorm);
      back.stay(6 * 60 + 59, 30);
      pts.push(...back.pts);
    }
    // Chengdu, July 2026 (by train).
    const cd = [[[30.7327, 104.1460]], [[30.6697, 104.0559], [30.6461, 104.0480]], [[30.6555, 104.0811]]] as W[][];
    cd.forEach((stops, i) => pts.push(...tripDay(addDays('2026-07-08', i + 1), r, CHENGDU_HOTEL, stops)));
    {
      const go = new Day('2026-07-08', P.dorm, 0, r);
      go.stay(6 * 60, 30);
      go.at(17 * 60, CHENGDU_HOTEL);
      go.stay(6 * 60 + 59, 30);
      pts.push(...go.pts);
      const back = new Day('2026-07-12', CHENGDU_HOTEL, 0, r);
      back.stay(9 * 60, 30);
      back.at(18 * 60, P.dorm);
      back.stay(5 * 60 + 59, 30);
      pts.push(...back.pts);
    }
    insertPoints(ctx, ownerId, pts);

    // Bookings from mail (fictional codes).
    const legs: [string, 'flight' | 'train' | 'hotel', string, string | null, string, string, string, string, string | null, 'booked' | 'cancelled'][] = [
      ['leg_bj_go', 'flight', 'ZH 9101', 'shenzhen', 'beijing', '深圳宝安', '北京首都', '2025-10-01T08:30:00+08:00', '2025-10-01T11:45:00+08:00', 'booked'],
      ['leg_bj_back', 'flight', 'ZH 9112', 'beijing', 'shenzhen', '北京首都', '深圳宝安', '2025-10-05T14:20:00+08:00', '2025-10-05T17:40:00+08:00', 'booked'],
      ['leg_tk_go', 'flight', 'ZH 9071', 'shenzhen', 'tokyo', '深圳宝安', '东京成田', '2026-03-12T09:05:00+08:00', '2026-03-12T14:30:00+08:00', 'booked'],
      ['leg_tk_hotel', 'hotel', '', null, 'tokyo', '', '新宿 · 某酒店', '2026-03-12T16:00:00+08:00', '2026-03-17T10:00:00+08:00', 'booked'],
      ['leg_tk_back', 'flight', 'ZH 9072', 'tokyo', 'shenzhen', '东京成田', '深圳宝安', '2026-03-17T12:10:00+08:00', '2026-03-17T16:20:00+08:00', 'booked'],
      ['leg_cd_go', 'train', 'G2963', 'shenzhen', 'chengdu', '深圳北', '成都东', '2026-07-08T08:12:00+08:00', '2026-07-08T16:05:00+08:00', 'booked'],
      ['leg_cd_back', 'train', 'G2964', 'chengdu', 'shenzhen', '成都东', '深圳北', '2026-07-12T09:30:00+08:00', '2026-07-12T17:28:00+08:00', 'booked'],
      ['leg_xa_go', 'train', 'G832', 'shenzhen', 'xian', '深圳北', '西安北', '2026-10-02T07:40:00+08:00', '2026-10-02T16:10:00+08:00', 'cancelled'],
      ['leg_sh_go', 'flight', 'ZH 9518', 'shenzhen', 'shanghai', '深圳宝安', '上海虹桥', '2026-12-20T09:20:00+08:00', '2026-12-20T11:40:00+08:00', 'booked'],
      ['leg_sh_hotel', 'hotel', '', null, 'shanghai', '', '外滩 · 某酒店', '2026-12-20T14:00:00+08:00', '2026-12-23T12:00:00+08:00', 'booked'],
      ['leg_sh_back', 'flight', 'ZH 9519', 'shanghai', 'shenzhen', '上海虹桥', '深圳宝安', '2026-12-23T15:30:00+08:00', '2026-12-23T18:05:00+08:00', 'booked'],
    ];
    for (const [id, mode, code, from, to, fromLabel, toLabel, depart, arrive, status] of legs) {
      ctx.db.run(
        `INSERT INTO footprint_trip_legs (id, owner_id, mode, code, from_city_id, to_city_id, from_label, to_label, depart_at, arrive_at, status, source_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ownerId, mode, code, from, to, fromLabel, toLabel, at(depart), arrive ? at(arrive) : null, status, `demo:${id}`, now],
      );
    }
    // Back-filled before tracking began.
    ctx.db.run(
      `INSERT INTO footprint_trips (id, owner_id, title, title_from_owner, start_date, end_date, city_id, origin, created_at, updated_at) VALUES ('trip_guilin', ?, '桂林 · 漓江', 1, '2024-08-10', '2024-08-13', 'guilin', 'manual', ?, ?)`,
      [ownerId, now, now],
    );

    // Steps: a year of history plus the Beijing trip; trip days walk more.
    const tripDays = new Set<string>();
    for (const [a, n] of [['2025-10-01', 5], ['2026-03-12', 6], ['2026-07-08', 5], ['2026-11-08', 1]] as const) for (let i = 0; i < n; i++) tripDays.add(addDays(a, i));
    const kept: Record<string, [number, number]> = { '2026-11-16': [7120, 38], '2026-11-17': [5480, 26], '2026-11-18': [8350, 45], '2026-11-19': [6240, 32] };
    const days = [...Array.from({ length: 5 }, (_, i) => addDays('2025-10-01', i)), ...Array.from({ length: 365 }, (_, i) => addDays('2025-11-20', i))];
    for (const day of days) {
      const wd = ((daysBetween('2026-11-16', day) % 7) + 7) % 7 + 1;
      const k = kept[day];
      const steps = k ? k[0] : Math.round((tripDays.has(day) ? 15_000 + r() * 8000 : (wd >= 6 ? 3500 : 5500) + r() * 7000) / 10) * 10;
      const distanceM = Math.round(steps * (0.68 + r() * 0.06));
      const floors = Math.round(3 + r() * (tripDays.has(day) ? 30 : 14));
      if (k) upsertHealthDay(ctx, ownerId, day, 'manual', null, null, { distanceM, floors });
      else upsertHealthDay(ctx, ownerId, day, 'manual', steps, Math.round(steps / 220), { distanceM, floors });
    }
    // Hour-by-hour for the tracked campus days; 11-19 sums to 6,240 by 13:40.
    upsertHealthHours(ctx, ownerId, '2026-11-19', 'manual', [[7, 900], [8, 1100], [9, 120], [10, 150], [11, 1700], [12, 1250], [13, 1020]].map(([hour, steps]) => ({ hour: hour!, steps: steps! })));
    for (let i = 9; i >= 1; i--) {
      const date = addDays('2026-11-19', -i);
      const total = ctx.db.get<{ steps: number }>("SELECT steps FROM health_daily WHERE owner_id = ? AND day = ? AND source = 'manual'", [ownerId, date])!.steps;
      const shape = [0, 0, 0, 0, 0, 0, 0, 5, 10, 4, 3, 9, 8, 4, 5, 4, 5, 6, 9, 10, 6, 3, 1, 0];
      const sum = shape.reduce((a, b) => a + b, 0);
      upsertHealthHours(ctx, ownerId, date, 'manual', shape.map((w, hour) => ({ hour, steps: Math.round((total * w) / sum) })));
    }

    downsampleOld(ctx, ownerId);
    refreshTrips(ctx, ownerId);
    syncCelebrations(ctx, ownerId); // silent baseline: everything so far is "already seen"

    // Hong Kong day out after the baseline → a pending first-visit moment.
    const hk = new Day('2026-11-08', P.dorm, 0, r);
    hk.stay(8 * 60, 20);
    hk.move([P.metro], 1.3);
    hk.at(10 * 60, [22.2870, 114.1610]);
    hk.stay(40);
    hk.move([[22.2905, 114.1680], [22.2936, 114.1720]], 1.2);
    hk.stay(90);
    hk.move([[22.2981, 114.1722], [22.3027, 114.1716]], 1.2);
    hk.stay(70);
    hk.at(19 * 60, P.dorm);
    hk.stay(4 * 60 + 59, 30);
    insertPoints(ctx, ownerId, hk.pts);
    refreshTrips(ctx, ownerId);
    syncCelebrations(ctx, ownerId);
  });
}

function insertPoints(ctx: AppContext, ownerId: string, pts: Pt[]): void {
  for (const p of pts) {
    ctx.db.run(
      `INSERT OR IGNORE INTO footprint_points (owner_id, ts, lat, lng, accuracy_m, speed_mps, source, activity) VALUES (?, ?, ?, ?, ?, ?, 'demo', ?)`,
      [ownerId, p.ts, Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6, Math.round(p.acc), p.speed, p.activity],
    );
  }
}
