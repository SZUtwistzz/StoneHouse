/**
 * Beijing-time reporting periods for the ledger: month (2026-11), quarter (2026-Q4), year (2026).
 * Every range is [start, end) in epoch ms; every date string is a Beijing calendar date.
 */
export type PeriodKind = 'month' | 'quarter' | 'year';
export interface Period { kind: PeriodKind; key: string }

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
const YEAR_RE = /^\d{4}$/;
const DAY = 86_400_000;

const pad = (n: number) => String(n).padStart(2, '0');

export function parsePeriod(kind: PeriodKind, anchor: string): Period | null {
  if (kind === 'month') return MONTH_RE.test(anchor) ? { kind, key: anchor } : null;
  if (kind === 'quarter') return QUARTER_RE.test(anchor) ? { kind, key: anchor } : null;
  return YEAR_RE.test(anchor) ? { kind, key: anchor } : null;
}

/** The period of `kind` that contains a Beijing date "YYYY-MM-DD". */
export function periodOf(kind: PeriodKind, date: string): Period {
  const y = date.slice(0, 4);
  const m = Number(date.slice(5, 7));
  if (kind === 'month') return { kind, key: date.slice(0, 7) };
  if (kind === 'quarter') return { kind, key: `${y}-Q${Math.ceil(m / 3)}` };
  return { kind, key: y };
}

/** First month and number of months covered. */
function months(p: Period): [number, number, number] {
  if (p.kind === 'month') return [Number(p.key.slice(0, 4)), Number(p.key.slice(5)), 1];
  if (p.kind === 'quarter') {
    const [, y, q] = QUARTER_RE.exec(p.key)!;
    return [Number(y), (Number(q) - 1) * 3 + 1, 3];
  }
  return [Number(p.key), 1, 12];
}

const monthStart = (y: number, m: number) => Date.parse(`${y + Math.floor((m - 1) / 12)}-${pad(((m - 1) % 12) + 1)}-01T00:00:00+08:00`);

export function periodRange(p: Period): [number, number] {
  const [y, m, n] = months(p);
  return [monthStart(y, m), monthStart(y, m + n)];
}

/** First and last Beijing date, inclusive. */
export function periodDates(p: Period): { from: string; to: string } {
  const [a, b] = periodRange(p);
  return { from: bjDate(a), to: bjDate(b - 1) };
}

export function shiftPeriod(p: Period, n: number): Period {
  const [y, m] = months(p);
  if (p.kind === 'year') return { kind: 'year', key: String(y + n) };
  const step = p.kind === 'quarter' ? 3 : 1;
  const total = y * 12 + (m - 1) + n * step;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return p.kind === 'month' ? { kind: 'month', key: `${ny}-${pad(nm)}` } : { kind: 'quarter', key: `${ny}-Q${Math.ceil(nm / 3)}` };
}

/** 「2026 年 11 月」「2026 年第 4 季度」「2026 年」 */
export function periodLabel(p: Period): string {
  const [y, m] = months(p);
  if (p.kind === 'month') return `${y} 年 ${m} 月`;
  if (p.kind === 'quarter') return `${y} 年第 ${Math.ceil(m / 3)} 季度`;
  return `${y} 年`;
}

/** Short name for comparisons: 「10 月」「第 3 季度」「2025 年」, with the year added when it differs from `relativeTo`. */
export function periodShortLabel(p: Period, relativeTo?: Period): string {
  const [y, m] = months(p);
  const sameYear = relativeTo ? months(relativeTo)[0] === y : true;
  if (p.kind === 'month') return sameYear ? `${m} 月` : `${y} 年 ${m} 月`;
  if (p.kind === 'quarter') return sameYear ? `第 ${Math.ceil(m / 3)} 季度` : `${y} 年第 ${Math.ceil(m / 3)} 季度`;
  return `${y} 年`;
}

export function bjDate(ts: number): string {
  const d = new Date(ts + 8 * 3_600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

const dayStart = (date: string) => Date.parse(`${date}T00:00:00+08:00`);
export const shiftDay = (date: string, n: number) => bjDate(dayStart(date) + n * DAY);
const dayLabel = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;

export interface Bucket { key: string; label: string; short: string; from: string; to: string }

/** Chart buckets: month → days, quarter → Monday-started weeks (clipped to the quarter), year → months. */
export function periodBuckets(p: Period): Bucket[] {
  const { from, to } = periodDates(p);
  if (p.kind === 'year') {
    return Array.from({ length: 12 }, (_, i) => {
      const month: Period = { kind: 'month', key: `${p.key}-${pad(i + 1)}` };
      const r = periodDates(month);
      return { key: month.key, label: periodLabel(month), short: `${i + 1}月`, ...r };
    });
  }
  if (p.kind === 'month') {
    const out: Bucket[] = [];
    for (let d = from; d <= to; d = shiftDay(d, 1)) out.push({ key: d, label: dayLabel(d), short: String(Number(d.slice(8))), from: d, to: d });
    return out;
  }
  const out: Bucket[] = [];
  let start = from;
  while (start <= to) {
    const weekday = (new Date(dayStart(start) + 8 * 3_600_000).getUTCDay() + 6) % 7; // Monday = 0
    let end = shiftDay(start, 6 - weekday);
    if (end > to) end = to;
    const label = start === end ? dayLabel(start)
      : start.slice(5, 7) === end.slice(5, 7) ? `${dayLabel(start)}–${Number(end.slice(8))} 日` : `${dayLabel(start)}–${dayLabel(end)}`;
    out.push({ key: start, label, short: `${Number(start.slice(5, 7))}/${Number(start.slice(8))}`, from: start, to: end });
    start = shiftDay(end, 1);
  }
  return out;
}

/** Whole days from `from` to `to`, inclusive. */
export const dayCount = (from: string, to: string) => Math.round((dayStart(to) - dayStart(from)) / DAY) + 1;

/**
 * The elapsed part of a period, worded so it also reads right for the previous one:
 * month 「1–25 日」, quarter 「前 56 天」 (quarters start on different dates), year 「1 月 1 日–11 月 25 日」.
 */
export function spanLabel(p: Period, from: string, to: string): string {
  if (p.kind === 'month') return from === to ? `${Number(from.slice(8))} 日` : `${Number(from.slice(8))}–${Number(to.slice(8))} 日`;
  if (p.kind === 'quarter') return `前 ${dayCount(from, to)} 天`;
  return from === to ? dayLabel(from) : `${dayLabel(from)}–${dayLabel(to)}`;
}

/** Smallest period that covers every date between `from` and `to`; across years, the latest year. */
export function coveringPeriod(from: string, to: string): Period {
  if (from.slice(0, 7) === to.slice(0, 7)) return { kind: 'month', key: from.slice(0, 7) };
  const q = periodOf('quarter', from);
  if (q.key === periodOf('quarter', to).key) return q;
  return { kind: 'year', key: to.slice(0, 4) };
}
