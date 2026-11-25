import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { WEEKDAY_SHORT, hhmm, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime } from '../shared.js';
import { currentTerm, nameKey, type CourseRow, type MeetingRow } from './courses.js';
import { IcsParseError, parseTimetableIcs, type ParsedCourse, type ParsedMeeting } from './ics.js';

const DiffMeetingSchema = z.object({
  courseName: z.string(),
  weekdayLabel: z.string(),
  timeLabel: z.string(),
  room: z.string(),
  weeksLabel: z.string(),
  sectionLabel: z.string().optional(),
});
const ChangedMeetingSchema = DiffMeetingSchema.extend({ before: z.object({ room: z.string(), weeksLabel: z.string() }) });

export const ImportDiffSchema = z.object({
  changedTeachers: z.array(z.object({ courseName:z.string(), before:z.string(), after:z.string() })).optional(),
  newCourses: z.array(z.object({ name: z.string(), teacher: z.string(), meetings: z.array(DiffMeetingSchema) })),
  newMeetings: z.array(DiffMeetingSchema).describe('A known course gained a new weekly slot'),
  changedMeetings: z.array(ChangedMeetingSchema).describe('Same slot, different room or weeks — will be updated'),
  duplicates: z.array(DiffMeetingSchema).describe('Identical to the current timetable — merged, nothing written'),
  summary: z.object({
    newCourseCount: z.number().int(),
    newMeetingCount: z.number().int(),
    changedMeetingCount: z.number().int(),
    duplicateCount: z.number().int(),
    headline: z.string().describe('新增 4 门课 · 合并 1 项重复'),
    isNoop: z.boolean(),
  }),
});
export type ImportDiff = z.infer<typeof ImportDiffSchema>;

export const ImportViewSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  term: z.object({ id: z.string(), name: z.string() }),
  status: z.enum(['previewed', 'confirmed', 'discarded']),
  kind: z.literal('snapshot'),
  snapshotNote: z.string(),
  calendarName: z.string().nullable(),
  courses: z.array(z.object({ name: z.string(), teacher: z.string(), meetings: z.array(DiffMeetingSchema) })),
  warnings: z.array(z.string()),
  diff: ImportDiffSchema.describe('previewed: what confirm would change now; confirmed: what was actually applied'),
  createdAt: IsoTime,
  confirmedAt: IsoTime.nullable(),
});
export type ImportView = z.infer<typeof ImportViewSchema>;

interface ImportRow {
  id: string;
  owner_id: string;
  term_id: string;
  file_name: string;
  content_hash: string;
  parsed: string;
  preview_diff: string;
  applied_diff: string | null;
  status: 'previewed' | 'confirmed' | 'discarded';
  created_at: number;
  confirmed_at: number | null;
}

interface StoredParse {
  source?: 'szu';
  calendarName: string | null;
  courses: ParsedCourse[];
  warnings: string[];
}

const SNAPSHOT_NOTE = '本次导入为文件快照，不会自动持续同步学校临时调课，且独立于畅课作业同步。';
const PARITY_WEEKS = { every: '', odd: '（单周）', even: '（双周）' } as const;

function meetingView(courseName: string, m: ParsedMeeting) {
  return {
    courseName,
    weekdayLabel: WEEKDAY_SHORT[m.weekday]!,
    timeLabel: `${hhmm(m.startMin)}–${hhmm(m.endMin)}`,
    room: m.room,
    sectionLabel: m.sectionLabel,
    weeksLabel: `第 ${m.weekFrom}–${m.weekTo} 周${PARITY_WEEKS[m.parity]}`,
  };
}

interface PlannedChanges {
  diff: ImportDiff;
  createCourses: ParsedCourse[];
  addMeetings: Array<{ courseId: string; meeting: ParsedMeeting }>;
  updateMeetings: Array<{ courseId: string; meetingId: string; meeting: ParsedMeeting }>;
  updateTeachers: Array<{ courseId: string; teacher: string }>;
}

