import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  centsLabel, dayDiff, initial, linePath, packCircles, shiftDate, splitAmount, stackTimeline, stepPath, streamLayers, weekdayMon,
} from './geometry';
import { brandLogo } from './brands';
import './viz.css';
import './brands.css';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Container width (px), re-measured on resize. Falls back to `fallback` where layout is unavailable (tests). */
export function useWidth<T extends HTMLElement>(fallback = 480) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Tween an array of numbers when it changes (250 ms ease-out). First render and reduced motion jump straight to the target;
 * arrays of a different length also jump (nothing sensible to morph between).
 */
export function useTween(target: number[], ms = 250): number[] {
  const key = target.join(',');
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    const next = key ? key.split(',').map(Number) : [];
    if (start.length !== next.length || reducedMotion() || typeof requestAnimationFrame !== 'function') {
      from.current = next;
      setShown(next);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - p) ** 2;
      const v = next.map((t, i) => start[i]! + (t - start[i]!) * e);
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [key, ms]);
  return shown.length === target.length ? shown : target;
}

/** Money with the decimals set smaller. Shows the server label at rest; rolls through intermediate values when it changes. */
export function Amount({ label, cents, className = '' }: { label: string; cents?: number; className?: string }) {
  const [shown] = useTween(cents === undefined ? [] : [cents], 420);
  const text = cents === undefined || shown === undefined || Math.round(shown) === cents ? label : centsLabel(Math.round(shown));
  const [whole, decimals] = splitAmount(text);
  // The full label stays one text node for screen readers and text search; the split copy is visual only.
  return <span className={`viz-amount ${className}`}><span className="sr-only">{label}</span>
    <span aria-hidden="true">{whole}{decimals && <span className="viz-amount-dec">{decimals}</span>}</span></span>;
}

/**
 * Service icon. With a recognised `brand` it is the bundled logo: a complete app icon edge to edge, or the brand glyph on
 * the brand's plate. Otherwise a monogram tile (first character on a palette colour). Purely decorative; the name is
 * always written next to it.
 */
