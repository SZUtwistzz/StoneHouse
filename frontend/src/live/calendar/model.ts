import type { CSSProperties } from 'react';
import type { Get } from '../api';

export type CalendarData = Get<'/v1/calendar'>;
export type CalendarItem = CalendarData['items'][number];
export type CalendarDay = CalendarData['days'][number];
export type Category = CalendarData['categories'][number];
export type ViewKind = CalendarData['view'];

/** Grid geometry. 24 hours, one row per hour. */
export const HOUR_PX = 48;
export const MIN_PX = HOUR_PX / 60;
export const SNAP_MIN = 15;
export const DAY_MIN = 24 * 60;
/** Shortest block that still shows a title. */
export const MIN_BLOCK_MIN = 20;

export const COLOR_ORDER = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] as const;
export type ColorKey = (typeof COLOR_ORDER)[number];
export const COLOR_NAMES: Record<ColorKey, string> = {
  c0: '石青', c1: '苔绿', c2: '麦黄', c3: '藕紫', c4: '湖蓝', c5: '雾紫', c6: '陶褐', c7: '石墨',
};

/** Geometry (top/height/column) is the only runtime styling; colours and type come from classes. */
export function cssVars(vars: Record<string, string | number>): CSSProperties {
  return vars as CSSProperties;
}

export const toneClass = (color: string) => `cal-tone-${/^c[0-7]$|^course$|^deadline$/.test(color) ? color : 'none'}`;

export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export const snap = (min: number, step = SNAP_MIN) => Math.round(min / step) * step;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Calendar navigation only (moving the view a day at a time); business times always come from the server. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  const js = new Date(`${date}T00:00:00Z`).getUTCDay();
  return js === 0 ? 7 : js;
}

export const isTimed = (i: CalendarItem) => !i.allDay && i.startMin != null && i.endMin != null;
export const isDeadline = (i: CalendarItem) => i.kind === 'assignment' || i.kind === 'task';

export interface Placed {
  item: CalendarItem;
  start: number;
  end: number;
  col: number;
  cols: number;
}

/** Side-by-side layout for overlapping blocks within one day. */
export function layoutDay(items: CalendarItem[]): Placed[] {
  const blocks = items
    .filter(i => isTimed(i) && !isDeadline(i))
    .map(item => ({ item, start: item.startMin!, end: Math.max(item.endMin!, item.startMin! + MIN_BLOCK_MIN) }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const placed: Placed[] = [];
  let cluster: Placed[] = [];
  let columns: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const p of cluster) p.cols = columns.length;
    cluster = [];
    columns = [];
  };
  for (const b of blocks) {
    if (b.start >= clusterEnd) {
      flush();
      clusterEnd = b.end;
    } else clusterEnd = Math.max(clusterEnd, b.end);
    let col = columns.findIndex(end => end <= b.start);
    if (col === -1) {
      col = columns.length;
      columns.push(b.end);
    } else columns[col] = b.end;
    const p = { ...b, col, cols: 1 };
    cluster.push(p);
    placed.push(p);
  }
  flush();
  return placed;
}

export interface Lane {
  item: CalendarItem;
  from: number;
  to: number;
  lane: number;
}

/** All-day bar lanes for a run of visible days (multi-day blocks span columns). */
export function layoutAllDay(items: CalendarItem[], dates: string[]): Lane[] {
  const first = dates[0]!;
  const last = dates[dates.length - 1]!;
  const lanes: number[] = [];
  return items
    .filter(i => i.allDay && i.endDate >= first && i.date <= last)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (b.endDate > a.endDate ? 1 : -1))
    .map(item => {
      const from = item.date < first ? 0 : dates.indexOf(item.date);
      const to = item.endDate > last ? dates.length - 1 : dates.indexOf(item.endDate);
      let lane = lanes.findIndex(end => end < from);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(to);
      } else lanes[lane] = to;
      return { item, from, to, lane };
    });
}

/** Items covering a date, for month cells and phone lists. */
export const itemsOn = (items: CalendarItem[], date: string) => items.filter(i => i.date <= date && i.endDate >= date);

/** First timed item (other than `self`) that overlaps the draft — for the one-line hint. */
export function overlapsWith(items: CalendarItem[], date: string, start: number, end: number, selfKey?: string) {
  return items.filter(i => i.date === date && isTimed(i) && !isDeadline(i) && i.key !== selfKey && i.startMin! < end && i.endMin! > start);
}

export const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