/** Compares a parsed file against the *current* timetable. Pure read. */
function plan(ctx: AppContext, ownerId: string, termId: string, parsed: StoredParse): PlannedChanges {
  const existing = ctx.db.all<CourseRow>('SELECT * FROM courses WHERE owner_id = ? AND term_id = ?', [ownerId, termId]);
  const byKey = new Map(existing.map((c) => [c.name_key, c]));
  const out: PlannedChanges = {
    diff: { newCourses: [], newMeetings: [], changedMeetings: [], duplicates: [], summary: null as never },
    createCourses: [],
    addMeetings: [],
    updateMeetings: [],
    updateTeachers: [],
  };
  for (const pc of parsed.courses) {
    const course = byKey.get(nameKey(pc.name));
    if (!course) {
      out.createCourses.push(pc);
      out.diff.newCourses.push({ name: pc.name, teacher: pc.teacher, meetings: pc.meetings.map((m) => meetingView(pc.name, m)) });
      continue;
    }
    if (parsed.source === 'szu' && course.teacher !== pc.teacher) {
      (out.diff.changedTeachers ??= []).push({ courseName:course.name, before:course.teacher, after:pc.teacher });
      out.updateTeachers.push({ courseId:course.id,teacher:pc.teacher });
    }
    const meetings = ctx.db.all<MeetingRow>('SELECT * FROM course_meetings WHERE course_id = ?', [course.id]);
    const slotMatches = (x: MeetingRow, m: ParsedMeeting) =>
      x.weekday === m.weekday && x.start_min === m.startMin && x.end_min === m.endMin && x.parity === m.parity;
    const matches = new Map<ParsedMeeting, MeetingRow>();
    const assigned = new Set<string>();
    // Reserve exact week ranges first so an overlapping change cannot take another occurrence.
    for (const m of pc.meetings) {
      const exact = meetings.find((x) => slotMatches(x, m) && x.week_from === m.weekFrom && x.week_to === m.weekTo);
      if (exact) { matches.set(m, exact); assigned.add(exact.id); }
    }
    for (const m of pc.meetings) {
      const same = matches.get(m) ?? meetings.find((x) => !assigned.has(x.id) && slotMatches(x, m) && x.week_from <= m.weekTo && m.weekFrom <= x.week_to);
      if (same) assigned.add(same.id);
      if (!same) {
        out.addMeetings.push({ courseId: course.id, meeting: m });
        out.diff.newMeetings.push(meetingView(course.name, m));
      } else if (same.room !== m.room || same.week_from !== m.weekFrom || same.week_to !== m.weekTo ||
        (parsed.source === 'szu' && m.sectionLabel !== same.section_label)) {
        out.updateMeetings.push({ courseId:course.id, meetingId: same.id, meeting: m });
        out.diff.changedMeetings.push({
          ...meetingView(course.name, m),
          before: { room: same.room, weeksLabel: `第 ${same.week_from}–${same.week_to} 周${PARITY_WEEKS[same.parity]}` },
        });
      } else {
        out.diff.duplicates.push(meetingView(course.name, m));
      }
    }
  }
  const d = out.diff;
  const parts = [
    d.newCourses.length ? `新增 ${d.newCourses.length} 门课` : '',
    d.newMeetings.length ? `新增 ${d.newMeetings.length} 个上课时段` : '',
    d.changedMeetings.length ? `更新 ${d.changedMeetings.length} 项排课安排` : '',
    d.changedTeachers?.length ? `更新 ${d.changedTeachers.length} 门课的教师` : '',
    d.duplicates.length ? `合并 ${d.duplicates.length} 项重复` : '',
  ].filter(Boolean);
  const isNoop = !d.newCourses.length && !d.newMeetings.length && !d.changedMeetings.length && !d.changedTeachers?.length;
  d.summary = {
    newCourseCount: d.newCourses.length,
    newMeetingCount: d.newMeetings.length,
    changedMeetingCount: d.changedMeetings.length,
    duplicateCount: d.duplicates.length,
    headline: isNoop ? '课表没有变化，无需导入' : parts.join(' · '),
    isNoop,
  };
  return out;
}

