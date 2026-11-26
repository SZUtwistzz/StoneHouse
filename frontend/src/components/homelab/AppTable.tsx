import { Link } from 'react-router-dom';
import { relativeTime } from '../ui';
import {
  appStatusSub,
  appTone,
  formatLatency,
  isStaleApp,
  isTrend,
  latencyAxisMax,
  type AppItem,
} from './appProfile';
import type { SeriesPoint } from './deviceProfile';

function LatencySpark({ points, label }: { points: readonly SeriesPoint[]; label: string }) {
  if (points.length < 2) return null;
  const max = latencyAxisMax(points);
  const n = points.length - 1;
  const coords = points
    .map((p, i) => `${(i / n) * 100},${22 - (Math.min(max, Math.max(0, p.value)) / max) * 20}`)
    .join(' ');
  return (
    <svg className="hl-app-spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={coords} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function LatencyCell({ app }: { app: AppItem }) {
  const stale = isStaleApp(app);
  if (app.latencyMs == null && !isTrend(app.latencySpark)) {
    return <span className="hl-muted">—</span>;
  }
  if (!stale && isTrend(app.latencySpark)) {
    const peak = Math.max(...app.latencySpark.map(p => p.value));
    return (
      <div className="hl-app-lat">
        <span className="hl-num">{formatLatency(app.latencyMs)}</span>
        <LatencySpark
          points={app.latencySpark}
          label={`近 1 小时延迟，当前 ${formatLatency(app.latencyMs)}，峰值 ${Math.round(peak)} ms`}
        />
      </div>
    );
  }
  const when = relativeTime(app.lastCheckAt);
  return (
    <div className="hl-stale">
      <span className="hl-num">{formatLatency(app.latencyMs)}</span>
      {when && <span className="hl-muted">上次检查 {when}</span>}
    </div>
  );
}

export function AppTable({
  items,
  onSelect,
}: {
  items: readonly AppItem[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="hl-app-table" role="list" aria-label="应用">
      <div className="hl-app-head" aria-hidden="true">
        <span>服务</span>
        <span>宿主设备</span>
        <span>状态</span>
        <span>延迟</span>
        <span />
      </div>
      {items.map(app => {
        const stale = isStaleApp(app);
        const tone = appTone(app);
        const sub = appStatusSub(app);
        const alertHref = app.openEventId && app.pendingEvents === 1
          ? `/events/${encodeURIComponent(app.openEventId)}`
          : app.host
            ? `/events?device=${encodeURIComponent(app.host.id)}&status=pending`
            : '/events?status=pending';
        return (
          <div
            className={'hl-app-row' + (stale ? ' is-stale' : '') + (app.pendingEvents > 0 ? ' has-alert' : '')}
            role="listitem"
            key={app.id}
          >
            <div className="hl-app-id">
              <button
                type="button"
                className="hl-name hl-app-row-btn"
                onClick={() => onSelect(app.id)}
              >
                {app.name}
              </button>
              <span className="hl-sub">{app.description || app.portLabel || '本机服务'}</span>
            </div>

            <div className="hl-app-host" data-label="宿主设备">
              <span className="sr-only">宿主设备</span>
              {app.host ? (
                <Link className="hl-app-host-link" to={'/devices/' + encodeURIComponent(app.host.id)}>
                  {app.host.name}
                </Link>
              ) : (
                <span className="hl-muted">未关联设备</span>
              )}
              {app.lastCheckLabel && <span className="hl-muted">{app.lastCheckLabel}</span>}
            </div>

            <div className="hl-app-state-cell">
              <span className={'hl-app-state is-' + tone}>
                <i aria-hidden="true" />
                {app.statusLabel}
              </span>
              {sub && <span className="hl-muted">{sub}</span>}
            </div>

            <div className="hl-app-lat-cell" data-label="延迟">
              <span className="sr-only">延迟</span>
              <LatencyCell app={app} />
            </div>

            <div className="hl-alert-cell">
              {app.pendingEvents > 0 && (
                <Link className="hl-alert" to={alertHref}>
                  {app.pendingEvents} 条告警
                </Link>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