export function SubIcon({ name, slot, brand, size = 'md' }: { name: string; slot: number; brand?: string | null; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const logo = brand ? brandLogo(brand) : undefined;
  if (logo) {
    return <span className={`viz-icon viz-icon--${size} viz-icon--brand${logo.app ? ' viz-icon--app' : ''}`} data-c={slot} data-brand={brand} aria-hidden="true">
      <img src={logo.src} alt="" draggable={false} decoding="async" /></span>;
  }
  return <span className={`viz-icon viz-icon--${size}`} data-c={slot} aria-hidden="true">{initial(name)}</span>;
}

/**
 * Icon inside an SVG chart, `s` wide and centred on (0, cy): a complete app icon clipped to the rounded tile, the brand
 * glyph on its plate, or the monogram tile.
 */
function SvgIcon({ name, brand, s, cy, rx, tileClass, textClass, fontSize }: {
  name: string; brand?: string | null; s: number; cy: number; rx: number; tileClass: string; textClass: string; fontSize?: number;
}) {
  const clip = useId();
  const logo = brand ? brandLogo(brand) : undefined;
  const x = -s / 2, y = cy - s / 2;
  if (logo?.app) {
    return <>
      <clipPath id={clip}><rect x={x} y={y} width={s} height={s} rx={rx} /></clipPath>
      <rect className={`${tileClass} ${tileClass}--brand`} x={x} y={y} width={s} height={s} rx={rx} />
      <image className="viz-svg-logo" href={logo.src} x={x} y={y} width={s} height={s} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />
      <rect className="viz-svg-logo-edge" x={x} y={y} width={s} height={s} rx={rx} />
    </>;
  }
  const g = s * 0.68;
  return <>
    <rect className={tileClass + (logo ? ` ${tileClass}--brand` : '')} x={x} y={y} width={s} height={s} rx={rx} />
    {logo
      ? <image className="viz-svg-logo" href={logo.src} x={-g / 2} y={cy - g / 2} width={g} height={g} preserveAspectRatio="xMidYMid meet" />
      : <text className={textClass} y={cy + (fontSize ? 0 : 0.5)} fontSize={fontSize}>{initial(name)}</text>}
  </>;
}

/** Category chip filter: buttons with aria-pressed and an optional amount. */
export function ChipFilter<T extends string>({ label, options, value, onChange }: {
  label: string; value: T; onChange: (value: T) => void;
  options: Array<{ value: T; label: string; detail?: string; slot?: number }>;
}) {
  return <div className="viz-chips" role="group" aria-label={label}>
    {options.map(o => <button key={o.value} type="button" className="viz-chip" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
      {o.slot !== undefined && <span className="viz-chip-dot" data-c={o.slot} aria-hidden="true" />}
      <span>{o.label}</span>{o.detail && <span className="viz-chip-detail tabular">{o.detail}</span>}
    </button>)}
  </div>;
}

/**
 * Running total for a month. Solid up to `todayIndex`, dashed after (still to come).
 * Values are server cumulative cents; x is the day index.
 */
export function CumulativeChart({ values, todayIndex, step = false, ahead: showAhead = true, height = 120, startLabel, endLabel, label }: {
  values: number[]; todayIndex?: number; step?: boolean; ahead?: boolean; height?: number; startLabel: string; endLabel: string; label: string;
}) {
  const shown = useTween(values);
  const span = Math.max(values.length, 2) - 1;
  const max = Math.max(1, ...values) * 1.08;
  const H = 100;
  const pt = (v: number, i: number): [number, number] => [(i / span) * 100, H - (v / max) * (H - 4)];
  // Straight segments: a running total never dips, and a smoothed curve would overshoot.
  const draw = (pts: Array<[number, number]>) => (step ? stepPath(pts) : linePath(pts));
  const all = shown.map(pt);
  const cut = todayIndex === undefined ? all.length - 1 : Math.max(0, Math.min(all.length - 1, todayIndex));
  const past = all.slice(0, cut + 1);
  const ahead = all.slice(cut);
  const area = past.length > 1 ? `${draw(past)}L${past.at(-1)![0].toFixed(2)},${H}L0,${H}Z` : '';
  return <figure className="viz-cumulative">
    <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" height={height} role="img" aria-label={label}>
      <defs><linearGradient id="viz-cum-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" className="viz-fill-top" /><stop offset="1" className="viz-fill-bottom" /></linearGradient></defs>
      {area && <path className="viz-area" d={area} fill="url(#viz-cum-fill)" />}
      {past.length > 1 && <path className="viz-line" d={draw(past)} />}
      {showAhead && ahead.length > 1 && <path className="viz-line viz-line--ahead" d={draw(ahead)} />}
      {todayIndex !== undefined && cut < all.length - 1 && <circle className="viz-dot" cx={all[cut]![0]} cy={all[cut]![1]} r="1.6" />}
    </svg>
    <figcaption className="viz-axis-ends"><span>{startLabel}</span><span>{endLabel}</span></figcaption>
  </figure>;
}

export interface PackItem { key: string; name: string; value: number; slot: number; brand?: string | null; amountLabel: string; aria: string }

/** Bubble pack: area ∝ value. Hover / focus names the bubble in the caption and nudges its neighbours aside. */
export function BubblePack<T extends PackItem>({ items, caption, idle, onOpen, label }: {
  items: T[]; caption: (item: T) => ReactNode; idle: ReactNode; onOpen?: (item: T) => void; label: string;
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const values = items.map(i => i.value);
  const pack = useMemo(() => packCircles(values), [values.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hot, setHot] = useState<number | null>(null);
  const refs = useRef<Array<SVGGElement | null>>([]);
  const w = Math.max(120, width);
  const h = Math.max(1, pack.height * w);
  // Neighbour push is set imperatively: positions change per hover and must animate without re-rendering every bubble.
  useEffect(() => {
    const o = hot === null ? null : pack.bubbles.find(b => b.i === hot);
    for (const b of pack.bubbles) {
      const el = refs.current[b.i];
      if (!el) continue;
      let dx = 0, dy = 0;
      if (o && o.i !== b.i) {
        const vx = b.x - o.x, vy = b.y - o.y;
        const dist = Math.hypot(vx, vy) || 1;
        const gap = dist - o.r - b.r;
        const px = gap < 0.12 ? 6 * (1 - Math.max(0, gap) / 0.12) : 0;
        dx = (vx / dist) * px; dy = (vy / dist) * px;
      }
      el.style.setProperty('--push-x', `${dx.toFixed(1)}px`);
      el.style.setProperty('--push-y', `${dy.toFixed(1)}px`);
    }
  }, [hot, pack]);
  const hit = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width) return;
    const x = ((e.clientX - r.left) / r.width), y = ((e.clientY - r.top) / r.width);
    const found = pack.bubbles.find(b => Math.hypot(x - b.x, y - b.y) <= b.r);
    setHot(found ? found.i : null);
  };
  const current = hot === null ? null : items[hot];
  return <div className="viz-pack" ref={box}>
    <p className="viz-caption" aria-live="polite">{current ? caption(current) : idle}</p>
    {items.length > 0 && <svg className="viz-pack-svg" viewBox={`0 0 ${w} ${h}`} width="100%" role="group" aria-label={label}
      onPointerMove={hit} onPointerLeave={() => setHot(null)}>
      {pack.bubbles.map(b => {
        const item = items[b.i]!;
        const R = b.r * w;
        const s = Math.max(14, Math.min(64, R * 0.7));
        const withAmount = R >= 40;
        const iconY = withAmount ? -s / 2 - 7 : -s / 2;
        return <g key={item.key} transform={`translate(${(b.x * w).toFixed(1)} ${(b.y * w).toFixed(1)})`}>
          <g ref={el => { refs.current[b.i] = el; }} className={'viz-bubble' + (hot === b.i ? ' is-hot' : '')} data-c={item.slot} data-brand={item.brand ?? undefined}
            role={onOpen ? 'link' : 'img'} tabIndex={onOpen ? 0 : undefined} aria-label={item.aria}
            onFocus={() => setHot(b.i)} onBlur={() => setHot(null)} onClick={() => onOpen?.(item)}
            onKeyDown={e => { if (onOpen && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(item); } }}>
            <circle className="viz-bubble-disc" r={Math.max(1, R - 1.5)} />
            <g className="viz-bubble-icon">
              <SvgIcon name={item.name} brand={item.brand} s={s} cy={iconY + s / 2} rx={s * 0.26} tileClass="viz-bubble-tile" textClass="viz-bubble-initial" fontSize={s * 0.5} />
            </g>
            {withAmount && <text className="viz-bubble-amount" y={s / 2 + 2}>{item.amountLabel}</text>}
          </g>
        </g>;
      })}
    </svg>}
  </div>;
}

export interface BarDatum { key: string; label: string; short: string; value: number; valueLabel: string; future?: boolean }

/**
 * Period bars (days, weeks or months), one colour; the selected bar is highlighted and labelled. Click / Enter selects.
 * Optional dashed average line, an outlined bar for "now", and sparse x labels via `xLabel` (return '' to hide one).
 */
export function MonthBars({ data, selected, onSelect, height = 220, label, ticks, average, currentKey, xLabel }: {
  data: BarDatum[]; selected?: string; onSelect?: (key: string) => void; height?: number; label: string; ticks: Array<{ value: number; label: string }>;
  average?: number; currentKey?: string; xLabel?: (d: BarDatum, index: number) => string;
}) {
  const shown = useTween(data.map(d => d.value));
  const max = Math.max(1, ...data.map(d => d.value), ...ticks.map(t => t.value), average ?? 0);
  const W = 1000, H = height, top = 22, bottom = 26;
  const plot = H - top - bottom;
  const band = W / Math.max(1, data.length);
  const bar = Math.min(44, band * 0.52);
  const y = (v: number) => top + plot - (v / max) * plot;
  return <div className="viz-bars">
    <div className="viz-bars-ticks" aria-hidden="true">{ticks.slice().reverse().map(t => <span key={t.value}>{t.label}</span>)}</div>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" height={H} role="group" aria-label={label} className="viz-bars-svg">
      {ticks.map(t => <line key={t.value} className="viz-grid" x1="0" x2={W} y1={y(t.value)} y2={y(t.value)} />)}
      {data.map((d, i) => {
        const x = band * i + (band - bar) / 2;
        const v = shown[i] ?? d.value;
        const top0 = y(v);
        const isSel = d.key === selected;
        return <g key={d.key} className={'viz-bar' + (isSel ? ' is-selected' : '') + (d.future ? ' is-future' : '') + (d.key === currentKey ? ' is-current' : '')}
          role={onSelect ? 'button' : 'img'} tabIndex={onSelect ? 0 : undefined} aria-pressed={onSelect ? isSel : undefined}
          aria-label={`${d.label} ${d.valueLabel}`} onClick={() => onSelect?.(d.key)}
          onKeyDown={e => { if (onSelect && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(d.key); } }}>
          <rect className="viz-bar-hit" x={band * i} y={top} width={band} height={plot} />
          {/* Dense charts (days, weeks) leave empty buckets blank; a row of hairlines reads like another dashed line. */}
          {(d.value > 0 || data.length <= 14) && <path className="viz-bar-shape" d={roundedTop(x, top0, bar, top + plot - top0, Math.min(6, bar / 2))} />}
        </g>;
      })}
      {average !== undefined && average > 0 && <line className="viz-avg" x1="0" x2={W} y1={y(average)} y2={y(average)} />}
    </svg>
    <div className="viz-bars-x" aria-hidden="true">{data.map((d, i) => <span key={d.key} className={d.key === selected || d.key === currentKey ? 'is-selected' : ''}>{xLabel ? xLabel(d, i) : d.short}</span>)}</div>
  </div>;
}

function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0.5) return `M${x},${y}h${w}v0.5h${-w}Z`;
  const rr = Math.min(r, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/** Stream graph: categories stacked around the centre line, smooth between months. */
export function StreamChart({ columns, layers, labels, hot, onHot, height = 220, label }: {
  columns: number[][]; layers: Array<{ key: string; slot: number; label: string }>; labels: string[];
  hot?: string; onHot?: (key: string | undefined) => void; height?: number; label: string;
}) {
  const flat = useTween(columns.flat());
  const per = layers.length;
  const tweened = columns.map((_, j) => flat.slice(j * per, j * per + per));
  const W = 1000;
  const geom = streamLayers(tweened, height);
  const x = (j: number) => (columns.length < 2 ? W / 2 : (j / (columns.length - 1)) * W);
  return <div className="viz-stream">
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" height={height} role="img" aria-label={label} onPointerLeave={() => onHot?.(undefined)}>
      {geom.map((layer, k) => {
        const topPts = layer.map(([, b], j) => [x(j), height - b] as [number, number]);
        const botPts = layer.map(([a], j) => [x(j), height - a] as [number, number]).reverse();
        const d = `${linePath(topPts, true)}L${botPts.length ? linePath(botPts, true).slice(1) : ''}Z`;
        const meta = layers[k]!;
        return <path key={meta.key} d={d} className={'viz-stream-layer' + (hot && hot !== meta.key ? ' is-dim' : '')} data-c={meta.slot}
          onPointerEnter={() => onHot?.(meta.key)}><title>{meta.label}</title></path>;
      })}
    </svg>
    <div className="viz-bars-x" aria-hidden="true">{labels.map((l, i) => <span key={i}>{l}</span>)}</div>
  </div>;
}

export interface TimelineEntry { key: string; date: string; dateLabel: string; name: string; slot: number; brand?: string | null; amountLabel: string; past: boolean; href: string }

const DAY = 12, ICON = 26, LEVELS = 3, ROW = ICON + 6;

/** Horizontal renewal timeline: today in the middle, drag or scroll sideways; up to three icons stack per spot, the rest fold into "+N". */
export function RenewalTimeline({ entries, from, to, today, onActive, onOpen, label }: {
  entries: TimelineEntry[]; from: string; to: string; today: string; label: string;
  onActive: (entry: TimelineEntry | null) => void; onOpen: (entry: TimelineEntry) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; moved: boolean; v: number; t: number } | null>(null);
  const glide = useRef(0);
  const pad = 24;
  const xOf = (d: string) => pad + dayDiff(from, d) * DAY + DAY / 2;
  const width = pad * 2 + (dayDiff(from, to) + 1) * DAY;
  const axis = LEVELS * ROW + 14;
  const height = axis + 34;
  const marks = useMemo(() => stackTimeline(entries.map(e => ({ item: e, date: e.date })), xOf, ICON, LEVELS), [entries, from]); // eslint-disable-line react-hooks/exhaustive-deps
  const months: Array<{ x: number; label: string }> = [];
  for (let d = `${from.slice(0, 7)}-01`; d <= to; d = shiftDate(`${d.slice(0, 7)}-01`, 32).slice(0, 7) + '-01') {
    if (d >= from) months.push({ x: xOf(d) - DAY / 2, label: d.slice(5, 7) === '01' ? `${d.slice(0, 4)} 年` : `${Number(d.slice(5, 7))} 月` });
  }
  const weeks: number[] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) if (weekdayMon(d) === 0) weeks.push(xOf(d) - DAY / 2);
  const days = [...new Set(entries.map(e => e.date))];
  const center = (smooth: boolean) => {
    const el = scroller.current;
    if (!el) return;
    cancelAnimationFrame(glide.current);
    const target = xOf(today) - el.clientWidth / 2;
    if (!smooth || reducedMotion()) { el.scrollLeft = target; return; }
    const stepFn = () => {
      const d = target - el.scrollLeft;
      if (Math.abs(d) < 1) { el.scrollLeft = target; return; }
      el.scrollLeft += d * 0.18;
      glide.current = requestAnimationFrame(stepFn);
    };
    glide.current = requestAnimationFrame(stepFn);
  };
  useLayoutEffect(() => { center(false); }, [today, from]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => cancelAnimationFrame(glide.current), []);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || !scroller.current) return;
    cancelAnimationFrame(glide.current);
    drag.current = { x: e.clientX, left: scroller.current.scrollLeft, moved: false, v: 0, t: performance.now() };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = scroller.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 3) d.moved = true;
    const now = performance.now();
    const next = d.left - dx;
    d.v = (next - el.scrollLeft) / Math.max(1, now - d.t);
    d.t = now;
    el.scrollLeft = next;
  };
  const up = () => {
    const d = drag.current, el = scroller.current;
    drag.current = null;
    if (!d || !el || !d.moved || reducedMotion()) return;
    let v = d.v * 16;
    const coast = () => {
      if (Math.abs(v) < 0.5) return;
      el.scrollLeft += v;
      v *= 0.92;
      glide.current = requestAnimationFrame(coast);
    };
    glide.current = requestAnimationFrame(coast);
    // swallow the click that ends a drag
    el.addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el || e.target !== el) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); el.scrollLeft += (e.key === 'ArrowRight' ? 1 : -1) * DAY * 7; }
    if (e.key === 'Home') { e.preventDefault(); center(true); }
  };
  return <div className="viz-tl">
    <div className="viz-tl-scroll" ref={scroller} tabIndex={0} role="group" aria-label={label}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
      <svg width={width} height={height} className="viz-tl-svg">
        {weeks.map(x => <line key={x} className="viz-tl-week" x1={x} x2={x} y1={axis - 3} y2={axis + 3} />)}
        {months.map(m => <g key={m.x}><line className="viz-tl-month" x1={m.x} x2={m.x} y1={axis - 8} y2={axis + 8} />
          <text className="viz-tl-month-label" x={m.x + 4} y={axis + 22}>{m.label}</text></g>)}
        <line className="viz-tl-axis" x1={pad} x2={width - pad} y1={axis} y2={axis} />
        {days.map(d => <circle key={d} className={'viz-tl-daydot' + (d < today ? ' is-past' : '')} cx={xOf(d)} cy={axis} r="3" />)}
        <line className="viz-tl-today" x1={xOf(today)} x2={xOf(today)} y1={6} y2={axis + 6} />
        <g transform={`translate(${xOf(today)} ${axis + 18})`}><rect className="viz-tl-today-pill" x="-19" y="-9" width="38" height="18" rx="9" /><text className="viz-tl-today-text" y="0.5">今天</text></g>
        {marks.map(m => {
          const e = m.item;
          const cy = axis - 10 - m.level * ROW - ICON / 2;
          return <g key={e.key} className={'viz-tl-mark' + (e.past ? ' is-past' : '')} data-c={e.slot} data-brand={e.brand ?? undefined} transform={`translate(${m.x} ${cy})`}
            role="link" tabIndex={0} aria-label={`${e.dateLabel} ${e.name} ${e.amountLabel}${m.extra ? `，另有 ${m.extra} 笔` : ''}`}
            onPointerEnter={() => onActive(e)} onPointerLeave={() => onActive(null)} onFocus={() => onActive(e)} onBlur={() => onActive(null)}
            onClick={() => onOpen(e)} onKeyDown={ev => { if (ev.key === 'Enter') onOpen(e); }}>
            <SvgIcon name={e.name} brand={e.brand} s={ICON} cy={0} rx={7} tileClass="viz-tl-tile" textClass="viz-tl-initial" />
            {m.extra > 0 && <g transform={`translate(${ICON / 2 - 2} ${ICON / 2 - 2})`}><circle className="viz-tl-more" r="8" /><text className="viz-tl-more-text" y="0.5">{`+${m.extra}`}</text></g>}
          </g>;
        })}
      </svg>
    </div>
    <div className="viz-tl-foot"><button type="button" className="viz-link" onClick={() => center(true)}>回到今天</button></div>
  </div>;
}

