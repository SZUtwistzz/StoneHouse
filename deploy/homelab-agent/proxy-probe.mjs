#!/usr/bin/env node
/**
 * 路由与代理测速程序（零依赖，跑在本人的 Mac 上）。
 *
 * It talks to a probe-only mihomo core that the owner installs and starts themselves:
 * no system proxy, no TUN, nothing shared with Shadowrocket. This program only *reads*:
 *   - GET  <controller>/proxies/<name>/delay   latency, loss and jitter per node / chain
 *   - GET  <controller>/providers/proxies/<p>  node names of an airport subscription
 *   - one HTTP(S) request per chain through that chain's fixed local listener port
 *     (egress city/carrier/type and service reachability), a few times a day
 *   - the airport subscription response headers (traffic used / total)
 * It never calls any endpoint that switches a node, changes a mode or edits config.
 *
 * Leaves the Mac: names, region codes, statuses, measurements, city/carrier/type/risk.
 * Never leaves the Mac: IP addresses, server host names, subscription links, secrets.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { assertPrivateIngestEndpoint, fetchPendingProxyCheck, formatBeijingIso, loadToken, sendProxyReport } from './collector.mjs';

const KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const REGION_RE = /^[A-Z]{2}(?:-[A-Z]{3})?$/;
const IPV4_RE = /(?:^|[^\d])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^\d])/;
const IPV6_RE = /(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4})?|::[0-9a-f]{1,4}/i; // full form, or any "::" shorthand; never matches a clock time
const KINDS = new Set(['airport', 'vps', 'residential']);
const UNLOCKS = new Set(['claude', 'chatgpt', 'netflix']);
const DEFAULT_DELAY_URL = 'https://www.gstatic.com/generate_204';

/** ipinfo / ip-api report English city names; 订阅里写的是中文. */
export const DEFAULT_CITY_NAMES = Object.freeze({
  'Los Angeles': '洛杉矶', 'San Jose': '圣何塞', 'Seattle': '西雅图', 'San Francisco': '旧金山', 'Fremont': '弗里蒙特',
  'New York': '纽约', 'Dallas': '达拉斯', 'Chicago': '芝加哥', 'Hong Kong': '香港', 'Central': '香港', 'Tokyo': '东京', 'Osaka': '大阪',
  'Singapore': '新加坡', 'Taipei': '台北', 'Seoul': '首尔', 'London': '伦敦', 'Frankfurt am Main': '法兰克福',
});

/** Guess a region code from an airport node name such as「🇭🇰 香港 03」or「JP Tokyo 01」. */
const REGION_HINTS = [
  [/香港|hong ?kong|\bhk\b|🇭🇰/i, 'HK'], [/台湾|台北|taiwan|\btw\b|🇹🇼/i, 'TW'], [/东京|tokyo/i, 'JP-TYO'], [/大阪|osaka/i, 'JP-OSA'],
  [/日本|japan|\bjp\b|🇯🇵/i, 'JP'], [/新加坡|狮城|singapore|\bsg\b|🇸🇬/i, 'SG'], [/韩国|首尔|korea|\bkr\b|🇰🇷/i, 'KR'],
  [/洛杉矶|los ?angeles|\blax\b/i, 'US-LAX'], [/圣何塞|san ?jose|\bsjc\b/i, 'US-SJC'], [/西雅图|seattle/i, 'US-SEA'], [/纽约|new ?york|\bnyc\b/i, 'US-NYC'],
  [/美国|united ?states|\bus\b|🇺🇸/i, 'US'], [/英国|london|\buk\b|🇬🇧/i, 'GB'], [/德国|frankfurt|germany|🇩🇪/i, 'DE'],
];
export function guessRegion(name) {
  for (const [re, code] of REGION_HINTS) if (re.test(name)) return code;
  return null;
}

const hasAddress = (s) => IPV4_RE.test(s) || IPV6_RE.test(s);
const cleanText = (value, field, max) => {
  const s = String(value ?? '').trim();
  if (!s || s.length > max) throw new Error(`${field} must be 1..${max} characters`);
  if (hasAddress(s)) throw new Error(`${field} must not contain an IP address`);
  return s;
};
const key = (value, field) => {
  if (!KEY_RE.test(String(value ?? ''))) throw new Error(`Invalid ${field}: ${String(value ?? '')}`);
  return value;
};
const secretText = (file) => fs.readFileSync(file, 'utf8').trim();

