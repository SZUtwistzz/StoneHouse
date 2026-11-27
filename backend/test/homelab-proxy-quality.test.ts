import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
const push = (payload: unknown) => t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/proxy', headers: auth, payload: payload as object });
const poll = () => t.app.inject({ method: 'GET', url: '/v1/ingest/homelab/proxy/pending', headers: auth });
const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const LA = 'America/Los_Angeles';

const clean = {
  ipapi: { hosting: false, proxy: false, mobile: false, timezone: LA },
  netcoffee: { trustScore: 93, vpn: false, proxy: false, tor: false, abuser: false },
  abuseipdb: { confidence: 0, reports: 0 },
  claude: { reachable: true, regionBlocked: false, countryCode: 'US', latencyMs: 213 },
  anthropicApi: { reachable: true, latencyMs: 230 },
  chatgpt: { reachable: true, countryCode: 'US', latencyMs: 188 },
};
const report = (over: Record<string, unknown> = {}) => ({
  at: '2026-11-19T15:00:00+08:00',
  env: { timezone: 'Asia/Shanghai', locale: 'zh-CN' },
  services: [{ key: 'vps', kind: 'vps', name: 'VPS · 洛杉矶', regionLabel: '洛杉矶' }, { key: 'res', kind: 'residential', name: '住宅 IP-2', regionLabel: '洛杉矶' }],
  nodes: [
    { key: 'vps-1', serviceKey: 'vps', name: 'VPS', regionCode: 'US-LAX', pinned: true, status: 'ok', latencyMs: 160 },
    { key: 'res-1', serviceKey: 'res', name: '住宅 IP-2', regionCode: 'US-LAX', pinned: true, status: 'ok' },
  ],
  routes: [
    { key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'ok', latencyMs: 168, lossPct: 0, jitterMs: 3,
      egress: { countryCode: 'US', city: '洛杉矶', org: 'Spectrum', kind: 'residential', riskScore: 5 }, checks: clean },
    { key: 'vps-direct', name: 'VPS 直出', hops: ['vps-1'], target: 'chatgpt', status: 'ok', latencyMs: 160, lossPct: 0, jitterMs: 4,
      egress: { countryCode: 'US', city: '洛杉矶', org: 'Cloud Co', kind: 'datacenter', riskScore: 60 },
      checks: { ...clean, ipapi: { hosting: true, proxy: true, mobile: false, timezone: LA }, claude: { reachable: true, regionBlocked: true, countryCode: 'US' } } },
  ],
  current: { routeKey: 'vps-direct' },
  ...over,
});

