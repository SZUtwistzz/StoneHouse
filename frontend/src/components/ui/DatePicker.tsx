import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from './Controls';
import { Popover } from './Popover';
import { addDays, addMonths, beijingToday, fullDateLabel, humanDate, isoWeekday, monthGrid, monthTitle } from '../../utils/dateLabel';

/** A one-tap choice shown above the calendar. `value` gets the picker's day and current value. */
export interface PickerPreset { label: string; value: (ctx: { today: string; now: string; current: string }) => string }

export function PresetRow({ presets, ctx, current, onPick, match = v => v }: {
  presets: PickerPreset[]; ctx: { today: string; now: string }; current: string; onPick: (value: string) => void;
  /** How much of a value has to agree to light up a preset (dates compare by day). */
  match?: (value: string) => string;
}) {
  if (!presets.length) return null;
  return <div className="ui-presets" role="group" aria-label="快捷选择">
    {presets.map(p => {
      const v = p.value({ ...ctx, current });
      return <button key={p.label} type="button" className="ui-preset" aria-pressed={!!current && match(v) === match(current)} onClick={() => onPick(v)}>{p.label}</button>;
    })}
  </div>;
}

const WEEK_HEAD = ['一', '二', '三', '四', '五', '六', '日'];

/** Monday-first month grid with a roving focus: arrows move by day / week, PageUp/PageDown by month, Home/End to the week's ends. */
export function MonthCalendar({ value, today, onPick, min, max, allow }: {
  value: string; today: string; onPick: (date: string) => void;
  min?: string; max?: string; allow?: (date: string) => boolean;
}) {
  const start = value || today;
  const [month, setMonth] = useState(start.slice(0, 7));
  const [focus, setFocus] = useState(start);
  const grid = useRef<HTMLDivElement | null>(null);
  const moved = useRef(false); // only chase focus once the keyboard has moved it
  const days = monthGrid(month);
  const usable = (d: string) => (!min || d >= min) && (!max || d <= max) && (!allow || allow(d));

  useEffect(() => {
    if (!moved.current) return;
    grid.current?.querySelector<HTMLElement>(`[data-date="${focus}"]`)?.focus();
  }, [focus, month]);

  const go = (date: string) => { moved.current = true; setFocus(date); if (date.slice(0, 7) !== month) setMonth(date.slice(0, 7)); };
  const shiftMonth = (n: number) => {
    const m = addMonths(`${month}-01`, n).slice(0, 7);
    // If a day had focus it is about to leave the grid: move focus to the same day in the new month,
    // so it never drops to the page (Safari then reads that as leaving the picker and closes it).
    if (grid.current?.contains(document.activeElement)) moved.current = true;
    setMonth(m);
    setFocus(addMonths(focus, n));
  };
  // Paging months must not take focus away from the grid (Safari does not focus clicked buttons).
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const step: Record<string, () => string> = {
      ArrowLeft: () => addDays(focus, -1), ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7), ArrowDown: () => addDays(focus, 7),
      PageUp: () => addMonths(focus, -1), PageDown: () => addMonths(focus, 1),
      Home: () => addDays(focus, 1 - isoWeekday(focus)), End: () => addDays(focus, 7 - isoWeekday(focus)),
    };
    const next = step[event.key];
    if (next) { event.preventDefault(); go(next()); }
  }

  const prevMonth = addMonths(`${month}-01`, -1).slice(0, 7);
  const nextMonth = addMonths(`${month}-01`, 1).slice(0, 7);
  return <div className="ui-cal">
    <div className="ui-cal-head">
      <IconButton size="sm" icon={ChevronLeft} label="上个月" tooltip={false} onClick={() => shiftMonth(-1)} onMouseDown={keepFocus}
        disabled={!!min && min.slice(0, 7) > prevMonth} />
      <span className="ui-cal-title tabular" aria-live="polite">{monthTitle(month)}</span>
      <IconButton size="sm" icon={ChevronRight} label="下个月" tooltip={false} onClick={() => shiftMonth(1)} onMouseDown={keepFocus}
        disabled={!!max && max.slice(0, 7) < nextMonth} />
    </div>
    <div className="ui-cal-week" aria-hidden="true">{WEEK_HEAD.map(d => <span key={d}>{d}</span>)}</div>
    <div className="ui-cal-grid" role="group" aria-label={monthTitle(month)} ref={grid} onKeyDown={onKey}>
      {days.map(d => <button key={d} type="button" data-date={d} tabIndex={d === focus ? 0 : -1} data-autofocus={d === focus ? '' : undefined}
        aria-label={fullDateLabel(d)} aria-pressed={d === value} aria-current={d === today ? 'date' : undefined}
        className={`ui-cal-day${d.slice(0, 7) !== month ? ' is-outside' : ''}`} disabled={!usable(d)}
        onClick={() => { setFocus(d); onPick(d); }}>{Number(d.slice(8))}</button>)}
    </div>
  </div>;
}

