import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { toBeijingParts } from '../../utils/dateTime';
import { useWidth } from '../viz/charts';
import type { SeriesPoint } from './deviceProfile';

const H = 132;
const TOP = 22;
const BOTTOM = 18;

function stamp(p: SeriesPoint, long: boolean) {
  const parts = toBeijingParts(p.at);
  return long && parts ? `${parts.month}/${parts.day} ${parts.hhmm}` : p.time;
}

/**
 * Area + 2px line for one device metric. Hover or arrow keys move a crosshair; the readout sits above the plot.
 * `max` fixes the y scale (100 for %, total GB for memory) so the shape never exaggerates small changes.
 */
export function DeviceChart({ title, current, points, max, unit, long }: {
  title: string; current: string; points: readonly SeriesPoint[]; max: number; unit: string; long: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(640);
  const [active, setActive] = useState<number | null>(null);
  const n = points.length;
  const plotH = H - TOP - BOTTOM;
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * (width - 2) + 1 : width / 2);
  const y = (v: number) => TOP + plotH - (Math.min(max, Math.max(0, v)) / max) * plotH;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const area = `${line}L${x(n - 1).toFixed(1)} ${TOP + plotH}L${x(0).toFixed(1)} ${TOP + plotH}Z`;
  const peak = points.reduce((a, p) => (p.value > a.value ? p : a), points[0]!);
  const fmt = (v: number) => `${Math.round(v * 10) / 10}${unit === '%' ? '%' : ' ' + unit}`;
  const shown = active == null ? null : points[active]!;

  function pick(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width ? (e.clientX - rect.left) / rect.width : 0;
    setActive(Math.max(0, Math.min(n - 1, Math.round(ratio * (n - 1)))));
  }
  function step(e: KeyboardEvent<SVGSVGElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const from = active ?? n - 1;
      setActive(Math.max(0, Math.min(n - 1, from + (e.key === 'ArrowLeft' ? -1 : 1))));
    } else if (e.key === 'Escape' && active != null) {
      e.stopPropagation();
      setActive(null);
    }
  }

  return <figure className="hl-chart">
    <figcaption className="hl-chart-head">
      <span className="hl-chart-title">{title}</span>
      <span className="hl-num">{shown ? `${stamp(shown, long)} · ${fmt(shown.value)}` : current}</span>
      <span className="hl-muted">峰值 {fmt(peak.value)} · {stamp(peak, long)}</span>
    </figcaption>
    <div ref={ref} className="hl-chart-plot">
      <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" tabIndex={0}
        aria-label={`${title}，${stamp(points[0]!, long)} 到 ${stamp(points[n - 1]!, long)}，当前 ${current}，峰值 ${fmt(peak.value)}。用左右方向键查看每个采样点。`}
        onPointerMove={pick} onPointerLeave={() => setActive(null)} onKeyDown={step} onBlur={() => setActive(null)}>
        <path className="hl-chart-grid" d={`M0 ${TOP}H${width}M0 ${TOP + plotH / 2}H${width}M0 ${TOP + plotH}H${width}`} />
        <path className="hl-chart-area" d={area} />
        <path className="hl-chart-line" d={line} />
        {shown && active != null && <g className="hl-chart-cross">
          <path d={`M${x(active)} ${TOP}V${TOP + plotH}`} />
          <circle cx={x(active)} cy={y(shown.value)} r={4} />
        </g>}
        <text className="hl-chart-tick" x={width - 2} y={TOP - 6} textAnchor="end">{fmt(max)}</text>
        <text className="hl-chart-tick" x={1} y={H - 3}>{stamp(points[0]!, long)}</text>
        <text className="hl-chart-tick" x={width - 2} y={H - 3} textAnchor="end">{stamp(points[n - 1]!, long)}</text>
      </svg>
    </div>
  </figure>;
}
