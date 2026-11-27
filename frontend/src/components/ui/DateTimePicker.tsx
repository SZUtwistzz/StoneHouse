import { useId, useRef, useState, type ReactNode } from 'react';
import { MonthCalendar, PickerTrigger, PresetRow, type PickerPreset } from './DatePicker';
import { Popover } from './Popover';
import { TimeList, timeSlots, useTimeEntry } from './TimePicker';
import { beijingNow, humanDateTime } from '../../utils/dateLabel';

/**
 * Date + time in one field (「明天 周五 09:00」). The panel puts presets on top, the month on the left and a
 * time column on the right (below on phones). Picking a day keeps the panel open for the time; picking a
 * time or a preset closes it. `value` is `YYYY-MM-DDTHH:mm` or ''.
 */
export function DateTimePicker({ value, onChange, now: nowProp, presets = [], min, max, clearable = false, defaultTime = '09:00',
  placeholder = '选择时间', id, ariaLabel, label = '选择日期和时间', step = 15, disabled, className, children }: {
  value: string; onChange: (value: string) => void;
  /** `YYYY-MM-DDTHH:mm` from the server clock when the caller has it. */
  now?: string; presets?: PickerPreset[]; min?: string; max?: string; clearable?: boolean;
  /** Time used when someone picks only a day. */
  defaultTime?: string; placeholder?: string; id?: string; ariaLabel?: string; label?: string; step?: number;
  disabled?: boolean; className?: string;
  /** Custom trigger content (e.g. a chip); the caller then owns the trigger's look and accessible text. */
  children?: ReactNode;
}) {
  const now = (nowProp ?? beijingNow()).slice(0, 16);
  const today = now.slice(0, 10);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const popId = useId();
  const date = value.slice(0, 10);
  const time = value.slice(11, 16);

  const close = () => setOpen(false);
  const commit = (next: string, done = false) => { onChange(next); if (done) close(); };
  return <>
    <PickerTrigger triggerRef={trigger} id={id} value={value} text={value ? humanDateTime(value, today) : ''} placeholder={placeholder}
      open={open} onClick={() => setOpen(v => !v)} ariaLabel={ariaLabel} controls={popId} disabled={disabled} className={className}>{children}</PickerTrigger>
    <Popover open={open} anchor={trigger} onClose={close} label={ariaLabel ?? label} id={popId} className="ui-dt-pop">
      <PresetRow presets={presets} ctx={{ today, now }} current={value} onPick={v => commit(v, true)} />
      <div className="ui-dt-body">
        <MonthCalendar value={date} today={today} min={min} max={max}
          onPick={d => commit(`${d}T${time || defaultTime}`)} />
        <TimeColumn time={time} step={step} around={date === today || !date ? now.slice(11, 16) : defaultTime}
          onPick={(t, done) => commit(`${date || today}T${t}`, done)} />
      </div>
      {clearable && value && <div className="ui-pop-foot"><button type="button" className="ui-pop-link" onClick={() => commit('', true)}>清除</button></div>}
    </Popover>
  </>;
}

function TimeColumn({ time, step, around, onPick }: { time: string; step: number; around: string; onPick: (t: string, done: boolean) => void }) {
  const listId = useId();
  const slots = timeSlots(step, undefined, time);
  const entry = useTimeEntry({ value: time, onCommit: t => onPick(t, false), slots, around });
  return <div className="ui-dt-time">
    <input className="input ui-time-entry tabular" aria-label="时间" inputMode="numeric" autoComplete="off" placeholder="--:--" value={entry.draft}
      onChange={e => entry.change(e.target.value)} onBlur={() => entry.settle()}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        const t = entry.settle();
        if (t) onPick(t, true);
      }} />
    <TimeList id={listId} slots={slots} value={time} active={entry.active} onPick={t => onPick(t, true)} label="可选时间" />
  </div>;
}
