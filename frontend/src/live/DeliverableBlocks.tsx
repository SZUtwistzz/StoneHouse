import { useState } from 'react';
import { CircleHelp, Info, Link2, TriangleAlert } from 'lucide-react';
import { Checkbox, Disclosure, SourceLine, StatTile } from '../components/ui';
import { linePath } from '../components/viz/geometry';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { invalidate, type Get, write } from './api';
import { useWorkbenchAction } from './WorkbenchShared';
import './DeliverableBlocks.css';

type Assignment = NonNullable<Get<'/v1/assistant/tasks/{id}'>['assignment']>;
type Block = NonNullable<Assignment['revisions'][number]['blocks']>[number];
type Checklist = Extract<Block, { type: 'checklist' }>;
type ChecklistControl = { base: string; revisionId: string; checked: ReadonlySet<string> };
type Citation = { label: string; href: string };

function BlockSource({ citation }: { citation?: Citation }) {
  if (!citation || /[\s\\\x00-\x1f]/.test(citation.href)) return null;
  const { label, href } = citation;
  if (!/^\/(?!\/)/.test(href) && !/^https:\/\//.test(href)) return null;
  return <span className="deliverable-source"><SourceLine source={label} icon={Link2} openHref={href} /></span>;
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
  return <li>
    <div className="deliverable-check">
      <Checkbox checked={checked} disabled={!control || action.busy} onChange={save} ariaLabel={item.text}>
        <span className="deliverable-plain">{item.text}</span>
        {item.dueAt !== undefined && <span className="deliverable-meta">截止 · {beijingDateTimeLabel(item.dueAt)}</span>}
      </Checkbox>
      <BlockSource citation={item.citation} />
    </div>
    {action.error && <p className="wb-error" role="alert">勾选未保存，请再试一次。</p>}
  </li>;
}

function DeliverableChart({ chart }: { chart: Extract<Block, { type: 'chart' }> }) {
  const width = 420, left = 62, right = 12, top = 16, bottom = 112;
  const values = chart.points.map(point => point.value);
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const range = max - min || 1;
  const y = (value: number) => bottom - ((value - min) / range) * (bottom - top);
  const slot = (width - left - right) / chart.points.length;
  const x = (index: number) => left + (index + 0.5) * slot;
  const barWidth = Math.min(26, slot * 0.64);
  const axes = min === max ? [0] : [...new Set([max, 0, min])];
  const showAllLabels = chart.points.length <= 4;
  const label = chart.title ?? '数据图';
  const labelWidth = showAllLabels ? Math.min(16, Math.floor(slot / 13)) : 16;
  const short = (value: string) => value.length > labelWidth ? value.slice(0, labelWidth - 1) + '…' : value;
  const tick = (value: number) => value !== 0 && (Math.abs(value) >= 1e6 || Math.abs(value) < 0.01)
    ? value.toExponential(2) : String(Number(value.toPrecision(4)));
  return <div className="deliverable-chart">
    {chart.unit && <p className="deliverable-meta">{chart.unit}</p>}
    <svg viewBox={'0 0 ' + width + ' 139'} role="img" aria-label={label}>
      {axes.map(value => <g key={value}>
        <line className={value === 0 ? 'deliverable-axis' : 'deliverable-guide'} x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
        <text className="deliverable-tick" x={left - 8} y={y(value)} dy="0.35em" textAnchor="end">{tick(value)}</text>
      </g>)}
      {chart.chartType === 'line' && <path className="deliverable-trace" d={linePath(values.map((value, i) => [x(i), y(value)]))} />}
      {chart.points.map((point, i) => <g key={i}>
        <title>{point.label} · {point.value}{chart.unit ? ' ' + chart.unit : ''}</title>
        {chart.chartType === 'line'
          ? <circle className="deliverable-dot" cx={x(i)} cy={y(point.value)} r={3} />
          : <rect className="deliverable-bar" x={x(i) - barWidth / 2} width={barWidth}
              y={Math.min(y(0), y(point.value))} height={Math.abs(y(point.value) - y(0))} rx={1.5} />}
        {(showAllLabels || i === 0 || i === chart.points.length - 1) && <text className="deliverable-tick"
          x={showAllLabels ? x(i) : i === 0 ? left : width - right} y={132}
          textAnchor={showAllLabels ? 'middle' : i === 0 ? 'start' : 'end'}>{short(point.label)}</text>}
      </g>)}
    </svg>
    <Disclosure summary="查看数据">
      <dl className="deliverable-chart-data">
        {chart.points.map((point, i) => <div key={i}><dt>{point.label}</dt><dd>{point.value}{chart.unit ? ' ' + chart.unit : ''}</dd></div>)}
      </dl>
    </Disclosure>
  </div>;
}

const calloutIcon = { info: Info, warning: TriangleAlert, assumption: CircleHelp };
const calloutLabel = { info: '提示', warning: '提醒', assumption: '待核实' };

function BlockContent({ block, checklist }: { block: Block; checklist?: ChecklistControl }) {
  switch (block.type) {
    case 'metrics':
      return <div className="deliverable-metrics">{block.items.map((item, i) => <div key={i}>
        <StatTile label={item.label} value={item.value} detail={(item.delta || item.note) &&
          <>{item.delta && <span>{item.delta}</span>}{item.note && <span>{item.note}</span>}</>} />
        <BlockSource citation={item.citation} />
      </div>)}</div>;
    case 'table':
      return <>
        <div className="deliverable-table-scroll" role="region" aria-label="可横向滚动的表格" tabIndex={0}>
          <table>
            <caption className="sr-only">{block.title ?? '对比表'}</caption>
            <thead><tr>{block.columns.map((column, i) =>
              <th key={i} scope="col" className={'align-' + (column.align ?? 'left')}>{column.label}</th>)}</tr></thead>
            <tbody>{block.rows.map((row, i) => <tr key={i} className={block.highlightRows?.includes(i) ? 'is-highlighted' : undefined}>
              {row.map((cell, j) => <td key={j} className={'align-' + (block.columns[j]?.align ?? 'left')}>{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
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
          <div><dt>变更前</dt><dd>{block.before}</dd></div>
          <div><dt>变更后</dt><dd>{block.after}</dd></div>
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
