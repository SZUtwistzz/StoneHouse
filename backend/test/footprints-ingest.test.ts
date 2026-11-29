import { randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cityOf, isBookingSender, parseBooking, processBookingMail, queueBookingMail } from '../src/modules/footprints/bookings.js';
import { parseStamp } from '../src/modules/footprints/locations.js';
import { makeApp, type TestApp } from './helpers.js';

const feature = (iso: string, lng: number, lat: number, extra: Record<string, unknown> = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties: { timestamp: iso, horizontal_accuracy: 12, speed: 1.2, battery_level: 0.8, wifi: 'HomeNet', device_id: 'iphone', ...extra },
});

describe('iPhone 后台定位上报', () => {
  let t: TestApp;
  let auth: Record<string, string>;
  beforeEach(async () => {
    t = await makeApp();
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: '后台定位', scopes: ['locations'] });
    expect(tok.status).toBe(201);
    auth = { authorization: `Bearer ${tok.body.token}` };
  });
  afterEach(async () => t.close());

  it('stores an Overland batch, keeps only position fields, and absorbs a re-send', async () => {
    const batch = { locations: [feature('2026-11-19T13:30:07+0800', 113.9361, 22.5378), feature('2026-11-19T13:31:07+08:00', 113.9358, 22.5372)], current: { battery: 0.5 } };
    const first = await t.send('POST', '/v1/ingest/locations', batch, auth);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ result: 'ok', accepted: 2 });
    expect((await t.send('POST', '/v1/ingest/locations', batch, auth)).body).toEqual({ result: 'ok', accepted: 0 });
    const cols = t.ctx.db.all<{ name: string }>('PRAGMA table_info(footprint_points)').map((c) => c.name);
    expect(cols).toEqual(['owner_id', 'ts', 'lat', 'lng', 'accuracy_m', 'speed_mps', 'source', 'downsampled', 'activity']);
    const row = t.ctx.db.get<{ source: string; accuracy_m: number; activity: string | null }>('SELECT source, accuracy_m, activity FROM footprint_points WHERE ts = ?', [Date.parse('2026-11-19T13:30:07+08:00')]);
    expect(row).toEqual({ source: 'overland', accuracy_m: 12, activity: null });
  });

  it('keeps the phone activity type as the travel mode', async () => {
    const batch = { locations: [
      feature('2026-11-19T12:00:07+08:00', 113.93, 22.53, { motion: ['driving', 'stationary'] }),
      feature('2026-11-19T12:01:07+08:00', 113.931, 22.531, { motion: ['cycling'] }),
      feature('2026-11-19T12:02:07+08:00', 113.932, 22.532, { motion: [] }),
    ] };
    expect((await t.send('POST', '/v1/ingest/locations', batch, auth)).body.accepted).toBe(3);
    const rows = t.ctx.db.all<{ activity: string | null }>("SELECT activity FROM footprint_points WHERE source = 'overland' ORDER BY ts");
    expect(rows.map((r) => r.activity)).toEqual(['drive', 'cycle', null]);
  });

  it('accepts an OwnTracks location and ignores its other messages', async () => {
    const tst = Math.floor(Date.parse('2026-11-19T13:20:07+08:00') / 1000);
    const loc = await t.send('POST', '/v1/ingest/locations', { _type: 'location', lat: 22.534, lon: 113.937, tst, acc: 20, vel: 5, batt: 80 }, auth);
    expect(loc.status).toBe(200);
    expect(loc.body).toEqual([]);
    expect((await t.send('POST', '/v1/ingest/locations', { _type: 'transition', event: 'enter' }, auth)).body).toEqual([]);
    const row = t.ctx.db.get<{ speed_mps: number; source: string }>('SELECT speed_mps, source FROM footprint_points WHERE ts = ?', [tst * 1000]);
    expect(row?.source).toBe('owntracks');
    expect(row?.speed_mps).toBeCloseTo(5 / 3.6);
  });

  it('rejects bad coordinates, far-future points and the wrong token scope', async () => {
    expect((await t.send('POST', '/v1/ingest/locations', { locations: [feature('2026-11-19T13:30:00+08:00', 200, 22)] }, auth)).status).toBe(400);
    const future = await t.send('POST', '/v1/ingest/locations', { locations: [feature('2026-11-25T13:30:00+08:00', 113.9, 22.5)] }, auth);
    expect(future.body).toEqual({ result: 'ok', accepted: 0 });
    expect((await t.send('POST', '/v1/ingest/locations', { locations: [] })).status).toBe(401);
    const health = await t.send('POST', '/v1/ingest-tokens', { name: '健康', scopes: ['health'] });
    const wrong = await t.send('POST', '/v1/ingest/locations', { locations: [] }, { authorization: `Bearer ${health.body.token}` });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe('TOKEN_SCOPE');
  });

  it('turns two nights in a new city into a trip and a first-visit moment', async () => {
    const pts = [];
    for (let h = 0; h < 48; h += 0.5) {
      const at = new Date(Date.parse('2026-10-31T16:00:00Z') + h * 3_600_000).toISOString();
      pts.push(feature(at, 108.94 + (h % 3) * 0.001, 34.34));
    }
    expect((await t.send('POST', '/v1/ingest/locations', { locations: pts }, auth)).body.accepted).toBe(96);
    const atlas = (await t.get('/v1/life/footprints/atlas')).body;
    expect(atlas.trips.find((x: { cityId: string }) => x.cityId === 'xian')).toMatchObject({ origin: 'auto', startDate: '2026-11-01', endDate: '2026-11-02' });
    expect(atlas.celebrations.map((c: { key: string }) => c.key)).toContain('city:xian');
  });

  it('parses Overland timestamps with or without a colon in the offset', () => {
    expect(parseStamp('2026-11-19T13:30:00-0700')).toBe(Date.parse('2026-11-19T13:30:00-07:00'));
    expect(parseStamp('2026-11-19T05:30:00Z')).toBe(Date.parse('2026-11-19T05:30:00Z'));
  });
});

