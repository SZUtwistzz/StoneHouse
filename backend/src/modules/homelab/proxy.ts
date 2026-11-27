/**
 * 路由与代理（39）：the owner's paid proxy services (airports, a VPS, static residential IPs),
 * the nodes inside them and the chains (routes) the owner actually uses, as measured from the
 * owner's Mac by a probe-only proxy core.
 *
 * Boundaries:
 * - Facts come only from the probe (`POST /v1/ingest/homelab/proxy`). No IP, host name,
 *   subscription link or credential is ever accepted, stored or returned.
 * - The link to an owner's 订阅 record is personal state in its own table; probe reports never
 *   touch it.
 * - Read-only: nothing here switches nodes or changes the owner's proxy setup.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { bjParts, hhmm } from '../../platform/time.js';
import { subscriptionView } from '../ledger/subscriptions.js';
import { EventSummarySchema, addSamples, applyEventSignal, eventSummary, sampleTimestamp, secondsAgoLabel, type EventRow } from './service.js';
import { ChecksSchema, EnvSchema, QualitySchema, countryLabel, scoreQuality, type Checks, type Env } from './proxy-score.js';
import { newId } from '../../platform/ids.js';

// ---------------------------------------------------------------- vocabulary

const STATUS = ['ok', 'degraded', 'down'] as const;
type Status = (typeof STATUS)[number];
const STATUS_LABEL: Record<Status, string> = { ok: '正常', degraded: '变慢', down: '中断' };
const KINDS = ['airport', 'vps', 'residential'] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<Kind, string> = { airport: '机场', vps: 'VPS', residential: '住宅 IP' };
const EGRESS_KINDS = ['residential', 'datacenter', 'mobile', 'unknown'] as const;
type EgressKind = (typeof EGRESS_KINDS)[number];
const EGRESS_KIND_LABEL: Record<EgressKind, string> = { residential: '住宅', datacenter: '机房', mobile: '移动网络', unknown: '类型未知' };
const UNLOCK_SERVICES = ['claude', 'chatgpt', 'gemini', 'netflix'] as const;
type UnlockService = (typeof UNLOCK_SERVICES)[number];
const UNLOCK_LABEL: Record<UnlockService, string> = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', netflix: 'Netflix' };
const UNLOCK_STATUS = ['ok', 'blocked', 'unknown'] as const;
type UnlockStatus = (typeof UNLOCK_STATUS)[number];
const UNLOCK_STATUS_LABEL: Record<UnlockStatus, string> = { ok: '可用', blocked: '不可用', unknown: '未检测' };
const RISK_LABEL = { low: '风险低', medium: '风险中', high: '风险高' } as const;
type RiskLevel = keyof typeof RISK_LABEL;
const REGION_LABEL: Record<string, string> = {
  HK: '香港', TW: '台湾', JP: '日本', 'JP-TYO': '东京', 'JP-OSA': '大阪', KR: '韩国', SG: '新加坡',
  US: '美国', 'US-LAX': '洛杉矶', 'US-SJC': '圣何塞', 'US-SEA': '西雅图', 'US-NYC': '纽约', GB: '英国', DE: '德国', CN: '中国大陆',
};

/** The Mac stopped reporting: everything on the page is from an earlier moment. */
export const PROXY_STALE_AFTER_MS = 15 * 60_000;
const TRAFFIC_WARN_SHARE = 0.9;
const RENEWAL_WARN_DAYS = 3;
const GB = 1024 ** 3;

// ---------------------------------------------------------------- ingest schema

const Key = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);
const IPV4 = /(?:^|[^\d])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^\d])/;
const IPV6 = /(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4})?|::[0-9a-f]{1,4}/i; // full form, or any "::" shorthand; never matches a clock time
/** Free text from the probe. Anything shaped like an address is refused, so a config slip can't leak one. */
const Text = (max: number) =>
  z.string().trim().min(1).max(max).refine((s) => !IPV4.test(s) && !IPV6.test(s), { message: '不要上报 IP 地址' });
const RegionCode = z.string().regex(/^[A-Z]{2}(?:-[A-Z]{3})?$/);
const Ms = z.number().min(0).max(60_000);
const Pct = z.number().min(0).max(100);

const ServiceInput = z.strictObject({
  key: Key,
  kind: z.enum(KINDS),
  name: Text(40),
  regionLabel: Text(20).optional().describe('Where the owner bought it, e.g. 洛杉矶. Residential egress elsewhere raises an event.'),
  traffic: z.strictObject({ usedBytes: z.number().int().min(0), totalBytes: z.number().int().positive(), resetsAt: z.iso.datetime({ offset: true }).optional() }).optional()
    .describe('Omit to keep the last reported value'),
});
const NodeInput = z.strictObject({
  key: Key,
  serviceKey: Key,
  name: Text(60),
  regionCode: RegionCode,
  pinned: z.boolean().default(false).describe('Pinned nodes are drawn on the map; the rest only appear in the per-service strip'),
  status: z.enum(STATUS),
  latencyMs: Ms.optional(),
  lossPct: Pct.optional(),
  jitterMs: Ms.optional(),
});
const EgressInput = z.strictObject({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  city: Text(40),
  org: Text(60).describe('Carrier / ISP name, e.g. AT&T'),
  asn: z.number().int().min(1).max(4_294_967_295).optional(),
  kind: z.enum(EGRESS_KINDS),
  riskScore: z.number().min(0).max(100).optional().describe('0 = clean, 100 = flagged'),
});
const RouteInput = z.strictObject({
  key: Key,
  name: Text(60),
  hops: z.array(Key).min(1).max(4).describe('Node keys from the Mac outward; the last one is where traffic exits'),
  target: z.enum(UNLOCK_SERVICES).optional().describe('What this chain is mainly for'),
  status: z.enum(STATUS),
  latencyMs: Ms.optional().describe('Whole chain. Omit when unknown; never 0 as a placeholder'),
  hopLatencyMs: z.array(Ms.nullable()).max(4).optional().describe('Per hop, same order as hops'),
  lossPct: Pct.optional(),
  jitterMs: Ms.optional(),
  egress: EgressInput.optional().describe('Checked a few times a day; omit to keep the last result'),
  unlock: z.partialRecord(z.enum(UNLOCK_SERVICES), z.enum(UNLOCK_STATUS)).optional().describe('Omit to keep the last result'),
  checks: ChecksSchema.optional().describe('Deep-check results through this chain; omit to keep the last ones'),
});

export const ProxyReportSchema = z.strictObject({
  at: z.iso.datetime({ offset: true }).optional(),
  services: z.array(ServiceInput).max(20).default([]),
  nodes: z.array(NodeInput).max(300).default([]),
  routes: z.array(RouteInput).max(30).default([]),
  env: EnvSchema.optional().describe('The Mac\'s own time zone and locale, for「环境一致」'),
  current: z.strictObject({
    routeKey: Key.nullable().describe('The chain the Mac is using right now, matched on the Mac; null when it matches none'),
    egress: EgressInput.optional().describe('Only when routeKey is null: what the unmatched current exit looks like'),
    checks: ChecksSchema.optional(),
  }).optional(),
  requestId: z.string().regex(/^pcr_[A-Za-z0-9]{6,40}$/).optional().describe('Closes a「立即检测」request'),
});
export type ProxyReport = z.infer<typeof ProxyReportSchema>;