// ---------------------------------------------------------------- config

export function validateProxyConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Proxy probe config must be a JSON object');
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/proxy';
  const parsed = assertPrivateIngestEndpoint(endpoint, config.hostHeader);
  const m = config.mihomo ?? {};
  const controller = new URL(m.controller ?? 'http://127.0.0.1:19090');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(controller.hostname)) throw new Error('mihomo.controller must be on this Mac (127.0.0.1)');

  const services = (config.services ?? []).map((s) => {
    if (!KINDS.has(s?.kind)) throw new Error(`Invalid service kind for "${s?.key}"`);
    return {
      key: key(s.key, 'service key'),
      kind: s.kind,
      name: cleanText(s.name, `service "${s.key}" name`, 40),
      regionLabel: s.regionLabel ? cleanText(s.regionLabel, `service "${s.key}" regionLabel`, 20) : undefined,
      subscriptionUrlFile: s.subscriptionUrlFile ?? null,
      provider: s.provider ?? null,
      autoNodes: Boolean(s.autoNodes && s.provider),
    };
  });
  const serviceKeys = new Set(services.map((s) => s.key));
  const nodes = (config.nodes ?? []).map((n) => {
    if (!serviceKeys.has(n?.serviceKey)) throw new Error(`Node "${n?.key}" refers to unknown service`);
    const regionCode = n.regionCode ?? guessRegion(String(n.name ?? ''));
    if (!REGION_RE.test(String(regionCode ?? ''))) throw new Error(`Node "${n.key}" needs a regionCode like HK or US-LAX`);
    return { key: key(n.key, 'node key'), serviceKey: n.serviceKey, name: cleanText(n.name, `node "${n.key}" name`, 60), regionCode, pinned: Boolean(n.pinned), proxy: n.proxy ?? null };
  });
  const nodeKeys = new Set(nodes.map((n) => n.key));
  const routes = (config.routes ?? []).map((r) => {
    const hops = Array.isArray(r?.hops) ? r.hops : [];
    if (!hops.length || hops.length > 4 || hops.some((h) => !nodeKeys.has(h))) throw new Error(`Route "${r?.key}" hops must be 1..4 configured node keys`);
    if (!r.proxy) throw new Error(`Route "${r.key}" needs the mihomo proxy name of the whole chain`);
    const port = Number(r.listenPort);
    if (r.listenPort != null && !(Number.isInteger(port) && port > 1024 && port < 65536)) throw new Error(`Route "${r.key}" listenPort must be a local port`);
    if (r.target && !UNLOCKS.has(r.target) && r.target !== 'gemini') throw new Error(`Route "${r.key}" target is not supported`);
    return {
      key: key(r.key, 'route key'),
      name: cleanText(r.name, `route "${r.key}" name`, 60),
      hops,
      target: r.target ?? undefined,
      proxy: String(r.proxy),
      listenPort: r.listenPort != null ? port : null,
      degradedMs: Math.max(50, Number(r.degradedMs ?? 400)),
    };
  });
  const unlock = (config.unlock ?? ['claude', 'chatgpt']).filter((u) => UNLOCKS.has(u));
  const src = config.sources ?? {};
  return {
    endpoint,
    hostHeader: config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined),
    tokenFile: config.tokenFile ?? null,
    intervalSeconds: Math.max(60, Number(config.intervalSeconds ?? 300)),
    deepCheckHours: Math.max(1, Number(config.deepCheckHours ?? 6)),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    mihomo: {
      controller: controller.origin,
      secretFile: m.secretFile ?? null,
      delayUrl: m.delayUrl ?? DEFAULT_DELAY_URL,
      samples: Math.max(1, Math.min(10, Number(m.samples ?? 5))),
      delayTimeoutMs: Math.max(1000, Math.min(10_000, Number(m.timeoutMs ?? 5000))),
    },
    cityNames: { ...DEFAULT_CITY_NAMES, ...(config.cityNames ?? {}) },
    unlock,
    sources: {
      ipinfo: src.ipinfo !== false,
      netcoffee: src.netcoffee !== false,
      ipqsKeyFile: src.ipqsKeyFile ?? null,
      abuseipdbKeyFile: src.abuseipdbKeyFile ?? null,
    },
    currentEgress: config.currentEgress !== false,
    env: config.env ?? null,
    services,
    nodes,
    routes,
  };
}