describe('订票邮件识别', () => {
  it('reads a 12306 ticket, a flight, a hotel and a refund with local rules', () => {
    const train = parseBooking('网上购票系统-用户支付通知', '尊敬的用户：您好！您于2026年11月20日在中国铁路客户服务中心网站成功购买了2026年12月05日G832次列车，深圳北站-西安北站，07:40开，6车12F号。');
    expect(train).toEqual([expect.objectContaining({ mode: 'train', code: 'G832', fromCity: 'shenzhen', toCity: 'xian', status: 'booked', departAt: Date.parse('2026-12-05T07:40:00+08:00') })]);
    const flight = parseBooking('机票出票成功通知', '<p>航班 CZ3101 深圳宝安-北京首都 2026年12月20日 09:20 起飞</p>');
    expect(flight).toEqual([expect.objectContaining({ mode: 'flight', code: 'CZ 3101', fromCity: 'shenzhen', toCity: 'beijing', departAt: Date.parse('2026-12-20T09:20:00+08:00') })]);
    const hotel = parseBooking('酒店预订确认', '酒店名称：外滩某酒店\n地址：上海市黄浦区中山东一路\n入住日期：2026年12月20日\n离店日期：2026年12月23日');
    expect(hotel).toEqual([expect.objectContaining({ mode: 'hotel', toCity: 'shanghai', toLabel: '外滩某酒店', departAt: Date.parse('2026-12-20T14:00:00+08:00'), arriveAt: Date.parse('2026-12-23T12:00:00+08:00') })]);
    const refund = parseBooking('网上购票系统-用户退票通知', '您于2026年11月21日办理了2026年12月05日G832次列车，深圳北站-西安北站，07:40开的退票。');
    expect(refund[0]?.status).toBe('cancelled');
    expect(parseBooking('周报', '本周进展顺利')).toEqual([]);
  });

  it('knows booking senders and station / airport names', () => {
    expect(isBookingSender('12306@rails.com.cn')).toBe(false);
    expect(isBookingSender('service@12306.cn')).toBe(true);
    expect(isBookingSender('noreply@trip.com')).toBe(true);
    expect(isBookingSender('a@mail.ctrip.com')).toBe(true);
    expect(cityOf('深圳北')?.id).toBe('shenzhen');
    expect(cityOf('东京成田')?.id).toBe('tokyo');
    expect(cityOf('Shanghai Hongqiao (SHA)')?.id).toBe('shanghai');
    expect(cityOf('不存在的地方')).toBeNull();
  });

  it('adds an upcoming trip from a ticket mail, then drops it after the refund mail', async () => {
    const t = await makeApp();
    try {
      const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
      const conn = t.ctx.db.get<{ id: string }>("SELECT id FROM connections WHERE owner_id = ? AND category = 'email' LIMIT 1", [owner])!.id;
      const mail = (id: string, subject: string, body: string, from = 'service@12306.cn') => t.ctx.db.run(
        `INSERT INTO mail_messages (id, owner_id, connection_id, external_id, thread_external_id, source_key, from_name, from_email, subject, preview, body, received_at, body_state)
         VALUES (?, ?, ?, ?, ?, ?, '铁路客服', ?, ?, '', ?, ?, 'cached')`,
        [id, owner, conn, id, id, `test:${id}`, from, subject, body, t.ctx.clock.now() - 3_600_000],
      );
      mail('mail_ticket', '网上购票系统-用户支付通知', '您于2026年11月19日成功购买了2026年12月05日G832次列车，深圳北站-西安北站，07:40开。');
      mail('mail_news', '本周推荐', '深圳北站-西安北站 G832次 2026年12月05日', 'news@example.com');
      expect(queueBookingMail(t.ctx)).toBe(1);
      expect(await processBookingMail(t.ctx, owner, 'mail_ticket')).toBe(1);
      let atlas = (await t.get('/v1/life/footprints/atlas')).body;
      expect(atlas.trips.find((x: { cityId: string }) => x.cityId === 'xian')).toMatchObject({ origin: 'mail', upcoming: true, startDate: '2026-12-05' });
      // The same mail again changes nothing.
      expect(await processBookingMail(t.ctx, owner, 'mail_ticket')).toBe(0);

      mail('mail_refund', '网上购票系统-用户退票通知', '您办理了2026年12月05日G832次列车，深圳北站-西安北站，07:40开的退票。');
      expect(queueBookingMail(t.ctx)).toBe(1);
      expect(await processBookingMail(t.ctx, owner, 'mail_refund')).toBe(1);
      atlas = (await t.get('/v1/life/footprints/atlas')).body;
      expect(atlas.trips.map((x: { cityId: string }) => x.cityId)).not.toContain('xian');
      const unread = t.ctx.db.get<{ unread: number }>("SELECT unread FROM mail_messages WHERE id = 'mail_ticket'")!;
      expect(unread.unread).toBe(1);
    } finally {
      await t.close();
    }
  });
});

