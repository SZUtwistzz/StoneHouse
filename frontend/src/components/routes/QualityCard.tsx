import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { write } from '../../live/api';
import { ErrorText, useSubmit } from '../../live/LifeUI';
import { useTween } from '../viz/charts';
import { Button, Disclosure, SourceLine } from '../ui';
import type { Overview } from './FlightMap';
import { MUTED, chainColor, type Grade } from './palette';

export type Quality = Overview['routes'][number]['quality'];
type CheckRequest = Overview['checkRequest'];

const STATUS_MARK = { pass: '✓', warn: '!', fail: '✕', unknown: '–' } as const;

/** Score ring. Sweeps in once from zero (skipped under reduced motion); the colour follows the grade. */
export function ScoreRing({ quality, size = 'lg', label }: { quality: Quality; size?: 'lg' | 'sm'; label?: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const score = quality.score;
  const [shown] = useTween([ready && score != null ? score : 0], 900);
  const big = size === 'lg';
  const r = big ? 46 : 12;
  const stroke = big ? 8 : 3.5;
  const box = (r + stroke) * 2;
  const c = 2 * Math.PI * r;
  const color = score == null ? MUTED : chainColor(quality.grade as Grade, 'ok');
  return <svg className={'rt-ring-score is-' + size} width={box} height={box} viewBox={`0 0 ${box} ${box}`} role="img"
    aria-label={label ?? (score == null ? '还没有分数' : `${score} 分，${quality.gradeLabel}`)}>
    <circle cx={box / 2} cy={box / 2} r={r} className="rt-ring-track" strokeWidth={stroke} />
    {score != null && <circle cx={box / 2} cy={box / 2} r={r} className="rt-ring-arc" stroke={color} strokeWidth={stroke}
      strokeDasharray={`${(c * (shown ?? 0)) / 100} ${c}`} transform={`rotate(-90 ${box / 2} ${box / 2})`} />}
    <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="rt-ring-num">{score == null ? '–' : Math.round(shown ?? 0)}</text>
  </svg>;
}

function DimensionBars({ quality }: { quality: Quality }) {
  return <dl className="rt-dims">
    {quality.dimensions.map(d => <div key={d.key} className="rt-dim">
      <dt>{d.label}</dt>
      <dd>
        <svg className="rt-dim-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
          <rect x="0" y="0" width="100" height="6" rx="3" className="rt-dim-track" />
          {d.score != null && <rect x="0" y="0" width={Math.max(2, d.score)} height="6" rx="3" fill={chainColor(d.score >= 85 ? 'excellent' : d.score >= 70 ? 'good' : d.score >= 50 ? 'fair' : 'poor', 'ok')} />}
        </svg>
        <span className="hl-num">{d.score ?? '未检测'}</span>
      </dd>
    </div>)}
  </dl>;
}

/** Every check behind the score, grouped by dimension, with where each result came from. */
export function CheckList({ quality }: { quality: Quality }) {
  return <div className="rt-checks">
    {quality.dimensions.filter(d => d.checks.length).map(d => <section key={d.key} className="rt-check-group">
      <h3>{d.label}<span className="hl-num">{d.score ?? '未检测'}</span></h3>
      <ul>
        {d.checks.map(c => <li key={c.key} className={'rt-check is-' + c.status}>
          <span className="rt-check-mark" aria-label={c.statusLabel}>{STATUS_MARK[c.status]}</span>
          <span className="rt-check-label">{c.label}</span>
          <span className="rt-check-detail">{c.detail}</span>
          <span className="rt-check-source">{c.deduction ? `−${c.deduction} · ` : ''}{c.source}</span>
        </li>)}
      </ul>
    </section>)}
  </div>;
}

function RequestButton({ request, stale }: { request: CheckRequest; stale: boolean }) {
  const { run, busy, error } = useSubmit();
  const pending = request?.state === 'waiting' || request?.state === 'running';
  return <div className="rt-request">
    <Button size="sm" variant="ghost" icon={RefreshCw} busy={busy} disabled={stale || pending}
      onClick={() => run(async () => { await write('POST', '/v1/homelab/proxy/check-requests'); })}>
      {pending ? '检测中' : '立即检测'}
    </Button>
    <span className="hl-muted" aria-live="polite">
      {stale ? 'Mac 离线，暂时无法检测' : request ? `${request.stateLabel}${request.state === 'done' && request.doneLabel ? ` · ${request.doneLabel}` : ''}` : ''}
    </span>
    {error && <ErrorText text={error} />}
  </div>;
}

/** 「当前梯子」: the chain the Mac is using right now, its score, four dimensions and what costs it most. */
export function QualityCard({ current, request, stale, onOpen }: { current: Overview['current']; request: CheckRequest; stale: boolean; onOpen: (key: string) => void }) {
  if (!current) {
    return <section className="rt-quality is-empty" aria-label="当前梯子">
      <p className="rt-quality-empty">还没有识别出 Mac 正在用哪条链路。下一轮测速后会出现在这里。</p>
      <RequestButton request={request} stale={stale} />
    </section>;
  }
  return <section className="rt-quality" aria-label="当前梯子">
    <div className="rt-quality-score">
      <ScoreRing quality={current.quality} />
      <p className="rt-grade">{current.quality.gradeLabel ?? '还没有分数'}</p>
    </div>
    <div className="rt-quality-main">
      <p className="rt-quality-title">
        <span className="hl-muted">{current.matched ? '当前在用' : '当前出口（没有匹配到已配置的链路）'}</span>
        {current.matched && current.routeKey
          ? <button type="button" className="rt-quality-name" onClick={() => onOpen(current.routeKey!)}>{current.name}</button>
          : <strong className="rt-quality-name">{current.egressLabel ?? current.name}</strong>}
      </p>
      {current.matched && current.egressLabel && <p className="hl-muted">{current.egressLabel}</p>}
      {current.quality.issues.length > 0 && <ul className="rt-issues" aria-label="扣分最多">
        {current.quality.issues.map(i => <li key={i}>{i}</li>)}
      </ul>}
      <div className="rt-quality-foot">
        <SourceLine source="Mac 自动识别" updatedAt={current.checkedAt} updatedLabel={current.checkedLabel ?? undefined} />
        <RequestButton request={request} stale={stale} />
      </div>
    </div>
    <div className="rt-quality-dims">
      <DimensionBars quality={current.quality} />
      <Disclosure className="rt-checks-fold" summary={<>展开全部检测（{current.quality.checkCount} 项）</>}>
        <CheckList quality={current.quality} />
      </Disclosure>
    </div>
  </section>;
}
