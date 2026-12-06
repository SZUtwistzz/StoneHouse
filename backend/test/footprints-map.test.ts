import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { categoryOfTypeName, categoryOfTypecode, cellOf, lookupPlace, pickPlace, wgsToGcj } from '../src/modules/footprints/geocode.js';
import { haversine, offset } from '../src/modules/footprints/geo.js';
import { fetchAmap, upstreamFor } from '../src/modules/footprints/amap.js';
import { makeApp, type TestApp } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

describe('今天的时间线', () => {
  it('splits the day into stays and the trips between them, with travel modes and categories', async () => {
    const t = await makeApp();
    try {
      const d = (await t.get('/v1/life/footprints/day')).body;
      expect(d.stays.map((s: { name: string; category: string; categoryLabel: string }) => [s.name, s.category, s.categoryLabel])).toEqual([
        ['宿舍', 'home', '宿舍'], ['南区食堂', 'food', '餐厅'], ['图书馆', 'school', '学校'], ['南区食堂', 'food', '餐厅'], ['宿舍', 'home', '宿舍'],
      ]);
      expect(d.moves.length).toBeGreaterThanOrEqual(4);
      expect(d.moves.every((m: { mode: string; modeLabel: string }) => m.mode === 'walk' && m.modeLabel === '步行')).toBe(true);
      expect(d.moves[0]).toMatchObject({ distanceLabel: expect.stringMatching(/米|公里/), durationLabel: expect.stringMatching(/分钟/) });
      expect(d.placesCount).toBe(3);
      expect(d.movedLabel).toMatch(/公里$/);
      expect(d.track.segments.every((s: { mode: string }) => s.mode === 'walk')).toBe(true);
      // The evening run on the track field and a ride on a trip day come out as their own modes.
      const wed = (await t.get('/v1/life/footprints/day?date=2026-11-18')).body;
      expect(wed.moves.map((m: { mode: string }) => m.mode)).toContain('walk');
      const tokyo = (await t.get('/v1/life/footprints/day?date=2026-03-14')).body;
      expect(tokyo.moves.map((m: { mode: string }) => m.mode)).toContain('drive');
    } finally {
      await t.close();
    }
  });
});

