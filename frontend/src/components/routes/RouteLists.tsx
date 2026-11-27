import { Link } from 'react-router-dom';
import { Meter } from '../homelab/marks';
import { ListGroup, ListRow } from '../ui';
import { ScoreRing } from './QualityCard';
import type { Overview, RouteView } from './FlightMap';

type Service = Overview['services'][number];
type Kind = RouteView['hops'][number]['kind'];

/** The chain as a row of tiny marks: Mac, then each hop. The joining line carries the status. */
function HopStrip({ route }: { route: RouteView }) {
  const step = 18;
  const w = 8 + route.hops.length * step + 8;
  const mark = (kind: Kind | 'home', x: number) => {
    if (kind === 'home') return <circle key="home" cx={x} cy={8} r={3} className="rt-mini is-home" />;
    if (kind === 'airport') return <rect key={x} x={x - 3.2} y={4.8} width={6.4} height={6.4} transform={`rotate(45 ${x} 8)`} className="rt-mini" />;
    if (kind === 'vps') return <rect key={x} x={x - 3.5} y={4.5} width={7} height={7} rx={1} className="rt-mini" />;
    return <circle key={x} cx={x} cy={8} r={3.6} className="rt-mini" />;
  };
  return <svg className="rt-strip" width={w} height={16} viewBox={`0 0 ${w} 16`} aria-hidden="true">
    <path d={`M8 8H${8 + route.hops.length * step}`} className={'rt-strip-line is-' + route.status} />
    {mark('home', 8)}
    {route.hops.map((h, i) => mark(h.kind, 8 + (i + 1) * step))}
  </svg>;
}

function metrics(r: RouteView) {
  if (r.status === 'down') return '没有测到响应';
  return [r.latencyLabel, r.lossLabel && r.lossPct ? `丢包 ${r.lossLabel}` : null, r.jitterLabel ? `抖动 ${r.jitterLabel}` : null].filter(Boolean).join('，');
}

export function RouteList({ routes, selected, linkFor }: { routes: RouteView[]; selected: string | null; linkFor: (key: string) => string }) {
  return <ListGroup label="链路">
    {routes.map(r => <ListRow key={r.key} to={linkFor(r.key)} selected={selected === r.key} className="rt-row"
      leading={<HopStrip route={r} />}
      title={<>{r.name}{r.current && <span className="rt-current">当前</span>}{r.alert && <span className="rt-alert-dot" aria-label="有待处理提醒" />}</>}
      subtitle={<span className="rt-row-sub">
        <span className="rt-row-line"><span className={'rt-state is-' + r.status}><i aria-hidden="true" />{r.statusLabel}</span><span className="hl-num">{metrics(r)}</span></span>
        {r.unlock.length > 0 && <span className="rt-tags">{r.unlock.map(u => <span key={u.service} className={'rt-tag is-' + u.status}>{u.tag}</span>)}</span>}
      </span>}
      meta={<span className="rt-row-score">
        <ScoreRing quality={r.quality} size="sm" label={r.quality.score == null ? '还没有分数' : `${r.quality.score} 分，${r.quality.gradeLabel}`} />
        <span className="rt-row-issue">{r.quality.topIssue ?? r.quality.gradeLabel ?? '还没有检查'}</span>
      </span>} />)}
  </ListGroup>;
}

/** Every node of an airport, one square each, grouped by region. Square colour = status. */
function NodeHeatStrip({ service, linkFor }: { service: Service; linkFor: (key: string) => string }) {
  const groups = new Map<string, Service['nodes']>();
  for (const n of service.nodes) groups.set(n.regionLabel, [...(groups.get(n.regionLabel) ?? []), n]);
  return <span className="rt-heat" role="group" aria-label={`${service.name}的全部节点`}>
    {[...groups].map(([region, nodes]) => <span key={region} className="rt-heat-group">
      <span className="rt-heat-cells">{nodes.map(n => <Link key={n.key} to={linkFor(n.key)} className={'rt-cell is-' + n.status + (n.pinned ? ' is-pinned' : '')}
        aria-label={`${n.name}，${n.statusLabel}${n.latencyLabel ? '，' + n.latencyLabel : ''}`} title={`${n.name} · ${n.latencyLabel ?? n.statusLabel}`} />)}</span>
      <span className="rt-heat-label">{region}</span>
    </span>)}
  </span>;
}

function serviceSub(s: Service) {
  if (s.kind === 'residential') return s.egress?.label ?? `${s.regionLabel || '出口'}，还没有检查过`;
  if (s.kind === 'vps') return [s.regionLabel, s.counts.down ? '没有响应' : s.counts.degraded ? '变慢' : '正常'].filter(Boolean).join('，');
  const { ok, degraded, down } = s.counts;
  return `${s.nodes.length} 个节点，${ok} 个正常${degraded ? `，${degraded} 个变慢` : ''}${down ? `，${down} 个无响应` : ''}`;
}

export function ServiceList({ services, nodeLink }: { services: Service[]; nodeLink: (key: string) => string }) {
  return <ListGroup label="服务">
    {services.map(s => {
      const share = s.traffic ? Math.round(s.traffic.share * 1000) / 10 : null;
      return <ListRow key={s.key} className="rt-row rt-service"
        title={<>{s.name}<span className="hl-muted rt-kind">{s.kindLabel}</span></>}
        subtitle={<span className="rt-service-sub">
          <span>{serviceSub(s)}</span>
          {s.kind === 'airport' && s.nodes.length > 0 && <NodeHeatStrip service={s} linkFor={nodeLink} />}
          {s.alert && <Link className="rt-alert-line" to={s.alert.href}>{s.alert.title}</Link>}
        </span>}
        meta={<span className="rt-service-meta">
          {s.traffic && share != null && <span className="rt-traffic"><Meter percent={share} label={`已用流量 ${s.traffic.label}`} /><span className="hl-num">{s.traffic.label}</span></span>}
          {s.renewal && <Link className="hl-muted" to={s.renewal.href}>{s.renewal.label}</Link>}
        </span>} />;
    })}
  </ListGroup>;
}
