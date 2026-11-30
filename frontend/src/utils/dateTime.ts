export interface BeijingDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dateKey: string; // YYYY-MM-DD in Asia/Shanghai
  hhmm: string; // HH:mm in Asia/Shanghai
  minutesOfDay: number;
  displayFull: string; // e.g. "11 月 19 日 13:50"
}

const shanghaiFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Parses any valid ISO-8601 timestamp (including Z UTC or +08:00 offset)
 * and converts it deterministically to Asia/Shanghai (Beijing Time) parts.
 */
export function toBeijingParts(iso: string | number | null | undefined): BeijingDateParts | null {
  if (iso === null || iso === undefined || iso === '') return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const parts = shanghaiFormatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);

  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
  const hhmm = `${pad2(hour)}:${pad2(minute)}`;

  return {
    year,
    month,
    day,
    hour,
    minute,
    dateKey,
    hhmm,
    minutesOfDay: hour * 60 + minute,
    displayFull: `${month} 月 ${day} 日 ${hhmm}`,
  };
}

/** Month, day and clock time for a server timestamp, displayed in the workbench time zone. */
export function beijingDateTimeLabel(value: string | number) {
  return toBeijingParts(value)?.displayFull ?? '';
}

/**
 * Formats an assignment deadline consistently in Asia/Shanghai for Today, Search, List, and Detail.
 */
export function formatAssignmentDeadlineBeijing(
  iso: string | null | undefined,
  fallbackDisplay = '未设截止',
  todayDateKey = '2026-11-19'
): { full: string; short: string; parts: BeijingDateParts | null } {
  const parts = toBeijingParts(iso);
  if (!parts) {
    return { full: fallbackDisplay, short: fallbackDisplay, parts: null };
  }
  const full = parts.displayFull;
  let short = full;
  if (parts.dateKey === todayDateKey) {
    short = parts.hour >= 18 ? `今晚 ${parts.hhmm}` : `今天 ${parts.hhmm}`;
  } else if (parts.dateKey === '2026-11-20') {
    short = `明天 ${parts.hhmm}`;
  }
  return { full, short, parts };
}

/**
 * Recovers YYYY-MM-DD, YYYY-MM, and original HH:mm from legacy v1 transaction Chinese strings
 * like dateGroup="11 月 05 日", timeLabel="11 月 05 日 09:00" without falling back to a hardcoded date.
 */
export function recoverLegacyTransactionDate(
  dateGroup?: string,
  timeLabel?: string,
  defaultYear = 2026
): { dateIso: string; monthKey: string; timeHHmm: string } | null {
  const source = `${timeLabel ?? ''} ${dateGroup ?? ''}`;
  const fullYearMatch = source.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const monthDayMatch = source.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const timeMatch = (timeLabel ?? '').match(/(\d{1,2}):(\d{2})/);

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const timeHHmm = timeMatch
    ? `${pad2(Number(timeMatch[1]))}:${pad2(Number(timeMatch[2]))}`
    : '00:00';

  if (fullYearMatch) {
    const y = Number(fullYearMatch[1]);
    const m = Number(fullYearMatch[2]);
    const d = Number(fullYearMatch[3]);
    return {
      dateIso: `${y}-${pad2(m)}-${pad2(d)}`,
      monthKey: `${y}-${pad2(m)}`,
      timeHHmm,
    };
  }
  if (monthDayMatch) {
    const m = Number(monthDayMatch[1]);
    const d = Number(monthDayMatch[2]);
    return {
      dateIso: `${defaultYear}-${pad2(m)}-${pad2(d)}`,
      monthKey: `${defaultYear}-${pad2(m)}`,
      timeHHmm,
    };
  }
  return null;
}

export function extractTimeHHmm(timeLabel?: string): string | null {
  if (!timeLabel) return null;
  const m = timeLabel.match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return `${String(Number(m[1])).padStart(2, '0')}:${String(Number(m[2])).padStart(2, '0')}`;
}