// ---------------------------------------------------------------- local I/O (injectable)

/** GET-only client for the probe core's controller. There is deliberately no other verb. */
export function makeController({ controller, secretFile }, fetchImpl = fetch) {
  const secret = secretFile ? secretText(secretFile) : '';
  return async (path) => {
    const res = await fetchImpl(controller + path, { method: 'GET', headers: secret ? { authorization: `Bearer ${secret}` } : {} });
    if (!res.ok) {
      const err = new Error(`controller HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };
}

/** One HTTPS GET tunnelled through a chain's local HTTP listener. Returns status, headers and up to 64 KiB of body. */
export function getViaLocalProxy(port, url, { timeoutMs = 10_000, headers = {} } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { req.destroy(); reject(new Error('timeout')); }, timeoutMs);
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: `${target.hostname}:${target.port || 443}`, agent: false });
    req.once('error', (e) => done(reject, e));
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); done(reject, new Error(`tunnel ${res.statusCode}`)); return; }
      const inner = https.request({
        host: target.hostname, path: target.pathname + target.search, method: 'GET', agent: false,
        headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', accept: '*/*', ...headers },
        createConnection: () => tls.connect({ socket, servername: target.hostname }),
      }, (r) => {
        const chunks = [];
        let size = 0;
        r.on('data', (c) => { size += c.length; if (size <= 64 * 1024) chunks.push(c); else r.destroy(); });
        r.on('close', () => { socket.destroy(); done(resolve, { status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks).toString('utf8') }); });
        r.on('error', (e) => done(reject, e));
      });
      inner.once('error', (e) => done(reject, e));
      inner.end();
    });
    req.end();
  });
}

/** Reads only the headers of a subscription response; the link itself never leaves this function. */
export function fetchSubscriptionHeaders(url, { timeoutMs = 10_000 } = {}) {
  const target = new URL(url);
  const mod = target.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = mod.request(target, { method: 'GET', agent: false, timeout: timeoutMs, headers: { 'user-agent': 'clash-verge/v2.0.0' } }, (res) => {
      res.destroy();
      resolve({ status: res.statusCode, headers: res.headers });
    });
    req.once('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.once('error', reject);
    req.end();
  });
}

// ---------------------------------------------------------------- measurements

/** `upload=1; download=2; total=3; expire=4` → { usedBytes, totalBytes } */
export function parseSubscriptionUserinfo(raw) {
  if (!raw) return null;
  const fields = Object.fromEntries(String(raw).split(';').map((p) => p.trim().split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k.trim(), Number(v)]));
  if (!Number.isFinite(fields.total) || fields.total <= 0) return null;
  return { usedBytes: Math.max(0, Math.round((fields.upload || 0) + (fields.download || 0))), totalBytes: Math.round(fields.total) };
}

/** N delay tests in sequence → median latency, loss %, jitter (mean change between consecutive samples). */
export async function measure(get, proxyName, { samples, delayUrl, delayTimeoutMs }) {
  const ok = [];
  for (let i = 0; i < samples; i++) {
    try {
      const r = await get(`/proxies/${encodeURIComponent(proxyName)}/delay?url=${encodeURIComponent(delayUrl)}&timeout=${delayTimeoutMs}`);
      if (Number.isFinite(r?.delay) && r.delay > 0) ok.push(r.delay);
    } catch { /* counted as loss */ }
  }
  const lossPct = Math.round(((samples - ok.length) / samples) * 1000) / 10;
  if (!ok.length) return { latencyMs: null, lossPct, jitterMs: null };
  const sorted = [...ok].sort((a, b) => a - b);
  const latencyMs = sorted[Math.floor(sorted.length / 2)];
  const jitterMs = ok.length > 1 ? Math.round((ok.slice(1).reduce((sum, v, i) => sum + Math.abs(v - ok[i]), 0) / (ok.length - 1)) * 10) / 10 : 0;
  return { latencyMs, lossPct, jitterMs };
}

export function statusOf({ latencyMs, lossPct }, degradedMs) {
  if (latencyMs == null || lossPct >= 50) return 'down';
  if (latencyMs > degradedMs || lossPct >= 10) return 'degraded';
  return 'ok';
}

/** ip-api style answer → what may leave the Mac. The IP itself is dropped here. */
export function egressFromLookup(json, cityNames = DEFAULT_CITY_NAMES) {
  if (!json || json.status === 'fail') return null;
  const city = cityNames[json.city] ?? json.city;
  const org = String(json.isp || json.org || '').trim();
  const asn = Number(String(json.as ?? '').match(/^AS(\d+)/)?.[1]);
  if (!city || !org || !/^[A-Z]{2}$/.test(json.countryCode ?? '')) return null;
  const kind = json.hosting ? 'datacenter' : json.mobile ? 'mobile' : 'residential';
  const riskScore = Math.min(100, (json.hosting ? 60 : 0) + (json.proxy ? 40 : 0));
  const out = { countryCode: json.countryCode, city: String(city).slice(0, 40), org: org.slice(0, 60), kind, riskScore };
  if (Number.isInteger(asn) && asn > 0) out.asn = asn;
  if (hasAddress(out.city) || hasAddress(out.org)) return null;
  return out;
}

const BLOCKED_OPENAI = new Set(['CN', 'HK', 'MO', 'RU', 'IR', 'KP', 'SY', 'CU', 'BY', 'VE']);
/** Reachability heuristics. Network failure is「未检测」, never a verdict. */
export const UNLOCK_CHECKS = {
  claude: { url: 'https://claude.ai/', judge: (r) => (/unavailable-in-region/.test(String(r.headers.location ?? '') + r.body) ? 'blocked' : r.status < 500 ? 'ok' : 'unknown') },
  chatgpt: {
    url: 'https://chatgpt.com/cdn-cgi/trace',
    judge: (r) => {
      const loc = r.body.match(/^loc=([A-Z]{2})$/m)?.[1];
      return !loc ? 'unknown' : BLOCKED_OPENAI.has(loc) ? 'blocked' : 'ok';
    },
  },
  netflix: { url: 'https://www.netflix.com/title/81280792', judge: (r) => (r.status === 200 ? 'ok' : r.status === 404 || r.status === 403 ? 'blocked' : 'unknown') },
};

const EGRESS_LOOKUP_URL = 'http://ip-api.com/json/?fields=status,query,countryCode,city,isp,org,as,mobile,proxy,hosting,timezone';
/** Plain-HTTP lookup through the chain's listener (absolute-form request, no tunnel needed). */
export function lookupViaLocalProxy(port, { timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: EGRESS_LOOKUP_URL, agent: false, timeout: timeoutMs, headers: { host: 'ip-api.com' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    });
    req.once('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.once('error', reject);
    req.end();
  });
}

/** Plain-HTTP lookup straight from the Mac (whatever its own network does right now). */
export function lookupDirect({ timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(EGRESS_LOOKUP_URL, { agent: false, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    });
    req.once('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.once('error', reject);
  });
}

/** HTTPS GET straight from the Mac. Returns status, headers and up to 64 KiB of body. */
export function getDirect(url, { timeoutMs = 10_000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { agent: false, timeout: timeoutMs, headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', accept: '*/*', ...headers } }, (r) => {
      const chunks = [];
      let size = 0;
      r.on('data', (c) => { size += c.length; if (size <= 64 * 1024) chunks.push(c); else r.destroy(); });
      r.on('close', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks).toString('utf8') }));
      r.on('error', reject);
    });
    req.once('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.once('error', reject);
  });
}

const ZONE_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
/** `fl=…\nip=…\nloc=US` → { ip, loc } */
export const parseTrace = (body) => Object.fromEntries(String(body).split('\n').map((l) => l.split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k.trim(), v.trim()]));

async function timed(fn) {
  const t0 = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - t0 };
}

/**
 * Every quality check for one exit. `get` and `lookup` go through a chain's listener, or straight out
 * for the Mac's current exit. The IP is used here to ask the risk databases about it and to match the
 * current exit, and is returned only to the caller in memory; it is never part of the report.
 */
export async function deepCheck({ get, lookup, keys = {}, sources, timeoutMs, cityNames, unlockList = [] }) {
  const o = { timeoutMs };
  const checks = {};
  let ip = null;
  let egress = null;
  try {
    const j = await lookup(o);
    if (j?.status !== 'fail') {
      ip = typeof j.query === 'string' ? j.query : null;
      egress = egressFromLookup(j, cityNames);
      checks.ipapi = { hosting: !!j.hosting, proxy: !!j.proxy, mobile: !!j.mobile };
      if (typeof j.timezone === 'string' && ZONE_RE.test(j.timezone)) checks.ipapi.timezone = j.timezone;
    }
  } catch { /* ip-api unavailable: those checks stay「未检测」 */ }

  try {
    const { value: r, ms } = await timed(() => get('https://claude.ai/cdn-cgi/trace', o));
    const t = parseTrace(r.body);
    ip = t.ip || ip;
    let regionBlocked = false;
    try {
      const home = await get('https://claude.ai/', o);
      regionBlocked = /unavailable-in-region/.test(String(home.headers?.location ?? '') + home.body);
    } catch { /* trace already proved reachability */ }
    checks.claude = { reachable: r.status < 500, regionBlocked };
    if (/^[A-Z]{2}$/.test(t.loc ?? '')) checks.claude.countryCode = t.loc;
    if (r.status < 500) checks.claude.latencyMs = ms;
  } catch { checks.claude = { reachable: false, regionBlocked: false }; }

  try {
    const { value: r, ms } = await timed(() => get('https://api.anthropic.com/', o));
    checks.anthropicApi = { reachable: r.status < 500, ...(r.status < 500 ? { latencyMs: ms } : {}) };
  } catch { checks.anthropicApi = { reachable: false }; }

  try {
    const { value: r, ms } = await timed(() => get('https://chatgpt.com/cdn-cgi/trace', o));
    const loc = parseTrace(r.body).loc;
    checks.chatgpt = { reachable: r.status < 500, ...(r.status < 500 ? { latencyMs: ms } : {}), ...(/^[A-Z]{2}$/.test(loc ?? '') ? { countryCode: loc } : {}) };
  } catch { checks.chatgpt = { reachable: false }; }

  if (sources.ipinfo) {
    try {
      const asn = Number(String(JSON.parse((await get('https://ipinfo.io/json', o)).body).org ?? '').match(/^AS(\d+)/)?.[1]);
      if (Number.isInteger(asn) && asn > 0) checks.ipinfo = { asn };
    } catch { /* optional */ }
  }
  if (sources.netcoffee && ip) {
    try {
      const j = JSON.parse((await get(`https://ip.net.coffee/api/iprisk/${encodeURIComponent(ip)}`, o)).body);
      const nc = {};
      if (Number.isFinite(j.trust_score)) nc.trustScore = Math.max(0, Math.min(100, j.trust_score));
      for (const [k, v] of [['vpn', 'is_vpn'], ['proxy', 'is_proxy'], ['tor', 'is_tor'], ['crawler', 'is_crawler'], ['abuser', 'is_abuser'], ['datacenter', 'is_datacenter']]) {
        if (typeof j[v] === 'boolean') nc[k] = j[v];
      }
      if (Object.keys(nc).length) checks.netcoffee = nc;
    } catch { /* optional */ }
  }
  if (keys.ipqs && ip) {
    try {
      const j = JSON.parse((await get(`https://ipqualityscore.com/api/json/ip/${encodeURIComponent(keys.ipqs)}/${encodeURIComponent(ip)}?strictness=1`, o)).body);
      if (j.success && Number.isFinite(j.fraud_score)) {
        checks.ipqs = { fraudScore: Math.max(0, Math.min(100, j.fraud_score)), vpn: !!j.vpn, proxy: !!j.proxy, tor: !!j.tor, recentAbuse: !!j.recent_abuse };
      }
    } catch { /* optional */ }
  }
  if (keys.abuseipdb && ip) {
    try {
      const j = JSON.parse((await get(`https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(ip)}&maxAgeInDays=90`, { ...o, headers: { Key: keys.abuseipdb, Accept: 'application/json' } })).body);
      if (Number.isFinite(j?.data?.abuseConfidenceScore)) {
        checks.abuseipdb = { confidence: j.data.abuseConfidenceScore, reports: Math.max(0, Math.trunc(j.data.totalReports ?? 0)) };
      }
    } catch { /* optional */ }
  }

  const unlock = {};
  if (unlockList.includes('claude')) unlock.claude = !checks.claude.reachable ? 'unknown' : checks.claude.regionBlocked ? 'blocked' : 'ok';
  if (unlockList.includes('chatgpt')) unlock.chatgpt = !checks.chatgpt.reachable ? 'unknown' : UNLOCK_CHECKS.chatgpt.judge({ body: `loc=${checks.chatgpt.countryCode ?? ''}` });
  if (unlockList.includes('netflix')) {
    try { unlock.netflix = UNLOCK_CHECKS.netflix.judge(await get(UNLOCK_CHECKS.netflix.url, o)); } catch { unlock.netflix = 'unknown'; }
  }
  return { ip, egress, checks, unlock };
}

/** The Mac's own time zone and locale (macOS AppleLocale when available, e.g. zh_CN → zh-CN). */
export async function macEnv(override) {
  if (override?.timezone && override?.locale) return { timezone: override.timezone, locale: override.locale };
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let locale = Intl.DateTimeFormat().resolvedOptions().locale;
  if (process.platform === 'darwin') {
    try {
      const out = await new Promise((resolve, reject) => execFile('defaults', ['read', '-g', 'AppleLocale'], { timeout: 2000 }, (e, so) => (e ? reject(e) : resolve(String(so)))));
      const m = out.trim().match(/^([a-z]{2,3})_([A-Z]{2})/);
      if (m) locale = `${m[1]}-${m[2]}`;
    } catch { /* keep Intl's guess */ }
  }
  return ZONE_RE.test(timezone ?? '') && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale ?? '') ? { timezone, locale } : null;
}