/** The button every picker opens from: icon, plain-language value, chevron. Keeps the raw value on `value` for forms. */
export function PickerTrigger({ id, value, text, placeholder, icon: Icon = CalendarDays, open, onClick, ariaLabel, controls, disabled, className = '', children, triggerRef }: {
  id?: string; value: string; text: string; placeholder: string; icon?: typeof CalendarDays; open: boolean; onClick: () => void;
  ariaLabel?: string; controls: string; disabled?: boolean; className?: string; children?: ReactNode;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const valueId = useId();
  return <button ref={triggerRef} id={id} type="button" value={value} disabled={disabled} aria-label={ariaLabel}
    aria-describedby={ariaLabel ? valueId : undefined} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? controls : undefined}
    className={children ? className : `ui-picker${value ? '' : ' is-empty'}${className ? ' ' + className : ''}`} onClick={onClick}>
    {children ?? <>
      <Icon size={15} aria-hidden="true" className="ui-picker-icon" />
      <span className="ui-picker-text tabular" id={valueId}>{value ? text : placeholder}</span>
      <ChevronDown size={14} aria-hidden="true" className="ui-picker-chevron" />
    </>}
  </button>;
}

/**
 * Date field: shows 「明天 周五」, opens one-tap presets over a month grid. `value` is `YYYY-MM-DD` or ''.
 * `today` should come from the server clock when the caller has it.
 */
export function DatePicker({ value, onChange, today: todayProp, presets = [], min, max, allow, clearable = false,
  placeholder = '选择日期', id, ariaLabel, label = '选择日期', disabled, className }: {
  value: string; onChange: (date: string) => void; today?: string; presets?: PickerPreset[];
  min?: string; max?: string; allow?: (date: string) => boolean; clearable?: boolean;
  placeholder?: string; id?: string; ariaLabel?: string; label?: string; disabled?: boolean; className?: string;
}) {
  const today = todayProp ?? beijingToday();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const popId = useId();
  const pick = (date: string) => { onChange(date); setOpen(false); };
  return <>
    <PickerTrigger triggerRef={trigger} id={id} value={value} text={value ? humanDate(value, today) : ''} placeholder={placeholder}
      open={open} onClick={() => setOpen(v => !v)} ariaLabel={ariaLabel} controls={popId} disabled={disabled} className={className} />
    <Popover open={open} anchor={trigger} onClose={() => setOpen(false)} label={ariaLabel ?? label} id={popId} className="ui-date-pop">
      <PresetRow presets={presets} ctx={{ today, now: today }} current={value} onPick={pick} />
      <MonthCalendar value={value} today={today} onPick={pick} min={min} max={max} allow={allow} />
      {clearable && value && <div className="ui-pop-foot"><button type="button" className="ui-pop-link" onClick={() => pick('')}>清除</button></div>}
    </Popover>
  </>;
}
