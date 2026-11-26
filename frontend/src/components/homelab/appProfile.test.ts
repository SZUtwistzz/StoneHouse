import { describe, expect, it } from 'vitest';
import { appStatusSub, appSummaryLine, appTone, isAttentionApp, latencyAxisMax, orderedApps, type AppBase } from './appProfile';

function app(over: Partial<AppBase> = {}): AppBase {
  return {
    id: 'app_1',
    name: '测试服务',
    host: { id: 'dev_1', name: '主机' },
    status: 'up',
    statusLabel: '运行中',
    freshness: 'live',
    lastStatus: 'up',
    latencyMs: 32,
    lastCheckAt: '2026-11-19T14:30:00+08:00',
    lastCheckLabel: '最近检查 14:30',
    portLabel: '本机 HTTP',
    uptimeLabel: '3 天 2 小时',
    description: '示例服务',
    pendingEvents: 0,
    openEventId: null,
    demo: false,
    ...over,
  };
}

describe('appProfile', () => {
  it('orders down and alerting apps before degraded, up, host_offline, and stale', () => {
    const list = [
      app({ id: 'stale', name: '旧服务', freshness: 'stale', status: 'unknown', statusLabel: '未再上报' }),
      app({ id: 'up', name: '正常服务', freshness: 'live', status: 'up' }),
      app({ id: 'off', name: '离线宿主服务', freshness: 'host_offline', status: 'unknown', statusLabel: '宿主离线' }),
      app({ id: 'deg', name: '偏慢服务', freshness: 'live', status: 'degraded', statusLabel: '延迟偏高' }),
      app({ id: 'alert', name: '告警服务', freshness: 'live', status: 'up', pendingEvents: 1 }),
      app({ id: 'down', name: '停止服务', freshness: 'live', status: 'down', statusLabel: '已停止', pendingEvents: 1 }),
    ];
    expect(orderedApps(list).map(a => a.id)).toEqual(['down', 'alert', 'deg', 'up', 'off', 'stale']);
  });

  it('builds a concise factual summary line and honest tones/subtitles', () => {
    const items = [
      app({ id: 'a', status: 'up' }),
      app({ id: 'b', status: 'degraded', statusLabel: '延迟偏高' }),
      app({ id: 'c', freshness: 'host_offline', status: 'unknown', statusLabel: '宿主离线', uptimeLabel: null }),
    ];
    expect(appSummaryLine(items)).toBe('1 项延迟偏高，1 项运行中，1 项宿主离线');
    expect(appTone(items[0]!)).toBe('ok');
    expect(appTone(items[1]!)).toBe('warn');
    expect(appTone(items[2]!)).toBe('muted');
    expect(isAttentionApp(items[0]!)).toBe(false);
    expect(isAttentionApp(items[1]!)).toBe(true);
    expect(isAttentionApp(items[2]!)).toBe(false);
    expect(appStatusSub(items[0]!)).toBe('已运行 3 天 2 小时');
    expect(appStatusSub(items[2]!)).toBe('上次运行中');
  });

  it('picks sensible latency chart bounds with a 50ms floor', () => {
    expect(latencyAxisMax([{ at: '2026-11-19T14:30:00+08:00', time: '14:30', value: 12 }])).toBe(50);
    expect(latencyAxisMax([{ at: '2026-11-19T14:30:00+08:00', time: '14:30', value: 380 }])).toBe(500);
  });
});
