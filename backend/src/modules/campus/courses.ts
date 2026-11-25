import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { WEEKDAY_SHORT, WEEKDAY_LABEL, addDays, bjParts, daysBetween, hhmm, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, reminderLabel } from '../shared.js';
import { AssignmentSummarySchema, listAssignmentRows, toAssignmentSummary } from './assignments.js';

export interface TermRow {
  id: string;
  owner_id: string;
  name: string;
  week1_monday: string;
  week_starts_on: 'monday' | 'sunday';
  weeks_count: number;
  is_current: number;
}

export interface CourseRow {
  id: string;
  owner_id: string;
  term_id: string;
  name: string;
  name_key: string;
  short_name: string;
  teacher: string;
  origin: 'ics_snapshot' | 'manual' | 'demo' | 'lms';
  origin_ref: string | null;
  created_at: number;
  updated_at: number;
}

export interface MeetingRow {
  id: string;
  course_id: string;
  weekday: number;
  start_min: number;
  end_min: number;
  room: string;
  week_from: number;
  week_to: number;
  parity: 'every' | 'odd' | 'even';
  section_label: string;
}

export function nameKey(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function findCurrentTerm(ctx: AppContext, ownerId: string): TermRow | undefined {
  return ctx.db.get<TermRow>('SELECT * FROM terms WHERE owner_id = ? AND is_current = 1 LIMIT 1', [ownerId]) ??
    ctx.db.get<TermRow>('SELECT * FROM terms WHERE owner_id = ? ORDER BY week1_monday DESC LIMIT 1', [ownerId]);
}

export function currentTerm(ctx: AppContext, ownerId: string): TermRow {
  const t = findCurrentTerm(ctx, ownerId);
  if (!t) throw Errors.notFound('学期');
  return t;
}

export function teachingWeek(term: TermRow, date: string): number {
  return Math.floor(daysBetween(firstTeachingDay(term), date) / 7) + 1;
}

export function firstTeachingDay(term: TermRow): string {
  return term.week_starts_on === 'sunday' ? addDays(term.week1_monday, -1) : term.week1_monday;
}

export function meetsInWeek(m: Pick<MeetingRow, 'week_from' | 'week_to' | 'parity'>, week: number): boolean {
  if (week < m.week_from || week > m.week_to) return false;
  if (m.parity === 'odd') return week % 2 === 1;
  if (m.parity === 'even') return week % 2 === 0;
  return true;
}

const PARITY_LABEL = { every: '每周', odd: '单周', even: '双周' } as const;

export const MeetingSchema = z.object({
  id: z.string(),
  weekday: z.number().int().min(1).max(7).describe('1 = Monday … 7 = Sunday'),
  weekdayLabel: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  timeLabel: z.string().describe('周四 14:00–15:35'),
  room: z.string(),
  weekFrom: z.number().int(),
  weekTo: z.number().int(),
  parity: z.enum(['every', 'odd', 'even']),
  weeksLabel: z.string().describe('第 1–16 周'),
  frequencyLabel: z.string().describe('每周 / 单周 / 双周'),
  sectionLabel: z.string(),
});

export function toMeetingView(m: MeetingRow): z.infer<typeof MeetingSchema> {
  return {
    id: m.id,
    weekday: m.weekday,
    weekdayLabel: WEEKDAY_SHORT[m.weekday]!,
    startTime: hhmm(m.start_min),
    endTime: hhmm(m.end_min),
    timeLabel: `${WEEKDAY_SHORT[m.weekday]} ${hhmm(m.start_min)}–${hhmm(m.end_min)}`,
    room: m.room,
    weekFrom: m.week_from,
    weekTo: m.week_to,
    parity: m.parity,
    weeksLabel: `第 ${m.week_from}–${m.week_to} 周`,
    frequencyLabel: PARITY_LABEL[m.parity],
    sectionLabel: m.section_label,
  };
}

export const CourseDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  shortName: z.string(),
  teacher: z.string(),
  term: z.object({ id: z.string(), name: z.string() }),
  meetings: z.array(MeetingSchema),
  personal: z.object({ reminderMinutes: z.number().int().nullable(), reminderLabel: z.string(), version: z.number().int() }),
  assignments: z.array(AssignmentSummarySchema),
  origin: z.enum(['ics_snapshot', 'manual', 'demo', 'lms']),
  originLabel: z.string(),
  updatedAt: IsoTime.nullable(),
});

const ORIGIN_LABEL = { ics_snapshot: '课表文件快照', manual: '手动录入', demo: '演示数据', lms: '畅课' } as const;

export function courseOriginLabel(origin: CourseRow['origin'], source?: string | null): string {
  return source === 'szu' && origin !== 'demo' ? '深圳大学教务课表快照' : ORIGIN_LABEL[origin];
}