describe('公网域名屏蔽定位上报', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns 404 for /v1/ingest/locations on the public domain, with or without a token', async () => {
    vi.stubEnv('STONE_HOUSE_CLOUD', '1');
    vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
    vi.resetModules();
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
    const { hashPassword } = await import('../src/platform/crypto.js');
    const totp = new TOTP({ secret: new Secret({ size: 20 }) });
    const config = loadConfig({ NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent', CREDENTIALS_KEY: randomBytes(32).toString('base64') }, { cookieSecure: false });
    const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
    const privateHost = 'localhost:5175';
    const password = randomBytes(24).toString('hex');
    try {
      service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)', ['owner', 'Test', await hashPassword(password), Date.now()]);
      const login = await service.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { host: privateHost }, payload: { password, deviceName: 'CLI', mode: 'cookie' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0]!;
      const minted = await service.app.inject({ method: 'POST', url: '/v1/ingest-tokens', headers: { host: privateHost, cookie, 'idempotency-key': 'itk-locations-only' }, payload: { name: 'loc', scopes: ['locations'] } });
      expect(login.statusCode, login.payload).toBe(200);
      expect(minted.statusCode, minted.payload).toBe(201);
      const tok = minted.json() as { token: string };
      const payload = { locations: [feature(new Date().toISOString(), 113.93, 22.53)] };
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/locations', headers: { host: 'stonehousedesk.cn' }, payload })).statusCode).toBe(404);
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/locations', headers: { host: 'stonehousedesk.cn', authorization: `Bearer ${tok.token}` }, payload })).statusCode).toBe(404);
      const ok = await service.app.inject({ method: 'POST', url: '/v1/ingest/locations', headers: { host: privateHost, authorization: `Bearer ${tok.token}` }, payload });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ result: 'ok', accepted: 1 });
    } finally {
      await service.app.close();
    }
  });
});
