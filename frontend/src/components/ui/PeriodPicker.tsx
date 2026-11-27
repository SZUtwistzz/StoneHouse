import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { m } from 'motion/react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { MotionScope, PRESENCE, Presence, popBelow } from './motion';
import { IconButton, Segmented } from './Controls';

export type PeriodKind = 'month' | 'quarter' | 'year';
export interface PeriodValue { kind: PeriodKind; key: string }

const KIND_LABEL: Record<PeriodKind, string> = { month: '月', quarter: '季', year: '年' };
const POP_LABEL: Record<PeriodKind, string> = { month: '选择月份', quarter: '选择季度', year: '选择年份' };
const pad = (n: number) => String(n).padStart(2, '0');

/** Year and first month (1–12) of a period key: 2026-11 / 2026-Q4 / 2026. */
function parts(p: PeriodValue): [number, number] {
  const y = Number(p.key.slice(0, 4));
  if (p.kind === 'month') return [y, Number(p.key.slice(5, 7))];
  if (p.kind === 'quarter') return [y, (Number(p.key.slice(6)) - 1) * 3 + 1];
  return [y, 1];
}

export function periodContaining(kind: PeriodKind, date: string): PeriodValue {
  const y = date.slice(0, 4);
  const m = Number(date.slice(5, 7));
  if (kind === 'month') return { kind, key: `${y}-${pad(m)}` };
  if (kind === 'quarter') return { kind, key: `${y}-Q${Math.ceil(m / 3)}` };
  return { kind, key: y };
}

export function shiftPeriodValue(p: PeriodValue, n: number): PeriodValue {
  const [y, m] = parts(p);
  if (p.kind === 'year') return { kind: 'year', key: String(y + n) };
  const total = y * 12 + (m - 1) + n * (p.kind === 'quarter' ? 3 : 1);
  return periodContaining(p.kind, `${Math.floor(total / 12)}-${pad((total % 12) + 1)}-01`);
}

export function periodValueLabel(p: PeriodValue): string {
  const [y, m] = parts(p);
  if (p.kind === 'month') return `${y} 年 ${m} 月`;
  if (p.kind === 'quarter') return `${y} 年第 ${Math.ceil(m / 3)} 季度`;
  return `${y} 年`;
}

const firstDay = (p: PeriodValue) => { const [y, m] = parts(p); return `${y}-${pad(m)}-01`; };
const lastDay = (p: PeriodValue) => {
  const [y, m] = parts(p);
  const span = p.kind === 'month' ? 1 : p.kind === 'quarter' ? 3 : 12;
  const end = new Date(Date.UTC(y, m - 1 + span, 0));
  return `${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())}`;
};
const isFuture = (p: PeriodValue, today: string) => firstDay(p) > today;
const contains = (p: PeriodValue, date: string) => firstDay(p) <= date && date <= lastDay(p);

/**
 * 月 / 季 / 年 switch, ‹ › stepping and a click-to-open grid. Nothing to type; future periods are disabled.
 * Keyboard: arrows move inside the grid, Esc closes and returns focus to the label.
 */