describe('停留期间的短步行轨迹', () => {
  const time = Date.parse('2026-11-19T11:00:00+08:00');
  const origin = { lat: 22.54, lng: 114.06 };
  let t: TestApp;
  let owner: string;

  function seed(samples: [seconds: number, eastM: number, activity: 'walk' | 'still', accuracyM?: number, northM?: number][], base = origin) {
    for (const [seconds, eastM, activity, accuracyM = 10, northM = 0] of samples) {
      const point = offset(base.lat, base.lng, eastM, northM);
      t.ctx.db.run(
        "INSERT INTO footprint_points (owner_id, ts, lat, lng, accuracy_m, source, activity) VALUES (?, ?, ?, ?, ?, 'overland', ?)",
        [owner, time + seconds * 1000, point.lat, point.lng, accuracyM, activity],
      );
    }
  }

  beforeEach(async () => {
    t = await makeApp();
    owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
    t.ctx.db.run('DELETE FROM footprint_points WHERE owner_id = ? AND ts >= ?', [owner, Date.parse('2026-11-19T00:00:00+08:00')]);
  });
  afterEach(async () => t.close());

  it('keeps a small out-and-back walk on the map inside a single stay', async () => {
    seed([[0, 0, 'still'], [600, 0, 'still'], [605, 0, 'walk'], [612, 15, 'walk'], [618, 30, 'walk'],
      [624, 18, 'walk'], [630, 0, 'walk'], [645, 0, 'still']]);
    const { status, body: day } = await t.get('/v1/life/footprints/day');
    expect(status).toBe(200);
    expect(day.stays).toHaveLength(1);
    expect(day.moves).toEqual([]);
    expect(day.track.segments).toHaveLength(1);
    const [walk] = day.track.segments;
    expect(walk.mode).toBe('walk');
    expect(walk.points.map(([minute]: [number, number, number]) => minute)).toEqual([670.1, 670.2, 670.3, 670.4, 670.5]);
    expect(walk.points[0].slice(1)).toEqual(walk.points.at(-1).slice(1));
    expect(day.track.bbox[2]).toBeGreaterThan(day.track.bbox[0]);
  });

  it('does not draw stationary drift or a walk whose displacement is below its GPS uncertainty', async () => {
    seed([[0, 0, 'still'], [600, 22, 'still'], [605, 0, 'walk', 30], [612, 12, 'walk', 30],
      [618, 22, 'walk', 30], [645, 17, 'still']]);
    const { body: day } = await t.get('/v1/life/footprints/day');
    expect(day.stays).toHaveLength(1);
    expect(day.track.segments).toEqual([]);
  });

  it.each([21, 60])('finds a measured span between later walking fixes, with first-fix accuracy %i m', async (accuracy) => {
    seed([[0, 0, 'still'], [600, 0, 'still'], [605, 0, 'walk', accuracy], [612, -19.5, 'walk', 21],
      [618, 19.5, 'walk', 21], [630, 0, 'still']]);
    const { body: day } = await t.get('/v1/life/footprints/day');
    expect(day.track.segments).toHaveLength(1);
  });

  it('keeps the short walking lines apart at a hidden sample and a long sampling gap', async () => {
    const home = offset(origin.lat, origin.lng, -200, 0);
    expect((await t.send('POST', '/v1/life/footprints/places', { name: '测试隐私区', center: [home.lng, home.lat], kind: 'home' })).status).toBe(201);
    seed([[0, 20, 'still'], [600, 22, 'still'], [605, 22, 'walk'], [612, 33, 'walk'], [618, 49, 'walk'],
      [624, -12, 'walk'], [630, 45, 'walk'], [636, 32, 'walk'], [642, 18, 'walk'],
      [2142, 20, 'walk'], [2148, 32, 'walk'], [2154, 49, 'walk'], [2165, 50, 'still']]);
    const { body: day } = await t.get('/v1/life/footprints/day');
    expect(day.stays).toHaveLength(1);
    expect(day.track.segments.map((segment: { points: unknown[] }) => segment.points.length)).toEqual([3, 3, 3]);
    for (const segment of day.track.segments) {
      for (const [, lng, lat] of segment.points) expect(haversine(lat, lng, home.lat, home.lng)).toBeGreaterThan(200);
    }
  });

  it('cuts a walking chord that crosses a private area between two visible samples', async () => {
    expect((await t.send('POST', '/v1/life/footprints/places', { name: '测试隐私区', center: [origin.lng, origin.lat], kind: 'home' })).status).toBe(201);
    seed([[0, 0, 'still', 10, 204], [600, 0, 'still', 10, 204], [605, -62, 'walk', 10, 193],
      [612, -60, 'walk', 10, 192], [618, 62, 'walk', 10, 192], [630, 0, 'still', 10, 204]]);
    const { body: day } = await t.get('/v1/life/footprints/day');
    expect(day.stays).toHaveLength(1);
    expect(day.track.segments).toEqual([]);
  });

  it('cuts a chord near a privacy zone centered across the date line', async () => {
    expect((await t.send('POST', '/v1/life/footprints/places', { name: '测试隐私区', center: [-179.9999, 0], kind: 'home' })).status).toBe(201);
    seed([[0, 0, 'still'], [600, 0, 'still'], [605, 0, 'walk', 10, -62], [612, 0, 'walk', 10, -60],
      [618, 0, 'walk', 10, 60], [630, 0, 'still']], { lat: 0, lng: 179.9983733 });
    const { body: day } = await t.get('/v1/life/footprints/day');
    expect(day.stays).toHaveLength(1);
    expect(day.track.segments).toEqual([]);
  });

  it('keeps the bend around a private area in trip rendering', async () => {
    expect((await t.send('POST', '/v1/life/footprints/places', { name: '测试隐私区', center: [origin.lng, origin.lat], kind: 'home' })).status).toBe(201);
    seed([[0, 0, 'still', 10, 204], [600, 0, 'still', 10, 204], [605, -62, 'walk', 10, 193],
      [612, 0, 'walk', 10, 204], [618, 62, 'walk', 10, 193], [630, 0, 'still', 10, 204]]);
    const trip = await t.send('POST', '/v1/life/footprints/trips', { cityId: 'shenzhen', startDate: '2026-11-19', endDate: '2026-11-19' });
    expect(trip.status).toBe(201);
    const detail = await t.get('/v1/life/footprints/trips/' + trip.body.id);
    expect(detail.status).toBe(200);
    expect(detail.body.days[0].segments).toHaveLength(1);
    expect(detail.body.days[0].segments[0].points).toHaveLength(3);
  });
});

