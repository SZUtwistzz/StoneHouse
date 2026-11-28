import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runReadTool } from '../src/modules/ai/tools.js';
import { haversine } from '../src/modules/footprints/geo.js';
import { downsampleOld } from '../src/modules/footprints/retention.js';
import { makeApp, type TestApp } from './helpers.js';

const DORM = { lat: 22.5296, lng: 113.9375 };

describe('足迹 v2', () => {
  let t: TestApp;
  let owner: string;
  beforeEach(async () => {
    t = await makeApp();
    owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
  });
  afterEach(async () => t.close());

  it('shows today up to 13:40 with steps, hourly bars, named stays and a blurred dorm', async () => {
    const r = await t.get('/v1/life/footprints/day');
    expect(r.status).toBe(200);
    const d = r.body;
    expect(d).toMatchObject({ date: '2026-11-19', isToday: true, nowMinute: 820, steps: 6240, stepsLabel: '6,240 步', goalSteps: 8000, nextDate: null, prevDate: '2026-11-18' });
    expect(d.hours.slice(7, 14).map((h: { steps: number }) => h.steps)).toEqual([900, 1100, 120, 150, 1700, 1250, 1020]);
    expect(d.hours[14]).toEqual({ hour: 14, steps: null, future: true });
    expect(d.stays.map((s: { name: string }) => s.name)).toEqual(['宿舍', '南区食堂', '图书馆', '南区食堂', '宿舍']);
    const dorm = d.stays.filter((s: { blurred: boolean }) => s.blurred);
    expect(dorm).toHaveLength(2);
    // No drawn point falls inside the dorm's blur zone, and the halo doesn't sit on it.
    for (const seg of d.track.segments) for (const [, lng, lat] of seg.points) expect(haversine(lat, lng, DORM.lat, DORM.lng)).toBeGreaterThan(200);
    expect(d.halos).toHaveLength(1);
    const [hlng, hlat] = d.halos[0].center;
    expect(haversine(hlat, hlng, DORM.lat, DORM.lng)).toBeGreaterThan(20);
    expect(d.halos[0].radiusM).toBeGreaterThan(haversine(hlat, hlng, DORM.lat, DORM.lng) + 200 - 1);
    expect(d.track.segments.at(-1).points.at(-1)[0]).toBeLessThanOrEqual(820);
    expect(d.visits.map((v: { place: string }) => v.place)).toEqual(['深圳大学粤海校区']);
  });

  it('matches a stay in 致理楼 with the class held there', async () => {
    const d = (await t.get('/v1/life/footprints/day?date=2026-11-17')).body;
    expect(d.stays.find((s: { name: string }) => s.name === '致理楼').course).toEqual({ title: '机器学习', room: 'N203' });
  });

  it('refuses a future day', async () => {
    expect((await t.get('/v1/life/footprints/day?date=2026-11-20')).status).toBe(400);
  });

  it('cuts trips from location, merges bookings, skips the cancelled ticket and keeps the back-fill', async () => {
    const a = (await t.get('/v1/life/footprints/atlas')).body;
    const trips = a.trips.map((x: { title: string; startDate: string; endDate: string; origin: string; upcoming: boolean }) => [x.title, x.startDate, x.endDate, x.origin, x.upcoming]);
    expect(trips).toEqual([
      ['上海', '2026-12-20', '2026-12-23', 'mail', true],
      ['成都', '2026-07-08', '2026-07-12', 'auto', false],
      ['东京', '2026-03-12', '2026-03-17', 'auto', false],
      ['北京', '2025-10-01', '2025-10-05', 'auto', false],
      ['桂林 · 漓江', '2024-08-10', '2024-08-13', 'manual', false],
    ]);
    expect(a.trips[2].legs.map((l: { modeLabel: string }) => l.modeLabel)).toEqual(['航班', '酒店', '航班']);
    expect(a.totals).toMatchObject({ cities: 6, provinces: 5, provincesTotal: 34, countries: 2, trips: 4 });
    expect(a.provinces.filter((p: { lit: boolean }) => p.lit).map((p: { name: string }) => p.name)).toEqual(['北京', '广东', '广西', '四川', '香港']);
    expect(a.cities.map((c: { name: string }) => c.name)).not.toContain('西安');
    // Outbound + return fold into one arc per trip; the upcoming one is flagged.
    expect(a.arcs.map((x: { mode: string; upcoming: boolean; roundTrip: boolean }) => [x.mode, x.upcoming, x.roundTrip])).toEqual([
      ['flight', true, true], ['train', false, true], ['flight', false, true], ['flight', false, true], ['unknown', false, false],
    ]);
    expect(a.heatmap.days).toHaveLength(365);
    expect(a.heatmap.days.at(-1)).toEqual({ date: '2026-11-19', steps: 6240, level: 2 });
    expect(a.conversions[0].label).toBe('≈ 深圳走到上海');
    expect(a.topPlaces[0]).toMatchObject({ name: '宿舍', kind: 'mine' });
  });

  it('plays a first visit once: Hong Kong is pending until acknowledged', async () => {
    const a = (await t.get('/v1/life/footprints/atlas')).body;
    expect(a.celebrations.map((c: { key: string; label: string }) => [c.key, c.label])).toEqual([
      ['city:hongkong', '第 6 座城市 · 香港'],
      ['province:HK', '点亮香港'],
    ]);
    const ack = await t.send('POST', '/v1/life/footprints/celebrations/ack', { keys: ['city:hongkong', 'province:HK'] });
    expect(ack.body).toEqual({ ok: true, acked: 2 });
    const again = await t.send('POST', '/v1/life/footprints/places', { name: '家', center: [114.06, 22.54], kind: 'home' });
    expect(again.status).toBe(201);
    expect((await t.get('/v1/life/footprints/atlas')).body.celebrations).toEqual([]);
  });

  it('shows a trip day by day with routes and booking details', async () => {
    const a = (await t.get('/v1/life/footprints/atlas')).body;
    const tokyo = a.trips.find((x: { cityId: string }) => x.cityId === 'tokyo');
    const r = await t.get(`/v1/life/footprints/trips/${tokyo.id}`);
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe(`"${tokyo.version}"`);
    expect(r.body.days.map((d: { date: string }) => d.date)).toEqual(['2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15', '2026-03-16', '2026-03-17']);
    expect(r.body.days[2].highlights).toEqual(['新宿御苑', '涩谷十字路口']);
    expect(r.body.days[1].segments.length).toBeGreaterThan(0);
    expect(r.body.totalStepsLabel).toMatch(/步$/);
  });

  it('renames with If-Match, refuses a stale version, hides and merges', async () => {
    const a = (await t.get('/v1/life/footprints/atlas')).body;
    const cd = a.trips.find((x: { cityId: string }) => x.cityId === 'chengdu');
    const renamed = await t.send('PATCH', `/v1/life/footprints/trips/${cd.id}`, { title: '成都 · 吃火锅' }, { 'if-match': `"${cd.version}"` });
    expect(renamed.status).toBe(200);
    expect(renamed.body.title).toBe('成都 · 吃火锅');
    const stale = await t.send('PATCH', `/v1/life/footprints/trips/${cd.id}`, { title: '别的' }, { 'if-match': `"${cd.version}"` });
    expect(stale.status).toBe(412);
    const hidden = await t.send('PATCH', `/v1/life/footprints/trips/${cd.id}`, { hidden: true });
    expect(hidden.body.hidden).toBe(true);
    const after = (await t.get('/v1/life/footprints/atlas')).body;
    expect(after.trips.map((x: { cityId: string }) => x.cityId)).not.toContain('chengdu');
    // An auto trip the owner hid isn't re-created by a later refresh.
    await t.send('POST', '/v1/life/footprints/places', { name: '家', center: [114.06, 22.54], kind: 'home' });
    expect((await t.get('/v1/life/footprints/atlas')).body.trips.map((x: { cityId: string }) => x.cityId)).not.toContain('chengdu');

    const bj = after.trips.find((x: { cityId: string }) => x.cityId === 'beijing');
    const extra = await t.send('POST', '/v1/life/footprints/trips', { cityId: 'beijing', startDate: '2025-10-06', endDate: '2025-10-07' });
    expect(extra.status).toBe(201);
    const merged = await t.send('PATCH', `/v1/life/footprints/trips/${bj.id}`, { mergeWith: extra.body.id });
    expect(merged.body).toMatchObject({ startDate: '2025-10-01', endDate: '2025-10-07' });
  });

  it('validates a back-filled trip', async () => {
    expect((await t.send('POST', '/v1/life/footprints/trips', { cityId: 'nowhere', startDate: '2024-01-01', endDate: '2024-01-02' })).body.error.message).toBe('找不到这座城市');
    expect((await t.send('POST', '/v1/life/footprints/trips', { cityId: 'xian', startDate: '2026-12-01', endDate: '2026-12-02' })).status).toBe(400);
    expect((await t.send('POST', '/v1/life/footprints/trips', { cityId: 'xian', startDate: '2024-01-03', endDate: '2024-01-02' })).status).toBe(400);
    const ok = await t.send('POST', '/v1/life/footprints/trips', { cityId: 'xian', startDate: '2024-05-01', endDate: '2024-05-03' });
    expect(ok.body).toMatchObject({ title: '西安', origin: 'manual', regionLabel: '陕西' });
    expect((await t.get('/v1/life/footprints/atlas')).body.provinces.find((p: { code: string }) => p.code === 'SN').lit).toBe(true);
    expect((await t.get('/v1/life/places/search?q=西')).body.items.map((c: { name: string }) => c.name)).toContain('西安');
  });

  it('names a stay as one of my places and lets the owner turn the blur off', async () => {
    const d = (await t.get('/v1/life/footprints/day')).body;
    const lib = d.stays.find((s: { name: string }) => s.name === '图书馆');
    const made = await t.send('POST', '/v1/life/footprints/places', { name: '老位置', center: lib.center });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ kind: 'custom', blur: false });
    expect((await t.get('/v1/life/footprints/day')).body.stays[2]).toMatchObject({ name: '老位置', placeKind: 'mine' });

    const places = (await t.get('/v1/life/footprints/places')).body.items;
    const dorm = places.find((p: { kind: string }) => p.kind === 'dorm');
    const off = await t.send('PATCH', `/v1/life/footprints/places/${dorm.id}`, { blur: false }, { 'if-match': `"${dorm.version}"` });
    expect(off.body.blur).toBe(false);
    const open = (await t.get('/v1/life/footprints/day')).body;
    expect(open.halos).toEqual([]);
    expect(open.stays[0].blurred).toBe(false);
  });

  it('takes hourly steps, distance and floors from the health upload', async () => {
    const token = await t.send('POST', '/v1/ingest-tokens', { name: '健康', scopes: ['health'] });
    const auth = { authorization: `Bearer ${token.body.token}` };
    const up = await t.send('POST', '/v1/ingest/health', { days: [{ date: '2026-11-19', steps: 6500, distanceM: 4800, floors: 9, hours: [{ hour: 13, steps: 1280 }] }] }, auth);
    expect(up.body).toEqual({ ok: true, accepted: 1 });
    const d = (await t.get('/v1/life/footprints/day')).body;
    expect(d).toMatchObject({ steps: 6500, distanceM: 4800, distanceLabel: '4.8 公里', distanceEstimated: false, floors: 9 });
    expect(d.hours[13].steps).toBe(1280);
    expect(d.hours[12].steps).toBe(1250); // no device value that hour → manual stays
  });

  it('thins precise tracks after a year', async () => {
    const old = t.ctx.db.get<{ keep: number; raw: number }>(
      "SELECT SUM(downsampled = 1) AS keep, SUM(downsampled = 0) AS raw FROM footprint_points WHERE ts < ?",
      [Date.parse('2025-11-01T00:00:00+08:00')],
    )!;
    expect(old.raw).toBe(0);
    expect(old.keep).toBeGreaterThan(0);
    const recent = t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM footprint_points WHERE downsampled = 1 AND ts > ?', [Date.parse('2026-01-01T00:00:00+08:00')])!;
    expect(recent.n).toBe(0);
    expect(downsampleOld(t.ctx, owner)).toBe(0); // already done
  });

  it('builds a year recap with city-level places only', async () => {
    const r = (await t.get('/v1/life/footprints/recap?year=2026')).body;
    expect(r).toMatchObject({ year: 2026, newCities: 3, provinces: 3, countries: 2 });
    expect(r.trips.map((x: { title: string }) => x.title)).toEqual(['成都', '东京']);
    expect(JSON.stringify(r)).not.toMatch(/22\.529|113\.937/);
  });

  it('keeps coordinates, tracks and home places away from the assistant', () => {
    const out = runReadTool(t.ctx, owner, 'get_life_recent', {});
    const json = JSON.stringify(out.data);
    expect(json).not.toMatch(/"(lat|lng|center|points|segments|halos)"/);
    expect(json).not.toMatch(/22\.5\d{2}|113\.9\d{2}/);
    expect(json).not.toContain('宿舍');
    expect((out.data as { trips: { city: string }[] }).trips.map((x) => x.city)).toEqual(['上海', '成都', '东京', '北京', '桂林']);
    // The AI tool layer never reads the coordinate tables.
    const tools = readFileSync(new URL('../src/modules/ai/tools.ts', import.meta.url), 'utf8');
    expect(tools).not.toMatch(/footprint_(points|places|pois)/);
  });

  it('requires the owner session for every footprint read', async () => {
    const anon = await makeApp({ devAutoLogin: false });
    try {
      for (const url of ['/v1/life/footprints/day', '/v1/life/footprints/atlas', '/v1/life/footprints/recap', '/v1/life/footprints/places']) {
        expect((await anon.get(url)).status).toBe(401);
      }
    } finally {
      await anon.close();
    }
  });
});