// ---------------------------------------------------------------- one round

export async function buildProxyReport(cfg, deps = {}) {
  const now = deps.now ?? Date.now;
  const get = deps.controller ?? makeController(cfg.mihomo);
  const deep = Boolean(deps.deep);
  const viaProxy = deps.getViaLocalProxy ?? getViaLocalProxy;
  const lookup = deps.lookupViaLocalProxy ?? lookupViaLocalProxy;
  const subHeaders = deps.fetchSubscriptionHeaders ?? fetchSubscriptionHeaders;
  const readSecret = deps.readSecret ?? secretText;
  const direct = deps.getDirect ?? getDirect;
  const directLookup = deps.lookupDirect ?? lookupDirect;
  const state = deps.state ?? { routeIps: new Map(), current: null };
  const keys = {
    ipqs: cfg.sources.ipqsKeyFile ? readSecret(cfg.sources.ipqsKeyFile) : null,
    abuseipdb: cfg.sources.abuseipdbKeyFile ? readSecret(cfg.sources.abuseipdbKeyFile) : null,
  };
  const opts = cfg.mihomo;

  const services = [];
  for (const s of cfg.services) {
    const out = { key: s.key, kind: s.kind, name: s.name };
    if (s.regionLabel) out.regionLabel = s.regionLabel;
    if (deep && s.subscriptionUrlFile) {
      try {
        const traffic = parseSubscriptionUserinfo((await subHeaders(readSecret(s.subscriptionUrlFile), { timeoutMs: cfg.timeoutMs })).headers['subscription-userinfo']);
        if (traffic) out.traffic = traffic;
      } catch { /* keep the last reported traffic */ }
    }
    services.push(out);
  }

  // Configured nodes, then every other node of an airport subscription (one sample each).
  const nodes = [];
  const nodeStats = new Map();
  for (const n of cfg.nodes) {
    const stat = n.proxy ? await measure(get, n.proxy, opts) : null;
    if (stat) nodeStats.set(n.key, stat);
    nodes.push({ key: n.key, serviceKey: n.serviceKey, name: n.name, regionCode: n.regionCode, pinned: n.pinned, stat });
  }
  const configuredProxies = new Set(cfg.nodes.map((n) => n.proxy).filter(Boolean));
  for (const s of cfg.services.filter((x) => x.autoNodes)) {
    let list = [];
    try { list = (await get(`/providers/proxies/${encodeURIComponent(s.provider)}`))?.proxies ?? []; } catch { /* provider unavailable this round */ }
    for (const p of list) {
      const name = String(p?.name ?? '').trim();
      const regionCode = guessRegion(name);
      if (!name || name.length > 60 || hasAddress(name) || !regionCode || configuredProxies.has(name)) continue;
      const stat = await measure(get, name, { ...opts, samples: 1 });
      nodes.push({ key: `${s.key}-${createHash('sha1').update(name).digest('hex').slice(0, 10)}`, serviceKey: s.key, name, regionCode, pinned: false, stat });
    }
  }

  const routes = [];
  for (const r of cfg.routes) {
    const stat = await measure(get, r.proxy, opts);
    const out = { key: r.key, name: r.name, hops: r.hops, status: statusOf(stat, r.degradedMs), lossPct: stat.lossPct };
    if (r.target) out.target = r.target;
    if (stat.latencyMs != null) out.latencyMs = stat.latencyMs;
    if (stat.jitterMs != null) out.jitterMs = stat.jitterMs;
    // Per-hop: measured entry hops, landing hop = whole chain minus the rest.
    if (stat.latencyMs != null) {
      const first = r.hops.slice(0, -1).map((h) => nodeStats.get(h)?.latencyMs ?? null);
      const known = first.every((v) => v != null);
      const rest = known ? Math.max(0, stat.latencyMs - first.reduce((a, b) => a + b, 0)) : null;
      out.hopLatencyMs = r.hops.length === 1 ? [stat.latencyMs] : [...first, rest];
    }
    if (deep && r.listenPort && out.status !== 'down') {
      const d = await deepCheck({
        get: (url, o) => viaProxy(r.listenPort, url, o), lookup: (o) => lookup(r.listenPort, o),
        keys, sources: cfg.sources, timeoutMs: cfg.timeoutMs, cityNames: cfg.cityNames, unlockList: cfg.unlock,
      });
      if (d.egress) out.egress = d.egress;
      if (Object.keys(d.checks).length) out.checks = d.checks;
      if (Object.keys(d.unlock).length) out.unlock = d.unlock;
      // Kept in memory only, to recognise which chain the Mac is on.
      if (d.ip) state.routeIps.set(r.key, d.ip);
    }
    routes.push(out);
  }

  // Landing nodes without their own proxy take the best status of the chains that end on them.
  const rank = { ok: 0, degraded: 1, down: 2 };
  const outNodes = nodes.map(({ stat, ...n }) => {
    const node = { ...n };
    if (stat) {
      node.status = statusOf(stat, 400);
      if (stat.latencyMs != null) node.latencyMs = stat.latencyMs;
      node.lossPct = stat.lossPct;
      if (stat.jitterMs != null) node.jitterMs = stat.jitterMs;
    } else {
      const landing = routes.filter((r) => r.hops.at(-1) === n.key).map((r) => r.status).sort((a, b) => rank[a] - rank[b]);
      node.status = landing[0] ?? 'down';
    }
    return node;
  });

  const report = { at: formatBeijingIso(now()), services, nodes: outNodes, routes };
  const env = deps.env !== undefined ? deps.env : await macEnv(cfg.env);
  if (env) report.env = env;

  // Which chain is the Mac on? Ask Claude's own edge what address it sees, straight from the Mac,
  // and compare with what each chain showed. The comparison happens here; only the answer is sent.
  if (cfg.currentEgress) {
    let seen = null;
    try { seen = parseTrace((await direct('https://claude.ai/cdn-cgi/trace', { timeoutMs: cfg.timeoutMs })).body).ip || null; } catch { /* offline or blocked */ }
    if (seen) {
      const match = [...state.routeIps].find(([, ip]) => ip === seen)?.[0] ?? null;
      if (match) report.current = { routeKey: match };
      else {
        if (deep || state.current?.ip !== seen) {
          const d = await deepCheck({ get: direct, lookup: directLookup, keys, sources: cfg.sources, timeoutMs: cfg.timeoutMs, cityNames: cfg.cityNames });
          state.current = { ip: seen, egress: d.egress, checks: d.checks };
        }
        report.current = { routeKey: null };
        if (state.current?.egress) report.current.egress = state.current.egress;
        if (state.current?.checks && Object.keys(state.current.checks).length) report.current.checks = state.current.checks;
      }
    }
  }
  if (deps.requestId) report.requestId = deps.requestId;
  return report;
}