describe('高德地点识别', () => {
  it('reaches the IPv4 endpoint after a connect timeout and does not retry a certificate error', async () => {
    const handler = vi.fn((_req, res) => res.end('map data'));
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const options = { signal: AbortSignal.timeout(5000) };
    const transport = vi.spyOn(globalThis, 'fetch');
    try {
      const dial = Object.assign(new Error('connect'), { code: 'ETIMEDOUT' });
      transport.mockRejectedValueOnce(new TypeError('fetch failed', { cause: dial }));
      expect(await (await fetchAmap(url, options)).text()).toBe('map data');
      const cert = Object.assign(new Error('certificate'), { code: 'CERT_HAS_EXPIRED' });
      const failure = new TypeError('fetch failed', { cause: cert });
      transport.mockRejectedValueOnce(failure);
      await expect(fetchAmap(url, options)).rejects.toBe(failure);
      expect(handler).toHaveBeenCalledTimes(1);

      // A stalled dual-stack attempt hitting the short first-attempt timeout falls back to IPv4 while outer signal is live.
      transport.mockImplementationOnce((_u, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      }));
      expect(await (await fetchAmap(url, { signal: AbortSignal.timeout(5000) }, 30)).text()).toBe('map data');
      expect(handler).toHaveBeenCalledTimes(2);
    } finally {
      transport.mockRestore();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('reads the AMap response body after the initial header deadline', async () => {
    const headerDeadlineMs = 250;
    let requests = 0;
    const server = createServer((_req, res) => {
      requests += 1;
      res.writeHead(200);
      res.flushHeaders();
      setTimeout(() => res.end('map data'), headerDeadlineMs + 150).unref();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a loopback address');
      const url = new URL(`http://127.0.0.1:${address.port}/`);
      const response = await fetchAmap(url, { signal: AbortSignal.timeout(5000) }, headerDeadlineMs);
      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toBe('map data');
      expect(requests).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('converts WGS-84 to GCJ-02 inside China only', () => {
    const [lat, lng] = wgsToGcj(22.5338, 113.9372);
    const shift = haversine(22.5338, 113.9372, lat, lng);
    expect(shift).toBeGreaterThan(200);
    expect(shift).toBeLessThan(800);
    expect(wgsToGcj(35.6586, 139.7454)).toEqual([35.6586, 139.7454]);
  });

  it('picks the nearest point of interest, then the area, and maps categories', () => {
    expect(pickPlace({ regeocode: { pois: [{ name: '远处商场', typecode: '060100', distance: '300' }, { name: 'Manner Coffee', typecode: '050500', distance: '18' }] } })).toEqual({ name: 'Manner Coffee', category: 'cafe' });
    expect(pickPlace({ regeocode: { pois: [{ name: '远', distance: '400' }], aois: [{ name: '深圳大学粤海校区', type: '141201' }] } })).toEqual({ name: '深圳大学粤海校区', category: 'school' });
    expect(pickPlace({ regeocode: {} })).toBeNull();
    // Reverse geocoding gives nearby places a type name, not a code.
    expect(pickPlace({ regeocode: { pois: [{ name: '学生的自习室', type: '科教文化服务;图书馆;图书馆', distance: '12' }] } })).toEqual({ name: '学生的自习室', category: 'school' });
    expect(categoryOfTypeName('餐饮服务;咖啡厅;星巴克咖啡')).toBe('cafe');
    expect(categoryOfTypeName('餐饮服务;中餐厅;中餐厅')).toBe('food');
    expect(categoryOfTypeName('风景名胜;公园广场;公园')).toBe('park');
    expect(categoryOfTypeName('风景名胜;风景名胜;国家级景点')).toBe('sight');
    expect(categoryOfTypeName('交通设施服务;地铁站;地铁站')).toBe('transit');
    expect(categoryOfTypeName('商务住宅;楼宇;商务写字楼')).toBe('work');
    expect(categoryOfTypeName('通行设施;临街院门;临街院正门')).toBe('place');
    expect(categoryOfTypecode('110101')).toBe('park');
    expect(categoryOfTypecode('150500')).toBe('transit');
    expect(categoryOfTypecode('999999')).toBe('place');
    expect(cellOf(22.53301, 113.93701)).toBe(cellOf(22.53309, 113.93709));
    expect(cellOf(22.533, 113.937)).not.toBe(cellOf(22.534, 113.937));
  });

  it('asks 高德 once per place from the background, never for the dorm, and names the stay', async () => {
    vi.stubEnv('AMAP_REST_KEY', 'test-rest-key');
    const t = await makeApp();
    try {
      const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
      // Remove the local name so the library stay is unnamed.
      t.ctx.db.run("DELETE FROM footprint_pois WHERE id = 'poi_library'");
      await t.get('/v1/life/footprints/day');
      const jobs = t.ctx.db.all<{ payload: string }>("SELECT payload FROM jobs WHERE kind = 'footprints.geocode'");
      const asked = jobs.map((j) => JSON.parse(j.payload) as { lat: number; lng: number });
      // Every stay that isn't one of my places is asked about once; the dorm never is.
      const library = asked.find((p) => haversine(p.lat, p.lng, 22.5338, 113.9372) < 60)!;
      expect(library).toBeTruthy();
      expect(asked.some((p) => haversine(p.lat, p.lng, 22.5296, 113.9375) <= 200)).toBe(false); // the dorm blur zone
      await t.get('/v1/life/footprints/day');
      expect(t.ctx.db.all("SELECT 1 FROM jobs WHERE kind = 'footprints.geocode'")).toHaveLength(asked.length);

      const calls: string[] = [];
      const fake = (async (url: URL) => {
        calls.push(url.toString());
        return new Response(JSON.stringify({ status: '1', regeocode: { pois: [{ name: '深圳大学图书馆南馆', typecode: '141206', distance: '25' }] } }), { status: 200 });
      }) as unknown as typeof fetch;
      await lookupPlace(t.ctx, owner, library.lat, library.lng, fake);
      await lookupPlace(t.ctx, owner, library.lat, library.lng, fake);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('extensions=all');
      const d = (await t.get('/v1/life/footprints/day')).body;
      expect(d.stays[2]).toMatchObject({ name: '深圳大学图书馆南馆', placeKind: 'geo', category: 'school' });
    } finally {
      await t.close();
    }
  });

  it('does nothing without a 高德 key', async () => {
    const t = await makeApp();
    try {
      t.ctx.db.run("DELETE FROM footprint_pois WHERE id = 'poi_library'");
      await t.get('/v1/life/footprints/day');
      expect(t.ctx.db.all("SELECT 1 FROM jobs WHERE kind = 'footprints.geocode'")).toEqual([]);
    } finally {
      await t.close();
    }
  });
});

describe('高德底图配置与代理', () => {
  it('hands the page only the public JS key, and only when the security code is set too', async () => {
    const off = await makeApp();
    try {
      expect((await off.get('/v1/life/map')).body).toMatchObject({ provider: 'none', key: null });
    } finally {
      await off.close();
    }
    vi.stubEnv('AMAP_JS_KEY', 'public-js-key');
    vi.stubEnv('AMAP_JS_SECURITY_CODE', 'secret-security-code');
    const on = await makeApp();
    try {
      const r = await on.get('/v1/life/map');
      expect(r.body).toEqual({ provider: 'amap', key: 'public-js-key', serviceHost: '/v1/life/amap-service', style: 'amap://styles/normal' });
      expect(JSON.stringify(r.body)).not.toContain('secret-security-code');
    } finally {
      await on.close();
    }
  });

  it('routes proxied paths to 高德 hosts only', () => {
    expect(upstreamFor('v4/map/styles')).toBe('https://webapi.amap.com/v4/map/styles');
    expect(upstreamFor('v3/vectormap')).toBe('https://fmap01.amap.com/v3/vectormap');
    expect(upstreamFor('v3/place/text')).toBe('https://restapi.amap.com/v3/place/text');
    expect(upstreamFor('../etc/passwd')).toBeNull();
    expect(upstreamFor('v3/a?b')).toBeNull();
    expect(upstreamFor('//evil.example.com/x')).toBe('https://restapi.amap.com///evil.example.com/x');
    expect(new URL(upstreamFor('//evil.example.com/x')!).host).toBe('restapi.amap.com');
  });

  it('requires the owner session for the map routes', async () => {
    const anon = await makeApp({ devAutoLogin: false });
    try {
      expect((await anon.get('/v1/life/map')).status).toBe(401);
      expect((await anon.get('/v1/life/amap-service/v3/place/text?x=1')).status).toBe(401);
      expect((await anon.get('/v1/life/amap-service/v3/log/init')).status).toBe(401);
      const init = await anon.app.inject('/_AMapService/v3/log/init?callback=uncheckedInput');
      expect(init.headers['content-type']).toContain('javascript');
      expect(init.body).toContain('stonehouse-map-init');
      expect(init.body).not.toContain('uncheckedInput');
    } finally {
      await anon.close();
    }
  });
});
