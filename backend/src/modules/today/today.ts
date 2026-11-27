import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { WEEKDAY_LABEL, bjDateAt, bjParts, hhmm, toBjIso } from '../../platform/time.js';
import { IsoTime } from '../shared.js';
import { AssignmentSummarySchema, listAssignmentRows, toAssignmentSummary } from '../campus/assignments.js';
import { courseOriginLabel, currentTerm, meetsInWeek, teachingWeek, type CourseRow, type MeetingRow } from '../campus/courses.js';
import { todayEventOccurrences } from '../calendar/service.js';

/**
 * Single source of truth for the「今天」timeline on desktop and iPhone (fixes the P0-3 split
 * where each client sorted on its own). Both clients render `next` + `timeline` as returned.
 */
export const TodayItemSchema = z.object({
  kind: z.enum(['course', 'assignment', 'event']),
  id: z.string().describe('course id, assignment id or calendar event id'),
  key: z.string().describe('stable list key (meeting id for courses)'),
  at: IsoTime.describe('course / event start or assignment deadline'),
  endAt: IsoTime.nullable(),
  timeLabel: z.string().describe('HH:mm'),
  title: z.string(),
  subtitle: z.string().describe('desktop secondary line, e.g. N203 · 14:00–15:35'),
  periodLabel: z.string().describe('desktop right label: 14:00–15:35 · 今晚截止 · 13:50 截止'),
  mobileSubtitle: z.string().describe('iPhone line without repeating the time column: 畅课作业 · 今晚截止'),
  urgencyBadge: z.string().nullable().describe('20 分钟后上课 · 10 分钟后截止 · 正在上课'),
  state: z.enum(['past', 'ongoing', 'upcoming']),
  deadlineAdjusted: z.boolean(),
  platformStatusLabel: z.string().nullable(),
  personalHandled: z.boolean().nullable(),
  href: z.string(),
  sourceLabel: z.string().describe('课表文件快照 · 深圳大学畅课'),
});
export type TodayItem = z.infer<typeof TodayItemSchema>;

export const TodayScheduleSchema = z.object({
  now: IsoTime,
  nowLabel: z.string(),
  date: z.string(),
  dateLabel: z.string().describe('11 月 19 日 · 星期四'),
  teachingWeek: z.number().int().nullable(),
  teachingWeekLabel: z.string().nullable(),
  next: TodayItemSchema.nullable().describe('The most urgent upcoming/ongoing item — the iPhone hero card'),
  timeline: z.array(TodayItemSchema).describe("All of today's items in Beijing-time order, including past ones"),
  overdue: z.array(AssignmentSummarySchema).describe('Deadline passed and 畅课 has not confirmed submission (last 7 days)'),
  emptyHint: z.string().nullable().describe('Shown when nothing is left today, e.g. the next known item'),
});