/** Last line of defence before sending: no address-shaped text anywhere in the payload. */
export function assertNoAddresses(payload) {
  const walk = (v, path) => {
    if (typeof v === 'string' && hasAddress(v)) throw new Error(`Refusing to send an address-shaped value at ${path}`);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(payload, 'payload');
  return payload;
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const opts = { configPath: process.env.STONE_HOMELAB_PROXY_CONFIG ?? '', once: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') opts.configPath = argv[++i] ?? '';
    else if (arg === '--once') opts.once = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node deploy/homelab-agent/proxy-probe.mjs --config <path> [--once | --dry-run]\n'
        + '  --dry-run  Measure everything once (including egress and unlock) and print the payload; reads no token, sends nothing\n'
        + '  --once     Measure once and send\n'
        + '  (default)  Measure every intervalSeconds; egress, unlock and traffic every deepCheckHours');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_PROXY_CONFIG)');
  return opts;
}

const receipt = (payload, sent) => ({
  at: payload.at,
  services: payload.services.length,
  nodes: payload.nodes.length,
  routes: Object.fromEntries(payload.routes.map((r) => [r.key, `${r.status}${r.latencyMs != null ? ` ${r.latencyMs}ms` : ''}`])),
  accepted: sent?.accepted ?? null,
  requestId: sent?.requestId ?? null,
});

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = validateProxyConfig(JSON.parse(fs.readFileSync(args.configPath, 'utf8')));
  const send = async (payload, token) => sendProxyReport({ endpoint: cfg.endpoint, hostHeader: cfg.hostHeader, token, payload: assertNoAddresses(payload), timeoutMs: cfg.timeoutMs });

  if (args.dryRun) {
    console.log(JSON.stringify(assertNoAddresses(await buildProxyReport(cfg, { deep: true })), null, 2));
    return;
  }
  const token = loadToken(cfg);
  if (args.once) {
    const payload = await buildProxyReport(cfg, { deep: true });
    console.log(JSON.stringify(receipt(payload, await send(payload, token))));
    return;
  }
  let lastDeep = 0;
  let running = false;
  const state = { routeIps: new Map(), current: null };
  const tick = async (requestId) => {
    if (running) return;
    running = true;
    try {
      const deep = !!requestId || Date.now() - lastDeep >= cfg.deepCheckHours * 3600_000;
      const payload = await buildProxyReport(cfg, { deep, state, requestId });
      const sent = await send(payload, token);
      if (deep) lastDeep = Date.now();
      console.log(JSON.stringify({ event: 'proxy_probe.ok', deep, ...receipt(payload, sent) }));
    } catch (err) {
      console.error(JSON.stringify({ event: 'proxy_probe.error', at: formatBeijingIso(), code: err.code ?? 'SEND_FAILED', status: err.status ?? null, message: err.message }));
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => tick(), cfg.intervalSeconds * 1000);
  // 「立即检测」: ask the workbench once a minute whether the owner wants a full check now.
  const poll = setInterval(async () => {
    if (running) return;
    try {
      const request = await fetchPendingProxyCheck({ endpoint: cfg.endpoint, hostHeader: cfg.hostHeader, token, timeoutMs: cfg.timeoutMs });
      if (request?.id) await tick(request.id);
    } catch (err) {
      console.error(JSON.stringify({ event: 'proxy_probe.poll_error', at: formatBeijingIso(), status: err.status ?? null, message: err.message }));
    }
  }, 60_000);
  const stop = (signal) => { clearInterval(timer); clearInterval(poll); console.log(JSON.stringify({ event: 'proxy_probe.stopped', at: formatBeijingIso(), signal })); process.exit(0); };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  await tick();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(JSON.stringify({
      event: 'proxy_probe.fatal', at: formatBeijingIso(), code: err.code ?? 'FATAL', status: err.status ?? null,
      message: err instanceof SyntaxError ? 'Invalid JSON in proxy probe configuration' : err.message,
    }));
    process.exit(1);
  });
}
