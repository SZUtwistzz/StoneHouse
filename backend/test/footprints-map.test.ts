import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { categoryOfTypeName, categoryOfTypecode, cellOf, lookupPlace, pickPlace, wgsToGcj } from '../src/modules/footprints/geocode.js';
import { haversine } from '../src/modules/footprints/geo.js';
import { fetchAmap, upstreamFor } from '../src/modules/footprints/amap.js';
import { makeApp } from './helpers.js';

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
    } finally {
      transport.mockRestore();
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
