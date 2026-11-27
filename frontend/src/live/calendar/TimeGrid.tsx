import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Repeat } from 'lucide-react';
import {
  DAY_MIN, HOUR_PX, MIN_BLOCK_MIN, MIN_PX, SNAP_MIN, clamp, cssVars, hhmm, isDeadline, isTimed, layoutAllDay, layoutDay, snap, toneClass,
  type CalendarData, type CalendarItem,
} from './model';

export interface Slot { date: string; start: number; end: number }

interface Drag {
  mode: 'create' | 'move' | 'resize' | 'press';
  pointerId: number;
  item: CalendarItem | null;
  x0: number;
  y0: number;
  col0: number;
  min0: number;
  slot: Slot;
  moved: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const LONG_PRESS_MS = 450;

/**
 * 24-hour day / 3-day / week grid. Desktop: drag on empty space to create, drag a block of your own
 * to move it, drag its bottom edge to change the length (15-minute steps). Courses and deadlines open
 * on click. Phone: long-press empty space to create; blocks open on tap. Keyboard: every block is a button.
 */
export function TimeGrid({ data, dates, draft, activeKey, scrollKey, onCreate, onOpen, onMove, onPickDay }: {
  data: CalendarData;
  dates: string[];
  draft: Slot | null;
  /** The card whose editor is open: drawn with an ink ring. */
  activeKey?: string;
  scrollKey: string;
  onCreate: (slot: Slot) => void;
  onOpen: (item: CalendarItem) => void;
  onMove: (item: CalendarItem, slot: Slot) => void;
  onPickDay?: (date: string) => void;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const cols = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const lastPointer = useRef<string>('mouse');
  const pressTimer = useRef<number | undefined>(undefined);
  const days = dates.map(d => data.days.find(x => x.date === d)!).filter(Boolean);
  const byDate = useMemo(() => new Map(dates.map(d => [d, data.items.filter(i => i.date === d)])), [data.items, dates]);
  const lanes = useMemo(() => layoutAllDay(data.items, dates), [data.items, dates]);
  const laneCount = lanes.reduce((n, l) => Math.max(n, l.lane + 1), 0);
  const showsToday = dates.includes(data.today);

  // Open at "now − 1h" on a range that includes today; otherwise just before the first item of the range.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const firstTimed = data.items.filter(i => dates.includes(i.date) && isTimed(i)).reduce((m, i) => Math.min(m, i.startMin!), 8 * 60);
    const target = showsToday ? data.nowMinute - 60 : firstTimed - 30;
    el.scrollTop = clamp(target, 0, DAY_MIN) * MIN_PX;
    // Only when the range changes, not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);

  function pointAt(clientX: number, clientY: number) {
    const rect = cols.current!.getBoundingClientRect();
    const col = clamp(Math.floor(((clientX - rect.left) / rect.width) * dates.length), 0, dates.length - 1);
    const min = clamp((clientY - rect.top) / MIN_PX, 0, DAY_MIN);
    return { col, min };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    lastPointer.current = e.pointerType;
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const blockEl = target.closest<HTMLElement>('[data-key]');
    const item = blockEl ? data.items.find(i => i.key === blockEl.dataset.key) ?? null : null;
    const { col, min } = pointAt(e.clientX, e.clientY);
    const date = dates[col]!;

    if (e.pointerType === 'touch') {
      if (item) return; // taps open through onClick; scrolling stays native
      window.clearTimeout(pressTimer.current);
      const start = clamp(snap(min, 30), 0, DAY_MIN - 60);
      setDrag({ mode: 'press', pointerId: e.pointerId, item: null, x0: e.clientX, y0: e.clientY, col0: col, min0: min, slot: { date, start, end: start + 60 }, moved: false });
      pressTimer.current = window.setTimeout(() => {
        setDrag(null);
        navigator.vibrate?.(8);
        onCreate({ date, start, end: start + 60 });
      }, LONG_PRESS_MS);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    if (item?.editable && isTimed(item)) {
      const resize = target.closest('[data-resize]') !== null;
      setDrag({ mode: resize ? 'resize' : 'move', pointerId: e.pointerId, item, x0: e.clientX, y0: e.clientY, col0: col, min0: min,
        slot: { date: item.date, start: item.startMin!, end: item.endMin! }, moved: false });
      return;
    }
    const start = clamp(Math.floor(min / SNAP_MIN) * SNAP_MIN, 0, DAY_MIN - SNAP_MIN);
    setDrag({ mode: 'create', pointerId: e.pointerId, item, x0: e.clientX, y0: e.clientY, col0: col, min0: start,
      slot: { date, start, end: Math.min(start + 60, DAY_MIN - 1) }, moved: false });
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const moved = drag.moved || Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4;
    if (drag.mode === 'press') {
      if (moved) {
        window.clearTimeout(pressTimer.current);
        setDrag(null);
      }
      return;
    }
    if (!moved) return;
    const { col, min } = pointAt(e.clientX, e.clientY);
    if (drag.mode === 'create') {
      const here = snap(min);
      const lo = Math.min(drag.min0, here);
      const hi = Math.max(drag.min0 + SNAP_MIN, here);
      setDrag({ ...drag, moved, slot: { date: drag.slot.date, start: lo, end: Math.min(hi, DAY_MIN - 1) } });
    } else if (drag.mode === 'move') {
      const item = drag.item!;
      const length = item.endMin! - item.startMin!;
      const start = clamp(snap(item.startMin! + (min - drag.min0)), 0, DAY_MIN - length);
      setDrag({ ...drag, moved, slot: { date: dates[col]!, start, end: Math.min(start + length, DAY_MIN - 1) } });
    } else {
      const item = drag.item!;
      const end = clamp(snap(min), item.startMin! + SNAP_MIN, DAY_MIN - 1);
      setDrag({ ...drag, moved, slot: { ...drag.slot, end } });
    }
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    window.clearTimeout(pressTimer.current);
    const d = drag;
    setDrag(null);
    if (d.mode === 'press') return;
    if (!d.moved) {
      if (d.item) onOpen(d.item);
      else onCreate(d.slot);
      return;
    }
    if (d.mode === 'create') onCreate(d.slot);
    else if (d.item && (d.slot.date !== d.item.date || d.slot.start !== d.item.startMin || d.slot.end !== d.item.endMin)) onMove(d.item, d.slot);
  }

  function onPointerCancel() {
    window.clearTimeout(pressTimer.current);
    setDrag(null);
  }

  const ghost = drag && drag.mode !== 'press' && drag.moved ? drag.slot : draft;
  const dragging = drag?.moved && (drag.mode === 'move' || drag.mode === 'resize') ? drag.item?.key : undefined;

  return <div className={`cal-grid${dates.length === 1 ? ' is-single' : ''}`} style={cssVars({ '--cal-cols': dates.length })}>
    <div className="cal-grid-head" aria-hidden={dates.length === 1 ? true : undefined}>
      <span className="cal-gutter-cell" />
      {days.map(d => <button key={d.date} type="button" className={`cal-day-head${d.isToday ? ' is-today' : ''}`}
        onClick={() => onPickDay?.(d.date)} disabled={!onPickDay} aria-label={d.dateLabel + (d.isToday ? ' · 今天' : '')}>
        <span className="cal-day-weekday">{d.weekdayLabel}</span>
        <span className="cal-day-num tabular">{d.day}</span>
      </button>)}
    </div>

    {laneCount > 0 && <div className="cal-allday" style={cssVars({ '--cal-lanes': laneCount })}>
      <span className="cal-gutter-cell cal-allday-label">全天</span>
      <div className="cal-allday-track">
        {lanes.map(l => <button key={l.item.key} type="button" data-allday
          className={`cal-allday-bar ${toneClass(l.item.color)}${l.item.muted ? ' is-muted' : ''}${l.item.urgent ? ' is-urgent' : ''}${activeKey === l.item.key ? ' is-active' : ''}`}
          style={cssVars({ '--from': l.from + 1, '--to': l.to + 2, '--lane': l.lane + 1 })}
          onClick={() => onOpen(l.item)} title={`${l.item.title} · ${l.item.timeLabel}`}>
          <span className="cal-block-title">{l.item.title}</span>
          {isDeadline(l.item) && <span className="cal-block-meta">{l.item.timeLabel}</span>}
        </button>)}
      </div>
    </div>}

    <div className="cal-scroll" ref={scroller}>
      <div className="cal-body">
        <div className="cal-gutter" aria-hidden="true">
          {HOURS.map(h => <span key={h} className="cal-hour tabular" style={cssVars({ '--y': h * HOUR_PX })}>{h === 0 ? '' : hhmm(h * 60)}</span>)}
          {showsToday && <span className="cal-now-label tabular" style={cssVars({ '--y': data.nowMinute * MIN_PX })}>{hhmm(data.nowMinute)}</span>}
        </div>
        <div className={`cal-cols${drag?.moved ? ' is-dragging' : ''}`} ref={cols}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
          onContextMenu={e => { if (lastPointer.current === 'touch') e.preventDefault(); }}>
          {dates.map(date => {
            const list = byDate.get(date) ?? [];
            const day = days.find(x => x.date === date);
            return <div key={date} className={`cal-col${day?.isToday ? ' is-today' : ''}`} role="group" aria-label={day?.dateLabel}>
              {layoutDay(list).map(p => {
                const i = p.item;
                // Title / time / place; short cards drop the place, then fold the time into the title row.
                const minutes = p.end - p.start;
                const short = minutes < 40;
                const showPlace = minutes >= 75 && !!i.subtitle;
                return <button key={i.key} type="button" data-key={i.key}
                  className={`cal-block ${toneClass(i.color)}${short ? ' is-short' : ''}${i.state === 'past' ? ' is-past' : ''}${i.editable ? ' is-editable' : ''}${dragging === i.key ? ' is-lifted' : ''}${activeKey === i.key ? ' is-active' : ''}`}
                  style={cssVars({ '--y': p.start * MIN_PX, '--h': (p.end - p.start) * MIN_PX, '--col': p.col, '--ncol': p.cols })}
                  onClick={e => { if (e.detail === 0 || lastPointer.current !== 'mouse') onOpen(i); }}
                  aria-label={`${i.title} · ${i.timeLabel}${i.subtitle ? ' · ' + i.subtitle : ''} · ${i.categoryName}`}>
                  <span className="cal-block-title">{i.title}{i.recurring && <Repeat size={11} aria-hidden="true" className="cal-block-icon" />}</span>
                  <span className="cal-block-meta tabular">{short ? hhmm(i.startMin!) : i.timeLabel}</span>
                  {showPlace && <span className="cal-block-meta">{i.subtitle}</span>}
                  {i.editable && <span className="cal-resize" data-resize aria-hidden="true" />}
                </button>;
              })}
              {list.filter(i => isDeadline(i) && !i.allDay).map(i => <button key={i.key} type="button" data-key={i.key}
                className={`cal-deadline${i.urgent ? ' is-urgent' : ''}${i.muted ? ' is-muted' : ''}`}
                style={cssVars({ '--y': i.startMin! * MIN_PX })}
                onClick={e => { if (e.detail === 0 || lastPointer.current !== 'mouse') onOpen(i); }}
                aria-label={`${i.title} · ${i.timeLabel}${i.deadlineAdjusted ? ' · 截止已调整' : ''}`}>
                <span className="cal-deadline-dot" aria-hidden="true" />
                <span className="cal-deadline-text"><span className="tabular">{hhmm(i.startMin!)}</span> {i.title}</span>
              </button>)}
              {ghost && ghost.date === date && <div className="cal-block cal-draft" aria-hidden="true"
                style={cssVars({ '--y': ghost.start * MIN_PX, '--h': Math.max(ghost.end - ghost.start, MIN_BLOCK_MIN) * MIN_PX, '--col': 0, '--ncol': 1 })}>
                <span className="cal-block-meta tabular">{hhmm(ghost.start)}–{hhmm(ghost.end)}</span>
              </div>}
              {day?.isToday && <div className="cal-now" style={cssVars({ '--y': data.nowMinute * MIN_PX })} aria-hidden="true" />}
            </div>;
          })}
        </div>
      </div>
    </div>
  </div>;
}
