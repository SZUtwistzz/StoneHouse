/**
 * 路由与代理质量分: turns the probe's raw check results for one exit into a 0–100 score,
 * four dimensions and a list of human-readable checks. Pure functions, no I/O.
 *
 * Weights: IP 纯净度 40, Claude 可用 25, 速度与稳定 20, 环境一致 15. A dimension with no data
 * is「未检测」and drops out (the others are re-weighted) instead of costing points.
 */
import { z } from 'zod';

const CC = z.string().regex(/^[A-Z]{2}$/);
const Ms = z.number().min(0).max(60_000);
const Zone = z.string().regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/).max(64);

export const ChecksSchema = z.strictObject({
  ipapi: z.strictObject({ hosting: z.boolean(), proxy: z.boolean(), mobile: z.boolean(), timezone: Zone.optional() }).optional(),
  ipinfo: z.strictObject({ asn: z.number().int().positive().optional() }).optional(),
  netcoffee: z.strictObject({
    trustScore: z.number().min(0).max(100).optional(),
    vpn: z.boolean().optional(), proxy: z.boolean().optional(), tor: z.boolean().optional(),
    crawler: z.boolean().optional(), abuser: z.boolean().optional(), datacenter: z.boolean().optional(),
  }).optional(),
  ipqs: z.strictObject({
    fraudScore: z.number().min(0).max(100),
    vpn: z.boolean().optional(), proxy: z.boolean().optional(), tor: z.boolean().optional(), recentAbuse: z.boolean().optional(),
  }).optional(),
  abuseipdb: z.strictObject({ confidence: z.number().min(0).max(100), reports: z.number().int().min(0) }).optional(),
  claude: z.strictObject({ reachable: z.boolean(), regionBlocked: z.boolean().default(false), countryCode: CC.optional(), latencyMs: Ms.optional() }).optional(),
  anthropicApi: z.strictObject({ reachable: z.boolean(), latencyMs: Ms.optional() }).optional(),
  chatgpt: z.strictObject({ reachable: z.boolean(), countryCode: CC.optional(), latencyMs: Ms.optional() }).optional(),
}).describe('Raw results of the deep check through one exit. Every source is optional; a missing one is「未检测」, never a penalty');
export type Checks = z.infer<typeof ChecksSchema>;

export const EnvSchema = z.strictObject({
  timezone: Zone.describe('Mac system time zone, e.g. Asia/Shanghai'),
  locale: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/).max(35).describe('Mac system locale, e.g. zh-CN'),
});
export type Env = z.infer<typeof EnvSchema>;

export interface EgressFacts { countryCode: string; city: string; kind: 'residential' | 'datacenter' | 'mobile' | 'unknown'; riskScore?: number }

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'unknown';
export const CheckViewSchema = z.object({
  key: z.string(),
  label: z.string(),
  status: z.enum(['pass', 'warn', 'fail', 'unknown']),
  statusLabel: z.string(),
  detail: z.string(),
  deduction: z.number().describe('Points this check took from its dimension'),
  source: z.string().describe('Where the result came from (L-源)'),
});
export type CheckView = z.infer<typeof CheckViewSchema>;
const DIMENSIONS = [
  { key: 'purity', label: 'IP 纯净度', weight: 40 },
  { key: 'claude', label: 'Claude 可用', weight: 25 },
  { key: 'speed', label: '速度与稳定', weight: 20 },
  { key: 'env', label: '环境一致', weight: 15 },
] as const;
type DimKey = (typeof DIMENSIONS)[number]['key'];
export const QualitySchema = z.object({
  score: z.number().int().nullable().describe('0–100; null when nothing was measured'),
  grade: z.enum(['excellent', 'good', 'fair', 'poor']).nullable(),
  gradeLabel: z.string().nullable(),
  dimensions: z.array(z.object({
    key: z.enum(['purity', 'claude', 'speed', 'env']),
    label: z.string(),
    score: z.number().int().nullable(),
    checks: z.array(CheckViewSchema),
  })),
  issues: z.array(z.string()).describe('Up to three biggest deductions, most severe first'),
  topIssue: z.string().nullable(),
  checkCount: z.number().int(),
});
export type Quality = z.infer<typeof QualitySchema>;

