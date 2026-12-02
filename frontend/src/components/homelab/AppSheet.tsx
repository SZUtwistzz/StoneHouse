import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useResource, type Get } from '../../live/api';
import { ActionLink, Result } from '../../live/LifeUI';
import { Disclosure, relativeTime, Section, Segmented, Sheet } from '../ui';
import { DeviceChart } from './DeviceChart';
import {
  appStatusSub,
  appTone,
  formatLatency,
  isStaleApp,
  isTrend,
  latencyAxisMax,
  type AppDetail,
} from './appProfile';

const RANGE_OPTIONS = [
  { value: '1h', label: '1 小时' },
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
] as const;
type Range = (typeof RANGE_OPTIONS)[number]['value'];
type EventItem = Get<'/v1/homelab/events'>['items'][number];

function AppEventRow({ item }: { item: EventItem }) {
  const location = useLocation();
  const good = item.status === 'recovered';
  return (
    <Link to={item.href} state={{ returnTo: location.pathname + location.search }} className="records-flat">
      <div>
        <strong>{item.title}</strong>
        <div className="records-meta">{[item.timeLabel, item.service].filter(Boolean).join(' · ')}</div>
      </div>
      <span className={'hl-app-state ' + (good ? 'is-ok' : 'is-warn')}>
        <i aria-hidden="true" />
        {item.statusLabel}
      </span>
    </Link>
  );
}

function LatencySnapshot({ app }: { app: AppDetail }) {
  if (!app.lastCheckAt || app.latencyMs == null) {
    return <p className="hl-snapshot records-meta">还没有收到这项服务的延迟数据。</p>;
  }
  const when = relativeTime(app.lastCheckAt);
  return (
    <div className="hl-snapshot">
      <p>这段时间的采样不足 3 次，下面是上次检查{when ? `（${when}）` : ''}的读数。</p>
      <dl className="hl-facts">
        <div>
          <dt>最近延迟</dt>
          <dd>{formatLatency(app.latencyMs)}</dd>
        </div>
      </dl>
    </div>
  );
}

function SourceFold({ children }: { children: ReactNode }) {
  return (
    <Disclosure className="records-source-details" summary="来源详情">
      <div className="records-meta">{children}</div>
    </Disclosure>
  );
}

export function AppSheet({ id, close }: { id: string; close: () => void }) {
  const [range, setRange] = useState<Range>('1h');
  const base = '/v1/homelab/apps/' + encodeURIComponent(id);
  const result = useResource<AppDetail>(range === '1h' ? base : base + '?range=' + range);
  // Keep last reading on screen while switching ranges so the sheet never flashes a skeleton.
  const last = useRef<AppDetail | null>(null);
  if (result.data) last.current = result.data;
  const shown = result.data ?? (last.current?.id === id ? last.current : null);

  return (
    <Sheet title={shown?.name ?? '应用详情'} size="lg" onClose={close}>
      <Result resource={{ ...result, data: shown }}>
        {a => {
          const tone = appTone(a);
          const stale = isStaleApp(a);
          const sub = appStatusSub(a);
          const hasTrend = isTrend(a.latencySeries);
          return (
            <div className="hl-app-sheet">
              <div className="hl-app-sheet-meta">
                <span className={'hl-app-state is-' + tone}>
                  <i aria-hidden="true" />
                  {a.statusLabel}
                </span>
                {sub && <span className="hl-muted">{sub}</span>}
                {a.host && (
                  <ActionLink to={'/devices/' + encodeURIComponent(a.host.id)}>
                    查看宿主设备 · {a.host.name}
                  </ActionLink>
                )}
              </div>

              {a.description && <p className="hl-app-sheet-desc">{a.description}</p>}

              <dl className="hl-facts">
                <div>
                  <dt>当前延迟</dt>
                  <dd>{formatLatency(a.latencyMs)}</dd>
                </div>
                <div>
                  <dt>持续运行</dt>
                  <dd>{stale ? '—' : (a.uptimeLabel ?? '未知')}</dd>
                </div>
                <div>
                  <dt>最近检查</dt>
                  <dd>{a.lastCheckLabel?.replace(/^最近检查\s*/, '') || '暂无'}</dd>
                </div>
              </dl>

              <Section
                title="延迟趋势"
                action={
                  a.lastCheckAt ? (
                    <Segmented
                      size="sm"
                      label="时间范围"
                      options={[...RANGE_OPTIONS]}
                      value={range}
                      onChange={setRange}
                    />
                  ) : undefined
                }
              >
                {hasTrend ? (
                  <DeviceChart
                    title="响应延迟"
                    current={formatLatency(a.latencyMs)}
                    points={a.latencySeries}
                    max={latencyAxisMax(a.latencySeries)}
                    unit="ms"
                    long={a.range === '7d'}
                  />
                ) : (
                  <LatencySnapshot app={a} />
                )}
              </Section>

              <Section title="关联事件">
                <div className="hl-app-sheet-events">
                  {a.events.length ? (
                    a.events.map(e => <AppEventRow key={e.id} item={e} />)
                  ) : (
                    <p>暂无关联事件。</p>
                  )}
                </div>
              </Section>

              <SourceFold>
                接入方式 · {a.portLabel || '未知'} · {a.demo ? '演示数据' : '定期检查'}
              </SourceFold>
            </div>
          );
        }}
      </Result>
    </Sheet>
  );
}