export function PeriodPicker({ value, today, onChange, kinds = ['month', 'quarter', 'year'], label = '账单周期', yearsBack = 6 }: {
  value: PeriodValue; today: string; onChange: (next: PeriodValue) => void;
  kinds?: PeriodKind[]; label?: string; yearsBack?: number;
}) {
  const [open, setOpen] = useState(false);
  const [pageYear, setPageYear] = useState(() => parts(value)[0]);
  const id = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const thisYear = Number(today.slice(0, 4));

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) requestAnimationFrame(() => trigger.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    setPageYear(parts(value)[0]);
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', outside);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>('[aria-pressed="true"]:not(:disabled), button:not(:disabled)')?.focus());
    return () => document.removeEventListener('pointerdown', outside);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset the page only when the panel opens
  }, [open]);

  const pick = (next: PeriodValue) => { onChange(next); close(); };
  const switchKind = (kind: PeriodKind) => {
    if (kind === value.kind) return;
    // Keep today in view when the current period holds it; otherwise keep the end of what was on screen.
    onChange(periodContaining(kind, contains(value, today) ? today : lastDay(value) > today ? today : lastDay(value)));
  };

  const cells: Array<{ value: PeriodValue; text: string; long: string }> = value.kind === 'month'
    ? Array.from({ length: 12 }, (_, i) => { const v = { kind: 'month' as const, key: `${pageYear}-${pad(i + 1)}` }; return { value: v, text: `${i + 1} 月`, long: periodValueLabel(v) }; })
    : value.kind === 'quarter'
      ? Array.from({ length: 4 }, (_, i) => { const v = { kind: 'quarter' as const, key: `${pageYear}-Q${i + 1}` }; return { value: v, text: `第 ${i + 1} 季度`, long: periodValueLabel(v) }; })
      : Array.from({ length: yearsBack }, (_, i) => { const y = thisYear - yearsBack + 1 + i; return { value: { kind: 'year' as const, key: String(y) }, text: `${y} 年`, long: `${y} 年` }; });
  const cols = value.kind === 'month' ? 4 : value.kind === 'quarter' ? 2 : 3;

  function onGridKey(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[event.key];
    if (step !== undefined && index >= 0) {
      event.preventDefault();
      for (let i = index + step; i >= 0 && i < buttons.length; i += step) {
        if (!buttons[i]!.disabled) { buttons[i]!.focus(); break; }
      }
    }
  }

  const prev = shiftPeriodValue(value, -1);
  const next = shiftPeriodValue(value, 1);
  return <div className="ui-period" role="group" aria-label={label} ref={root}
    onKeyDown={e => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}>
    {kinds.length > 1 && <Segmented<PeriodKind> size="sm" label="统计粒度" value={value.kind} onChange={switchKind}
      options={kinds.map(k => ({ value: k, label: KIND_LABEL[k] }))} />}
    <div className="ui-period-nav">
      <IconButton size="sm" icon={ChevronLeft} label={`上一个：${periodValueLabel(prev)}`} tooltip="上一个" onClick={() => onChange(prev)} />
      <button ref={trigger} type="button" className="ui-period-label" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(v => !v)}>
        <span className="tabular">{periodValueLabel(value)}</span><ChevronDown size={14} aria-hidden="true" />
      </button>
      <IconButton size="sm" icon={ChevronRight} label={`下一个：${periodValueLabel(next)}`} tooltip="下一个" disabled={isFuture(next, today)} onClick={() => onChange(next)} />
    </div>
    <MotionScope><Presence>{open && <m.div key="pop" className="ui-period-pop" role="dialog" id={id} aria-label={POP_LABEL[value.kind]} variants={popBelow} {...PRESENCE}>
      {value.kind !== 'year' && <div className="ui-period-year">
        <IconButton size="sm" icon={ChevronLeft} label={`${pageYear - 1} 年`} tooltip={false} onClick={() => setPageYear(y => y - 1)} />
        <span className="tabular" aria-live="polite">{pageYear} 年</span>
        <IconButton size="sm" icon={ChevronRight} label={`${pageYear + 1} 年`} tooltip={false} disabled={pageYear >= thisYear} onClick={() => setPageYear(y => y + 1)} />
      </div>}
      <div className={`ui-period-grid ui-period-grid--${value.kind}`} ref={grid} onKeyDown={onGridKey}>
        {cells.map(c => <button key={c.value.key} type="button" aria-label={c.long}
          aria-pressed={c.value.key === value.key} disabled={isFuture(c.value, today)}
          className={contains(c.value, today) ? 'is-today' : undefined} onClick={() => pick(c.value)}>{c.text}</button>)}
      </div>
    </m.div>}</Presence></MotionScope>
  </div>;
}