describe('路由与代理 · 质量分与当前链路', () => {
  it('scores each chain from the probe\'s checks and compares the current chain with the best one', async () => {
    expect((await push(report())).statusCode).toBe(200);
    const r = (await t.get('/v1/homelab/proxy')).body;
    const best = r.routes.find((x: any) => x.key === 'vps-res');
    const cur = r.routes.find((x: any) => x.key === 'vps-direct');
    expect(best.quality).toMatchObject({ score: 89, gradeLabel: '优秀', topIssue: '延迟 168 ms' });
    expect(cur).toMatchObject({ current: true, quality: { gradeLabel: '风险高', topIssue: 'Claude 跳转到地区不可用页面' } });
    expect(r.current).toMatchObject({ routeKey: 'vps-direct', name: 'VPS 直出', matched: true, egressLabel: '洛杉矶 · Cloud Co · 机房 · 风险中' });
    expect(r.recommendation.sentence).toBe(`当前在用 VPS 直出 · ${cur.quality.score} 分，VPS → 住宅 IP-2 更稳 · 89 分`);
    expect(best.unlock.map((u: any) => u.tag)).toEqual(['Claude 213 ms · 美国', 'ChatGPT 188 ms · 美国']);
    expect(cur.unlock[0].tag).toBe('Claude 跳转地区不可用');
    const detail = (await t.get('/v1/homelab/proxy/routes/vps-res')).body;
    expect(detail.quality.dimensions.map((d: any) => d.label)).toEqual(['IP 纯净度', 'Claude 可用', '速度与稳定', '环境一致']);
    expect(detail.quality.checkCount).toBeGreaterThan(10);
    expect(JSON.stringify(r)).not.toMatch(IP);
  });

  it('an unmatched current exit is scored on its own; env and checks survive reports without them', async () => {
    await push(report({ current: { routeKey: null, egress: { countryCode: 'JP', city: '东京', org: 'Some ISP', kind: 'residential', riskScore: 10 },
      checks: { ...clean, ipapi: { hosting: false, proxy: false, mobile: false, timezone: 'Asia/Tokyo' }, claude: { reachable: true, regionBlocked: false, countryCode: 'JP', latencyMs: 90 } } } }));
    let r = (await t.get('/v1/homelab/proxy')).body;
    expect(r.current).toMatchObject({ routeKey: null, name: '当前出口', matched: false, egressLabel: '东京 · Some ISP · 住宅 · 风险低' });
    expect(r.current.quality.dimensions.find((d: any) => d.key === 'speed').score).toBeNull();
    expect(r.routes.every((x: any) => !x.current)).toBe(true);

    // A light round (no checks, no env, no current) keeps everything measured before.
    await push({ at: '2026-11-19T15:05:00+08:00', routes: [{ key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'ok', latencyMs: 170 }] });
    r = (await t.get('/v1/homelab/proxy')).body;
    expect(r.current.name).toBe('当前出口');
    expect(r.routes.find((x: any) => x.key === 'vps-res').quality.dimensions[0].score).toBe(100);
    expect(r.routes.find((x: any) => x.key === 'vps-res').quality.dimensions.find((d: any) => d.key === 'env').score).toBe(40);
  });

  it('rejects unknown current chains, extra fields and addresses in checks', async () => {
    expect((await push(report({ current: { routeKey: 'ghost' } }))).statusCode).toBe(400);
    const extra = report();
    (extra.routes[0] as any).checks = { ...clean, ipapi: { ...clean.ipapi, query: '23.94.12.7' } };
    expect((await push(extra)).statusCode).toBe(400);
    expect((await push(report({ env: { timezone: 'Asia/Shanghai', locale: 'zh-CN', ip: 'x' } }))).statusCode).toBe(400);
  });
});

describe('路由与代理 · 立即检测', () => {
  it('request → Mac picks it up → report closes it; repeats while open return the same request', async () => {
    expect((await poll()).json()).toEqual({ request: null });
    const a = await t.send('POST', '/v1/homelab/proxy/check-requests');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ state: 'waiting', stateLabel: '已请求，等 Mac 接手' });
    expect((await t.send('POST', '/v1/homelab/proxy/check-requests')).body.id).toBe(a.body.id);

    const picked = (await poll()).json();
    expect(picked).toEqual({ request: { id: a.body.id } });
    expect((await t.get('/v1/homelab/proxy')).body.checkRequest).toMatchObject({ id: a.body.id, state: 'running', stateLabel: 'Mac 正在检测' });

    expect((await push(report({ requestId: a.body.id }))).statusCode).toBe(200);
    expect((await t.get('/v1/homelab/proxy')).body.checkRequest).toMatchObject({ state: 'done', stateLabel: '检测完成' });
    expect((await poll()).json()).toEqual({ request: null });
    const b = await t.send('POST', '/v1/homelab/proxy/check-requests');
    expect(b.body.id).not.toBe(a.body.id);
  });

  it('an unanswered request expires and tells the owner the Mac did not pick it up', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    const a = await t.send('POST', '/v1/homelab/proxy/check-requests');
    t.ctx.clock.pin(Date.parse('2026-11-19T15:11:00+08:00'));
    expect((await t.get('/v1/homelab/proxy')).body.checkRequest).toMatchObject({ id: a.body.id, state: 'expired', stateLabel: 'Mac 没有接手，可能已离线' });
    expect((await poll()).json()).toEqual({ request: null });
  });

  it('the poll needs a homelab token', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/v1/ingest/homelab/proxy/pending' })).statusCode).toBe(401);
    const health = await t.send('POST', '/v1/ingest-tokens', { name: 'health', scopes: ['health'] });
    expect((await t.app.inject({ method: 'GET', url: '/v1/ingest/homelab/proxy/pending', headers: { authorization: `Bearer ${health.body.token}` } })).statusCode).toBe(403);
  });
});
