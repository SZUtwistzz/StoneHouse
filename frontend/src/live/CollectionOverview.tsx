import { lazy, Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useResource, type Get } from './api';
import StarMap2D from '../components/starmap/StarMap2D';
import { buildGraph, layoutGraph, type ReadState, type StarItem } from '../components/starmap/layout';
import { colorSlots } from '../components/viz/geometry';
import '../components/viz/viz.css';
import '../components/starmap/starmap.css';

const StarMap3D = lazy(() => import('../components/starmap/StarMap3D'));

type CollectionList = Get<'/v1/collections'>;
type Overview = Get<'/v1/collections/overview'>;

const canWebGL = () => {
  if (typeof window === 'undefined' || (typeof WebGL2RenderingContext === 'undefined' && typeof WebGLRenderingContext === 'undefined')) return false;
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') ?? c.getContext('webgl')); } catch { return false; }
};
const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

/** Night-sky card with the knowledge star map; topic clicks drive the page's ?topic= filter. */
function StarMapCard({ list, overview, focusTopic, onTopic, onOpen }: {
  list: CollectionList; overview: Overview; focusTopic: string | null;
  onTopic: (name: string | null) => void; onOpen: (id: string) => void;
}) {
  const states = useMemo(() => new Map(overview.states.map(s => [s.id, s.state as ReadState])), [overview]);
  const graph = useMemo(() => buildGraph(list.items, list.facets.categories, states), [list, states]);
  const layout = useMemo(() => layoutGraph(graph), [graph]);
  const [mode] = useState<'3d' | '2d'>(() => (canWebGL() && !media('(prefers-reduced-motion: reduce)') ? '3d' : '2d'));
  const [failed, setFailed] = useState(false);
  const [hot, setHot] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const quality = media('(max-width: 760px), (pointer: coarse)') ? 'low' : 'high';
  const mapProps = {
    graph, layout, focusTopic, hotTopic: hot,
    onTopic: (t: { id: string } | null) => onTopic(t ? t.id : null),
    onOpen: (it: StarItem) => onOpen(it.id),
    onActive: setActive,
  };
  const two = <StarMap2D {...mapProps} />;
  return <section className="sky-card" aria-labelledby="sky-title">
    <div className="sky-head">
      <div><h2 className="sky-title" id="sky-title">知识星图</h2>
        <p className="sky-sub">{overview.total.items} 条收藏 · {overview.total.topics} 个主题{overview.cooccurrence[0] ? ` · ${overview.cooccurrence[0].a} 与 ${overview.cooccurrence[0].b} 交集最多（${overview.cooccurrence[0].count} 条）` : ''}</p></div>
      <p className="sky-caption" aria-live="polite">{active ?? (mode === '3d' && !failed ? '拖动旋转 · 点主题飞过去 · 点星星打开' : '点主题筛选 · 点星星打开')}</p>
    </div>
    <div className="sky-stage">
      {graph.items.length === 0
        ? <p className="sky-empty">收藏的内容会在这里连成星图。</p>
        : mode === '3d' && !failed
          ? <Suspense fallback={two}><StarMap3D {...mapProps} quality={quality} onFail={() => setFailed(true)} /></Suspense>
          : two}
      <div className="sky-vignette" aria-hidden="true" />
    </div>
    <div className="sky-foot">
      <div className="sky-chips" role="group" aria-label="星图主题">
        <button type="button" className="sky-chip" aria-pressed={!focusTopic} onClick={() => onTopic(null)}>全部 {overview.total.items}</button>
        {graph.topics.map(t => <button key={t.id} type="button" className="sky-chip" aria-pressed={focusTopic === t.id}
          onPointerEnter={() => setHot(t.id)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(t.id)} onBlur={() => setHot(null)}
          onClick={() => onTopic(focusTopic === t.id ? null : t.id)}>
          <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="4" fill={t.color} /></svg>{t.name} {t.count}</button>)}
      </div>
      {graph.hiddenItems > 0 && <span className="sky-note">星图只画最近 300 条</span>}
    </div>
  </section>;
}

