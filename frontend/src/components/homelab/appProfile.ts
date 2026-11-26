import type { Get } from '../../live/api';
import { isTrend, type SeriesPoint } from './deviceProfile';

export type AppItem = Get<'/v1/homelab/apps'>['items'][number];
export type AppDetail = Get<'/v1/homelab/apps/{id}'>;
export type AppBase = Omit<AppItem, 'latencySpark'>;

export type AppTone = 'ok' | 'warn' | 'danger' | 'muted';

const LAST_STATUS_LABEL: Record<AppBase['lastStatus'], string> = {
  up: '上次运行中',
  degraded: '上次延迟偏高',
  down: '上次已停止',
  unknown: '暂无状态',
};

export function isStaleApp(a: Pick<AppBase, 'freshness'>): boolean {
  return a.freshness !== 'live';
}

export function isAttentionApp(a: Pick<AppBase, 'freshness' | 'status' | 'pendingEvents'>): boolean {
  return a.pendingEvents > 0 || (a.freshness === 'live' && (a.status === 'down' || a.status === 'degraded'));
}

export function appTone(a: Pick<AppBase, 'freshness' | 'status' | 'pendingEvents'>): AppTone {
  if (a.freshness !== 'live') return 'muted';
  if (a.status === 'down') return 'danger';
  if (a.status === 'degraded' || a.pendingEvents > 0) return 'warn';
  if (a.status === 'up') return 'ok';
  return 'muted';
}

/** Secondary line under status: uptime when live, or honest last-known probe status when stale/offline. */
export function appStatusSub(a: Pick<AppBase, 'freshness' | 'status' | 'lastStatus' | 'uptimeLabel' | 'lastCheckLabel'>): string | null {
  if (a.freshness === 'live') {
    if (a.uptimeLabel) return `已运行 ${a.uptimeLabel}`;
    return a.lastCheckLabel;
  }
  if (a.freshness === 'never') return '尚未收到检查';
  return LAST_STATUS_LABEL[a.lastStatus];
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms == null) return '—';
  return `${Math.round(ms)} ms`;
}

/** Stable sort: stopped / alerting first, then degraded, then healthy, then host-offline / stale / never last. */
export function orderedApps<T extends AppBase>(items: readonly T[]): T[] {
  const rank = (a: AppBase): number => {
    if (a.freshness === 'live' && a.status === 'down') return 0;
    if (a.pendingEvents > 0) return 1;
    if (a.freshness === 'live' && a.status === 'degraded') return 2;
    if (a.freshness === 'live' && a.status === 'up') return 3;
    if (a.freshness === 'host_offline') return 4;
    if (a.freshness === 'stale') return 5;
    return 6;
  };
  return items
    .map((item, i) => ({ item, r: rank(item), i }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ item }) => item);
}

/** One factual sentence under the title: 「3 项运行中，1 项延迟偏高」. */
export function appSummaryLine(items: readonly AppBase[]): string {
  const down = items.filter(a => a.freshness === 'live' && a.status === 'down').length;
  const degraded = items.filter(a => a.freshness === 'live' && a.status === 'degraded').length;
  const up = items.filter(a => a.freshness === 'live' && a.status === 'up').length;
  const hostOffline = items.filter(a => a.freshness === 'host_offline').length;
  const stale = items.filter(a => a.freshness === 'stale' || a.freshness === 'never').length;
  const parts: string[] = [];
  if (down) parts.push(`${down} 项已停止`);
  if (degraded) parts.push(`${degraded} 项延迟偏高`);
  if (up) parts.push(`${up} 项运行中`);
  if (hostOffline) parts.push(`${hostOffline} 项宿主离线`);
  if (stale) parts.push(`${stale} 项待更新`);
  return parts.join('，') || `${items.length} 项服务`;
}

/** Nice upper bound for latency charts in ms so small jitter is never exaggerated. */
export function latencyAxisMax(points: readonly SeriesPoint[]): number {
  const peak = points.reduce((m, p) => Math.max(m, p.value), 0);
  if (peak <= 50) return 50;
  const exp = 10 ** Math.floor(Math.log10(peak));
  return [1, 2, 2.5, 5, 10].map(m => m * exp).find(m => m >= peak * 1.15) ?? 10 * exp;
}

export { isTrend };