function toView(ctx: AppContext, row: ImportRow): ImportView {
  const parsed = JSON.parse(row.parsed) as StoredParse;
  const term = ctx.db.get<{ id: string; name: string }>('SELECT id, name FROM terms WHERE id = ?', [row.term_id])!;
  // A preview is always re-diffed against the current timetable so it never shows stale numbers.
  const diff =
    row.status === 'confirmed'
      ? (JSON.parse(row.applied_diff!) as ImportDiff)
      : plan(ctx, row.owner_id, row.term_id, parsed).diff;
  return {
    id: row.id,
    fileName: row.file_name,
    term,
    status: row.status,
    kind: 'snapshot',
    snapshotNote: SNAPSHOT_NOTE,
    calendarName: parsed.calendarName,
    courses: parsed.courses.map((c) => ({ name: c.name, teacher: c.teacher, meetings: c.meetings.map((m) => meetingView(c.name, m)) })),
    warnings: parsed.warnings,
    diff,
    createdAt: toBjIso(row.created_at),
    confirmedAt: toBjIsoOrNull(row.confirmed_at),
  };
}

export const CreateImportSchema = z.object({
  fileName: z.string().min(1).max(200),
  content: z.string().min(1).max(1_000_000).describe('Raw .ics text (UTF-8)'),
});

export function createImportPreview(ctx: AppContext, ownerId: string, input: z.infer<typeof CreateImportSchema>): ImportView {
  const term = currentTerm(ctx, ownerId);
  let parsed;
  try {
    if (/^X-SZU-WEEK1-MONDAY:/im.test(input.content) &&
      ctx.db.get("SELECT 1 FROM courses WHERE owner_id = ? AND origin = 'demo' LIMIT 1", [ownerId])) {
      throw Errors.conflict('DEMO_TIMETABLE', '当前账户含演示课程，请在个人工作台导入教务课表');
    }
    parsed = parseTimetableIcs(input.content, term.week1_monday, term.weeks_count, term.week_starts_on);
  } catch (err) {
    if (err instanceof IcsParseError) {
      throw new AppError(422, 'ICS_UNREADABLE', err.message, { nextAction: { kind: 'fix_input', label: '换一个 .ics 文件' } });
    }
    throw err;
  }
  const now = ctx.clock.now();
  const id = newId('imp');
  const diff = plan(ctx, ownerId, term.id, parsed).diff;
  ctx.db.tx(() => {
    ctx.db.run(
      `INSERT INTO timetable_imports (id, owner_id, term_id, file_name, content_hash, parsed, preview_diff, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'previewed', ?)`,
      [id, ownerId, term.id, input.fileName, createHash('sha256').update(input.content).digest('base64url'), JSON.stringify(parsed), JSON.stringify(diff), now],
    );
  });
  return getImport(ctx, ownerId, id);
}

