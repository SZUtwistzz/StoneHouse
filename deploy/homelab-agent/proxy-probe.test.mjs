import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fetchPendingProxyCheck } from './collector.mjs';
import {
  assertNoAddresses,
  deepCheck,
  buildProxyReport,
  egressFromLookup,
  guessRegion,
  lookupViaLocalProxy,
  makeController,
  measure,
  parseSubscriptionUserinfo,
  parseTrace,
  statusOf,
  validateProxyConfig,
} from './proxy-probe.mjs';

const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const SUB_URL = 'https://sub.example.invalid/api/v1/client/subscribe?token=PRIVATE-SUB-TOKEN';

function baseConfig(dir, over = {}) {
  const subFile = path.join(dir, 'air-a.sub');
  fs.writeFileSync(subFile, SUB_URL, { mode: 0o600 });
  return {
    endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/proxy',
    tokenFile: path.join(dir, 'missing-token'),
    mihomo: { controller: 'http://127.0.0.1:19090', samples: 3 },
    currentEgress: false,
    services: [
      { key: 'air-a', kind: 'airport', name: '机场甲', subscriptionUrlFile: subFile, provider: 'air-a', autoNodes: true },
      { key: 'vps', kind: 'vps', name: 'VPS · 洛杉矶', regionLabel: '洛杉矶' },
      { key: 'res-2', kind: 'residential', name: '住宅 IP-2', regionLabel: '洛杉矶' },
    ],
    nodes: [
      { key: 'a-jp1', serviceKey: 'air-a', name: '东京 01', pinned: true, proxy: '🇯🇵 东京 01' },
      { key: 'vps-1', serviceKey: 'vps', name: 'VPS', regionCode: 'US-LAX', pinned: true, proxy: 'vps-lax' },
      { key: 'res-2-exit', serviceKey: 'res-2', name: '住宅 IP-2', regionCode: 'US-LAX', pinned: true },
    ],
    routes: [
      { key: 'vps-res2', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-2-exit'], target: 'claude', proxy: 'chain-vps-res2', listenPort: 17891 },
      { key: 'air-jp', name: '机场甲·东京', hops: ['a-jp1'], proxy: '🇯🇵 东京 01', listenPort: 17892, degradedMs: 300 },
    ],
    ...over,
  };
}

function fakeController(delays) {
  const calls = [];
  const get = async (p) => {
    calls.push(p);
    if (p.startsWith('/providers/proxies/')) {
      return { proxies: [{ name: '🇯🇵 东京 01' }, { name: '🇭🇰 香港 02' }, { name: '剩余流量：12 GB' }, { name: '节点 23.94.12.7' }] };
    }
    const name = decodeURIComponent(p.split('/')[2]);
    const seq = delays[name] ?? [];
    const v = seq.length ? seq.shift() : undefined;
    if (v == null) throw new Error('timeout');
    return { delay: v };
  };
  return { get, calls };
}

test('config refuses public endpoints, remote controllers and address-shaped names', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-probe-'));
  assert.throws(() => validateProxyConfig(baseConfig(dir, { endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/proxy' })), /public domain/);
  assert.throws(() => validateProxyConfig(baseConfig(dir, { mihomo: { controller: 'http://10.0.0.2:9090' } })), /this Mac/);
  const c = baseConfig(dir);
  c.nodes[0].name = 'JP 103.1.2.3';
  assert.throws(() => validateProxyConfig(c), /IP address/);
  const cfg = validateProxyConfig(baseConfig(dir));
  assert.equal(cfg.hostHeader, 'localhost:5175');
  assert.equal(cfg.nodes[0].regionCode, 'JP-TYO');
});

test('measurement math: median latency, loss and jitter; status thresholds', async () => {
  const { get } = fakeController({ x: [100, null, 120, 110, 140] });
  const m = await measure(get, 'x', { samples: 5, delayUrl: 'https://example.invalid/204', delayTimeoutMs: 1000 });
  assert.deepEqual(m, { latencyMs: 120, lossPct: 20, jitterMs: 20 });
  assert.equal(statusOf(m, 400), 'degraded');
  assert.equal(statusOf({ latencyMs: 100, lossPct: 0 }, 400), 'ok');
  assert.equal(statusOf({ latencyMs: null, lossPct: 100 }, 400), 'down');
  assert.equal(guessRegion('🇭🇰 香港 IEPL 03'), 'HK');
  assert.equal(guessRegion('Los Angeles 02'), 'US-LAX');
  assert.equal(guessRegion('🇺🇸 纽约 01'), 'US-NYC');
  assert.equal(guessRegion('剩余流量：12 GB'), null);
});

test('the controller client only ever sends GET', async () => {
  const seen = [];
  const get = makeController({ controller: 'http://127.0.0.1:19090', secretFile: null }, async (url, init) => {
    seen.push(init.method);
    return { ok: true, json: async () => ({ delay: 10 }) };
  });
  await get('/proxies/a/delay?url=x&timeout=1');
  assert.deepEqual(seen, ['GET']);
});

test('a round reads only delay and provider endpoints and never switches anything', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-probe-'));
  const cfg = validateProxyConfig(baseConfig(dir));
  const { get, calls } = fakeController({ 'vps-lax': [160, 165, 170], 'chain-vps-res2': [168, 170, 166], '🇯🇵 东京 01': [64, 66, 70, 65, 64, 66], '🇭🇰 香港 02': [52] });
  const payload = await buildProxyReport(cfg, { controller: get, deep: false, env: null, now: () => Date.parse('2026-11-19T15:00:00+08:00') });
  assert.ok(calls.every((p) => /^\/proxies\/[^/]+\/delay\?/.test(p) || /^\/providers\/proxies\//.test(p)), calls.join('\n'));
  assert.equal(payload.at, '2026-11-19T15:00:00+08:00');
  const chain = payload.routes.find((r) => r.key === 'vps-res2');
  assert.deepEqual({ status: chain.status, latencyMs: chain.latencyMs, hopLatencyMs: chain.hopLatencyMs }, { status: 'ok', latencyMs: 168, hopLatencyMs: [165, 3] });
  assert.equal(chain.egress, undefined); // egress and unlock only on deep rounds
  assert.equal(payload.nodes.find((n) => n.key === 'res-2-exit').status, 'ok'); // landing node inherits its chain
  // Auto nodes: configured proxy not duplicated; non-node rows and address-shaped names skipped.
  const auto = payload.nodes.filter((n) => n.serviceKey === 'air-a' && n.key !== 'a-jp1');
  assert.deepEqual(auto.map((n) => `${n.name} ${n.regionCode} ${n.status}`), ['🇭🇰 香港 02 HK ok']);
  assert.ok(!payload.services[0].traffic);
});

test('deep round: traffic from headers, egress without the IP, unlock verdicts; nothing private leaves', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-probe-'));
  const cfg = validateProxyConfig(baseConfig(dir));
  const { get } = fakeController({ 'vps-lax': [160, 160, 160], 'chain-vps-res2': [168, 168, 168], '🇯🇵 东京 01': [64, 64, 64, 64, 64, 64] });
  const subRequests = [];
  const payload = await buildProxyReport(cfg, {
    controller: get,
    deep: true,
    env: null,
    fetchSubscriptionHeaders: async (url) => { subRequests.push(url); return { status: 200, headers: { 'subscription-userinfo': 'upload=1073741824; download=65498251264; total=214748364800; expire=1767196800' } }; },
    lookupViaLocalProxy: async (port) => (port === 17891
      ? { status: 'success', query: '23.94.12.7', countryCode: 'US', city: 'Los Angeles', isp: 'Charter Communications', org: 'Spectrum', as: 'AS20001 Charter Communications Inc', mobile: false, proxy: false, hosting: false }
      : { status: 'success', query: '45.1.2.3', countryCode: 'JP', city: 'Tokyo', isp: 'Cloud Co', as: 'AS906 DMIT', mobile: false, proxy: true, hosting: true }),
    getViaLocalProxy: async (port, url) => {
      if (url.includes('claude.ai')) return port === 17891 ? { status: 200, headers: {}, body: '<html>' } : { status: 307, headers: { location: 'https://claude.ai/app-unavailable-in-region' }, body: '' };
      return { status: 200, headers: {}, body: 'fl=1\nip=23.94.12.7\nloc=US\n' };
    },
  });
  assert.deepEqual(subRequests, [SUB_URL]);
  assert.deepEqual(payload.services[0].traffic, { usedBytes: 66571993088, totalBytes: 214748364800 });
  const chain = payload.routes.find((r) => r.key === 'vps-res2');
  assert.deepEqual(chain.egress, { countryCode: 'US', city: '洛杉矶', org: 'Charter Communications', kind: 'residential', riskScore: 0, asn: 20001 });
  assert.deepEqual(chain.unlock, { claude: 'ok', chatgpt: 'ok' });
  const jp = payload.routes.find((r) => r.key === 'air-jp');
  assert.deepEqual([jp.egress.kind, jp.egress.riskScore, jp.unlock.claude], ['datacenter', 100, 'blocked']);
  const text = JSON.stringify(payload);
  assert.doesNotMatch(text, IP);
  assert.ok(!text.includes('PRIVATE-SUB-TOKEN') && !text.includes('sub.example'));
  assert.doesNotThrow(() => assertNoAddresses(payload));
  assert.throws(() => assertNoAddresses({ routes: [{ name: 'x 10.0.0.1' }] }), /address-shaped/);
});

test('helpers: userinfo parsing and lookup mapping', () => {
  assert.deepEqual(parseSubscriptionUserinfo('upload=10; download=20; total=100'), { usedBytes: 30, totalBytes: 100 });
  assert.equal(parseSubscriptionUserinfo('upload=1'), null);
  assert.equal(egressFromLookup({ status: 'fail' }), null);
  assert.equal(egressFromLookup({ status: 'success', countryCode: 'US', city: 'Los Angeles', isp: '10.0.0.1' }), null);
});

test('lookup goes through the chain listener as a plain forward-proxy request', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 'success', countryCode: 'US', city: 'Los Angeles', isp: 'AT&T' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const json = await lookupViaLocalProxy(server.address().port);
  assert.equal(json.city, 'Los Angeles');
  assert.match(seen[0], /^http:\/\/ip-api\.com\/json\//);
});

test('--dry-run measures and prints without reading the token', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const methods = [];
  const server = http.createServer((req, res) => {
    methods.push(req.method);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/providers') ? { proxies: [] } : { delay: 42 }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const cfg = baseConfig(dir, { mihomo: { controller: `http://127.0.0.1:${server.address().port}`, samples: 1 }, unlock: [] });
  cfg.services[0].subscriptionUrlFile = null;
  cfg.routes.forEach((r) => { delete r.listenPort; });
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(cfg));
  const script = fileURLToPath(new URL('./proxy-probe.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, '--config', file, '--dry-run'], { env: { PATH: process.env.PATH } });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 0, err);
  const payload = JSON.parse(out);
  assert.equal(payload.routes.length, 2);
  assert.ok(methods.every((m) => m === 'GET'));
});

// ---------------------------------------------------------------- quality checks

const CHAIN_IP = '23.94.12.7';
const OTHER_IP = '45.1.2.3';
function fakeWeb(ipFor, calls = []) {
  return async (url, o = {}) => {
    calls.push({ url, headers: o.headers ?? {} });
    if (url.endsWith('/cdn-cgi/trace')) return { status: 200, headers: {}, body: `fl=1\nip=${ipFor}\nloc=US\n` };
    if (url === 'https://claude.ai/') return { status: 200, headers: {}, body: '<html>' };
    if (url === 'https://api.anthropic.com/') return { status: 404, headers: {}, body: '{}' };
    if (url === 'https://ipinfo.io/json') return { status: 200, headers: {}, body: JSON.stringify({ ip: ipFor, org: 'AS20001 Charter Communications' }) };
    if (url.startsWith('https://ip.net.coffee/api/iprisk/')) return { status: 200, headers: {}, body: JSON.stringify({ ip: ipFor, trust_score: 93, is_vpn: false, is_proxy: false, is_tor: false, is_abuser: false, is_datacenter: false }) };
    if (url.startsWith('https://ipqualityscore.com/')) return { status: 200, headers: {}, body: JSON.stringify({ success: true, fraud_score: 12, vpn: false, proxy: false, tor: false, recent_abuse: false, host: ipFor }) };
    if (url.startsWith('https://api.abuseipdb.com/')) return { status: 200, headers: {}, body: JSON.stringify({ data: { ipAddress: ipFor, abuseConfidenceScore: 0, totalReports: 0 } }) };
    throw new Error('unexpected ' + url);
  };
}
const lookupFor = (ipFor) => async () => ({ status: 'success', query: ipFor, countryCode: 'US', city: 'Los Angeles', isp: 'Charter Communications', as: 'AS20001 Charter', mobile: false, proxy: false, hosting: false, timezone: 'America/Los_Angeles' });

test('deep check maps every source into checks; keys go only to their own service', async () => {
  const calls = [];
  const d = await deepCheck({
    get: fakeWeb(CHAIN_IP, calls), lookup: lookupFor(CHAIN_IP), keys: { ipqs: 'IPQS-SECRET', abuseipdb: 'ABUSE-SECRET' },
    sources: { ipinfo: true, netcoffee: true }, timeoutMs: 1000, unlockList: ['claude', 'chatgpt'],
  });
  assert.equal(d.ip, CHAIN_IP);
  assert.deepEqual(d.checks.ipapi, { hosting: false, proxy: false, mobile: false, timezone: 'America/Los_Angeles' });
  assert.deepEqual(d.checks.netcoffee, { trustScore: 93, vpn: false, proxy: false, tor: false, abuser: false, datacenter: false });
  assert.deepEqual(d.checks.ipqs, { fraudScore: 12, vpn: false, proxy: false, tor: false, recentAbuse: false });
  assert.deepEqual(d.checks.abuseipdb, { confidence: 0, reports: 0 });
  assert.deepEqual(d.checks.ipinfo, { asn: 20001 });
  assert.equal(d.checks.claude.countryCode, 'US');
  assert.equal(d.checks.claude.regionBlocked, false);
  assert.equal(d.checks.anthropicApi.reachable, true);
  assert.deepEqual(d.unlock, { claude: 'ok', chatgpt: 'ok' });
  assert.ok(calls.find((c) => c.url.startsWith('https://ipqualityscore.com/')).url.includes('IPQS-SECRET'));
  assert.equal(calls.find((c) => c.url.startsWith('https://api.abuseipdb.com/')).headers.Key, 'ABUSE-SECRET');
  const text = JSON.stringify({ checks: d.checks, egress: d.egress, unlock: d.unlock });
  assert.doesNotMatch(text, IP);
  assert.ok(!text.includes('SECRET'));
  assert.equal(parseTrace('ip=1\nloc=JP').loc, 'JP');
});

test('a source that fails stays out of checks instead of breaking the round', async () => {
  const d = await deepCheck({ get: async () => { throw new Error('down'); }, lookup: async () => { throw new Error('down'); }, sources: { ipinfo: true, netcoffee: true }, timeoutMs: 1000 });
  assert.equal(d.ip, null);
  assert.deepEqual(d.checks, { claude: { reachable: false, regionBlocked: false }, anthropicApi: { reachable: false }, chatgpt: { reachable: false } });
});

test('current chain is matched on the Mac; an unmatched exit is checked once and only its findings are sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-probe-'));
  const keyFile = path.join(dir, 'ipqs.key');
  fs.writeFileSync(keyFile, 'IPQS-SECRET', { mode: 0o600 });
  const cfg = validateProxyConfig(baseConfig(dir, { currentEgress: true, sources: { ipqsKeyFile: keyFile }, mihomo: { controller: 'http://127.0.0.1:19090', samples: 1 } }));
  cfg.services[0].subscriptionUrlFile = null;
  const delays = () => ({ 'vps-lax': [160, 160], 'chain-vps-res2': [168, 168], '🇯🇵 东京 01': [64, 64, 64] });
  const state = { routeIps: new Map(), current: null };
  const deps = (directIp, extra = {}) => ({
    controller: fakeController(delays()).get, env: { timezone: 'Asia/Shanghai', locale: 'zh-CN' }, state,
    getViaLocalProxy: (port, url, o) => fakeWeb(port === 17891 ? CHAIN_IP : OTHER_IP)(url, o),
    lookupViaLocalProxy: (port) => lookupFor(port === 17891 ? CHAIN_IP : OTHER_IP)(),
    getDirect: fakeWeb(directIp), lookupDirect: lookupFor(directIp), ...extra,
  });

  // Deep round: the Mac's own exit equals the VPS → 住宅 IP-2 chain.
  let p = await buildProxyReport(cfg, { ...deps(CHAIN_IP), deep: true, requestId: 'pcr_abc123' });
  assert.deepEqual(p.current, { routeKey: 'vps-res2' });
  assert.equal(p.requestId, 'pcr_abc123');
  assert.deepEqual(p.env, { timezone: 'Asia/Shanghai', locale: 'zh-CN' });
  assert.equal(p.routes.find((r) => r.key === 'vps-res2').checks.ipqs.fraudScore, 12);

  // Light round after switching to something else: that exit gets its own check, once.
  const calls = [];
  p = await buildProxyReport(cfg, { ...deps('9.9.9.9', { getDirect: fakeWeb('9.9.9.9', calls) }), deep: false });
  assert.equal(p.current.routeKey, null);
  assert.equal(p.current.checks.claude.reachable, true);
  const n = calls.length;
  p = await buildProxyReport(cfg, { ...deps('9.9.9.9', { getDirect: fakeWeb('9.9.9.9', calls) }), deep: false });
  assert.equal(calls.length, n + 1); // only the trace lookup; the findings are reused
  assert.equal(p.current.checks.claude.reachable, true);
  const text = JSON.stringify(p);
  assert.doesNotMatch(text, IP);
  assert.ok(!text.includes('SECRET'));
  assert.doesNotThrow(() => assertNoAddresses(p));
});

test('pending poll uses GET with the token on the private ingress and refuses the public domain', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, host: req.headers.host });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ request: { id: 'pcr_abc123' } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/ingest/homelab/proxy`;
  assert.deepEqual(await fetchPendingProxyCheck({ endpoint, hostHeader: 'localhost:5175', token: 'shi_x' }), { id: 'pcr_abc123' });
  assert.deepEqual(seen, [{ method: 'GET', url: '/v1/ingest/homelab/proxy/pending', auth: 'Bearer shi_x', host: 'localhost:5175' }]);
  await assert.rejects(fetchPendingProxyCheck({ endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/proxy', token: 'shi_x' }), /public domain/);
});
