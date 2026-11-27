import { toBeijingParts } from './dateTime';

/**
 * Plain-calendar helpers for pickers. Dates are `YYYY-MM-DD`, times `HH:mm`, date-times `YYYY-MM-DDTHH:mm`,
 * all already in Beijing time. Nothing here converts zones or recomputes deadlines.
 */
export const pad2 = (n: number) => String(n).padStart(2, '0');

export function addDays(date: string, n: number) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Same day of month `n` months later, clamped to the month's last day (1 月 31 日 + 1 → 2 月 28 日). */
export function addMonths(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad2(month)}-${pad2(Math.min(d, last))}`;
}

/** 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: string) {
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  return day === 0 ? 7 : day;
}

const WEEKDAY = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const weekdayLabel = (date: string) => WEEKDAY[isoWeekday(date)]!;

/** The next given weekday after `date` (1 = Monday); today counts when `includeToday`. */
export function nextWeekday(date: string, weekday: number, includeToday = false) {
  const diff = (weekday - isoWeekday(date) + 7) % 7;
  return addDays(date, diff === 0 && !includeToday ? 7 : diff);
}

/** Today in Beijing from the device clock; callers pass the server's day when they have it. */
export const beijingToday = () => toBeijingParts(new Date().toISOString())!.dateKey;
export const beijingNow = () => { const p = toBeijingParts(new Date().toISOString())!; return `${p.dateKey}T${p.hhmm}`; };

/** 「今天 周四」「明天 周五」「11 月 28 日 周六」「2027 年 1 月 3 日 周日」 */
export function humanDate(date: string, today: string) {
  const wd = weekdayLabel(date);
  if (date === today) return `今天 ${wd}`;
  if (date === addDays(today, 1)) return `明天 ${wd}`;
  if (date === addDays(today, -1)) return `昨天 ${wd}`;
  const md = `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;
  return date.slice(0, 4) === today.slice(0, 4) ? `${md} ${wd}` : `${date.slice(0, 4)} 年 ${md} ${wd}`;
}

export const humanDateTime = (value: string, today: string) => `${humanDate(value.slice(0, 10), today)} ${value.slice(11, 16)}`;

/** Full spoken name for a calendar cell: 「2026 年 11 月 20 日 周五」. */
export const fullDateLabel = (date: string) =>
  `${date.slice(0, 4)} 年 ${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日 ${weekdayLabel(date)}`;

export const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const fromMinutes = (min: number) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

/**
 * Reads what people type into a time box: 1437 · 14:37 · 14：37 · 14.37 · 9 · 930 · 9:5.
 * Returns `HH:mm`, or null when it is not a time of day.
 */
export function parseTime(text: string): string | null {
  const t = text.trim().replace(/[：.。．\s]/g, ':');
  let h: number; let m: number;
  const parts = /^(\d{1,2}):(\d{1,2})$/.exec(t);
  if (parts) { h = Number(parts[1]); m = Number(parts[2]); }
  else if (/^\d{1,4}$/.test(t)) {
    if (t.length <= 2) { h = Number(t); m = 0; }
    else { h = Number(t.slice(0, t.length - 2)); m = Number(t.slice(-2)); }
  } else return null;
  return h < 24 && m < 60 ? `${pad2(h)}:${pad2(m)}` : null;
}

/** 「30 分钟」「1 小时」「1.5 小时」「2 小时 10 分钟」 */
export function durationLabel(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  if (minutes % 30 === 0) return `${minutes / 60} 小时`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

/** The six-week (or five-week) Monday-first grid that shows `month` (`YYYY-MM`). */
export function monthGrid(month: string): string[] {
  const first = `${month}-01`;
  const start = addDays(first, 1 - isoWeekday(first));
  const last = addMonths(first, 1);
  const days: string[] = [];
  for (let d = start; d < last || days.length % 7; d = addDays(d, 1)) days.push(d);
  return days;
}

export const monthTitle = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
