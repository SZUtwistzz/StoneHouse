import { describe, expect, it } from 'vitest';
import { scoreQuality, zoneOffset, type Checks } from '../src/modules/homelab/proxy-score.js';

const AT = Date.parse('2026-11-19T15:00:00+08:00');
const clean: Checks = {
  ipapi: { hosting: false, proxy: false, mobile: false, timezone: 'America/Los_Angeles' },
  netcoffee: { trustScore: 92, vpn: false, proxy: false, tor: false, abuser: false },
  ipqs: { fraudScore: 10, vpn: false, proxy: false, tor: false, recentAbuse: false },
  abuseipdb: { confidence: 0, reports: 0 },
  claude: { reachable: true, regionBlocked: false, countryCode: 'US', latencyMs: 213 },
  anthropicApi: { reachable: true, latencyMs: 230 },
};
const residential = { countryCode: 'US', city: '洛杉矶', kind: 'residential' as const, riskScore: 8 };
const fast = { status: 'ok' as const, latencyMs: 168, lossPct: 0, jitterMs: 3 };

describe('proxy quality score', () => {
  it('a clean residential exit that opens Claude scores excellent; env mismatch is the only deduction', () => {
    const q = scoreQuality({ egress: residential, checks: clean, measured: fast, env: { timezone: 'America/Los_Angeles', locale: 'en-US' }, at: AT });
    expect(q).toMatchObject({ score: 98, grade: 'excellent', gradeLabel: '优秀' });
    expect(q.dimensions.map((d) => `${d.label} ${d.score}`)).toEqual(['IP 纯净度 100', 'Claude 可用 100', '速度与稳定 92', '环境一致 100']);
    const cn = scoreQuality({ egress: residential, checks: clean, measured: fast, env: { timezone: 'Asia/Shanghai', locale: 'zh-CN' }, at: AT });
    expect(cn.dimensions.find((d) => d.key === 'env')!.score).toBe(40);
    expect(cn.issues).toEqual(['延迟 168 ms', '系统时区与出口相差 16 小时', '系统语言地区与出口国家不同']); // the exit's own issues first
    expect(cn).toMatchObject({ score: 89, gradeLabel: '优秀' }); // a reminder, not a verdict
  });

  it('datacenter exit flagged as proxy with abuse reports is high risk', () => {
    const q = scoreQuality({
      egress: { countryCode: 'US', city: '洛杉矶', kind: 'datacenter', riskScore: 80 },
      checks: { ...clean, ipapi: { hosting: true, proxy: true, mobile: false }, netcoffee: { trustScore: 20, vpn: true, abuser: true }, abuseipdb: { confidence: 60, reports: 12 } },
      measured: { status: 'degraded', latencyMs: 312, lossPct: 8, jitterMs: 41 }, env: null, at: AT,
    });
    expect(q.dimensions[0]!.score).toBe(5);
    expect(q.issues.slice(0, 2)).toEqual(['机房 IP', '被标记为代理或 VPN']);
    expect(q).toMatchObject({ score: 36, grade: 'poor', gradeLabel: '风险高' });
  });

  it('Claude blocked caps the score even when everything else is perfect', () => {
    const q = scoreQuality({ egress: residential, checks: { ...clean, claude: { reachable: true, regionBlocked: true } }, measured: fast, env: null, at: AT });
    expect(q.score).toBe(30);
    expect(q.gradeLabel).toBe('风险高');
    expect(q.topIssue).toBe('Claude 跳转到地区不可用页面');
  });

  it('missing sources are「未检测」and do not cost points; nothing measured gives no score', () => {
    const q = scoreQuality({ egress: null, checks: null, measured: fast, env: null, at: AT });
    expect(q.dimensions.map((d) => d.score)).toEqual([null, null, 92, null]);
    expect(q.score).toBe(92);
    expect(q.dimensions[0]!.checks.every((c) => c.statusLabel === '未检测')).toBe(true);
    expect(scoreQuality({ egress: null, checks: null, measured: null, env: null, at: AT })).toMatchObject({ score: null, grade: null, topIssue: null });
  });

  it('down chain scores zero speed; unsupported region fails Claude', () => {
    const q = scoreQuality({ egress: { countryCode: 'HK', city: '香港', kind: 'datacenter' }, checks: { claude: { reachable: true, regionBlocked: false, countryCode: 'HK' } }, measured: { status: 'down', latencyMs: null, lossPct: 100, jitterMs: null }, env: null, at: AT });
    expect(q.dimensions.find((d) => d.key === 'speed')!.score).toBe(0);
    expect(q.dimensions.find((d) => d.key === 'claude')!.checks.find((c) => c.key === 'claude-region')!.detail).toBe('香港不在 Claude 支持地区');
  });

  it('reads UTC offsets of IANA zones', () => {
    expect(zoneOffset('Asia/Shanghai', AT)).toBe(480);
    expect(zoneOffset('America/Los_Angeles', AT)).toBe(-480);
    expect(zoneOffset('Not/AZone', AT)).toBeNull();
  });
});
