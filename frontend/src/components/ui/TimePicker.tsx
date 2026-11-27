import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Clock3 } from 'lucide-react';
import { Popover } from './Popover';
import { PHONE_QUERY, useMediaQuery } from './motion';
import { durationLabel, fromMinutes, parseTime, toMinutes } from '../../utils/dateLabel';

const LAST = 23 * 60 + 59;
const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const COMPLETE = /^\s*\d{1,2}\s*[:：.]\s*\d{2}\s*$/;

/** Slots every `step` minutes (or only those after `after`, ending at 23:59); a value off the grid is slotted in so it shows as chosen. */
export function timeSlots(step: number, after?: string, value?: string): string[] {
  const from = after ? Math.floor(toMinutes(after) / step) * step + step : 0;
  const list: number[] = [];
  for (let t = from; t < 24 * 60; t += step) list.push(t);
  if (after && list[list.length - 1] !== LAST && toMinutes(after) < LAST) list.push(LAST);
  const v = value ? toMinutes(value) : -1;
  if (v >= 0 && (!after || v > toMinutes(after)) && !list.includes(v)) { list.push(v); list.sort((a, b) => a - b); }
  return list.map(fromMinutes);
}

/** Index of the slot nearest to `target` (a value, or the time it should open around). */
const nearest = (slots: string[], target?: string) => {
  if (!target || !slots.length) return 0;
  const t = toMinutes(target);
  let best = 0;
  slots.forEach((s, i) => { if (Math.abs(toMinutes(s) - t) < Math.abs(toMinutes(slots[best]!) - t)) best = i; });
  return best;
};

/**
 * Scrolling list of times. With `after`, each row also says how long it lasts from that start.
 * Rows keep focus out of themselves (pressing one does not blur the input that owns the list).
 */
export function TimeList({ id, slots, value, active, after, onPick, label }: {
  id: string; slots: string[]; value: string; active: number; after?: string; onPick: (time: string) => void; label: string;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const box = list.current;
    const el = box?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!box || !el) return;
    // Open already centred on the chosen time; only later moves glide.
    box.scrollTo?.({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: placed.current && !calm() ? 'smooth' : 'instant' });
    placed.current = true;
  }, [active]);
  return <div className="ui-time-list" role="listbox" id={id} aria-label={label} ref={list}>
    {slots.map((t, i) => <div key={t} id={`${id}-${i}`} data-index={i} role="option" aria-selected={t === value}
      className={`ui-time-option${i === active ? ' is-active' : ''}`}
      onMouseDown={e => e.preventDefault()} onClick={() => onPick(t)}>
      <span className="tabular">{t}</span>
      {after && <span className="ui-time-dur">{durationLabel(toMinutes(t) - toMinutes(after))}</span>}
    </div>)}
  </div>;
}

/** Keyboard + typing behaviour shared by the time field and the time column in the date-time picker. */
export function useTimeEntry({ value, onCommit, slots, around }: {
  value: string; onCommit: (time: string) => void; slots: string[]; around?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [active, setActive] = useState(() => nearest(slots, value || around));
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  useEffect(() => { setActive(nearest(slots, value || around)); }, [slots.join(), value, around]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (text: string) => {
    editing.current = true;
    setDraft(text);
    const t = parseTime(text);
    if (t) setActive(nearest(slots, t));
    if (t && COMPLETE.test(text)) onCommit(t); // 「18:30」 is unambiguous; 「18」 waits for Enter or leaving the box
  };
  /** Settle the box: a readable time is kept, anything else goes back to the last good value. */
  const settle = () => {
    editing.current = false;
    const t = parseTime(draft);
    if (t && t !== value) onCommit(t);
    setDraft(t ?? value);
    return t;
  };
  return { draft, active, setActive, change, settle, editing };
}

/**
 * Time field: type 14:37 straight in, or pick from 15-minute slots. On phones the box opens a drawer instead of the keyboard.
 * `after` limits the list to times after a start and labels each with its duration (for an end time).
 */
export function TimePicker({ value, onChange, ariaLabel, id, after, step = 15, around, disabled, className = '' }: {
  value: string; onChange: (time: string) => void; ariaLabel: string; id?: string;
  after?: string; step?: number; around?: string; disabled?: boolean; className?: string;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const slots = timeSlots(step, after, value);
  const entry = useTimeEntry({ value, onCommit: onChange, slots, around });

  const pick = (t: string) => { entry.editing.current = false; onChange(t); setOpen(false); };
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      entry.setActive(i => Math.min(slots.length - 1, Math.max(0, i + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter') {
      if (open && !entry.editing.current) { event.preventDefault(); pick(slots[entry.active]!); }
      else if (entry.editing.current) { event.preventDefault(); entry.settle(); setOpen(false); }
    }
  }

  const list = <TimeList id={listId} slots={slots} value={value} active={entry.active} after={after} onPick={pick} label={ariaLabel} />;
  return <div className={`ui-time${className ? ' ' + className : ''}`} ref={wrap}>
    <Clock3 size={15} aria-hidden="true" className="ui-picker-icon" />
    <input id={id} className="ui-time-input tabular" role="combobox" aria-label={ariaLabel} aria-expanded={open} aria-autocomplete="none"
      aria-controls={open && !phone ? listId : undefined} aria-activedescendant={open && !phone ? `${listId}-${entry.active}` : undefined}
      inputMode="numeric" autoComplete="off" readOnly={phone} disabled={disabled} value={entry.draft} placeholder="--:--"
      onClick={() => setOpen(true)} onChange={e => { entry.change(e.target.value); if (!open) setOpen(true); }} onKeyDown={onKey}
      onBlur={e => { entry.settle(); if (!phone && !e.relatedTarget?.closest?.('.ui-popover')) setOpen(false); }} />
    <Popover open={open} anchor={wrap} onClose={() => setOpen(false)} label={ariaLabel} role={phone ? 'dialog' : 'none'} focusInside={false} matchWidth className="ui-time-pop">
      {phone ? <PhoneTime value={value} slots={slots} after={after} around={around} onPick={pick} label={ariaLabel} /> : list}
    </Popover>
  </div>;
}

/** Drawer content on phones: an optional typed box above the same list. */
function PhoneTime({ value, slots, after, around, onPick, label }: {
  value: string; slots: string[]; after?: string; around?: string; onPick: (t: string) => void; label: string;
}) {
  const listId = useId();
  const entry = useTimeEntry({ value, onCommit: () => {}, slots, around });
  return <>
    <input className="input ui-time-entry tabular" aria-label={`输入${label}`} inputMode="numeric" placeholder="直接输入，如 14:37" value={entry.draft}
      onChange={e => entry.change(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); const t = entry.settle(); if (t) onPick(t); } }} />
    <TimeList id={listId} slots={slots} value={value} active={entry.active} after={after} onPick={onPick} label={label} />
  </>;
}
