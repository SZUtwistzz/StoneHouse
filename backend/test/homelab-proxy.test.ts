import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepProxy } from '../src/modules/homelab/proxy.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
let auth: Record<string, string>;
beforeEach(async () => {
  t = await makeApp();
  const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'proxy probe', scopes: ['homelab'] });
  auth = { authorization: `Bearer ${tok.body.token}` };
});
afterEach(async () => {
  await t.close();
});
const push = (payload: unknown, headers: Record<string, string> = auth) =>
  t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/proxy', headers, payload: payload as object });
const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const GB = 1024 ** 3;

const T0 = '2026-11-19T15:00:00+08:00';
const base = (at = T0, over: { routes?: unknown[]; services?: unknown[] } = {}) => ({
  at,
  services: over.services ?? [
    { key: 'vps', kind: 'vps', name: 'VPS · 洛杉矶', regionLabel: '洛杉矶' },
    { key: 'res', kind: 'residential', name: '住宅 IP-2', regionLabel: '洛杉矶' },
    { key: 'air', kind: 'airport', name: '机场甲', traffic: { usedBytes: 50 * GB, totalBytes: 200 * GB } },
  ],
  nodes: [
    { key: 'vps-1', serviceKey: 'vps', name: 'VPS', regionCode: 'US-LAX', pinned: true, status: 'ok', latencyMs: 160 },
    { key: 'res-1', serviceKey: 'res', name: '住宅 IP-2', regionCode: 'US-LAX', pinned: true, status: 'ok' },
    { key: 'air-hk', serviceKey: 'air', name: '香港 01', regionCode: 'HK', pinned: true, status: 'ok', latencyMs: 48 },
  ],
  routes: over.routes ?? [
    {
      key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'ok', latencyMs: 168, hopLatencyMs: [165, 3], lossPct: 0, jitterMs: 3,
      egress: { countryCode: 'US', city: '洛杉矶', org: 'Spectrum', asn: 20001, kind: 'residential', riskScore: 8 }, unlock: { claude: 'ok', chatgpt: 'ok' },
    },
    { key: 'air-direct', name: '机场甲·香港', hops: ['air-hk'], target: 'chatgpt', status: 'ok', latencyMs: 48, unlock: { claude: 'blocked' } },
  ],
});

describe('路由与代理（39）演示数据', () => {
  it('shows chains, services and an advisory recommendation with no address anywhere', async () => {
    const r = await t.get('/v1/homelab/proxy');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ demo: true, stale: false, attention: null });
    expect(r.body.recommendation).toEqual({ routeKey: 'vps-res2', sentence: '访问 Claude 此刻最稳：VPS → 住宅 IP-2 · 168 ms' });
    expect(r.body.routes.map((x: any) => `${x.name} ${x.statusLabel}`)).toEqual([
      '机场甲·东京 → 住宅 IP-1 正常', 'VPS → 住宅 IP-2 正常', 'VPS 直出 正常', '机场乙·香港 → 住宅 IP-1 变慢', '机场乙·日本 中断',
    ]);
    const down = r.body.routes.find((x: any) => x.key === 'b-jp');
    expect(down).toMatchObject({ latencyMs: null, latencyLabel: null, spark: [] }); // unknown latency is never 0
    const chain = r.body.routes.find((x: any) => x.key === 'vps-res2');
    expect(chain.hops.map((h: any) => `${h.name} ${h.regionLabel} ${h.latencyLabel}`)).toEqual(['VPS · 洛杉矶 洛杉矶 165 ms', '住宅 IP-2 洛杉矶 3 ms']);
    expect(chain.egress.label).toBe('洛杉矶 · Spectrum · 住宅 · 风险低');
    expect(chain.spark.length).toBeGreaterThan(0);
    const airB = r.body.services.find((s: any) => s.key === 'air-b');
    expect(airB.traffic).toMatchObject({ label: '184 / 200 GB', resetsLabel: '12 月 8 日重置' });
    expect(airB.counts).toEqual({ ok: 10, degraded: 1, down: 1 });
    expect(r.body.services.find((s: any) => s.key === 'res-1').egress.riskLabel).toBe('风险中');
    expect(JSON.stringify(r.body)).not.toMatch(IP);
  });

  it('route drawer returns per-range series, the services on the chain and their events', async () => {
    const d = await t.get('/v1/homelab/proxy/routes/vps-res2?range=24h');
    expect(d.status).toBe(200);
    expect(d.body.range).toBe('24h');
    expect(d.body.latencySeries.length).toBeGreaterThan(100);
    expect(d.body.latencySeries.length).toBeLessThanOrEqual(145);
    expect(d.body.services.map((s: any) => s.key)).toEqual(['vps-lax', 'res-2']);
    expect(d.body.events).toEqual([]);
    expect((await t.get('/v1/homelab/proxy/routes/nope')).status).toBe(404);
    const n = await t.get('/v1/homelab/proxy/nodes/a-jp1');
    expect(n.body).toMatchObject({ name: '东京 01', regionLabel: '东京', serviceName: '机场甲', pinned: true });
  });
});