// ---------------------------------------------------------------- rows

interface ServiceRow { owner_id: string; service_key: string; kind: Kind; name: string; region_label: string; traffic_used_bytes: number | null; traffic_total_bytes: number | null; traffic_resets_at: number | null; updated_at: number; is_demo: number }
interface NodeRow { owner_id: string; node_key: string; service_key: string; name: string; region_code: string; pinned: number; status: Status; latency_ms: number | null; loss_pct: number | null; jitter_ms: number | null; updated_at: number; is_demo: number }
interface RouteRow {
  owner_id: string; route_key: string; name: string; hops_json: string; target: UnlockService | null; status: Status; latency_ms: number | null; hop_latency_json: string | null;
  loss_pct: number | null; jitter_ms: number | null; egress_json: string | null; unlock_json: string | null; checks_json: string | null; checked_at: number | null; updated_at: number; is_demo: number;
}
interface LinkRow { owner_id: string; service_key: string; subscription_id: string | null; version: number }
type Egress = z.infer<typeof EgressInput>;

export const proxyMigration = {
  id: 'homelab_proxy_v1',
  sql: `
CREATE TABLE hl_proxy_services (
  owner_id            TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  service_key         TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('airport','vps','residential')),
  name                TEXT NOT NULL,
  region_label        TEXT NOT NULL DEFAULT '',
  traffic_used_bytes  INTEGER,
  traffic_total_bytes INTEGER,
  traffic_resets_at   INTEGER,
  updated_at          INTEGER NOT NULL,
  is_demo             INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, service_key)
);
CREATE TABLE hl_proxy_nodes (
  owner_id    TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  node_key    TEXT NOT NULL,
  service_key TEXT NOT NULL,
  name        TEXT NOT NULL,
  region_code TEXT NOT NULL,
  pinned      INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms  REAL,
  loss_pct    REAL,
  jitter_ms   REAL,
  updated_at  INTEGER NOT NULL,
  is_demo     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, node_key)
);
CREATE TABLE hl_proxy_routes (
  owner_id         TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  route_key        TEXT NOT NULL,
  name             TEXT NOT NULL,
  hops_json        TEXT NOT NULL,
  target           TEXT,
  status           TEXT NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms       REAL,
  hop_latency_json TEXT,
  loss_pct         REAL,
  jitter_ms        REAL,
  egress_json      TEXT,
  unlock_json      TEXT,
  checked_at       INTEGER,
  updated_at       INTEGER NOT NULL,
  is_demo          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, route_key)
);
-- Personal state: which 订阅 record pays for a service. Probe reports never write here.
CREATE TABLE hl_proxy_links (
  owner_id        TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  service_key     TEXT NOT NULL,
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (owner_id, service_key)
);
`,
};

export const proxyQualityMigration = {
  id: 'homelab_proxy_quality_v1',
  sql: `
ALTER TABLE hl_proxy_routes ADD COLUMN checks_json TEXT;
-- What the Mac is using right now (matched on the Mac) and its own environment.
CREATE TABLE hl_proxy_current (
  owner_id    TEXT PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
  route_key   TEXT,
  egress_json TEXT,
  checks_json TEXT,
  env_json    TEXT,
  checked_at  INTEGER,
  updated_at  INTEGER NOT NULL,
  is_demo     INTEGER NOT NULL DEFAULT 0
);
-- 「立即检测」: the owner asks, the Mac picks it up on its next poll and reports back.
CREATE TABLE hl_proxy_check_requests (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  requested_at INTEGER NOT NULL,
  picked_at    INTEGER,
  done_at      INTEGER
);
CREATE INDEX hl_proxy_check_requests_owner ON hl_proxy_check_requests(owner_id, requested_at);
`,
};

// ---------------------------------------------------------------- labels

const msLabel = (v: number | null) => (v == null ? null : `${Math.round(v)} ms`);
const pctLabel = (v: number | null) => (v == null ? null : `${Math.round(v * 10) / 10}%`);
const gbLabel = (bytes: number) => {
  const gb = bytes / GB;
  return gb >= 100 ? `${Math.round(gb)}` : `${Math.round(gb * 10) / 10}`;
};
const regionLabel = (code: string) => REGION_LABEL[code] ?? REGION_LABEL[code.slice(0, 2)] ?? code;
const parse = <T>(raw: string | null): T | null => (raw ? (JSON.parse(raw) as T) : null);
function riskLevel(score: number | undefined): RiskLevel | null {
  if (score == null) return null;
  return score < 34 ? 'low' : score < 67 ? 'medium' : 'high';
}

// ---------------------------------------------------------------- views

