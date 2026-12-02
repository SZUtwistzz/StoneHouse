import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, CircleHelp, Info, Link2, TriangleAlert } from 'lucide-react';
import { Checkbox, Disclosure, SourceLine, StatTile } from '../components/ui';
import { linePath } from '../components/viz/geometry';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { invalidate, type Get, write } from './api';
import { useWorkbenchAction } from './WorkbenchShared';
import './DeliverableBlocks.css';

type Assignment = NonNullable<Get<'/v1/assistant/tasks/{id}'>['assignment']>;
type Block = NonNullable<Assignment['revisions'][number]['blocks']>[number];
type Checklist = Extract<Block, { type: 'checklist' }>;
type Chart = Extract<Block, { type: 'chart' }>;
type ChecklistControl = { base: string; revisionId: string; checked: ReadonlySet<string> };
type Citation = { label: string; href: string };

function BlockSource({ citation }: { citation?: Citation }) {
  if (!citation || /[\s\\\x00-\x1f]/.test(citation.href)) return null;
  const { label, href } = citation;
  if (!/^\/(?!\/)/.test(href) && !/^https:\/\//.test(href)) return null;
  return <span className="deliverable-source"><SourceLine source={label} icon={Link2} openHref={href} /></span>;
}

/** Report the inline size of an element, so an SVG can draw at 1:1 and keep its type sizes. */
function useInlineSize<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState(fallback);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next > 0) setSize(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

// A delta reads direction from its own leading sign. Without a good/bad direction in the data it stays neutral.
const deltaTrend = (delta: string) => /^\s*[+＋]/.test(delta) ? 'up' : /^\s*[-−－]/.test(delta) ? 'down' : undefined;

function MetricDelta({ delta }: { delta: string }) {
  const trend = deltaTrend(delta);
  const Icon = trend === 'up' ? ArrowUpRight : trend === 'down' ? ArrowDownRight : null;
  return <span className="deliverable-delta" data-trend={trend}>{Icon && <Icon size={12} aria-hidden="true" />}{delta}</span>;
}

/** A wide table scrolls sideways inside its frame; soft fades mark the edges that still hide columns. */
function TableScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const hidden = node.scrollWidth - node.clientWidth;
      const start = hidden > 1 && node.scrollLeft > 1, end = hidden > 1 && node.scrollLeft < hidden - 1;
      setEdges(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    measure();
    node.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    if (node.firstElementChild) observer?.observe(node.firstElementChild);
    return () => { node.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, []);
  return <div className="deliverable-table">
    <div ref={ref} className="deliverable-table-scroll" role="region" aria-label="可横向滚动的表格" tabIndex={0}
      data-more-start={edges.start || undefined} data-more-end={edges.end || undefined}>{children}</div>
  </div>;
}

function ChecklistRow({ item, control }: { item: Checklist['items'][number]; control?: ChecklistControl }) {
  const action = useWorkbenchAction();
  const [intent, setIntent] = useState<{ snapshot: ReadonlySet<string>; checked: boolean } | null>(null);
  // Display the owner's tap immediately. The next successful task read is authoritative for both devices.
  const snapshot = control?.checked;
  if (intent && intent.snapshot !== snapshot && !action.busy) setIntent(null);
  const checked = intent && (intent.snapshot === snapshot || action.busy)
    ? intent.checked : (snapshot?.has(item.itemId) ?? false);
  const save = (next: boolean) => {
    if (!control || action.busy) return;
    setIntent({ snapshot: control.checked, checked: next });
    const path = control.base + '/checklist/' + encodeURIComponent(item.itemId);
    void action.run(String(next), key => write('PUT', path, { revisionId: control.revisionId, checked: next }, { key, refresh: false }),
      () => invalidate('assistant'), () => setIntent(null));
  };
  return <li className={checked ? 'is-done' : undefined}>
    <div className="deliverable-check">
      <Checkbox checked={checked} disabled={!control || action.busy} onChange={save} ariaLabel={item.text}>
        <span className="deliverable-plain deliverable-check-text">{item.text}</span>
        {item.dueAt !== undefined && <span className="deliverable-due">截止 · {beijingDateTimeLabel(item.dueAt)}</span>}
      </Checkbox>
      <BlockSource citation={item.citation} />
    </div>
    {action.error && <p className="wb-error" role="alert">勾选未保存，请再试一次。</p>}
  </li>;
}

/** Round steps (1, 2, 2.5, 5 × 10ⁿ) that cover the data and zero. */
function niceTicks(low: number, high: number, count = 4) {
  if (low === high) high = low + 1;
  const raw = (high - low) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / magnitude;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * magnitude;
  const ticks: number[] = [];
  for (let value = Math.floor(low / step) * step; value <= Math.ceil(high / step) * step + step / 2; value += step)
    ticks.push(Number(value.toPrecision(12)));
  return ticks;
}

const formatValue = (value: number) => value !== 0 && (Math.abs(value) >= 1e9 || Math.abs(value) < 0.01)
  ? value.toExponential(2) : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
// Text measure without layout: CJK glyphs are about one em, Latin digits a little over half of it.
const textWidth = (text: string, size: number) => [...text].reduce((sum, ch) => sum + (/[⺀-￿]/.test(ch) ? size : size * 0.6), 0);
const fit = (text: string, size: number, room: number) => {
  if (textWidth(text, size) <= room) return text;
  let out = '';
  for (const ch of text) { if (textWidth(out + ch + '…', size) > room) break; out += ch; }
  return out ? out + '…' : '';
};

function barPath(x: number, width: number, base: number, end: number, radius: number) {
  const height = Math.abs(end - base);
  if (height < 0.5) return '';
  const r = Math.min(radius, width / 2, height), right = x + width;
  // Only the far end is rounded, so the bar stays square on its axis.
  return end < base
    ? `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${right - r}Q${right},${end} ${right},${end + r}V${base}Z`
    : `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${right - r}Q${right},${end} ${right},${end - r}V${base}Z`;
}

function DeliverableChart({ chart }: { chart: Chart }) {
  const [frame, measured] = useInlineSize<HTMLDivElement>(420);
  const width = Math.max(240, measured), height = 196, font = 12;
  const values = chart.points.map(point => point.value);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const low = ticks[0]!, high = ticks.at(-1)!;
  const left = Math.ceil(Math.max(...ticks.map(value => textWidth(formatValue(value), font)))) + 12;
  const right = 6, top = 22, bottom = height - 30;
  const y = (value: number) => bottom - ((value - low) / (high - low)) * (bottom - top);
  const slot = (width - left - right) / chart.points.length;
  const x = (index: number) => left + (index + 0.5) * slot;
  const barWidth = Math.max(4, Math.min(28, slot * 0.56));
  const isLine = chart.chartType === 'line';
  // Label every k-th point so names never touch; each label may use the room of the points it stands for.
  const widest = Math.max(...chart.points.map(point => textWidth(point.label, font)));
  const every = Math.max(1, Math.ceil(Math.min(widest, 96) / Math.max(1, slot - 8)));
  const room = slot * every - 8;
  const valuesFit = !isLine && chart.points.every(point => textWidth(formatValue(point.value), 11) <= slot - 2);
  const zero = y(Math.min(Math.max(0, low), high));
  const trace = values.map((value, i) => [x(i), y(value)] as [number, number]);
  const unit = chart.unit ? ' ' + chart.unit : '';
  return <div className="deliverable-chart" ref={frame}>
    {chart.unit && <p className="deliverable-meta">单位 · {chart.unit}</p>}
    <svg className="deliverable-plot" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={chart.title ?? '数据图'}>
      {ticks.map(value => <g key={value}>
        <line className={value === 0 ? 'deliverable-axis' : 'deliverable-guide'} x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
        <text className="deliverable-tick" x={left - 8} y={y(value)} dy="0.35em" textAnchor="end">{formatValue(value)}</text>
      </g>)}
      {isLine && <>
        <path className="deliverable-area" d={linePath(trace) + `L${trace.at(-1)![0]},${zero}L${trace[0]![0]},${zero}Z`} />
        <path className="deliverable-trace" d={linePath(trace)} />
      </>}
      {chart.points.map((point, i) => {
        const last = i === chart.points.length - 1;
        const valueY = point.value < 0 && !isLine ? y(point.value) + 14 : y(point.value) - 8;
        return <g key={i} className="deliverable-point">
          <title>{point.label} · {formatValue(point.value)}{unit}</title>
          <rect className="deliverable-hit" x={left + i * slot} y={top - 18} width={slot} height={bottom - top + 18} />
          {isLine
            ? <><line className="deliverable-crosshair" x1={x(i)} x2={x(i)} y1={top - 6} y2={bottom} />
              <circle className="deliverable-dot" cx={x(i)} cy={y(point.value)} r={3} /></>
            : <path className="deliverable-bar" d={barPath(x(i) - barWidth / 2, barWidth, zero, y(point.value), 3)} />}
          <text className={'deliverable-value' + (valuesFit || (isLine && last) ? ' is-shown' : '')}
            x={isLine && last ? Math.min(x(i), width - right) : x(i)} y={valueY} textAnchor={isLine && last ? 'end' : 'middle'}>
            {formatValue(point.value)}</text>
          {i % every === 0 && <text className="deliverable-tick" x={x(i)} y={height - 9} textAnchor="middle">{fit(point.label, font, room)}</text>}
        </g>;
      })}
    </svg>
    <Disclosure summary="查看数据">
      <dl className="deliverable-chart-data">
        {chart.points.map((point, i) => <div key={i}><dt>{point.label}</dt><dd>{formatValue(point.value)}{unit}</dd></div>)}
      </dl>
    </Disclosure>
  </div>;
}

const calloutIcon = { info: Info, warning: TriangleAlert, assumption: CircleHelp };
const calloutLabel = { info: '提示', warning: '提醒', assumption: '待核实' };

function BlockContent({ block, checklist }: { block: Block; checklist?: ChecklistControl }) {
  switch (block.type) {
    case 'metrics':
      return <div className="deliverable-metrics">{block.items.map((item, i) => <div key={i} className="deliverable-metric">
        {/* The source sits inside its tile so tiles in one row keep a shared bottom edge. */}
        <StatTile label={item.label} value={item.value} detail={(item.delta || item.note || item.citation) &&
          <>{item.delta && <MetricDelta delta={item.delta} />}{item.note && <span className="deliverable-note">{item.note}</span>}
            <BlockSource citation={item.citation} /></>} />
      </div>)}</div>;
    case 'table':
      return <>
        <TableScroll>
          <table>
            <caption className="sr-only">{block.title ?? '对比表'}</caption>
            <thead><tr>{block.columns.map((column, i) =>
              <th key={i} scope="col" className={'align-' + (column.align ?? 'left')}>{column.label}</th>)}</tr></thead>
            <tbody>{block.rows.map((row, i) => <tr key={i} className={block.highlightRows?.includes(i) ? 'is-highlighted' : undefined}>
              {row.map((cell, j) => <td key={j} className={'align-' + (block.columns[j]?.align ?? 'left')}>{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </TableScroll>
        <BlockSource citation={block.citation} />
      </>;
    case 'checklist':
      return <ul className="deliverable-checklist">
        {block.items.map(item => <ChecklistRow item={item} control={checklist} key={item.itemId} />)}
      </ul>;
    case 'chart':
      return <><DeliverableChart chart={block} /><BlockSource citation={block.citation} /></>;
    case 'diff':
      return <>
        <dl className="deliverable-diff">
          <div className="deliverable-diff-before"><dt>变更前</dt><dd>{block.before}</dd></div>
          <div className="deliverable-diff-after"><dt>变更后</dt><dd>{block.after}</dd></div>
        </dl>
        <BlockSource citation={block.citation} />
      </>;
    case 'callout': {
      const Icon = calloutIcon[block.tone];
      return <div className={'deliverable-callout deliverable-callout--' + block.tone}>
        <Icon size={16} aria-hidden="true" />
        <div><h4>{block.title ?? calloutLabel[block.tone]}</h4>
          <p className="deliverable-plain">{block.text}</p><BlockSource citation={block.citation} /></div>
      </div>;
    }
  }
}

export function DeliverableBlocks({ blocks, checklist }: { blocks?: Block[]; checklist?: ChecklistControl }) {
  if (!blocks?.length) return null;
  return <div className="deliverable-blocks">{blocks.map((block, i) =>
    <div className="deliverable-block" key={i + ':' + block.type} data-deliverable-block={block.type}>
      {block.title && block.type !== 'callout' && <h4>{block.title}</h4>}
      <BlockContent block={block} checklist={checklist} />
    </div>)}</div>;
}