describe('路由与代理上报', () => {
  it('refuses addresses, unknown fields, unknown hops and bad tokens', async () => {
    const withIp = base();
    (withIp.nodes[0] as any).name = 'VPS 23.94.12.7';
    expect((await push(withIp)).statusCode).toBe(400);
    const withV6 = base();
    (withV6.nodes[0] as any).name = 'VPS 2001:db8::1';
    expect((await push(withV6)).statusCode).toBe(400);
    const extra = base();
    (extra.nodes[0] as any).server = 'example.com';
    expect((await push(extra)).statusCode).toBe(400);
    const sub = { ...base(), subscriptionUrl: 'https://example.com/sub' };
    expect((await push(sub)).statusCode).toBe(400);
    expect((await push(base(T0, { routes: [{ key: 'x', name: 'x', hops: ['ghost'], status: 'ok' }] }))).statusCode).toBe(400);
    expect((await push({ ...base(), at: '2026-11-19T15:00:00' })).statusCode).toBe(400);
    expect((await push(base(), {})).statusCode).toBe(401);
    const health = await t.send('POST', '/v1/ingest-tokens', { name: 'health', scopes: ['health'] });
    const wrong = await push(base(), { authorization: `Bearer ${health.body.token}` });
    expect(wrong.statusCode).toBe(403);
    // Nothing was written by any refused report.
    expect((await t.get('/v1/homelab/proxy')).body.demo).toBe(true);
  });

  it('first real report replaces the demo; late replays never rewind state but keep their samples', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:01:00+08:00'));
    expect((await push(base())).json()).toEqual({ ok: true, accepted: 8 });
    let r = (await t.get('/v1/homelab/proxy')).body;
    expect(r).toMatchObject({ demo: false, stale: false, updatedLabel: '1 分钟前' });
    expect(r.routes.map((x: any) => x.key)).toEqual(['vps-res', 'air-direct']);
    expect(r.services.map((x: any) => x.key)).toEqual(['vps', 'res', 'air']);
    expect(r.recommendation.sentence).toBe('访问 Claude 此刻最稳：VPS → 住宅 IP-2 · 168 ms'); // the faster chain can't reach Claude

    await push(base('2026-11-19T15:05:00+08:00', { routes: [{ key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'down' }] }));
    await push(base('2026-11-19T15:03:00+08:00', { routes: [{ key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'ok', latencyMs: 175 }] }));
    r = (await t.get('/v1/homelab/proxy')).body;
    const chain = r.routes.find((x: any) => x.key === 'vps-res');
    expect(chain).toMatchObject({ status: 'down', latencyMs: null });
    // Egress and unlock survive reports that don't carry them.
    expect(chain.egress.city).toBe('洛杉矶');
    expect(chain.unlock.map((u: any) => `${u.label} ${u.statusLabel}`)).toEqual(['Claude 可用', 'ChatGPT 可用']);
    t.ctx.clock.pin(Date.parse('2026-11-19T15:06:00+08:00'));
    const d = (await t.get('/v1/homelab/proxy/routes/vps-res')).body;
    expect(d.latencySeries.map((p: any) => `${p.time} ${p.value}`)).toEqual(['15:00 168', '15:03 175']);
  });

  it('a residential exit that turns datacenter, risky or leaves its city opens one event and resolves', async () => {
    await push(base());
    const bad = base('2026-11-19T15:10:00+08:00');
    (bad.routes[0] as any).egress = { countryCode: 'US', city: '洛杉矶', org: 'Cloud Co', kind: 'datacenter', riskScore: 80 };
    await push(bad);
    let r = (await t.get('/v1/homelab/proxy')).body;
    expect(r.attention).toMatchObject({ kind: 'event', sentence: '住宅 IP-2 被识别为机房 IP' });
    expect(r.routes[0].alert).toBe(true);
    expect(r.services.find((s: any) => s.key === 'res').alert.title).toBe('住宅 IP-2 被识别为机房 IP');
    const moved = base('2026-11-19T15:20:00+08:00');
    (moved.routes[0] as any).egress = { countryCode: 'US', city: '达拉斯', org: 'Spectrum', kind: 'residential', riskScore: 5 };
    await push(moved);
    const ev = (await t.get('/v1/homelab/events')).body.items.filter((e: any) => e.source === 'proxy');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ status: 'pending', service: '住宅 IP-2', summary: '住宅 IP-2：出口在达拉斯，不在洛杉矶' });
    await push(base('2026-11-19T15:30:00+08:00'));
    r = (await t.get('/v1/homelab/proxy')).body;
    expect(r.attention).toBeNull();
    expect((await t.get(`/v1/homelab/events/${ev[0].id}`)).body.status).toBe('recovered');
    const detail = (await t.get('/v1/homelab/proxy/routes/vps-res')).body;
    expect(detail.events.map((e: any) => e.statusLabel)).toEqual(['已恢复']);
  });

  it('traffic nearly used and a renewal within 3 days raise events; the 订阅 link is personal state', async () => {
    await push(base());
    const low = base('2026-11-19T15:10:00+08:00', {
      services: [{ key: 'air', kind: 'airport', name: '机场甲', traffic: { usedBytes: 185 * GB, totalBytes: 200 * GB } }],
      routes: [],
    });
    await push(low);
    let titles = (await t.get('/v1/homelab/events?status=pending')).body.items.map((e: any) => e.title);
    expect(titles).toContain('机场甲 流量只剩 8%');

    const subs = (await t.get('/v1/subscriptions')).body.items;
    const cloud = subs.find((s: any) => s.name === '云存储'); // renews 2026-11-25
    const url = '/v1/homelab/proxy/services/vps/subscription';
    const linked = await t.send('PUT', url, { subscriptionId: cloud.id }, { 'if-match': '"0"' });
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({ link: { subscriptionId: cloud.id, version: 1 }, renewal: { nextRenewalLabel: '11 月 25 日', label: '11 月 25 日到期' } });
    expect((await t.send('PUT', url, { subscriptionId: null }, { 'if-match': '"0"' })).status).toBe(412);
    expect((await t.send('PUT', url, { subscriptionId: 'sub_missing' })).status).toBe(404);

    // Calendar moves to 3 days before renewal → the sweep opens the event.
    t.ctx.clock.pin(Date.parse('2026-11-22T09:00:00+08:00'));
    sweepProxy(t.ctx);
    titles = (await t.get('/v1/homelab/events?status=pending')).body.items.map((e: any) => e.title);
    expect(titles).toContain('VPS · 洛杉矶 3 天后到期');

    // A later probe report never touches the link.
    await push(base('2026-11-22T09:05:00+08:00'));
    const svc = (await t.get('/v1/homelab/proxy')).body.services.find((s: any) => s.key === 'vps');
    expect(svc.link).toEqual({ subscriptionId: cloud.id, version: 1 });
  });

  it('tells the owner when the Mac stopped reporting', async () => {
    t.ctx.clock.pin(Date.parse(T0));
    await push(base());
    t.ctx.clock.pin(Date.parse('2026-11-19T15:10:00+08:00'));
    expect((await t.get('/v1/homelab/proxy')).body.stale).toBe(false);
    t.ctx.clock.pin(Date.parse('2026-11-19T15:20:00+08:00'));
    expect((await t.get('/v1/homelab/proxy')).body).toMatchObject({ stale: true, attention: { kind: 'stale', sentence: 'Mac 已离线，显示的是 20 分钟前的情况' } });
    t.ctx.clock.pin(Date.parse('2026-11-19T17:00:00+08:00'));
    expect((await t.get('/v1/homelab/proxy')).body.attention.sentence).toBe('Mac 已离线，显示的是 15:00 的情况');
  });
});