export function getImport(ctx: AppContext, ownerId: string, id: string): ImportView {
  const row = ctx.db.get<ImportRow>('SELECT * FROM timetable_imports WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('课表导入');
  return toView(ctx, row);
}

/**
 * Writes the preview into the timetable. Re-diffs inside the transaction so the result
 * matches the current timetable (importing the same file twice adds nothing).
 * Confirming an already-confirmed import returns the original result.
 */
export function confirmImport(ctx: AppContext, ownerId: string, id: string): ImportView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ImportRow>('SELECT * FROM timetable_imports WHERE id = ? AND owner_id = ?', [id, ownerId]);
    if (!row) throw Errors.notFound('课表导入');
    if (row.status === 'confirmed') return toView(ctx, row);
    if (row.status === 'discarded') throw Errors.conflict('IMPORT_DISCARDED', '这次导入已放弃，请重新选择文件');

    const parsed = JSON.parse(row.parsed) as StoredParse;
    const p = plan(ctx, ownerId, row.term_id, parsed);
    const now = ctx.clock.now();

    const insertMeeting = (courseId: string, m: ParsedMeeting) =>
      ctx.db.run(
        `INSERT INTO course_meetings (id, owner_id, course_id, weekday, start_min, end_min, room, week_from, week_to, parity, section_label, origin_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId('mtg'), ownerId, courseId, m.weekday, m.startMin, m.endMin, m.room, m.weekFrom, m.weekTo, m.parity, m.sectionLabel, id],
      );

    for (const c of p.createCourses) {
      const courseId = newId('crs');
      ctx.db.run(
        `INSERT INTO courses (id, owner_id, term_id, name, name_key, short_name, teacher, origin, origin_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ics_snapshot', ?, ?, ?)`,
        [courseId, ownerId, row.term_id, c.name, nameKey(c.name), c.name.length > 4 ? c.name.slice(0, 4) : c.name, c.teacher, id, now, now],
      );
      ctx.db.run('INSERT INTO course_personal (course_id, owner_id, reminder_minutes, version, updated_at) VALUES (?, ?, 15, 1, ?)', [courseId, ownerId, now]);
      for (const m of c.meetings) insertMeeting(courseId, m);
      ctx.search.upsert(ownerId, 'course', courseId, c.name, `${c.teacher} ${c.meetings.map((m) => m.room).join(' ')}`);
    }
    for (const a of p.addMeetings) {
      insertMeeting(a.courseId, a.meeting);
    }
    for (const u of p.updateMeetings) {
      ctx.db.run('UPDATE course_meetings SET room = ?, week_from = ?, week_to = ?, section_label = ?, origin_ref = ? WHERE id = ?', [
        u.meeting.room, u.meeting.weekFrom, u.meeting.weekTo, u.meeting.sectionLabel, id, u.meetingId,
      ]);
    }
    for (const c of p.updateTeachers) {
      ctx.db.run('UPDATE courses SET teacher = ?, origin_ref = ? WHERE id = ? AND owner_id = ?', [c.teacher,id,c.courseId,ownerId]);
    }
    const modified = new Set([...p.addMeetings,...p.updateMeetings,...p.updateTeachers].map(item => item.courseId));
    for (const courseId of modified) {
      ctx.db.run('UPDATE courses SET updated_at = ? WHERE id = ?', [now,courseId]);
      const course = ctx.db.get<CourseRow>('SELECT * FROM courses WHERE id = ?', [courseId])!;
      const rooms = ctx.db.all<{room:string}>('SELECT DISTINCT room FROM course_meetings WHERE course_id = ?', [courseId]);
      ctx.search.upsert(ownerId,'course',courseId,course.name,[course.teacher,...rooms.map(m => m.room)].join(' '));
    }
    // New timetable courses may match LMS courses that previously had no link.
    for (const link of ctx.db.all<{ connection_id: string; external_course_id: string; external_name: string }>(
      'SELECT connection_id, external_course_id, external_name FROM course_links WHERE owner_id = ? AND course_id IS NULL',
      [ownerId],
    )) {
      const match = ctx.db.get<{ id: string }>('SELECT id FROM courses WHERE owner_id = ? AND name_key = ?', [ownerId, nameKey(link.external_name)]);
      if (match) {
        ctx.db.run('UPDATE course_links SET course_id = ? WHERE connection_id = ? AND external_course_id = ?', [
          match.id, link.connection_id, link.external_course_id,
        ]);
      }
    }
    ctx.db.run(
      `UPDATE assignments SET course_id = (SELECT l.course_id FROM course_links l WHERE l.connection_id = assignments.connection_id AND l.external_course_id = assignments.external_course_id)
        WHERE owner_id = ? AND course_id IS NULL`,
      [ownerId],
    );
    ctx.db.run(`UPDATE timetable_imports SET status = 'confirmed', applied_diff = ?, confirmed_at = ? WHERE id = ?`, [JSON.stringify(p.diff), now, id]);
    ctx.events.record(ownerId, 'timetable.imported', 'timetable_import', id, { summary: p.diff.summary });
    return toView(ctx, { ...row, status: 'confirmed', applied_diff: JSON.stringify(p.diff), confirmed_at: now });
  });
}

export function discardImport(ctx: AppContext, ownerId: string, id: string): ImportView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ImportRow>('SELECT * FROM timetable_imports WHERE id = ? AND owner_id = ?', [id, ownerId]);
    if (!row) throw Errors.notFound('课表导入');
    if (row.status === 'confirmed') throw Errors.conflict('IMPORT_ALREADY_CONFIRMED', '这次导入已经确认，无法放弃');
    ctx.db.run(`UPDATE timetable_imports SET status = 'discarded' WHERE id = ?`, [id]);
    return toView(ctx, { ...row, status: 'discarded' });
  });
}