function Ring({ value }: { value: number }) {
  const r = 15, c = 2 * Math.PI * r;
  return <svg className="ov-ring" viewBox="0 0 40 40" aria-hidden="true">
    <circle cx="20" cy="20" r={r} className="ov-ring-track" />
    <circle cx="20" cy="20" r={r} className="ov-ring-fill" strokeDasharray={`${(c * value).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 20 20)" />
  </svg>;
}

function ContinueReading({ items }: { items: Overview['continue'] }) {
  return <section className="viz-card ov-continue" aria-labelledby="ov-continue">
    <div className="viz-card-head"><h2 className="viz-card-title" id="ov-continue">接着读</h2></div>
    {items.length ? <div className="ov-continue-list">{items.map(c => <Link key={c.id} to={c.href} className="ov-continue-item">
      <Ring value={c.progress} />
      <span><strong>{c.title}</strong><span className="viz-meta">{c.progressLabel}{c.deviceName ? ` · ${c.deviceName}` : ''} · {c.sourceName}</span></span>
    </Link>)}</div> : <p className="viz-card-sub">还没有读到一半的内容。</p>}
  </section>;
}

const STATES: Array<{ key: 'unread' | 'reading' | 'done' | 'linkOnly'; label: string }> = [
  { key: 'unread', label: '未读' }, { key: 'reading', label: '在读' }, { key: 'done', label: '读完' }, { key: 'linkOnly', label: '仅链接' },
];

function Backlog({ reading }: { reading: Overview['reading'] }) {
  const total = Math.max(1, STATES.reduce((n, s) => n + reading[s.key], 0));
  let x = 0;
  return <section className="viz-card" aria-labelledby="ov-backlog">
    <div className="viz-card-head"><h2 className="viz-card-title" id="ov-backlog">未读积压</h2><span className="viz-card-meta" title={reading.rule}>还要 {reading.remainingLabel}</span></div>
    <p className="ov-backlog-big">{reading.unread + reading.reading}<small> 条没看完</small></p>
    <svg className="ov-stack" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label={STATES.map(s => `${s.label} ${reading[s.key]}`).join('，')}>
      {STATES.map(s => { const w = (reading[s.key] / total) * 100; const r = <rect key={s.key} className={`ov-stack-${s.key}`} x={x} y="0" width={Math.max(0, w - 0.6)} height="12" rx="2" />; x += w; return r; })}
    </svg>
    <ul className="ov-legend">{STATES.map(s => <li key={s.key}><i className={`ov-stack-${s.key}`} />{s.label}<b>{reading[s.key]}</b></li>)}</ul>
  </section>;
}

const FORMAT_SLOT: Record<string, number> = { article: 6, blog: 8, video: 2, link: 11 };

function Rhythm({ rhythm }: { rhythm: Overview['rhythm'] }) {
  const cap = 8;
  const W = 52 * 10, H = cap * 10 + 4;
  const busiest = rhythm.busiestWeek;
  return <section className="viz-card" aria-labelledby="ov-rhythm">
    <div className="viz-card-head"><h2 className="viz-card-title" id="ov-rhythm">收藏节奏</h2>
      <span className="viz-card-meta">本周 {rhythm.thisWeek} 条{busiest ? ` · 最多的一周 ${Number(busiest.weekStart.slice(5, 7))} 月 ${Number(busiest.weekStart.slice(8))} 日起 ${busiest.count} 条` : ''}</span></div>
    <svg className="ov-dots" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`近 52 周收藏数，本周 ${rhythm.thisWeek} 条`}>
      {rhythm.weeks.map((w, i) => {
        const dots: number[] = [];
        for (const f of ['article', 'blog', 'video', 'link'] as const) for (let k = 0; k < w.byFormat[f]; k++) dots.push(FORMAT_SLOT[f]!);
        return <g key={w.weekStart} transform={`translate(${i * 10 + 5} 0)`}><title>{`${w.weekStart} 起一周 ${w.count} 条`}</title>
          <rect className="ov-dots-hit" x="-5" y="0" width="10" height={H} />
          {dots.length === 0 && <circle cy={H - 5} r="1.2" className="ov-dots-empty" />}
          {dots.slice(0, cap).map((slot, k) => <circle key={k} cy={H - 5 - k * 10} r="3.6" data-c={slot} className="ov-dot" />)}
          {dots.length > cap && <text y="8" className="ov-dots-more">+</text>}
        </g>;
      })}
    </svg>
    <div className="ov-dots-axis"><span>一年前</span><span>本周</span></div>
    <ul className="ov-legend ov-legend--inline">{(['article', 'blog', 'video', 'link'] as const).map(f => <li key={f}><i className="ov-dot-key" data-c={FORMAT_SLOT[f]} />{{ article: '文章', blog: '博客', video: '视频', link: '链接' }[f]}</li>)}</ul>
  </section>;
}

/** 10×10 waffle: each square ≈ 1% of the library, allocated by largest remainder. */
function Sources({ sources, formats }: { sources: Overview['sources']; formats: Overview['formats'] }) {
  const total = Math.max(1, sources.reduce((n, s) => n + s.count, 0));
  const slots = colorSlots(sources.map(s => s.name));
  const raw = sources.map(s => (s.count / total) * 100);
  const cells = raw.map(Math.floor);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem);
  for (let k = 0; cells.reduce((n, c) => n + c, 0) < 100 && k < order.length; k++) cells[order[k]!.i]!++;
  const squares = cells.flatMap((n, i) => Array<number>(n).fill(i));
  return <section className="viz-card" aria-labelledby="ov-sources">
    <div className="viz-card-head"><h2 className="viz-card-title" id="ov-sources">来源与形式</h2></div>
    <div className="ov-waffle-wrap">
      <svg className="ov-waffle" viewBox="0 0 100 100" role="img" aria-label={sources.map(s => `${s.name} ${s.count} 条`).join('，')}>
        {squares.map((src, k) => <rect key={k} x={(k % 10) * 10 + 0.8} y={Math.floor(k / 10) * 10 + 0.8} width="8.4" height="8.4" rx="2" data-c={slots.get(sources[src]!.name)} className="ov-waffle-cell" />)}
      </svg>
      <ul className="ov-legend">{sources.map(s => <li key={s.platform}><i className="ov-dot-key" data-c={slots.get(s.name)} />{s.name}<b>{s.count}</b></li>)}</ul>
    </div>
    <p className="ov-formats">{formats.map(f => <span key={f.format}><i className="ov-dot-key" data-c={FORMAT_SLOT[f.format]} />{f.label} {f.count}</span>)}</p>
  </section>;
}

/** Top of /collection: star map + four modules. The list below stays as it was. */
export function CollectionOverview({ focusTopic, onTopic, onOpen }: { focusTopic: string | null; onTopic: (name: string | null) => void; onOpen: (id: string) => void }) {
  const list = useResource<CollectionList>('/v1/collections');
  const overview = useResource<Overview>('/v1/collections/overview');
  if (!list.data || !overview.data) return null;
  const o = overview.data;
  return <div className="ov-stack-page">
    <StarMapCard list={list.data} overview={o} focusTopic={focusTopic} onTopic={onTopic} onOpen={onOpen} />
    <div className="ov-grid">
      <ContinueReading items={o.continue} />
      <Backlog reading={o.reading} />
      <Rhythm rhythm={o.rhythm} />
      <Sources sources={o.sources} formats={o.formats} />
    </div>
  </div>;
}