export function buildTodaySchedule(ctx: AppContext, ownerId: string, atMs?: number): z.infer<typeof TodayScheduleSchema> {
  const now = atMs ?? ctx.clock.now();
  const p = bjParts(now);
  const items: TodayItem[] = [];

  let week: number | null = null;
  try {
    const term = currentTerm(ctx, ownerId);
    week = teachingWeek(term, p.date);
    const meetings = ctx.db.all<MeetingRow & { name: string; origin: CourseRow['origin']; source: string | null }>(
      `SELECT m.*, c.name, c.origin, json_extract(i.parsed,'$.source') AS source FROM course_meetings m JOIN courses c ON c.id = m.course_id
         LEFT JOIN timetable_imports i ON i.id = COALESCE(m.origin_ref,c.origin_ref) AND i.owner_id = c.owner_id
        WHERE c.owner_id = ? AND c.term_id = ? AND m.weekday = ?`,
      [ownerId, term.id, p.weekday],
    );
    for (const m of meetings) {
      if (!meetsInWeek(m, week)) continue;
      const start = bjDateAt(p.date, m.start_min);
      const end = bjDateAt(p.date, m.end_min);
      const diff = Math.round((start - now) / 60_000);
      const state = now >= end ? 'past' : now >= start ? 'ongoing' : 'upcoming';
      const range = `${hhmm(m.start_min)}–${hhmm(m.end_min)}`;
      items.push({
        kind: 'course',
        id: m.course_id,
        key: m.id,
        at: toBjIso(start),
        endAt: toBjIso(end),
        timeLabel: hhmm(m.start_min),
        title: m.name,
        subtitle: [m.room, range].filter(Boolean).join(' · '),
        periodLabel: range,
        mobileSubtitle: [m.room, range].filter(Boolean).join(' · '),
        urgencyBadge: state === 'ongoing' ? '正在上课' : diff > 0 && diff <= 60 ? `${diff} 分钟后上课` : null,
        state,
        deadlineAdjusted: false,
        platformStatusLabel: null,
        personalHandled: null,
        href: `/courses/${m.course_id}`,
        sourceLabel: courseOriginLabel(m.origin, m.source),
      });
    }
  } catch {
    // No term configured yet: today simply has no courses.
  }

  const overdue = [];
  for (const row of listAssignmentRows(ctx, ownerId)) {
    if (row.deadline_at == null || row.deadline_precision === 'none') continue;
    const due = row.deadline_at;
    if (due < now) {
      if (row.platform_status !== 'submitted' && now - due < 7 * 24 * 60 * 60_000) overdue.push(toAssignmentSummary(ctx, row));
      continue;
    }
    if (bjParts(due).date !== p.date || row.platform_status === 'submitted') continue;
    const s = toAssignmentSummary(ctx, row);
    const dueMin = bjParts(due).minuteOfDay;
    const diff = Math.round((due - now) / 60_000);
    const time = row.deadline_precision === 'date' ? '今天' : hhmm(dueMin);
    const periodLabel =
      row.deadline_precision === 'date'
        ? '今天截止'
        : diff <= 60
          ? `${time} 截止`
          : dueMin >= 18 * 60
            ? '今晚截止'
            : `今天 ${time} 截止`;
    items.push({
      kind: 'assignment',
      id: row.id,
      key: row.id,
      at: toBjIso(due),
      endAt: null,
      timeLabel: row.deadline_precision === 'date' ? '今天' : hhmm(dueMin),
      title: row.title,
      subtitle: `${row.course_name} · ${s.provenance.sourceName}`,
      periodLabel,
      mobileSubtitle: `${s.provenance.sourceName === '深圳大学畅课' ? '畅课作业' : s.provenance.sourceName} · ${periodLabel}`,
      urgencyBadge: diff <= 60 ? `${diff} 分钟后截止` : null,
      state: 'upcoming',
      deadlineAdjusted: s.deadlineAdjusted,
      platformStatusLabel: s.platformStatusLabel,
      personalHandled: s.personal.handled,
      href: `/assignments/${row.id}`,
      sourceLabel: s.provenance.sourceName,
    });
  }

  // The owner's own timed events (健身、自习…).
  for (const o of todayEventOccurrences(ctx, ownerId, p.date)) {
    const start = bjDateAt(p.date, o.start!);
    const end = bjDateAt(p.date, o.end!);
    const diff = Math.round((start - now) / 60_000);
    const state = now >= end ? 'past' : now >= start ? 'ongoing' : 'upcoming';
    const range = `${hhmm(o.start!)}–${hhmm(o.end!)}`;
    const category = o.category?.name ?? '其他';
    items.push({
      kind: 'event',
      id: o.event.id,
      key: `evt:${o.event.id}:${p.date}`,
      at: toBjIso(start),
      endAt: toBjIso(end),
      timeLabel: hhmm(o.start!),
      title: o.event.title,
      subtitle: [o.event.location, range].filter(Boolean).join(' · '),
      periodLabel: range,
      mobileSubtitle: [category, o.event.location, range].filter(Boolean).join(' · '),
      urgencyBadge: state === 'ongoing' ? '正在进行' : diff > 0 && diff <= 60 ? `${diff} 分钟后开始` : null,
      state,
      deadlineAdjusted: false,
      platformStatusLabel: null,
      personalHandled: null,
      href: `/calendar/day?date=${p.date}&event=${o.event.id}`,
      sourceLabel: '我的日程',
    });
  }

  // Strict Beijing-time order; at equal times a deadline comes before a class starting then.
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.kind === b.kind ? 0 : a.kind === 'assignment' ? -1 : 1));
  const next = items.find((i) => i.state !== 'past') ?? null;

  let emptyHint: string | null = null;
  if (!next) {
    const upcoming = listAssignmentRows(ctx, ownerId).find((r) => r.deadline_at != null && r.deadline_at > now && r.platform_status !== 'submitted');
    emptyHint = upcoming ? `今天没有待办安排，下一项是「${upcoming.title}」· ${toAssignmentSummary(ctx, upcoming).deadline.label}` : '今天没有待办安排';
  }

  return {
    now: toBjIso(now),
    nowLabel: hhmm(p.minuteOfDay),
    date: p.date,
    dateLabel: `${p.month} 月 ${p.day} 日 · ${WEEKDAY_LABEL[p.weekday]}`,
    teachingWeek: week,
    teachingWeekLabel: week ? `第 ${week} 周` : null,
    next,
    timeline: items,
    overdue,
    emptyHint,
  };
}
