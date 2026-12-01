import { AskHouseBot } from '../components/assistant';
import { useLayoutEffect, useRef } from 'react';
import { Bell, Cable, MessageCircle, Network } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useOwnerId, useResource, write, type Get } from './api';
import { toBeijingParts } from '../utils/dateTime';
import { ActionLink, ErrorText, Heading, Result, useSubmit } from './LifeUI';
import { EmptyState, Presence, Section, Segmented, Skeleton, SourceLine, StatTile, relativeTime } from '../components/ui';
import { GlobeCard, NodeSheet, QualityCard, RouteList, RouteSheet, ServiceList, type Overview } from '../components/routes';
import { AppSheet, AppTable, DeviceChart, DeviceGlyph, DeviceTable, Meter, NetworkMap, appSummaryLine, isAttentionApp, isTrend, level, nodesByDevice, ordered, orderedApps, percentOf, profileOf, summaryLine } from '../components/homelab';
import type React from 'react';

const devices = '/v1/homelab/devices';
const apps = '/v1/homelab/apps';
const events = '/v1/homelab/events';
const tailnet = '/v1/homelab/tailnet';
type DeviceDetail = Get<'/v1/homelab/devices/{id}'>;
type EventDetail = Get<'/v1/homelab/events/{id}'>;
type EventItem = Get<typeof events>['items'][number];
type Point = { at: string; time: string; value: number; note?: string | null };
const devicePath = (id: string) => '/devices/' + encodeURIComponent(id);
const appPath = (id: string) => '/apps?app=' + encodeURIComponent(id);

function Trend({ title, unit, points, upper }: { title: string; unit: string; points: Point[]; upper?: number }) {
  if (!points.length) return <p className="records-meta">{title}暂无采样</p>;
  const start = Date.parse(points[0].at);
  const span = Date.parse(points[points.length - 1].at) - start || 1;
  const maxVal = Math.max(...points.map(p => p.value), upper ?? 0);
  const minVal = Math.min(0, ...points.map(p => p.value));
  const spanY = maxVal - minVal || 1;
  const x = (at: string) => 6 + 408 * (Date.parse(at) - start) / span;
  const y = (value: number) => 88 - 80 * (value - minVal) / spanY;
  const label = (p: Point) => p.time + ' · ' + p.value + (unit ? ' ' + unit : '') + (p.note ? ' · ' + p.note : '');
  const last = points[points.length - 1];
  return <figure className="trend"><figcaption>{title} <small className="records-meta">{unit}</small></figcaption>
    <svg className="trend-chart" viewBox="0 0 420 96" role="img" aria-label={title + '，' + points.map(label).join('；')}>
      {[8, 48, 88].map(gy => <path key={gy} d={`M6 ${gy}H414`} fill="none" stroke="var(--border-hairline)" />)}
      <polyline fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" points={points.map(p => x(p.at) + ',' + y(p.value)).join(' ')} />
      {points.map((p,i) => (p.note || i === points.length - 1) && <circle key={p.at + i} cx={x(p.at)} cy={y(p.value)} r={i === points.length - 1 ? 3.5 : 3} fill="var(--accent)"><title>{label(p)}</title></circle>)}
      <text x={Math.min(x(last.at), 404)} y={Math.max(y(last.value) - 8, 10)} textAnchor="end" className="trend-label">{last.value}{unit ? ' ' + unit : ''}</text>
    </svg><div className="records-row records-meta"><span>{points[0].time}</span><span>{points[points.length - 1].time}</span></div>
    {points.some(p => p.note) && <div className="records-meta">{points.filter(p => p.note).map(p => p.note).join(' · ')}</div>}</figure>;
}

/** A status dot with its short label (the label stays visible for readers and tests). */
function Status({ label, good }: { label: string; good: boolean }) {
  return <span className={'status-dot ' + (good ? 'is-ok' : 'is-warn')}><i aria-hidden="true" />{label}</span>;
}

/** L-源 detail folded at the bottom of a detail view (§6.3). */
function SourceDetails({ children }: { children: React.ReactNode }) {
  return <details className="records-source-details"><summary>来源详情</summary><div className="records-meta">{children}</div></details>;
}