const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

/** Monday-first month grid; `day` renders each date cell's content. */
export function CalendarMonth({ month, today, day, label }: { month: string; today: string; day: (date: string) => ReactNode; label: string }) {
  const first = `${month}-01`;
  const lead = weekdayMon(first);
  const total = dayDiff(first, `${shiftDate(first, 32).slice(0, 7)}-01`);
  const cells: Array<string | null> = [...Array<null>(lead).fill(null), ...Array.from({ length: total }, (_, i) => shiftDate(first, i))];
  while (cells.length % 7) cells.push(null);
  return <div className="viz-cal" role="grid" aria-label={label}>
    <div className="viz-cal-row viz-cal-head" role="row">{WEEK.map(w => <span key={w} role="columnheader">{w}</span>)}</div>
    {Array.from({ length: cells.length / 7 }, (_, r) => <div key={r} className="viz-cal-row" role="row">
      {cells.slice(r * 7, r * 7 + 7).map((d, i) => d
        ? <div key={d} role="gridcell" className={'viz-cal-cell' + (d === today ? ' is-today' : '') + (d < today ? ' is-past' : '')}>
          <span className="viz-cal-num">{Number(d.slice(8))}</span>{day(d)}</div>
        : <div key={'x' + i} role="gridcell" className="viz-cal-cell is-blank" />)}
    </div>)}
  </div>;
}