const STATUS_LABEL: Record<CheckStatus, string> = { pass: '通过', warn: '提醒', fail: '不通过', unknown: '未检测' };
const GRADE = [
  { min: 85, grade: 'excellent', label: '优秀' },
  { min: 70, grade: 'good', label: '良好' },
  { min: 50, grade: 'fair', label: '一般' },
  { min: 0, grade: 'poor', label: '风险高' },
] as const;
/** Where Claude is not offered (an exit here can't be used regardless of everything else). */
const CLAUDE_UNSUPPORTED = new Set(['CN', 'HK', 'MO', 'RU', 'IR', 'KP', 'SY', 'CU', 'BY', 'VE', 'AF']);
const COUNTRY: Record<string, string> = {
  US: '美国', JP: '日本', HK: '香港', TW: '台湾', KR: '韩国', SG: '新加坡', GB: '英国', DE: '德国', CA: '加拿大', FR: '法国', NL: '荷兰', AU: '澳大利亚', CN: '中国大陆',
};
export const countryLabel = (cc: string | undefined | null) => (cc ? COUNTRY[cc] ?? cc : null);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ms = (v: number) => `${Math.round(v)} ms`;

function check(key: string, label: string, status: CheckStatus, detail: string, deduction: number, source: string): CheckView {
  return { key, label, status, statusLabel: STATUS_LABEL[status], detail, deduction: Math.round(deduction), source };
}

function purity(egress: EgressFacts | null, c: Checks | null): CheckView[] {
  const out: CheckView[] = [];
  const kind = egress?.kind ?? (c?.ipapi ? (c.ipapi.hosting ? 'datacenter' : c.ipapi.mobile ? 'mobile' : 'residential') : null);
  if (kind && kind !== 'unknown') {
    out.push(kind === 'residential' ? check('ip-kind', 'IP 类型', 'pass', '住宅 IP', 0, 'ip-api')
      : kind === 'mobile' ? check('ip-kind', 'IP 类型', 'warn', '移动网络 IP', 10, 'ip-api')
      : check('ip-kind', 'IP 类型', 'fail', '机房 IP', 35, 'ip-api'));
  } else out.push(check('ip-kind', 'IP 类型', 'unknown', '还没有检查', 0, 'ip-api'));

  const flagSources: string[] = [];
  if (c?.ipapi?.proxy) flagSources.push('ip-api');
  if (c?.netcoffee?.vpn || c?.netcoffee?.proxy) flagSources.push('ip.net.coffee');
  if (c?.ipqs?.vpn || c?.ipqs?.proxy) flagSources.push('IPQualityScore');
  const flagKnown = !!(c?.ipapi || c?.netcoffee || c?.ipqs);
  out.push(!flagKnown ? check('proxy-flag', '代理 / VPN 标记', 'unknown', '还没有检查', 0, '多个来源')
    : flagSources.length ? check('proxy-flag', '代理 / VPN 标记', 'fail', `被 ${flagSources.length} 个来源标记为代理或 VPN`, 25, flagSources.join('、'))
    : check('proxy-flag', '代理 / VPN 标记', 'pass', '没有来源标记为代理或 VPN', 0, '多个来源'));

  const tor = c?.netcoffee?.tor || c?.ipqs?.tor;
  if (tor) out.push(check('tor', 'Tor 出口', 'fail', '被识别为 Tor 出口', 40, 'ip.net.coffee'));

  const abuseKnown = !!(c?.netcoffee || c?.abuseipdb || c?.ipqs);
  const conf = c?.abuseipdb?.confidence ?? 0;
  const abused = c?.netcoffee?.abuser || c?.ipqs?.recentAbuse || conf >= 25;
  out.push(!abuseKnown ? check('abuse', '滥用记录', 'unknown', '还没有检查', 0, 'AbuseIPDB')
    : abused ? check('abuse', '滥用记录', 'fail', conf >= 25 ? `滥用置信度 ${Math.round(conf)}%，${c?.abuseipdb?.reports ?? 0} 次举报` : '近期有滥用记录', 25, c?.abuseipdb ? 'AbuseIPDB' : 'ip.net.coffee')
    : conf > 0 ? check('abuse', '滥用记录', 'warn', `少量举报（置信度 ${Math.round(conf)}%）`, 8, 'AbuseIPDB')
    : check('abuse', '滥用记录', 'pass', '没有滥用记录', 0, c?.abuseipdb ? 'AbuseIPDB' : 'ip.net.coffee'));

  const risks: Array<[number, string]> = [];
  if (c?.netcoffee?.trustScore != null) risks.push([100 - c.netcoffee.trustScore, 'ip.net.coffee']);
  if (c?.ipqs) risks.push([c.ipqs.fraudScore, 'IPQualityScore']);
  if (!risks.length && egress?.riskScore != null) risks.push([egress.riskScore, 'ip-api']);
  if (risks.length) {
    const r = risks.reduce((s, [v]) => s + v, 0) / risks.length;
    const src = risks.map(([, s]) => s).join('、');
    out.push(r < 25 ? check('risk', '风险评分', 'pass', `综合风险 ${Math.round(r)} / 100`, 0, src)
      : r < 60 ? check('risk', '风险评分', 'warn', `综合风险 ${Math.round(r)} / 100`, (r - 25) / 2, src)
      : check('risk', '风险评分', 'fail', `综合风险 ${Math.round(r)} / 100`, 25, src));
  } else out.push(check('risk', '风险评分', 'unknown', '还没有检查', 0, '多个来源'));
  return out;
}

