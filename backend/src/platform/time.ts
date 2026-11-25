/**
 * Beijing time helpers. China has no DST, so Asia/Shanghai is a fixed UTC+08:00 offset;
 * fixed arithmetic is exact and avoids depending on the host's ICU/timezone data.
 */
export const TZ = 'Asia/Shanghai';
const OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface BjParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  /** 1 = Monday ... 7 = Sunday */
  weekday: number;
  /** minutes since local midnight */
  minuteOfDay: number;
  /** YYYY-MM-DD */
  date: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function bjParts(ms: number): BjParts {
  const d = new Date(ms + OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const js = d.getUTCDay();
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday: js === 0 ? 7 : js,
    minuteOfDay: hour * 60 + minute,
    date: `${year}-${pad(month)}-${pad(day)}`,
  };
}

/** `2026-11-19T23:59:00+08:00` */
export function toBjIso(ms: number): string {
  const d = new Date(ms + OFFSET_MS);
  return `${d.toISOString().slice(0, 19)}+08:00`;
}

export function toBjIsoOrNull(ms: number | null | undefined): string | null {
  return ms == null ? null : toBjIso(ms);
}

/** Epoch ms of 00:00 Beijing time on the given YYYY-MM-DD. */
export function bjMidnight(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!) - OFFSET_MS;
}

export function bjDateAt(date: string, minuteOfDay: number): number {
  return bjMidnight(date) + minuteOfDay * 60_000;
}

export function addDays(date: string, days: number): string {
  return bjParts(bjMidnight(date) + days * DAY_MS).date;
}

export function hhmm(minuteOfDay: number): string {
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
}

export function parseHHmm(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`Invalid HH:mm: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export const WEEKDAY_LABEL = ['', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'] as const;
export const WEEKDAY_SHORT = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

/** `11 月 19 日` */
export function monthDayLabel(ms: number): string {
  const p = bjParts(ms);
  return `${p.month} 月 ${p.day} 日`;
}

/** `11 月 19 日 23:59` */
export function dateTimeLabel(ms: number): string {
  const p = bjParts(ms);
  return `${p.month} 月 ${p.day} 日 ${hhmm(p.minuteOfDay)}`;
}

export function daysBetween(fromDate: string, toDate: string): number {
  return Math.round((bjMidnight(toDate) - bjMidnight(fromDate)) / DAY_MS);
}

/**
 * Relative, human label for a moment as seen from `now`:
 * 今晚 23:59 · 今天 13:50 · 明天 20:00 · 昨天 19:40 · 11 月 22 日 23:59
 */
export function relativeLabel(ms: number, now: number): string {
  const t = bjParts(ms);
  const n = bjParts(now);
  const diff = daysBetween(n.date, t.date);
  const time = hhmm(t.minuteOfDay);
  if (diff === 0) return t.minuteOfDay >= 18 * 60 ? `今晚 ${time}` : `今天 ${time}`;
  if (diff === 1) return `明天 ${time}`;
  if (diff === -1) return `昨天 ${time}`;
  return dateTimeLabel(ms);
}

/** Short clock-ish label for list rows: `14:32` today, `昨天`, `11 月 17 日`. */
export function listTimeLabel(ms: number, now: number): string {
  const t = bjParts(ms);
  const diff = daysBetween(bjParts(now).date, t.date);
  if (diff === 0) return hhmm(t.minuteOfDay);
  if (diff === -1) return '昨天';
  return `${t.month} 月 ${t.day} 日`;
}