export function DevicesPage() {
  const list = useResource<Get<typeof devices>>(devices);
  const net = useResource<Get<typeof tailnet>>(tailnet);
  return <div className="records hl-page"><Result resource={list}>{d => {
    if (!net.data && !net.error) return <Skeleton lines={4} />;
    const rows = ordered(d.items, nodesByDevice(net.data?.nodes));
    const alerting = rows.filter(r => r.device.pendingEvents > 0);
    return <>
      <Heading title="设备概览" detail={d.items.length ? summaryLine(rows) : undefined}><ActionLink to="/apps">查看应用</ActionLink><ActionLink to="/messages/alerts">线上告警</ActionLink></Heading>
      {!d.items.length ? <EmptyState title="还没有设备" description="设备上报后会出现在这里。" /> : <>
        {alerting.length > 0 && <p className="hl-attention" role="status">
          {alerting.length === 1 ? `${alerting[0]!.device.name}有 ${alerting[0]!.device.pendingEvents} 条待处理告警` : `${alerting.length} 台设备有待处理告警`}
          <Link className="btn btn-sm" to={alerting.length === 1 ? `/events?device=${encodeURIComponent(alerting[0]!.device.id)}&status=pending` : '/events?status=pending'}>查看告警</Link>
        </p>}
        <NetworkMap rows={rows} />
        <DeviceTable rows={rows} />
      </>}
    </>;
  }}</Result></div>;
}

const EVENT_SOURCE_LABEL: Record<string, string> = {
  demo: '演示事件',
  generic: '通用事件',
  alertmanager: 'Alertmanager',
  uptime_kuma: 'Uptime Kuma',
  agent: '本机 Agent',
  sweeper: '离线检测',
};

function EventLink({ item }: { item: EventItem }) {
  const location = useLocation();
  return <Link to={item.href} state={{ returnTo: location.pathname + location.search }} className="records-flat">
    <div><strong>{item.title}</strong><div className="records-meta">{[item.timeLabel, item.service].filter(Boolean).join(' · ')}</div></div><Status good={item.status === 'recovered'} label={item.statusLabel} /></Link>;
}

const RANGE_OPTIONS = [{ value: '1h', label: '1 小时' }, { value: '24h', label: '24 小时' }, { value: '7d', label: '7 天' }] as const;
type Range = typeof RANGE_OPTIONS[number]['value'];
const isRange = (v: string | null): v is Range => RANGE_OPTIONS.some(o => o.value === v);

function Snapshot({ d }: { d: DeviceDetail }) {
  if (!d.lastSeenAt) return <p className="hl-snapshot records-meta">还没有收到这台设备的用量数据。</p>;
  return <div className="hl-snapshot">
    <p>这段时间的采样不足 3 次，下面是上次采样（{relativeTime(d.lastSeenAt)}）的读数。</p>
    <dl className="hl-facts">
      <div><dt>处理器</dt><dd>{d.cpuPercent == null ? '—' : d.cpuPercent + '%'}</dd></div>
      <div><dt>内存</dt><dd>{d.memory?.label ?? '—'}</dd></div>
    </dl>
  </div>;
}