const PointSchema = z.object({ at: z.string(), time: z.string(), value: z.number() });
const EgressViewSchema = z.object({
  countryCode: z.string(),
  city: z.string(),
  org: z.string(),
  asn: z.number().nullable(),
  kind: z.enum(EGRESS_KINDS),
  kindLabel: z.string(),
  riskScore: z.number().nullable(),
  riskLevel: z.enum(['low', 'medium', 'high']).nullable(),
  riskLabel: z.string().nullable(),
  label: z.string().describe('洛杉矶 · AT&T · 住宅 · 风险低'),
});
const HopSchema = z.object({
  nodeKey: z.string(),
  name: z.string(),
  serviceKey: z.string(),
  serviceName: z.string(),
  kind: z.enum(KINDS),
  regionCode: z.string(),
  regionLabel: z.string(),
  latencyMs: z.number().nullable().describe('This hop alone; null when not measured'),
  latencyLabel: z.string().nullable(),
});
export const ProxyRouteViewSchema = z.object({
  key: z.string(),
  name: z.string(),
  target: z.enum(UNLOCK_SERVICES).nullable(),
  targetLabel: z.string().nullable(),
  hops: z.array(HopSchema),
  status: z.enum(STATUS),
  statusLabel: z.string(),
  latencyMs: z.number().nullable(),
  latencyLabel: z.string().nullable(),
  lossPct: z.number().nullable(),
  lossLabel: z.string().nullable(),
  jitterMs: z.number().nullable(),
  jitterLabel: z.string().nullable(),
  egress: EgressViewSchema.nullable(),
  unlock: z.array(z.object({
    service: z.enum(UNLOCK_SERVICES), label: z.string(), status: z.enum(UNLOCK_STATUS), statusLabel: z.string(),
    latencyLabel: z.string().nullable(), regionLabel: z.string().nullable(),
    tag: z.string().describe('Claude 213 ms · 美国 / Claude 跳转地区不可用'),
  })),
  quality: QualitySchema,
  current: z.boolean().describe('The Mac is using this chain right now'),
  checkedLabel: z.string().nullable().describe('When egress and unlock were last checked'),
  updatedLabel: z.string().nullable(),
  alert: z.boolean().describe('A service on this chain has an open event'),
  spark: z.array(PointSchema).describe('Last hour of chain latency, 2-minute means, at most 30 points'),
  href: z.string(),
});
const NodeViewSchema = z.object({
  key: z.string(),
  name: z.string(),
  regionCode: z.string(),
  regionLabel: z.string(),
  pinned: z.boolean(),
  status: z.enum(STATUS),
  statusLabel: z.string(),
  latencyMs: z.number().nullable(),
  latencyLabel: z.string().nullable(),
  lossPct: z.number().nullable(),
  lossLabel: z.string().nullable(),
  jitterLabel: z.string().nullable(),
  updatedLabel: z.string().nullable(),
});
export const ProxyServiceViewSchema = z.object({
  key: z.string(),
  kind: z.enum(KINDS),
  kindLabel: z.string(),
  name: z.string(),
  regionLabel: z.string(),
  traffic: z.object({ usedBytes: z.number(), totalBytes: z.number(), share: z.number().min(0).max(1), label: z.string(), resetsLabel: z.string().nullable() }).nullable(),
  renewal: z.object({ subscriptionId: z.string(), name: z.string(), nextRenewalLabel: z.string(), daysUntilRenewal: z.number().int(), label: z.string(), href: z.string() }).nullable(),
  link: z.object({ subscriptionId: z.string().nullable(), version: z.number().int().describe('If-Match for PUT …/subscription; 0 before the first link') }),
  egress: EgressViewSchema.nullable().describe('Residential services: the exit seen on the latest chain that lands here'),
  nodes: z.array(NodeViewSchema),
  counts: z.object({ ok: z.number().int(), degraded: z.number().int(), down: z.number().int() }),
  alert: z.object({ eventId: z.string(), title: z.string(), href: z.string() }).nullable(),
  updatedLabel: z.string().nullable(),
});
export const ProxyOverviewSchema = z.object({
  recommendation: z.object({ routeKey: z.string(), sentence: z.string() }).nullable().describe('Advice only; the owner switches in their own client'),
  attention: z.object({ kind: z.enum(['stale', 'event']), sentence: z.string(), href: z.string().nullable() }).nullable(),
  current: z.object({
    routeKey: z.string().nullable(),
    name: z.string().describe('Chain name, or「当前出口」when it matches no configured chain'),
    matched: z.boolean(),
    quality: QualitySchema,
    egressLabel: z.string().nullable(),
    checkedAt: z.string().nullable(),
    checkedLabel: z.string().nullable(),
  }).nullable(),
  checkRequest: z.lazy(() => CheckRequestSchema).nullable().describe('The latest「立即检测」request from the last hour'),
  routes: z.array(ProxyRouteViewSchema),
  services: z.array(ProxyServiceViewSchema),
  updatedAt: z.string().nullable(),
  updatedLabel: z.string().nullable(),
  stale: z.boolean(),
  demo: z.boolean(),
});

export const CheckRequestSchema = z.object({
  id: z.string(),
  state: z.enum(['waiting', 'running', 'done', 'expired']),
  stateLabel: z.string(),
  requestedAt: z.string(),
  doneLabel: z.string().nullable(),
});
type CheckRequestRow = { id: string; owner_id: string; requested_at: number; picked_at: number | null; done_at: number | null };
/** A request nobody picked up in this long means the Mac is not polling. */
const REQUEST_EXPIRES_MS = 10 * 60_000;

function requestView(r: CheckRequestRow, now: number): z.infer<typeof CheckRequestSchema> {
  const state = r.done_at ? 'done' : r.picked_at ? 'running' : now - r.requested_at > REQUEST_EXPIRES_MS ? 'expired' : 'waiting';
  const label = { waiting: '已请求，等 Mac 接手', running: 'Mac 正在检测', done: '检测完成', expired: 'Mac 没有接手，可能已离线' }[state];
  return { id: r.id, state, stateLabel: label, requestedAt: sampleTimestamp(r.requested_at), doneLabel: r.done_at ? secondsAgoLabel(r.done_at, now) : null };
}

const OPENAI_BLOCKED = new Set(['CN', 'HK', 'MO', 'RU', 'IR', 'KP', 'SY', 'CU', 'BY', 'VE']);
/** Merge the plain unlock verdicts with the richer deep-check results into one tag per service. */
function unlockView(unlock: Partial<Record<UnlockService, UnlockStatus>>, c: Checks | null) {
  const rich: Partial<Record<UnlockService, { status: UnlockStatus; ms?: number; cc?: string; why?: string }>> = {};
  if (c?.claude) rich.claude = { status: c.claude.reachable && !c.claude.regionBlocked ? 'ok' : 'blocked', ms: c.claude.latencyMs, cc: c.claude.countryCode,
    why: !c.claude.reachable ? '连不上' : c.claude.regionBlocked ? '跳转地区不可用' : undefined };
  if (c?.chatgpt) {
    const blocked = !c.chatgpt.reachable || (!!c.chatgpt.countryCode && OPENAI_BLOCKED.has(c.chatgpt.countryCode));
    rich.chatgpt = { status: blocked ? 'blocked' : 'ok', ms: c.chatgpt.latencyMs, cc: c.chatgpt.countryCode, why: !c.chatgpt.reachable ? '连不上' : blocked ? '地区不支持' : undefined };
  }
  return UNLOCK_SERVICES.filter((s) => unlock[s] || rich[s]).map((s) => {
    const r = rich[s];
    const status = r?.status ?? unlock[s]!;
    const latencyLabel = r?.ms != null && status === 'ok' ? msLabel(r.ms) : null;
    const region = countryLabel(r?.cc);
    const tag = status === 'ok' ? (latencyLabel ? [`${UNLOCK_LABEL[s]} ${latencyLabel}`, region].filter(Boolean).join(' · ') : `${UNLOCK_LABEL[s]} 可用`)
      : status === 'blocked' ? `${UNLOCK_LABEL[s]} ${r?.why ?? '不可用'}` : `${UNLOCK_LABEL[s]} 未检测`;
    return { service: s, label: UNLOCK_LABEL[s], status, statusLabel: UNLOCK_STATUS_LABEL[status], latencyLabel, regionLabel: region, tag };
  });
}

function egressView(e: Egress | null): z.infer<typeof EgressViewSchema> | null {
  if (!e) return null;
  const level = riskLevel(e.riskScore);
  return {
    countryCode: e.countryCode,
    city: e.city,
    org: e.org,
    asn: e.asn ?? null,
    kind: e.kind,
    kindLabel: EGRESS_KIND_LABEL[e.kind],
    riskScore: e.riskScore ?? null,
    riskLevel: level,
    riskLabel: level ? RISK_LABEL[level] : null,
    label: [e.city, e.org, EGRESS_KIND_LABEL[e.kind], level ? RISK_LABEL[level] : null].filter(Boolean).join(' · '),
  };
}

function spark(ctx: AppContext, ownerId: string, series: string, until: number) {
  const bucket = 2 * 60_000;
  return ctx.db
    .all<{ ts: number; value: number }>(
      'SELECT MAX(ts) AS ts, AVG(value) AS value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts >= ? GROUP BY CAST(ts / ? AS INTEGER) ORDER BY ts',
      [ownerId, series, until - 60 * 60_000, bucket],
    )
    .map((p) => ({ at: sampleTimestamp(p.ts), time: hhmm(bjParts(p.ts).minuteOfDay), value: Math.round(p.value * 10) / 10 }))
    .slice(-30);
}

