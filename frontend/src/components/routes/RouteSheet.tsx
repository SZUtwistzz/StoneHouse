import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useResource, write, type Get } from '../../live/api';
import { ErrorText, Result, useSubmit } from '../../live/LifeUI';
import { DeviceChart } from '../homelab/DeviceChart';
import { Meter } from '../homelab/marks';
import { Disclosure, Section, Segmented, Select, Sheet, SourceLine } from '../ui';
import { CheckList, ScoreRing } from './QualityCard';

type RouteDetail = Get<'/v1/homelab/proxy/routes/{key}'>;
type NodeDetail = Get<'/v1/homelab/proxy/nodes/{key}'>;
type Service = RouteDetail['services'][number];
type Range = '1h' | '24h' | '7d';
const RANGES = [{ value: '1h' as const, label: '1 小时' }, { value: '24h' as const, label: '24 小时' }, { value: '7d' as const, label: '7 天' }];

/** Keep the last reading on screen while the range changes, so the sheet never flashes a skeleton. */
function useRanged<T extends { key: string }>(base: string, key: string, range: Range) {
  const result = useResource<T>(range === '1h' ? base : base + '?range=' + range);
  const last = useRef<T | null>(null);
  if (result.data) last.current = result.data;
  return { ...result, data: result.data ?? (last.current?.key === key ? last.current : null) };
}

const niceMax = (v: number) => {
  const step = v <= 50 ? 10 : v <= 200 ? 50 : v <= 1000 ? 100 : 500;
  return Math.max(step, Math.ceil((v * 1.15) / step) * step);
};

/** Mac → entry → exit, each hop's share of the whole drawn to scale. */
function HopBar({ route }: { route: RouteDetail }) {
  const parts = route.hops.map(h => ({ name: h.name, ms: h.latencyMs }));
  const known = parts.every(p => p.ms != null) && parts.length > 0;
  const total = known ? parts.reduce((s, p) => s + (p.ms ?? 0), 0) || 1 : 1;
  let x = 0;
  return <figure className="rt-hops">
    <svg viewBox="0 0 100 8" preserveAspectRatio="none" className="rt-hops-bar" aria-hidden="true">
      {known && parts.map((p, i) => {
        const w = ((p.ms ?? 0) / total) * 100;
        const rect = <rect key={i} x={x} y={0} width={Math.max(0, w - 0.6)} height={8} className={'rt-hop-seg is-' + i} />;
        x += w;
        return rect;
      })}
      {!known && <rect x={0} y={0} width={100} height={8} className="rt-hop-seg is-unknown" />}
    </svg>
    <figcaption>
      <ol className="rt-hop-list">
        <li><span className="rt-hop-name">Mac</span></li>
        {parts.map((p, i) => <li key={i}><span className="rt-hop-name">{p.name}</span><span className="hl-num">{p.ms != null ? `${i === parts.length - 1 && parts.length > 1 ? '约 ' : ''}${Math.round(p.ms)} ms` : '暂无采样'}</span></li>)}
      </ol>
    </figcaption>
  </figure>;
}

function ServiceFacts({ service }: { service: Service }) {
  const share = service.traffic ? Math.round(service.traffic.share * 1000) / 10 : null;
  return <div className="rt-fact-row">
    <div className="rt-fact-main"><strong>{service.name}</strong><span className="hl-muted">{service.kindLabel}</span></div>
    {service.traffic && share != null && <div className="rt-traffic">
      <Meter percent={share} label={`已用流量 ${service.traffic.label}`} />
      <span className="hl-muted">{service.traffic.label}{service.traffic.resetsLabel ? `，${service.traffic.resetsLabel}` : ''}</span>
    </div>}
    {service.renewal && <Link className="hl-muted rt-renewal" to={service.renewal.href}>{service.renewal.label}</Link>}
    {service.alert && <Link className="rt-alert-line" to={service.alert.href}>{service.alert.title}</Link>}
  </div>;
}

/** Personal setting: which 订阅 record pays for this service. Kept apart from measured facts. */
function SubscriptionLink({ service }: { service: Service }) {
  const subs = useResource<Get<'/v1/subscriptions'>>('/v1/subscriptions');
  const { run, busy, error } = useSubmit();
  const save = (value: string) => run(async () => {
    await write('PUT', `/v1/homelab/proxy/services/${encodeURIComponent(service.key)}/subscription`, { subscriptionId: value || null }, { version: service.link.version });
  });
  return <label className="field rt-link-field">
    <span className="field-label">{service.name} 的到期日来自</span>
    <Select ariaLabel={`${service.name} 的到期日来自`} value={service.link.subscriptionId ?? ''} disabled={busy || !subs.data} onChange={save}
      options={[{ value: '', label: '不关联订阅' }, ...(subs.data?.items.map(s => ({ value: s.id, label: `${s.name} · ${s.nextRenewalLabel}` })) ?? [])]} />
    {error && <ErrorText text={error} />}
  </label>;
}