export function getCourseRow(ctx: AppContext, ownerId: string, id: string): CourseRow {
  const row = ctx.db.get<CourseRow>('SELECT * FROM courses WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('课程');
  return row;
}

export function meetingsOf(ctx: AppContext, courseId: string): MeetingRow[] {
  return ctx.db.all<MeetingRow>('SELECT * FROM course_meetings WHERE course_id = ? ORDER BY weekday, start_min', [courseId]);
}

export function toCourseDetail(ctx: AppContext, row: CourseRow): z.infer<typeof CourseDetailSchema> {
  const term = ctx.db.get<TermRow>('SELECT * FROM terms WHERE id = ?', [row.term_id])!;
  const snapshot = row.origin_ref && ctx.db.get<{ source: string | null }>(
    "SELECT json_extract(parsed,'$.source') AS source FROM timetable_imports WHERE id = ? AND owner_id = ?", [row.origin_ref, row.owner_id]);
  const personal = ctx.db.get<{ reminder_minutes: number | null; version: number }>(
    'SELECT reminder_minutes, version FROM course_personal WHERE course_id = ?',
    [row.id],
  );
  return {
    id: row.id,
    name: row.name,
    shortName: row.short_name,
    teacher: row.teacher,
    term: { id: term.id, name: term.name },
    meetings: meetingsOf(ctx, row.id).map(toMeetingView),
    personal: {
      reminderMinutes: personal?.reminder_minutes ?? null,
      reminderLabel: reminderLabel(personal?.reminder_minutes ?? null),
      version: personal?.version ?? 0,
    },
    assignments: listAssignmentRows(ctx, row.owner_id)
      .filter((a) => a.course_id === row.id)
      .map((a) => toAssignmentSummary(ctx, a)),
    origin: row.origin,
    originLabel: courseOriginLabel(row.origin, snapshot ? snapshot.source : null),
    updatedAt: toBjIsoOrNull(row.updated_at),
  };
}

export const TimetableEntrySchema = z.object({
  courseId: z.string(),
  meetingId: z.string(),
  name: z.string(),
  shortName: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  room: z.string(),
  sectionLabel: z.string(),
  href: z.string(),
});

export const TimetableWeekSchema = z.object({
  term: z.object({ id: z.string(), name: z.string() }),
  week: z.number().int(),
  weekLabel: z.string(),
  range: z.object({ from: z.string(), to: z.string(), label: z.string() }),
  today: z.string().describe('YYYY-MM-DD of the business clock'),
  days: z.array(
    z.object({
      date: z.string(),
      weekday: z.number().int(),
      weekdayLabel: z.string(),
      dateLabel: z.string().describe('11 月 19 日 · 星期四'),
      isToday: z.boolean(),
      entries: z.array(TimetableEntrySchema),
    }),
  ),
  source: z.object({
    kind: z.literal('snapshot'),
    label: z.string(),
    lastImport: z.object({ fileName: z.string(), confirmedAt: IsoTime }).nullable(),
  }),
});

export function buildTimetableWeek(ctx: AppContext, ownerId: string, date: string | undefined, week: number | undefined) {
  const term = currentTerm(ctx, ownerId);
  const today = bjParts(ctx.clock.now()).date;
  const w = week ?? teachingWeek(term, date ?? today);
  const start = addDays(firstTeachingDay(term), (w - 1) * 7);
  const rows = ctx.db.all<MeetingRow & Pick<CourseRow, 'name' | 'short_name' | 'origin'>>(
    `SELECT m.*, c.name, c.short_name, c.origin FROM course_meetings m JOIN courses c ON c.id = m.course_id
      WHERE c.owner_id = ? AND c.term_id = ? ORDER BY m.start_min`,
    [ownerId, term.id],
  );
  const lastImport = ctx.db.get<{ file_name: string; confirmed_at: number; source: string | null }>(
    `SELECT file_name, confirmed_at, json_extract(parsed, '$.source') AS source FROM timetable_imports
      WHERE owner_id = ? AND term_id = ? AND status = 'confirmed' ORDER BY confirmed_at DESC, rowid DESC LIMIT 1`,
    [ownerId, term.id],
  );
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(start, i);
    const p = bjParts(Date.parse(`${d}T12:00:00+08:00`));
    return {
      date: d,
      weekday: p.weekday,
      weekdayLabel: WEEKDAY_SHORT[p.weekday]!,
      dateLabel: `${p.month} 月 ${p.day} 日 · ${WEEKDAY_LABEL[p.weekday]}`,
      isToday: d === today,
      entries: rows
        .filter((m) => m.weekday === p.weekday && meetsInWeek(m, w))
        .map((m) => ({
          courseId: m.course_id,
          meetingId: m.id,
          name: m.name,
          shortName: m.short_name,
          startTime: hhmm(m.start_min),
          endTime: hhmm(m.end_min),
          room: m.room,
          sectionLabel: m.section_label,
          href: `/courses/${m.course_id}`,
        })),
    };
  });
  const from = bjParts(Date.parse(`${start}T12:00:00+08:00`));
  const to = bjParts(Date.parse(`${addDays(start, 6)}T12:00:00+08:00`));
  return {
    term: { id: term.id, name: term.name },
    week: w,
    weekLabel: `第 ${w} 周`,
    range: {
      from: start,
      to: addDays(start, 6),
      label: from.month === to.month ? `${from.month} 月 ${from.day} 日—${to.day} 日` : `${from.month} 月 ${from.day} 日—${to.month} 月 ${to.day} 日`,
    },
    today,
    days,
    source: {
      kind: 'snapshot' as const,
      label: (rows.some(row => row.origin === 'demo') ? '含演示数据 · ' : '') +
        courseOriginLabel('ics_snapshot', lastImport?.source) + '，不会自动跟随学校临时调课',
      lastImport: lastImport ? { fileName: lastImport.file_name, confirmedAt: toBjIsoOrNull(lastImport.confirmed_at)! } : null,
    },
  };
}

/** Assignment list for page 14, with coverage so the UI can say which course is missing. */
export function listAssignmentsView(
  ctx: AppContext,
  ownerId: string,
  filter: { status?: 'pending' | 'submitted' | 'unknown' | 'no_deadline'; courseId?: string },
) {
  return listAssignmentRows(ctx, ownerId)
    .filter((a) => {
      if (filter.courseId && a.course_id !== filter.courseId) return false;
      if (filter.status === 'no_deadline') return a.deadline_precision === 'none';
      if (filter.status) return a.platform_status === filter.status;
      return true;
    })
    .map((a) => toAssignmentSummary(ctx, a));
}