/** `proxy:<serviceKey>:<slot>`; service keys may themselves contain ':'. */
const fingerprintService = (fp: string) => fp.slice('proxy:'.length, fp.lastIndexOf(':'));

function openEvents(ctx: AppContext, ownerId: string): Map<string, EventRow> {
  const rows = ctx.db.all<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? AND status = 'firing' AND fingerprint LIKE 'proxy:%' ORDER BY started_at`, [ownerId]);
  const bySvc = new Map<string, EventRow>();
  for (const e of rows) {
    const svc = fingerprintService(e.fingerprint);
    if (!bySvc.has(svc)) bySvc.set(svc, e);
  }
  return bySvc;
}

type CurrentRow = { owner_id: string; route_key: string | null; egress_json: string | null; checks_json: string | null; env_json: string | null; checked_at: number | null; updated_at: number; is_demo: number };
interface Snapshot { services: Map<string, ServiceRow>; nodes: Map<string, NodeRow>; routes: RouteRow[]; open: Map<string, EventRow>; current: CurrentRow | undefined; env: Env | null; now: number }

function snapshot(ctx: AppContext, ownerId: string): Snapshot {
  return {
    services: new Map(ctx.db.all<ServiceRow>('SELECT * FROM hl_proxy_services WHERE owner_id = ? ORDER BY rowid', [ownerId]).map((s) => [s.service_key, s])),
    nodes: new Map(ctx.db.all<NodeRow>('SELECT * FROM hl_proxy_nodes WHERE owner_id = ? ORDER BY rowid', [ownerId]).map((n) => [n.node_key, n])),
    routes: ctx.db.all<RouteRow>('SELECT * FROM hl_proxy_routes WHERE owner_id = ? ORDER BY rowid', [ownerId]),
    open: openEvents(ctx, ownerId),
    ...(() => {
      const current = ctx.db.get<CurrentRow>('SELECT * FROM hl_proxy_current WHERE owner_id = ?', [ownerId]);
      return { current, env: parse<Env>(current?.env_json ?? null) };
    })(),
    now: ctx.clock.now(),
  };
}

function routeQuality(snap: Snapshot, r: RouteRow) {
  const e = parse<Egress>(r.egress_json);
  return scoreQuality({
    egress: e,
    checks: parse<Checks>(r.checks_json),
    unlock: parse<Record<string, string>>(r.unlock_json),
    measured: { status: r.status, latencyMs: r.latency_ms, lossPct: r.loss_pct, jitterMs: r.jitter_ms },
    env: snap.env,
    at: snap.now,
  });
}

function routeView(ctx: AppContext, snap: Snapshot, r: RouteRow): z.infer<typeof ProxyRouteViewSchema> {
  const hopKeys = parse<string[]>(r.hops_json) ?? [];
  const hopMs = parse<Array<number | null>>(r.hop_latency_json) ?? [];
  const unlock = parse<Partial<Record<UnlockService, UnlockStatus>>>(r.unlock_json) ?? {};
  const hops = hopKeys.map((k, i) => {
    const n = snap.nodes.get(k);
    const svc = n ? snap.services.get(n.service_key) : undefined;
    const ms = hopMs[i] ?? null;
    return {
      nodeKey: k,
      name: n?.name ?? k,
      serviceKey: n?.service_key ?? '',
      serviceName: svc?.name ?? '',
      kind: svc?.kind ?? 'airport',
      regionCode: n?.region_code ?? '',
      regionLabel: n ? regionLabel(n.region_code) : '',
      latencyMs: ms,
      latencyLabel: msLabel(ms),
    };
  });
  return {
    key: r.route_key,
    name: r.name,
    target: r.target,
    targetLabel: r.target ? UNLOCK_LABEL[r.target] : null,
    hops,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status],
    latencyMs: r.latency_ms,
    latencyLabel: msLabel(r.latency_ms),
    lossPct: r.loss_pct,
    lossLabel: pctLabel(r.loss_pct),
    jitterMs: r.jitter_ms,
    jitterLabel: msLabel(r.jitter_ms),
    egress: egressView(parse<Egress>(r.egress_json)),
    unlock: unlockView(unlock, parse<Checks>(r.checks_json)),
    quality: routeQuality(snap, r),
    current: snap.current?.route_key === r.route_key,
    checkedLabel: secondsAgoLabel(r.checked_at, snap.now),
    updatedLabel: secondsAgoLabel(r.updated_at, snap.now),
    alert: hops.some((h) => snap.open.has(h.serviceKey)),
    spark: spark(ctx, r.owner_id, `route:${r.route_key}:latency_ms`, r.updated_at),
    href: `/routes?route=${encodeURIComponent(r.route_key)}`,
  };
}

function nodeView(n: NodeRow, now: number): z.infer<typeof NodeViewSchema> {
  return {
    key: n.node_key,
    name: n.name,
    regionCode: n.region_code,
    regionLabel: regionLabel(n.region_code),
    pinned: n.pinned === 1,
    status: n.status,
    statusLabel: STATUS_LABEL[n.status],
    latencyMs: n.latency_ms,
    latencyLabel: msLabel(n.latency_ms),
    lossPct: n.loss_pct,
    lossLabel: pctLabel(n.loss_pct),
    jitterLabel: msLabel(n.jitter_ms),
    updatedLabel: secondsAgoLabel(n.updated_at, now),
  };
}

function linkedSubscription(ctx: AppContext, ownerId: string, serviceKey: string) {
  const link = ctx.db.get<LinkRow>('SELECT * FROM hl_proxy_links WHERE owner_id = ? AND service_key = ?', [ownerId, serviceKey]);
  if (!link?.subscription_id) return { link, sub: null };
  const row = ctx.db.get<Parameters<typeof subscriptionView>[1]>('SELECT * FROM subscriptions WHERE id = ? AND owner_id = ?', [link.subscription_id, ownerId]);
  return { link, sub: row ? subscriptionView(ctx, row) : null };
}

/** Latest exit seen on any chain that lands on this service. */
function landingEgress(snap: Snapshot, serviceKey: string): Egress | null {
  let best: { at: number; e: Egress } | null = null;
  for (const r of snap.routes) {
    const hops = parse<string[]>(r.hops_json) ?? [];
    const last = snap.nodes.get(hops.at(-1) ?? '');
    const e = parse<Egress>(r.egress_json);
    if (last?.service_key === serviceKey && e && (!best || (r.checked_at ?? 0) > best.at)) best = { at: r.checked_at ?? 0, e };
  }
  return best?.e ?? null;
}

function serviceView(ctx: AppContext, snap: Snapshot, s: ServiceRow): z.infer<typeof ProxyServiceViewSchema> {
  const nodes = [...snap.nodes.values()].filter((n) => n.service_key === s.service_key);
  const counts = { ok: 0, degraded: 0, down: 0 };
  for (const n of nodes) counts[n.status]++;
  const { link, sub } = linkedSubscription(ctx, s.owner_id, s.service_key);
  const traffic = s.traffic_total_bytes
    ? {
        usedBytes: s.traffic_used_bytes ?? 0,
        totalBytes: s.traffic_total_bytes,
        share: Math.min(1, (s.traffic_used_bytes ?? 0) / s.traffic_total_bytes),
        label: `${gbLabel(s.traffic_used_bytes ?? 0)} / ${gbLabel(s.traffic_total_bytes)} GB`,
        resetsLabel: s.traffic_resets_at ? `${bjParts(s.traffic_resets_at).month} 月 ${bjParts(s.traffic_resets_at).day} 日重置` : null,
      }
    : null;
  const ev = snap.open.get(s.service_key);
  return {
    key: s.service_key,
    kind: s.kind,
    kindLabel: KIND_LABEL[s.kind],
    name: s.name,
    regionLabel: s.region_label,
    traffic,
    renewal: sub
      ? {
          subscriptionId: sub.id,
          name: sub.name,
          nextRenewalLabel: sub.nextRenewalLabel,
          daysUntilRenewal: sub.daysUntilRenewal,
          label: sub.daysUntilRenewal === 0 ? '今天到期' : sub.daysUntilRenewal > 0 ? `${sub.nextRenewalLabel}到期` : '已过期',
          href: sub.href,
        }
      : null,
    link: { subscriptionId: link?.subscription_id ?? null, version: link?.version ?? 0 },
    egress: s.kind === 'residential' ? egressView(landingEgress(snap, s.service_key)) : null,
    nodes: nodes.map((n) => nodeView(n, snap.now)),
    counts,
    alert: ev ? { eventId: ev.id, title: ev.title, href: `/events/${ev.id}` } : null,
    updatedLabel: secondsAgoLabel(s.updated_at, snap.now),
  };
}

/** Lowest-cost healthy chain. Advice only — the owner switches in their own client. */
/** Best chain: highest quality score among chains that work and can reach the main target; ties go to the faster one. */
function recommend(snap: Snapshot, scores: Map<string, number | null>): { route: RouteRow; target: UnlockService | null } | null {
  const routes = snap.routes;
  const targets = routes.map((r) => r.target).filter((t): t is UnlockService => !!t);
  const target = targets.length ? targets.sort((a, b) => targets.filter((t) => t === b).length - targets.filter((t) => t === a).length)[0]! : null;
  const cost = (r: RouteRow) => (r.latency_ms ?? 1e6) + (r.loss_pct ?? 0) * 20 + (r.jitter_ms ?? 0) * 2;
  const blocked = (r: RouteRow) => !!target && (parse<Record<string, string>>(r.unlock_json)?.[target] === 'blocked'
    || (target === 'claude' && (() => { const c = parse<Checks>(r.checks_json)?.claude; return !!c && (!c.reachable || c.regionBlocked); })()));
  const pool = routes.filter((r) => r.status !== 'down' && r.latency_ms != null && !blocked(r));
  const score = (r: RouteRow) => scores.get(r.route_key) ?? -1;
  const best = [...pool].sort((a, b) => score(b) - score(a) || (a.status === b.status ? cost(a) - cost(b) : a.status === 'ok' ? -1 : 1))[0];
  return best ? { route: best, target } : null;
}

function recommendationSentence(rec: { route: RouteRow; target: UnlockService | null } | null, cur: RouteRow | undefined, scores: Map<string, number | null>): string | null {
  if (!rec) return null;
  const pts = (r: RouteRow) => (scores.get(r.route_key) != null ? ` · ${scores.get(r.route_key)} 分` : ` · ${msLabel(r.latency_ms)}`);
  if (cur && cur.route_key === rec.route.route_key) return `当前在用 ${cur.name}${pts(cur)}，也是此刻最稳的`;
  if (cur) return `当前在用 ${cur.name}${pts(cur)}，${rec.route.name} 更稳${pts(rec.route)}`;
  return `${rec.target ? `访问 ${UNLOCK_LABEL[rec.target]} ` : ''}此刻最稳：${rec.route.name}${pts(rec.route)}`;
}

function currentView(snap: Snapshot): z.infer<typeof ProxyOverviewSchema>['current'] {
  const c = snap.current;
  if (!c) return null;
  const at = c.checked_at ?? c.updated_at;
  const base = { checkedAt: sampleTimestamp(at), checkedLabel: secondsAgoLabel(at, snap.now) };
  const route = c.route_key ? snap.routes.find((r) => r.route_key === c.route_key) : undefined;
  if (route) {
    return { routeKey: route.route_key, name: route.name, matched: true, quality: routeQuality(snap, route), egressLabel: egressView(parse<Egress>(route.egress_json))?.label ?? null, ...base };
  }
  const egress = parse<Egress>(c.egress_json);
  return {
    routeKey: null,
    name: '当前出口',
    matched: false,
    quality: scoreQuality({ egress, checks: parse<Checks>(c.checks_json), measured: null, env: snap.env, at: snap.now }),
    egressLabel: egressView(egress)?.label ?? null,
    ...base,
  };
}

/** 「10 分钟前」reads on its own; a clock time like「15:15」needs 「的」after it. */
const staleSentence = (when: string) => `Mac 已离线，显示的是 ${when}${when.endsWith('前') ? '' : ' '}的情况`;

export function proxyOverview(ctx: AppContext, ownerId: string): z.infer<typeof ProxyOverviewSchema> {
  const snap = snapshot(ctx, ownerId);
  const latest = Math.max(0, ...snap.routes.map((r) => r.updated_at), ...[...snap.services.values()].map((s) => s.updated_at));
  const demo = snap.routes.some((r) => r.is_demo === 1) || [...snap.services.values()].some((s) => s.is_demo === 1);
  const stale = latest > 0 && !demo && snap.now - latest > PROXY_STALE_AFTER_MS;
  const scores = new Map(snap.routes.map((r) => [r.route_key, routeQuality(snap, r).score]));
  const rec = recommend(snap, scores);
  const cur = snap.current?.route_key ? snap.routes.find((r) => r.route_key === snap.current!.route_key) : undefined;
  const lastRequest = ctx.db.get<CheckRequestRow>('SELECT * FROM hl_proxy_check_requests WHERE owner_id = ? AND requested_at >= ? ORDER BY requested_at DESC LIMIT 1', [ownerId, snap.now - 60 * 60_000]);
  const firstEvent = [...snap.open.values()][0];
  const attention = stale
    ? { kind: 'stale' as const, sentence: staleSentence(secondsAgoLabel(latest, snap.now)!), href: null }
    : firstEvent
      ? { kind: 'event' as const, sentence: firstEvent.title, href: `/events/${firstEvent.id}` }
      : null;
  return {
    recommendation: rec ? { routeKey: rec.route.route_key, sentence: recommendationSentence(rec, cur, scores)! } : null,
    attention,
    current: currentView(snap),
    checkRequest: lastRequest ? requestView(lastRequest, snap.now) : null,
    routes: snap.routes.map((r) => routeView(ctx, snap, r)),
    services: [...snap.services.values()].map((s) => serviceView(ctx, snap, s)),
    updatedAt: latest ? sampleTimestamp(latest) : null,
    updatedLabel: latest ? secondsAgoLabel(latest, snap.now) : null,
    stale,
    demo,
  };
}

// ---------------------------------------------------------------- events

function signal(ctx: AppContext, ownerId: string, s: ServiceRow, slot: 'egress' | 'traffic' | 'renewal', at: number, firing: { title: string; summary: string; current?: string } | null, resolvedSummary: string) {
  const fingerprint = `proxy:${s.service_key}:${slot}`;
  const metric = { egress: '出口纯净度', traffic: '剩余流量', renewal: '到期' }[slot];
  applyEventSignal(ctx, ownerId, firing
    ? { fingerprint, source: 'proxy', status: 'firing', at, title: firing.title, service: s.name, metric, summary: firing.summary, currentLabel: firing.current ?? null }
    : { fingerprint, source: 'proxy', status: 'resolved', at, title: s.name, service: s.name, metric, summary: resolvedSummary });
}

/** Residential exit turned datacenter, got risky, or left its city; traffic nearly used; renewal close. */
export function evaluateProxySignals(ctx: AppContext, ownerId: string, at: number): void {
  const snap = snapshot(ctx, ownerId);
  for (const s of snap.services.values()) {
    if (s.is_demo) continue;
    if (s.kind === 'residential') {
      const e = landingEgress(snap, s.service_key);
      if (e) {
        const level = riskLevel(e.riskScore);
        const reasons = [
          e.kind !== 'residential' ? `被识别为${EGRESS_KIND_LABEL[e.kind]} IP` : null,
          level && level !== 'low' ? `${RISK_LABEL[level]}` : null,
          s.region_label && e.city !== s.region_label ? `出口在${e.city}，不在${s.region_label}` : null,
        ].filter((x): x is string => !!x);
        signal(ctx, ownerId, s, 'egress', at,
          reasons.length ? { title: `${s.name} ${reasons[0]}`, summary: `${s.name}：${reasons.join('，')}`, current: egressView(e)!.label } : null,
          `${s.name} 出口恢复为住宅 IP`);
      }
    }
    if (s.traffic_total_bytes) {
      const share = (s.traffic_used_bytes ?? 0) / s.traffic_total_bytes;
      const left = Math.max(0, Math.round(((s.traffic_total_bytes - (s.traffic_used_bytes ?? 0)) * 100) / s.traffic_total_bytes));
      signal(ctx, ownerId, s, 'traffic', at,
        share >= TRAFFIC_WARN_SHARE ? { title: `${s.name} 流量只剩 ${left}%`, summary: `已用 ${gbLabel(s.traffic_used_bytes ?? 0)} / ${gbLabel(s.traffic_total_bytes)} GB`, current: `剩余 ${left}%` } : null,
        `${s.name} 流量已重置或充足`);
    }
    const { sub } = linkedSubscription(ctx, ownerId, s.service_key);
    const due = sub && sub.active && sub.daysUntilRenewal <= RENEWAL_WARN_DAYS;
    signal(ctx, ownerId, s, 'renewal', at,
      due ? { title: sub.daysUntilRenewal <= 0 ? `${s.name} 今天到期` : `${s.name} ${sub.daysUntilRenewal} 天后到期`, summary: `${sub.name} · ${sub.nextRenewalLabel}`, current: sub.nextRenewalLabel } : null,
      `${s.name} 到期提醒已解除`);
  }
}

// ---------------------------------------------------------------- ingest

export function applyProxyReport(ctx: AppContext, ownerId: string, body: ProxyReport, t: number): number {
  const known = new Set([...body.nodes.map((n) => n.key), ...ctx.db.all<{ node_key: string }>('SELECT node_key FROM hl_proxy_nodes WHERE owner_id = ? AND is_demo = 0', [ownerId]).map((n) => n.node_key)]);
  const services = new Set([...body.services.map((s) => s.key), ...ctx.db.all<{ service_key: string }>('SELECT service_key FROM hl_proxy_services WHERE owner_id = ? AND is_demo = 0', [ownerId]).map((s) => s.service_key)]);
  for (const n of body.nodes) if (!services.has(n.serviceKey)) throw Errors.validation({ field: 'nodes.serviceKey', message: `未知服务 ${n.serviceKey}` });
  for (const r of body.routes) {
    for (const h of r.hops) if (!known.has(h)) throw Errors.validation({ field: 'routes.hops', message: `未知节点 ${h}` });
    if (r.hopLatencyMs && r.hopLatencyMs.length !== r.hops.length) throw Errors.validation({ field: 'routes.hopLatencyMs', message: '与 hops 数量不一致' });
  }
  if (body.current?.routeKey) {
    const routes = new Set([...body.routes.map((r) => r.key), ...ctx.db.all<{ route_key: string }>('SELECT route_key FROM hl_proxy_routes WHERE owner_id = ? AND is_demo = 0', [ownerId]).map((r) => r.route_key)]);
    if (!routes.has(body.current.routeKey)) throw Errors.validation({ field: 'current.routeKey', message: `未知链路 ${body.current.routeKey}` });
  }

  if (body.services.length + body.nodes.length + body.routes.length > 0) {
    // First real report replaces the demo map wholesale.
    for (const r of ctx.db.all<{ route_key: string }>('SELECT route_key FROM hl_proxy_routes WHERE owner_id = ? AND is_demo = 1', [ownerId])) {
      ctx.db.run(`DELETE FROM hl_samples WHERE owner_id = ? AND series LIKE ?`, [ownerId, `route:${r.route_key}:%`]);
    }
    for (const n of ctx.db.all<{ node_key: string }>('SELECT node_key FROM hl_proxy_nodes WHERE owner_id = ? AND is_demo = 1', [ownerId])) {
      ctx.db.run(`DELETE FROM hl_samples WHERE owner_id = ? AND series LIKE ?`, [ownerId, `node:${n.node_key}:%`]);
    }
    for (const table of ['hl_proxy_routes', 'hl_proxy_nodes', 'hl_proxy_services', 'hl_proxy_current']) ctx.db.run(`DELETE FROM ${table} WHERE owner_id = ? AND is_demo = 1`, [ownerId]);
  }

  const isLatest = (table: string, col: string, key: string) => {
    const prev = ctx.db.get<{ updated_at: number }>(`SELECT updated_at FROM ${table} WHERE owner_id = ? AND ${col} = ?`, [ownerId, key]);
    return !prev || t >= prev.updated_at;
  };

  for (const s of body.services) {
    if (!isLatest('hl_proxy_services', 'service_key', s.key)) continue;
    ctx.db.run(
      `INSERT INTO hl_proxy_services (owner_id, service_key, kind, name, region_label, traffic_used_bytes, traffic_total_bytes, traffic_resets_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, service_key) DO UPDATE SET kind = excluded.kind, name = excluded.name, region_label = excluded.region_label,
         traffic_used_bytes = COALESCE(excluded.traffic_used_bytes, traffic_used_bytes), traffic_total_bytes = COALESCE(excluded.traffic_total_bytes, traffic_total_bytes),
         traffic_resets_at = CASE WHEN excluded.traffic_total_bytes IS NULL THEN traffic_resets_at ELSE excluded.traffic_resets_at END, updated_at = excluded.updated_at`,
      [ownerId, s.key, s.kind, s.name, s.regionLabel ?? '', s.traffic?.usedBytes ?? null, s.traffic?.totalBytes ?? null, s.traffic?.resetsAt ? Date.parse(s.traffic.resetsAt) : null, t],
    );
  }

  for (const n of body.nodes) {
    if (isLatest('hl_proxy_nodes', 'node_key', n.key)) {
      ctx.db.run(
        `INSERT INTO hl_proxy_nodes (owner_id, node_key, service_key, name, region_code, pinned, status, latency_ms, loss_pct, jitter_ms, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id, node_key) DO UPDATE SET service_key = excluded.service_key, name = excluded.name, region_code = excluded.region_code, pinned = excluded.pinned,
           status = excluded.status, latency_ms = excluded.latency_ms, loss_pct = excluded.loss_pct, jitter_ms = excluded.jitter_ms, updated_at = excluded.updated_at`,
        [ownerId, n.key, n.serviceKey, n.name, n.regionCode, n.pinned ? 1 : 0, n.status, n.latencyMs ?? null, n.lossPct ?? null, n.jitterMs ?? null, t],
      );
    }
    if (n.latencyMs != null) addSamples(ctx, ownerId, `node:${n.key}:latency_ms`, [{ at: t, value: n.latencyMs }]);
  }

  for (const r of body.routes) {
    if (isLatest('hl_proxy_routes', 'route_key', r.key)) {
      const checked = r.egress || r.unlock || r.checks ? t : null;
      ctx.db.run(
        `INSERT INTO hl_proxy_routes (owner_id, route_key, name, hops_json, target, status, latency_ms, hop_latency_json, loss_pct, jitter_ms, egress_json, unlock_json, checks_json, checked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id, route_key) DO UPDATE SET name = excluded.name, hops_json = excluded.hops_json, target = excluded.target, status = excluded.status,
           latency_ms = excluded.latency_ms, hop_latency_json = excluded.hop_latency_json, loss_pct = excluded.loss_pct, jitter_ms = excluded.jitter_ms,
           egress_json = COALESCE(excluded.egress_json, egress_json), unlock_json = COALESCE(excluded.unlock_json, unlock_json), checks_json = COALESCE(excluded.checks_json, checks_json),
           checked_at = COALESCE(excluded.checked_at, checked_at), updated_at = excluded.updated_at`,
        [ownerId, r.key, r.name, JSON.stringify(r.hops), r.target ?? null, r.status, r.latencyMs ?? null, r.hopLatencyMs ? JSON.stringify(r.hopLatencyMs) : null,
          r.lossPct ?? null, r.jitterMs ?? null, r.egress ? JSON.stringify(r.egress) : null, r.unlock ? JSON.stringify(r.unlock) : null, r.checks ? JSON.stringify(r.checks) : null, checked, t],
      );
    }
    if (r.latencyMs != null) addSamples(ctx, ownerId, `route:${r.key}:latency_ms`, [{ at: t, value: r.latencyMs }]);
    if (r.lossPct != null) addSamples(ctx, ownerId, `route:${r.key}:loss_pct`, [{ at: t, value: r.lossPct }]);
    if (r.jitterMs != null) addSamples(ctx, ownerId, `route:${r.key}:jitter_ms`, [{ at: t, value: r.jitterMs }]);
  }

  const prevCurrent = ctx.db.get<{ updated_at: number; is_demo: number }>('SELECT updated_at, is_demo FROM hl_proxy_current WHERE owner_id = ?', [ownerId]);
  if ((body.current || body.env) && (!prevCurrent || prevCurrent.is_demo === 1 || t >= prevCurrent.updated_at)) {
    const c = body.current;
    ctx.db.run(
      `INSERT INTO hl_proxy_current (owner_id, route_key, egress_json, checks_json, env_json, checked_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id) DO UPDATE SET
         route_key = CASE WHEN ? THEN excluded.route_key ELSE route_key END,
         egress_json = CASE WHEN ? THEN excluded.egress_json ELSE egress_json END,
         checks_json = CASE WHEN ? THEN excluded.checks_json ELSE checks_json END,
         env_json = COALESCE(excluded.env_json, env_json),
         checked_at = CASE WHEN ? THEN excluded.checked_at ELSE checked_at END,
         updated_at = excluded.updated_at, is_demo = 0`,
      [ownerId, c?.routeKey ?? null, c?.egress ? JSON.stringify(c.egress) : null, c?.checks ? JSON.stringify(c.checks) : null, body.env ? JSON.stringify(body.env) : null, c ? t : null, t,
        c ? 1 : 0, c ? 1 : 0, c ? 1 : 0, c ? 1 : 0],
    );
  }
  if (body.requestId) {
    ctx.db.run('UPDATE hl_proxy_check_requests SET picked_at = COALESCE(picked_at, ?), done_at = ? WHERE id = ? AND owner_id = ? AND done_at IS NULL', [t, ctx.clock.now(), body.requestId, ownerId]);
  }

  evaluateProxySignals(ctx, ownerId, t);
  ctx.events.record(ownerId, 'homelab.proxy', 'proxy', 'all');
  return body.services.length + body.nodes.length + body.routes.length;
}

/** The Mac's poll: hand over the open「立即检测」request, if any, and mark it picked up. */
export function takePendingCheck(ctx: AppContext, ownerId: string): { id: string } | null {
  const now = ctx.clock.now();
  const r = ctx.db.get<CheckRequestRow>(
    'SELECT * FROM hl_proxy_check_requests WHERE owner_id = ? AND done_at IS NULL AND requested_at >= ? ORDER BY requested_at DESC LIMIT 1',
    [ownerId, now - REQUEST_EXPIRES_MS],
  );
  if (!r) return null;
  if (!r.picked_at) {
    ctx.db.run('UPDATE hl_proxy_check_requests SET picked_at = ? WHERE id = ?', [now, r.id]);
    ctx.events.record(ownerId, 'homelab.proxy', 'proxy', 'check-request');
  }
  return { id: r.id };
}

/** Renewal windows move with the calendar, not with reports. */
export function sweepProxy(ctx: AppContext): void {
  const now = ctx.clock.now();
  for (const { owner_id } of ctx.db.all<{ owner_id: string }>('SELECT DISTINCT owner_id FROM hl_proxy_services WHERE is_demo = 0')) evaluateProxySignals(ctx, owner_id, now);
}

// ---------------------------------------------------------------- owner routes

const RANGES = { '1h': { span: 60 * 60_000, bucket: 0 }, '24h': { span: 24 * 60 * 60_000, bucket: 10 * 60_000 }, '7d': { span: 7 * 24 * 60 * 60_000, bucket: 60 * 60_000 } } as const;
const RangeSchema = z.enum(['1h', '24h', '7d']);
const KeyParams = z.object({ key: Key });

function rangeSeries(ctx: AppContext, ownerId: string, series: string, until: number, range: keyof typeof RANGES) {
  const { span, bucket } = RANGES[range];
  const start = until - span;
  if (!bucket) {
    return ctx.db
      .all<{ ts: number; value: number }>('SELECT ts, value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts >= ? ORDER BY ts', [ownerId, series, start])
      .map((p) => ({ at: sampleTimestamp(p.ts), time: hhmm(bjParts(p.ts).minuteOfDay), value: p.value }));
  }
  const since = Math.ceil(start / bucket) * bucket;
  return ctx.db
    .all<{ ts: number; value: number }>(
      'SELECT MAX(ts) AS ts, AVG(value) AS value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts >= ? GROUP BY CAST(ts / ? AS INTEGER) ORDER BY ts',
      [ownerId, series, since, bucket],
    )
    .map((p) => ({ at: sampleTimestamp(p.ts), time: hhmm(bjParts(p.ts).minuteOfDay), value: Math.round(p.value * 10) / 10 }));
}

export function registerProxyRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/homelab/proxy', {
    schema: {
      tags: ['homelab'],
      summary: '路由与代理（39）：机场、VPS、住宅 IP 与链路状态。只读，不含任何 IP、地址或订阅链接；推荐链路只是建议',
      response: { 200: ProxyOverviewSchema, ...errorResponses },
    },
    handler: async (req) => proxyOverview(ctx, req.ownerId),
  });

  r.get('/v1/homelab/proxy/routes/:key', {
    schema: {
      tags: ['homelab'],
      summary: '链路详情（39 抽屉）：逐跳延迟、延迟/丢包曲线（1h 原始点 / 24h 10 分钟均值 / 7d 1 小时均值）、出口、解锁、途经服务与相关事件',
      params: KeyParams,
      querystring: z.object({ range: RangeSchema.default('1h') }),
      response: {
        200: ProxyRouteViewSchema.extend({
          range: RangeSchema,
          latencySeries: z.array(PointSchema),
          lossSeries: z.array(PointSchema),
          services: z.array(ProxyServiceViewSchema),
          events: z.array(EventSummarySchema),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const snap = snapshot(ctx, req.ownerId);
      const row = snap.routes.find((x) => x.route_key === req.params.key);
      if (!row) throw Errors.notFound('链路');
      const view = routeView(ctx, snap, row);
      const svcKeys = [...new Set(view.hops.map((h) => h.serviceKey).filter(Boolean))];
      const events = ctx.db
        .all<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? AND source = 'proxy' ORDER BY status = 'firing' DESC, started_at DESC`, [req.ownerId])
        .filter((e) => svcKeys.includes(fingerprintService(e.fingerprint)))
        .slice(0, 10);
      return {
        ...view,
        range: req.query.range,
        latencySeries: rangeSeries(ctx, req.ownerId, `route:${row.route_key}:latency_ms`, row.updated_at, req.query.range),
        lossSeries: rangeSeries(ctx, req.ownerId, `route:${row.route_key}:loss_pct`, row.updated_at, req.query.range),
        services: svcKeys.flatMap((k) => (snap.services.get(k) ? [serviceView(ctx, snap, snap.services.get(k)!)] : [])),
        events: events.map((e) => eventSummary(ctx, e)),
      };
    },
  });

  r.get('/v1/homelab/proxy/nodes/:key', {
    schema: {
      tags: ['homelab'],
      summary: '节点详情（39 抽屉）：单个机场节点或落地节点的延迟曲线',
      params: KeyParams,
      querystring: z.object({ range: RangeSchema.default('1h') }),
      response: { 200: NodeViewSchema.extend({ serviceKey: z.string(), serviceName: z.string(), range: RangeSchema, latencySeries: z.array(PointSchema) }), ...errorResponses },
    },
    handler: async (req) => {
      const snap = snapshot(ctx, req.ownerId);
      const n = snap.nodes.get(req.params.key);
      if (!n) throw Errors.notFound('节点');
      return {
        ...nodeView(n, snap.now),
        serviceKey: n.service_key,
        serviceName: snap.services.get(n.service_key)?.name ?? '',
        range: req.query.range,
        latencySeries: rangeSeries(ctx, req.ownerId, `node:${n.node_key}:latency_ms`, n.updated_at, req.query.range),
      };
    },
  });

  r.post('/v1/homelab/proxy/check-requests', {
    schema: {
      tags: ['homelab'],
      summary: '立即检测：请 Mac 测速程序在下一次轮询（约 1 分钟内）做一次完整检测。只是测量，不改任何代理设置；已有未完成的请求时返回它',
      response: { 200: CheckRequestSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const now = ctx.clock.now();
        const open = ctx.db.get<CheckRequestRow>(
          'SELECT * FROM hl_proxy_check_requests WHERE owner_id = ? AND done_at IS NULL AND requested_at >= ? ORDER BY requested_at DESC LIMIT 1',
          [req.ownerId, now - REQUEST_EXPIRES_MS],
        );
        if (open) return requestView(open, now);
        const id = newId('pcr');
        ctx.db.run('INSERT INTO hl_proxy_check_requests (id, owner_id, requested_at) VALUES (?, ?, ?)', [id, req.ownerId, now]);
        ctx.events.record(req.ownerId, 'homelab.proxy', 'proxy', 'check-request');
        return requestView(ctx.db.get<CheckRequestRow>('SELECT * FROM hl_proxy_check_requests WHERE id = ?', [id])!, now);
      }),
  });

  r.put('/v1/homelab/proxy/services/:key/subscription', {
    schema: {
      tags: ['homelab'],
      summary: '把代理服务关联到「订阅」记录（到期以订阅为准）。只改关联，不改订阅本身。If-Match = link.version',
      params: KeyParams,
      body: z.object({ subscriptionId: z.string().min(1).nullable() }),
      response: { 200: ProxyServiceViewSchema, ...errorResponses },
    },
    handler: async (req, reply) =>
      ctx.db.tx(() => {
        const svc = ctx.db.get<ServiceRow>('SELECT * FROM hl_proxy_services WHERE owner_id = ? AND service_key = ?', [req.ownerId, req.params.key]);
        if (!svc) throw Errors.notFound('代理服务');
        const cur = ctx.db.get<LinkRow>('SELECT * FROM hl_proxy_links WHERE owner_id = ? AND service_key = ?', [req.ownerId, svc.service_key]);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== (cur?.version ?? 0)) throw Errors.versionConflict(serviceView(ctx, snapshot(ctx, req.ownerId), svc));
        const subId = req.body.subscriptionId;
        if (subId && !ctx.db.get('SELECT 1 FROM subscriptions WHERE id = ? AND owner_id = ?', [subId, req.ownerId])) throw Errors.notFound('订阅');
        const now = ctx.clock.now();
        ctx.db.run(
          `INSERT INTO hl_proxy_links (owner_id, service_key, subscription_id, version, updated_at) VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(owner_id, service_key) DO UPDATE SET subscription_id = excluded.subscription_id, version = version + 1, updated_at = excluded.updated_at`,
          [req.ownerId, svc.service_key, subId, now],
        );
        if (!svc.is_demo) evaluateProxySignals(ctx, req.ownerId, now);
        ctx.events.record(req.ownerId, 'homelab.proxy', 'proxy', svc.service_key);
        const view = serviceView(ctx, snapshot(ctx, req.ownerId), svc);
        setEtag(reply, view.link.version);
        return view;
      }),
  });
}