export function RouteSheet({ routeKey, close }: { routeKey: string; close: () => void }) {
  const [range, setRange] = useState<Range>('1h');
  const result = useRanged<RouteDetail>('/v1/homelab/proxy/routes/' + encodeURIComponent(routeKey), routeKey, range);
  const r = result.data;
  const long = range !== '1h';
  return <Sheet title={r?.name ?? '链路详情'} size="lg" placement="side" onClose={close}>
    <Result resource={result}>{r => <div className="rt-sheet">
      <p className="rt-sheet-lead">
        <span className={'rt-state is-' + r.status}><i aria-hidden="true" />{r.statusLabel}</span>
        {[r.latencyLabel ?? '暂无采样', r.lossLabel ? `丢包 ${r.lossLabel}` : null, r.jitterLabel ? `抖动 ${r.jitterLabel}` : null].filter(Boolean).map(t => <span key={t} className="hl-num">{t}</span>)}
      </p>
      <HopBar route={r} />

      <Section title="质量">
        <div className="rt-sheet-quality">
          <ScoreRing quality={r.quality} />
          <div>
            <p className="rt-grade">{r.quality.gradeLabel ?? '还没有分数'}{r.current ? ' · 当前在用' : ''}</p>
            {r.quality.issues.length > 0 && <ul className="rt-issues" aria-label="扣分最多">{r.quality.issues.map(i => <li key={i}>{i}</li>)}</ul>}
          </div>
        </div>
        <CheckList quality={r.quality} />
      </Section>

      <Section title="延迟" action={<Segmented size="sm" label="时间范围" options={RANGES} value={range} onChange={setRange} />}>
        {r.latencySeries.length >= 3
          ? <DeviceChart title="延迟" current={r.latencyLabel ?? '暂无采样'} points={r.latencySeries} max={niceMax(Math.max(...r.latencySeries.map(p => p.value)))} unit="ms" long={long} />
          : <p className="records-meta">这段时间的采样不足 3 次{r.latencyLabel ? `，上次测得 ${r.latencyLabel}` : ''}。</p>}
        {r.lossSeries.length >= 3 && r.lossSeries.some(p => p.value > 0) &&
          <DeviceChart title="丢包" current={r.lossLabel ?? '0%'} points={r.lossSeries} max={Math.max(10, niceMax(Math.max(...r.lossSeries.map(p => p.value))))} unit="%" long={long} />}
      </Section>

      <Section title="出口与可用性">
        <dl className="hl-facts">
          <div><dt>出口</dt><dd>{r.egress?.label ?? '还没有检查过'}</dd></div>
          {r.unlock.map(u => <div key={u.service}><dt>{u.label}</dt><dd className={'rt-unlock is-' + u.status}>{u.status === 'ok' ? [u.latencyLabel ?? '可用', u.regionLabel].filter(Boolean).join(' · ') : u.tag.replace(u.label + ' ', '')}</dd></div>)}
        </dl>
        {r.checkedLabel && <p className="hl-muted">上次检查 {r.checkedLabel}</p>}
      </Section>

      {r.services.length > 0 && <Section title="途经服务">
        <div className="rt-facts">{r.services.map(s => <ServiceFacts key={s.key} service={s} />)}</div>
        <Disclosure className="records-source-details" summary="到期日设置">
          {r.services.map(s => <SubscriptionLink key={s.key} service={s} />)}
        </Disclosure>
      </Section>}

      {r.events.length > 0 && <Section title="相关事件">
        <div className="records-list">{r.events.map(e => <Link key={e.id} to={e.href} className="records-flat">
          <div><strong>{e.title}</strong><div className="records-meta">{e.timeLabel}</div></div>
          <span className={'rt-state is-' + (e.status === 'recovered' ? 'ok' : 'degraded')}><i aria-hidden="true" />{e.statusLabel}</span>
        </Link>)}</div>
      </Section>}

      <SourceLine source="Mac 测速" updatedLabel={r.updatedLabel ?? undefined} extra={r.checkedLabel ? <span className="ui-source-pop-row"><span>出口检查</span><strong>{r.checkedLabel}</strong></span> : undefined} />
    </div>}</Result>
  </Sheet>;
}

export function NodeSheet({ nodeKey, close }: { nodeKey: string; close: () => void }) {
  const [range, setRange] = useState<Range>('1h');
  const result = useRanged<NodeDetail>('/v1/homelab/proxy/nodes/' + encodeURIComponent(nodeKey), nodeKey, range);
  return <Sheet title={result.data ? `${result.data.serviceName} · ${result.data.name}` : '节点详情'} placement="side" onClose={close}>
    <Result resource={result}>{n => <div className="rt-sheet">
      <p className="rt-sheet-lead">
        <span className={'rt-state is-' + n.status}><i aria-hidden="true" />{n.statusLabel}</span>
        {[n.regionLabel, n.latencyLabel ?? '暂无采样', n.lossLabel ? `丢包 ${n.lossLabel}` : null].filter(Boolean).map(t => <span key={t} className="hl-num">{t}</span>)}
      </p>
      <Section title="延迟" action={<Segmented size="sm" label="时间范围" options={RANGES} value={range} onChange={setRange} />}>
        {n.latencySeries.length >= 3
          ? <DeviceChart title="延迟" current={n.latencyLabel ?? '暂无采样'} points={n.latencySeries} max={niceMax(Math.max(...n.latencySeries.map(p => p.value)))} unit="ms" long={range !== '1h'} />
          : <p className="records-meta">这段时间的采样不足 3 次{n.latencyLabel ? `，上次测得 ${n.latencyLabel}` : ''}。</p>}
      </Section>
      <SourceLine source="Mac 测速" updatedLabel={n.updatedLabel ?? undefined} />
    </div>}</Result>
  </Sheet>;
}