function claude(c: Checks | null, unlock: Partial<Record<string, string>> | null): CheckView[] {
  const out: CheckView[] = [];
  const cl = c?.claude;
  if (!cl) {
    const u = unlock?.claude;
    out.push(u === 'ok' ? check('claude-reach', 'claude.ai', 'pass', '可以访问', 0, 'Mac 测速')
      : u === 'blocked' ? check('claude-reach', 'claude.ai', 'fail', '跳转到地区不可用页面', 100, 'Mac 测速')
      : check('claude-reach', 'claude.ai', 'unknown', '还没有检查', 0, 'Mac 测速'));
    return out;
  }
  if (!cl.reachable) out.push(check('claude-reach', 'claude.ai', 'fail', '连不上', 100, 'Mac 测速'));
  else if (cl.regionBlocked) out.push(check('claude-reach', 'claude.ai', 'fail', '跳转到地区不可用页面', 100, 'Mac 测速'));
  else out.push(check('claude-reach', 'claude.ai', 'pass', '可以访问', 0, 'Mac 测速'));
  if (cl.countryCode) {
    out.push(CLAUDE_UNSUPPORTED.has(cl.countryCode)
      ? check('claude-region', '出口地区', 'fail', `${countryLabel(cl.countryCode)}不在 Claude 支持地区`, 60, 'Cloudflare')
      : check('claude-region', '出口地区', 'pass', `${countryLabel(cl.countryCode)}，在支持地区内`, 0, 'Cloudflare'));
  }
  if (cl.reachable && cl.latencyMs != null) {
    const l = cl.latencyMs;
    out.push(l < 300 ? check('claude-latency', 'claude.ai 延迟', 'pass', ms(l), 0, 'Mac 测速')
      : l < 800 ? check('claude-latency', 'claude.ai 延迟', 'warn', ms(l), 15, 'Mac 测速')
      : check('claude-latency', 'claude.ai 延迟', 'fail', ms(l), 30, 'Mac 测速'));
  }
  if (c?.anthropicApi) {
    out.push(c.anthropicApi.reachable
      ? check('anthropic-api', 'Claude API', 'pass', c.anthropicApi.latencyMs != null ? ms(c.anthropicApi.latencyMs) : '可以访问', 0, 'Mac 测速')
      : check('anthropic-api', 'Claude API', 'warn', '连不上 api.anthropic.com', 20, 'Mac 测速'));
  }
  return out;
}

function speed(m: { status: 'ok' | 'degraded' | 'down'; latencyMs: number | null; lossPct: number | null; jitterMs: number | null } | null): CheckView[] {
  if (!m) return [];
  if (m.status === 'down' || m.latencyMs == null) return [check('latency', '延迟', 'fail', '没有测到响应', 100, 'Mac 测速')];
  const lat = clamp((m.latencyMs - 120) / 6, 0, 40);
  const loss = clamp((m.lossPct ?? 0) * 4, 0, 40);
  const jit = clamp(((m.jitterMs ?? 0) - 10) * 0.8, 0, 20);
  const st = (d: number): CheckStatus => (d === 0 ? 'pass' : d < 15 ? 'warn' : 'fail');
  return [
    check('latency', '延迟', st(lat), ms(m.latencyMs), lat, 'Mac 测速'),
    check('loss', '丢包', st(loss), `${Math.round((m.lossPct ?? 0) * 10) / 10}%`, loss, 'Mac 测速'),
    check('jitter', '抖动', st(jit), m.jitterMs != null ? ms(m.jitterMs) : '—', jit, 'Mac 测速'),
  ];
}

/** UTC offset in minutes of an IANA zone at `at`. */
export function zoneOffset(zone: string, at: number): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(at));
    const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    const m = name.match(/GMT([+-])(\d{2}):?(\d{2})?/);
    if (!m) return name === 'GMT' ? 0 : null;
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
  } catch {
    return null;
  }
}