export function DeviceDetailPage() {
  const { deviceId } = useParams();
  const [params, setParams] = useSearchParams();
  const range: Range = isRange(params.get('range')) ? params.get('range') as Range : '1h';
  const base = devices + '/' + encodeURIComponent(deviceId ?? '');
  const result = useResource<DeviceDetail>(range === '1h' ? base : base + '?range=' + range);
  const net = useResource<Get<typeof tailnet>>(tailnet);
  // Keep the last reading on screen while another range loads, so switching never flashes a skeleton.
  const last = useRef<DeviceDetail | null>(null);
  if (result.data) last.current = result.data;
  const shown = result.data ?? (last.current?.id === deviceId ? last.current : null);
  function choose(next: Range) {
    const q = new URLSearchParams(params);
    if (next === '1h') q.delete('range'); else q.set('range', next);
    setParams(q, { replace: true });
  }
  return <div className="records hl-page"><Result resource={{ ...result, data: shown }}>{d => {
    const p = profileOf(d, nodesByDevice(net.data?.nodes).get(d.id));
    const long = d.range === '7d';
    const trend = isTrend(d.cpuSeries);
    const disk = d.disk ? percentOf(d.disk.usedGb, d.disk.totalGb) : 0;
    return <>
      <Heading title={d.name} detail={<span className="hl-detail-sub"><Status good={d.status === 'online'} label={d.statusLabel} />
        {(p.connection === 'direct' || p.connection === 'relay') && <span>{p.linkLabel}</span>}{d.lastUpdatedLabel && <span>{d.lastUpdatedLabel}</span>}</span>}>
        <AskHouseBot record={{ type: 'device', id: d.id }} /><ActionLink to="/devices">设备概览</ActionLink></Heading>
      <div className="hl-identity"><DeviceGlyph kind={d.kind} ghost={p.ghost} /><span>{p.identity}</span></div>
      {p.ghost ? <EmptyState title="这台设备还没接入" description="在这台设备上装好采集程序并完成配对后，这里会显示它的在线状态、网络链路和用量。" /> : <>
        <Section title="用量" action={d.lastSeenAt ? <Segmented size="sm" label="时间范围" options={[...RANGE_OPTIONS]} value={range} onChange={choose} /> : undefined}>
          {trend ? <div className="hl-charts">
            <DeviceChart title="处理器" current={d.cpuPercent == null ? '—' : d.cpuPercent + '%'} points={d.cpuSeries} max={100} unit="%" long={long} />
            {d.memory && (isTrend(d.memorySeries)
              ? <DeviceChart title="内存" current={d.memory.label} points={d.memorySeries} max={d.memory.totalGb} unit="GB" long={long} />
              : <div className="hl-storage"><div className="hl-storage-line"><span className="hl-chart-title">内存</span><span className="hl-num">{d.memory.label}</span></div>
                <Meter percent={percentOf(d.memory.usedGb, d.memory.totalGb)} label={`内存已用 ${Math.round(percentOf(d.memory.usedGb, d.memory.totalGb))}%`} /></div>)}
          </div> : <Snapshot d={d} />}
        </Section>
        {(d.disks.length > 0 || d.disk) && <Section title="存储">{d.disks.length > 0 ? <div className="hl-storage-list">
          {d.disks.length > 1 && d.disk && <div className="hl-storage-summary">
            <span className="hl-muted">共 {d.disks.length} 个卷 · {d.disk.label}</span>
            <span className={'hl-num is-' + level(disk)}>{d.disk.freeLabel}</span>
          </div>}
          {d.disks.map(vol => <div className="hl-storage-item" key={vol.id}>
            <div className="hl-storage-line">
              <span className="hl-storage-name">{vol.name}</span>
              <span className={'hl-num is-' + level(vol.usedPercent)}>{vol.freeLabel}</span>
            </div>
            <Meter percent={vol.usedPercent} label={`${vol.name} 已用 ${Math.round(vol.usedPercent)}%`} />
            <div className="hl-storage-meta">
              <span className="hl-muted">{vol.label}</span>
              <span className="hl-muted">已用 {Math.round(vol.usedPercent)}%</span>
            </div>
          </div>)}
        </div> : d.disk && <div className="hl-storage">
          <Meter percent={disk} label={`存储已用 ${Math.round(disk)}%`} />
          <div className="hl-storage-line"><span className="hl-num">{d.disk.label}</span><span className={'hl-num is-' + level(disk)}>{d.disk.freeLabel}</span></div>
        </div>}</Section>}
        {p.specs.length > 0 && <Section title="规格"><dl className="hl-facts">{p.specs.map(s => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl></Section>}
        <div className="two-col records-sections"><section className="records-section"><h2>设备应用</h2>{!d.apps.length && <p>尚无应用记录。</p>}{d.apps.map(a => <Link to={appPath(a.id)} className="records-flat" key={a.id}>{a.name}<Status good={a.status === 'up'} label={a.statusLabel} /></Link>)}<ActionLink to={'/apps?device=' + d.id}>查看此设备的应用</ActionLink></section>
          <section className="records-section"><h2>最近事件</h2>{!d.recentEvents.length && <p>尚无事件。</p>}{d.recentEvents.map(e => <EventLink key={e.id} item={e} />)}<ActionLink to={'/events?device=' + d.id}>查看设备事件</ActionLink></section></div>
      </>}
      {d.sourceNote && <SourceDetails>{d.sourceNote}</SourceDetails>}
    </>;
  }}</Result></div>;
}

export function AppsPage() {
  const [params, setParams] = useSearchParams();
  const host = params.get('device') ?? '';
  const onlyAttention = params.get('only') === 'attention';
  const selected = params.get('app');
  const list = useResource<Get<typeof apps>>(apps);
  function choose(key: 'app' | 'device' | 'only', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  }
  function clearFilters() {
    const next = new URLSearchParams(params);
    next.delete('device');
    next.delete('only');
    setParams(next, { replace: true });
  }
  return <div className="records hl-page"><Result resource={list}>{v => {
    const all = orderedApps(v.items);
    const hosts = new Map(all.flatMap(a => a.host ? [[a.host.id, a.host.name] as const] : []));
    const attention = all.filter(isAttentionApp);
    const shown = all.filter(a => (!host || a.host?.id === host) && (!onlyAttention || isAttentionApp(a)));
    return <>
      <Heading title="应用" detail={all.length ? appSummaryLine(all) : undefined}>
        <ActionLink to="/devices">设备概览</ActionLink>
        <ActionLink to="/events">事件与告警</ActionLink>
      </Heading>
      {!all.length ? (
        <EmptyState
          title="还没有服务"
          description="设备开始上报本机服务后，这里会显示运行状态、延迟与关联告警。"
          action={<ActionLink to="/devices">查看设备概览</ActionLink>}
        />
      ) : <>
        {attention.length > 0 && <p className="hl-attention" role="status">
          {attention.length === 1
            ? `${attention[0]!.name}当前${attention[0]!.statusLabel}${attention[0]!.pendingEvents > 0 ? `，有 ${attention[0]!.pendingEvents} 条待处理告警` : ''}`
            : `${attention.length} 项服务存在异常或待处理告警`}
          <Link className="btn btn-sm" to="/events?status=pending">查看告警</Link>
        </p>}
        <div className="hl-apps-controls">
          <div className="filter-bar">
            {[['', '所有设备'], ...hosts].map(([id, label]) => (
              <button
                type="button"
                aria-pressed={host === id}
                key={id}
                className={'filter-chip ' + (host === id ? 'active-soft' : '')}
                onClick={() => choose('device', id)}
              >
                {label}
              </button>
            ))}
          </div>
          {(attention.length > 0 || onlyAttention) && (
            <div className="filter-bar">
              <button
                type="button"
                aria-pressed={onlyAttention}
                className={'filter-chip ' + (onlyAttention ? 'active-soft' : '')}
                onClick={() => choose('only', onlyAttention ? '' : 'attention')}
              >
                仅看异常 {attention.length}
              </button>
            </div>
          )}
        </div>
        {!shown.length ? (
          <EmptyState
            title="没有符合条件的服务"
            description="可以切换其他设备或清空筛选条件。"
            action={<button type="button" className="btn" onClick={clearFilters}>显示全部应用</button>}
          />
        ) : (
          <AppTable items={shown} onSelect={id => choose('app', id)} />
        )}
      </>}
    </>;
  }}</Result><Presence>{selected && <AppSheet key={selected} id={selected} close={() => choose('app', '')} />}</Presence></div>;
}

/** 路由与代理（39）: the starry globe of the owner's proxy chains, the current ladder's quality, then chains, services and home paths. */
export function RoutesPage() {
  const proxy = useResource<Overview>('/v1/homelab/proxy');
  const net = useResource<Get<'/v1/homelab/network'>>('/v1/homelab/network');
  const [params, setParams] = useSearchParams();
  const route = params.get('route');
  const node = params.get('node');
  const routeLink = (key: string) => '/routes?route=' + encodeURIComponent(key);
  const nodeLink = (key: string) => '/routes?node=' + encodeURIComponent(key);
  const openRoute = (key: string) => setParams(new URLSearchParams({ route: key }));
  const close = () => setParams(new URLSearchParams(), { replace: true });
  const v = proxy.data;
  const headline = v?.attention
    ? <span className="rt-attention">{v.attention.sentence}{v.attention.href && <Link to={v.attention.href}>查看</Link>}</span>
    : v?.recommendation?.sentence;
  return <div className="records hl-page rt-page"><Heading title="路由与代理" icon={Network} detail={headline}><ActionLink to="/events">查看事件</ActionLink></Heading>
    <Result resource={proxy}>{v => !v.routes.length && !v.services.length
      ? <EmptyState title="还没有收到测速结果" description="在 Mac 上开始测速后，这里会出现每条链路的位置、质量分和流量。" />
      : <>
        <GlobeCard data={v} selected={route} onSelect={openRoute} linkFor={routeLink} />
        <div className="rt-source"><SourceLine source="Mac 测速" updatedAt={v.updatedAt} updatedLabel={v.updatedLabel ?? undefined} /></div>
        <QualityCard current={v.current} request={v.checkRequest} stale={v.stale} onOpen={openRoute} />
        <Section title="链路"><RouteList routes={v.routes} selected={route} linkFor={routeLink} /></Section>
        {v.services.length > 0 && <Section title="服务"><ServiceList services={v.services} nodeLink={nodeLink} /></Section>}
      </>}</Result>
    {!!net.data?.paths.length && <Section title="家里与校园"><div className="records-grid records-grid--wide">{net.data.paths.map(p => <section className="ui-surface" key={p.key}><div className="records-row"><h2>{p.name}</h2><Status good={p.status === 'ok'} label={p.statusLabel} /></div>
      <p className="records-meta">{[p.role, p.latencyLabel ?? '暂无采样', '最近更新 ' + (p.updatedLabel ?? '未知')].filter(Boolean).join(' · ')}</p><Trend title={p.name + '延迟'} unit="ms" points={p.trend} />
    </section>)}</div></Section>}
    <Presence>
      {route && <RouteSheet key={'r:' + route} routeKey={route} close={close} />}
      {node && !route && <NodeSheet key={'n:' + node} nodeKey={node} close={close} />}
    </Presence>
  </div>;
}

export function TailscalePage() {
  const path = '/v1/homelab/tailnet';
  const result = useResource<Get<typeof path>>(path);
  return <div className="records"><Heading title="Tailscale · DERP" icon={Cable} detail="节点与连接方式"><ActionLink to="/routes">路由与代理</ActionLink></Heading>
    <Result resource={result}>{v => <div className="records-stack"><div className="records-stats">
      <StatTile label="直连" value={v.counts.direct} /><StatTile label="中继" value={v.counts.relay} /><StatTile label="离线" value={v.counts.offline} detail={'最近更新 ' + (v.updatedLabel ?? '未知')} /></div>
      {!v.nodes.length && <p>暂无节点。</p>}<div className="records-list">{v.nodes.map(n => <section key={n.key} className="records-node"><div className="records-node-main"><div className="records-row"><h2>{n.name}</h2><Status good={n.connection === 'direct'} label={n.connectionLabel} /></div>
        <p className="records-meta">{n.pathLabel} · 最近握手 {n.lastHandshakeLabel ?? '未知'} · {n.latencyLabel ?? '暂无延迟采样'}</p></div>{n.device && <ActionLink to={devicePath(n.device.id)}>查看设备</ActionLink>}
      </section>)}</div></div>}</Result></div>;
}

function EventRecord({ id, full }: { id: string; full?: boolean }) {
  const result = useResource<EventDetail>(events + '/' + encodeURIComponent(id));
  const location = useLocation();
  const submit = useSubmit();
  const from = location.state?.returnTo;
  const back = typeof from === 'string' && /^\/(events|messages\/alerts|devices\/[^/?]+|apps|today|search|inbox)(\?|$)/.test(from) ? from : '/events';
  return <Result resource={result}>{e => {
    const state = <Status good={e.status === 'recovered'} label={e.statusLabel} />;
    const origin = EVENT_SOURCE_LABEL[e.source] ?? e.source;
    const metaParts = [
      e.metric,
      e.durationLabel,
      `最近记录 ${e.currentLabel ?? '未知'}`,
      e.peakLabel ? `峰值 ${e.peakLabel}` : null,
    ].filter(Boolean);
    return <div className="records-stack">{full ? <Heading title={e.title} icon={Bell} detail={<>{state}{e.service && <span>{e.service}</span>}</>}><ActionLink to={back}>返回{back.startsWith('/messages') ? '线上告警' : back.startsWith('/events') ? '事件与告警' : '来源页'}</ActionLink></Heading>
      : <header className="records-row"><h2>{e.title}</h2>{state}</header>}
      <AskHouseBot record={{ type: 'event', id: e.id }} /><p>{e.summary}</p><div className="records-meta">{metaParts.join(' · ')}</div>
      {e.trend ? <Trend title={e.trend.title} unit={e.trend.unit} upper={e.trend.yMax} points={e.trend.points} /> : <p className="records-meta">此事件暂无趋势采样</p>}
      <section><h3>事件时间线</h3><ol className="records-timeline">{e.timeline.map((t,i) => <li key={t.at + i}><strong>{t.label}</strong>{t.detail && <div className="records-meta">{t.detail}</div>}</li>)}</ol></section>
      <div className="records-actions">
        {!full && <Link className="btn btn-primary" to={e.href} state={{ returnTo: location.pathname + location.search }}>打开事件详情</Link>}
        {e.status === 'pending' && <button className="btn" disabled={submit.busy} onClick={() => submit.run(async () => { await write('POST', events + '/' + encodeURIComponent(e.id) + '/resolve', {}); })}>标记已处理</button>}
        {e.device && <ActionLink to={devicePath(e.device.id)}>查看设备 · {e.device.name}</ActionLink>}
        {full && e.app && <ActionLink to={appPath(e.app.id)}>查看应用 · {e.app.name}</ActionLink>}
      </div><ErrorText text={submit.error} />
      {origin && <SourceDetails>{origin}</SourceDetails>}
    </div>;
  }}</Result>;
}

function AlertTrend({ items, clock, counts }: { items: EventItem[]; clock: string; counts: Get<typeof events>['counts'] }) {
  const end = Date.parse(clock);
  const hour = 3_600_000;
  const from = end - 24 * hour;
  const bins = Array<number>(24).fill(0);
  for (const item of items) {
    const at = Date.parse(item.startedAt);
    if (at >= from && at <= end) bins[Math.min(23, Math.floor((at - from) / hour))]++;
  }
  const peak = Math.max(1, ...bins);
  const time = (ms: number) => toBeijingParts(new Date(ms).toISOString())?.hhmm ?? '';
  return <section className="records-alert-trend"><div>
    <h2>近 24 小时告警趋势</h2>
    <div className="records-bars" role="img" aria-label={'每小时首次触发事件数，按时间排列：' + bins.join('、')}>
      {bins.map((n, i) => <div key={i} title={time(from + i * hour) + ' 起首次触发 ' + n + ' 条'} style={{ height: n / peak * 100 + '%' }} />)}
    </div><div className="records-row records-meta"><small>{time(from)}</small><small>首次触发 · 截至 {time(end)}</small></div>
  </div><div>待处理<strong className="records-value">{counts.pending}</strong></div>
  <div>已恢复 / 已处理<strong className="records-value">{counts.recovered}</strong></div></section>;
}

const filters = { all: '全部事件', pending: '待处理', recovered: '已恢复 / 已处理' } as const;
const messageFilters = { attention: '需要看', all: '全部', unread: '未读', mentions: '@我', direct: '私聊', group: '群聊' };

function EventWorkspace({ alerts }: { alerts: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const owner = useOwnerId();
  const root = useRef<HTMLDivElement>(null);
  const filter = params.get('status') ?? 'all';
  const device = params.get('device');
  const search = new URLSearchParams();
  if (device) search.set('device', device);
  const list = useResource<Get<typeof events>>(events + (search.size ? '?' + search : ''));
  const clock = useResource<Get<'/v1/health'>>(alerts ? null : '/v1/health');
  const messages = useResource<Get<'/v1/conversations'>>(alerts ? '/v1/conversations' : null);
  const visible = list.data?.items.filter(e => filter === 'all' || !Object.hasOwn(filters, filter) || e.status === filter) ?? [];
  const selected = visible.find(e => e.id === params.get('selected')) ?? visible[0];
  const counts = list.data?.counts;
  const scrollKey = JSON.stringify(['stone.events.scroll', owner, location.pathname, filter, device]);
  const ready = !!list.data;
  useLayoutEffect(() => {
    const el = alerts ? root.current : root.current?.closest('main');
    if (!el || !ready) return;
    el.scrollTop = Number(sessionStorage.getItem(scrollKey)) || 0;
    const record = () => sessionStorage.setItem(scrollKey, String(el.scrollTop));
    el.addEventListener('scroll', record, { passive: true });
    return () => el.removeEventListener('scroll', record);
  }, [ready, scrollKey, alerts]);
  function select(id: string) {
    const next = new URLSearchParams(params);
    next.set('selected', id);
    if (window.matchMedia?.('(max-width: 760px)').matches) {
      navigate('/events/' + encodeURIComponent(id), { state: { returnTo: location.pathname + '?' + next } });
    } else setParams(next, { replace: true });
  }
  return <div ref={root} className={alerts ? "records records-alerts" : "records"}><Heading title={alerts ? '消息' : '事件与告警'} icon={alerts ? MessageCircle : Bell} detail={alerts ? '线上告警' : '设备与服务的状态变化'}>
    <ActionLink to={alerts ? '/events' : '/messages/alerts'}>{alerts ? '事件与告警' : '消息中的线上告警'}</ActionLink></Heading>
    <div className="records-stack">{alerts && <nav className="filter-bar" aria-label="消息筛选">{Object.entries(messageFilters).map(([key,label]) => <Link key={key} className="filter-chip" to={'/messages?filter=' + key}>{label} {(key === 'attention' || key === 'mentions' || key === 'unread') && messages.data?.counts[key]}</Link>)}<span className="filter-chip active-soft">线上告警 {counts?.total}</span></nav>}
      <nav className="filter-bar" aria-label="事件状态">{Object.entries(filters).map(([key,label]) => <button className={'filter-chip ' + (key === filter ? 'active-soft' : '')} key={key} aria-pressed={key === filter} onClick={() => {
        const next = new URLSearchParams(params); next.set('status', key); next.delete('selected'); setParams(next, { replace: true });
      }}>{label} {counts?.[key === 'all' ? 'total' : key as 'pending' | 'recovered']}</button>)}</nav>
      {!alerts && clock.data && list.data && <AlertTrend items={list.data.items} clock={clock.data.now} counts={list.data.counts} />}
      <Result resource={list}>{() => <div className="two-col"><section className="records-stack" aria-label="事件列表">
        {visible.length === 0 && <EmptyState title="这里是空的" description="当前筛选没有事件。" />}{visible.map(e => <button key={e.id} className={'records-item records-event' + (selected?.id === e.id ? ' is-selected' : '')} aria-pressed={selected?.id === e.id} onClick={() => select(e.id)}>
          <div className="records-row"><strong>{e.title}</strong><Status good={e.status === 'recovered'} label={e.statusLabel} /></div><p>{e.summary}</p><div className="records-meta">{[e.timeLabel, e.service].filter(Boolean).join(' · ')}</div><span className="records-event-link">查看事件</span>
        </button>)}</section>{selected && <aside className="records-selected-event"><EventRecord key={selected.id} id={selected.id} /></aside>}
      </div>}</Result>
    </div></div>;
}

export const EventsPage = () => <EventWorkspace alerts={false} />;
export const AlertsPage = () => <EventWorkspace alerts />;
export function EventDetailPage() {
  const { eventId } = useParams();
  return <div className="records narrow"><EventRecord key={eventId} id={eventId ?? ''} full /></div>;
}