function environment(env: Env | null, c: Checks | null, egress: EgressFacts | null, at: number): CheckView[] {
  if (!env) return [];
  const out: CheckView[] = [];
  const exitZone = c?.ipapi?.timezone;
  const a = zoneOffset(env.timezone, at);
  const b = exitZone ? zoneOffset(exitZone, at) : null;
  if (a == null || b == null) out.push(check('timezone', '时区', 'unknown', '出口时区未知', 0, 'ip-api'));
  else if (a === b) out.push(check('timezone', '时区', 'pass', '系统时区与出口一致', 0, 'ip-api'));
  else out.push(check('timezone', '时区', 'warn', `系统时区与出口相差 ${Math.round(Math.abs(a - b) / 6) / 10} 小时`, 40, 'ip-api'));
  const region = env.locale.split('-').find((p, i) => i > 0 && /^[A-Z]{2}$/.test(p));
  const cc = egress?.countryCode ?? c?.claude?.countryCode;
  if (region && cc) {
    out.push(region === cc
      ? check('locale', '语言地区', 'pass', '系统语言地区与出口国家一致', 0, 'Mac 测速')
      : check('locale', '语言地区', 'warn', `系统语言地区（${countryLabel(region)}）与出口国家（${countryLabel(cc)}）不同`, 20, 'Mac 测速'));
  }
  return out;
}

const ISSUE: Record<string, (c: CheckView) => string> = {
  'ip-kind': (c) => c.detail,
  'proxy-flag': () => '被标记为代理或 VPN',
  tor: () => 'Tor 出口',
  abuse: (c) => (c.status === 'warn' ? '有少量滥用举报' : '有滥用记录'),
  risk: (c) => c.detail.replace('综合风险', '风险评分'),
  'claude-reach': (c) => `Claude ${c.detail}`,
  'claude-region': (c) => c.detail,
  'claude-latency': (c) => `claude.ai 延迟 ${c.detail}`,
  'anthropic-api': () => 'Claude API 连不上',
  latency: (c) => (c.detail === '没有测到响应' ? '没有测到响应' : `延迟 ${c.detail}`),
  loss: (c) => `丢包 ${c.detail}`,
  jitter: (c) => `抖动 ${c.detail}`,
  timezone: (c) => c.detail,
  locale: () => '系统语言地区与出口国家不同',
};

export interface ScoreInput {
  egress: EgressFacts | null;
  checks: Checks | null;
  unlock?: Partial<Record<string, string>> | null;
  measured: { status: 'ok' | 'degraded' | 'down'; latencyMs: number | null; lossPct: number | null; jitterMs: number | null } | null;
  env: Env | null;
  at: number;
}

export function scoreQuality(i: ScoreInput): Quality {
  const groups: Record<DimKey, CheckView[]> = {
    purity: purity(i.egress, i.checks),
    claude: claude(i.checks, i.unlock ?? null),
    speed: speed(i.measured),
    env: environment(i.env, i.checks, i.egress, i.at),
  };
  const dimensions = DIMENSIONS.map((d) => {
    const checks = groups[d.key];
    const known = checks.filter((c) => c.status !== 'unknown');
    const score = known.length ? Math.round(clamp(100 - known.reduce((s, c) => s + c.deduction, 0), 0, 100)) : null;
    return { key: d.key, label: d.label, score, checks, weight: d.weight };
  });
  const scored = dimensions.filter((d) => d.score != null);
  const weight = scored.reduce((s, d) => s + d.weight, 0);
  // Claude being unusable caps everything: a fast clean IP that can't open Claude is not「优秀」.
  let score = weight ? Math.round(scored.reduce((s, d) => s + d.score! * d.weight, 0) / weight) : null;
  const claudeDim = dimensions.find((d) => d.key === 'claude')!;
  if (score != null && claudeDim.score === 0) score = Math.min(score, 30);
  const band = score == null ? null : GRADE.find((g) => score! >= g.min)!;
  // Rank by what each check actually costs the total: its deduction times its dimension's weight.
  // The Mac's own time zone and language are the same for every chain, so they come after anything about the exit.
  const ranked = dimensions.flatMap((d) => d.checks.map((c) => ({ c, impact: c.deduction * d.weight, env: d.key === 'env' })))
    .filter(({ c }) => c.deduction > 0)
    .sort((a, b) => Number(a.env) - Number(b.env) || (a.c.status === b.c.status ? b.impact - a.impact : a.c.status === 'fail' ? -1 : 1))
    .map(({ c }) => c);
  const issues = ranked.slice(0, 3).map((c) => ISSUE[c.key]?.(c) ?? c.detail);
  return {
    score,
    grade: band?.grade ?? null,
    gradeLabel: band?.label ?? null,
    dimensions: dimensions.map(({ weight: _w, ...d }) => d),
    issues,
    topIssue: issues[0] ?? null,
    checkCount: dimensions.reduce((s, d) => s + d.checks.length, 0),
  };
}
