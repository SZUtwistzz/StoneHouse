import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { WEEKDAY_LABEL, WEEKDAY_SHORT, addDays, bjDateAt, bjParts, daysBetween, hhmm, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, parseJson } from '../shared.js';
import { courseOriginLabel, findCurrentTerm, meetsInWeek, teachingWeek, type CourseRow, type MeetingRow } from '../campus/courses.js';
import { listAssignmentRows, toAssignmentSummary } from '../campus/assignments.js';

/**
 * 日程: the owner's own time blocks (健身、自习…) layered over the imported timetable,
 * 畅课 deadlines and timed tasks. Recurrences are expanded here, in Beijing time, so every
 * client renders the same occurrences without doing date arithmetic of its own.
 */
export const calendarMigration = {
  id: 'calendar_v1',
  sql: `
CREATE TABLE calendar_categories (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL CHECK (color IN ('c0','c1','c2','c3','c4','c5','c6','c7')),
  preset     TEXT,
  position   INTEGER NOT NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX calendar_categories_name ON calendar_categories(owner_id, name) WHERE deleted_at IS NULL;

CREATE TABLE calendar_events (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES calendar_categories(id) ON DELETE SET NULL,
  title       TEXT NOT NULL,
  location    TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  all_day     INTEGER NOT NULL DEFAULT 0,
  start_date  TEXT NOT NULL,
  end_date    TEXT,
  start_min   INTEGER,
  end_min     INTEGER,
  freq        TEXT NOT NULL DEFAULT 'none' CHECK (freq IN ('none','daily','weekdays','weekly','biweekly')),
  weekdays    TEXT,
  until       TEXT,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX calendar_events_owner ON calendar_events(owner_id, deleted_at, start_date);

CREATE TABLE calendar_event_skips (
  event_id        TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  occurrence_date TEXT NOT NULL,
  PRIMARY KEY (event_id, occurrence_date)
);
`,
};

export const CALENDAR_COLORS = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] as const;
const FREQS = ['none', 'daily', 'weekdays', 'weekly', 'biweekly'] as const;
type Freq = (typeof FREQS)[number];
const PRESETS = [
  { preset: 'study', name: '学习', color: 'c0' },
  { preset: 'fitness', name: '健身', color: 'c1' },
  { preset: 'life', name: '生活', color: 'c2' },
  { preset: 'social', name: '社交', color: 'c3' },
] as const;
const MAX_RANGE_DAYS = 42;
const MAX_ALL_DAY_SPAN = 31;

interface CategoryRow {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  preset: string | null;
  position: number;
  deleted_at: number | null;
}

interface EventRow {
  id: string;
  owner_id: string;
  category_id: string | null;
  title: string;
  location: string;
  notes: string;
  all_day: number;
  start_date: string;
  end_date: string | null;
  start_min: number | null;
  end_min: number | null;
  freq: Freq;
  weekdays: string | null;
  until: string | null;
  version: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

// ---------------------------------------------------------------- schemas

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), '日期无效');
const TimeStr = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, '时间格式为 HH:mm');

export const CategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.enum(CALENDAR_COLORS),
  builtIn: z.boolean().describe('Created by default; can still be renamed, recoloured or removed'),
});

const RecurrenceInputSchema = z.object({
  freq: z.enum(FREQS),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional().describe('1 = Monday … 7 = Sunday; weekly/biweekly only'),
  until: DateStr.nullable().optional().describe('Last date (inclusive) an occurrence may start on'),
});

const eventFields = {
  title: z.string().trim().min(1).max(120),
  categoryId: z.string().max(64).nullable(),
  location: z.string().trim().max(120),
  notes: z.string().max(5000),
  allDay: z.boolean(),
  date: DateStr.describe('First (or only) date, YYYY-MM-DD'),
  endDate: DateStr.nullable().describe('All-day only: last day of a multi-day block'),
  start: TimeStr.nullable().describe('HH:mm, timed only'),
  end: TimeStr.nullable().describe('HH:mm, timed only; 24:00 allowed'),
  recurrence: RecurrenceInputSchema,
};

export const EventInputSchema = z.object({
  title: eventFields.title,
  categoryId: eventFields.categoryId.default(null),
  location: eventFields.location.default(''),
  notes: eventFields.notes.default(''),
  allDay: eventFields.allDay.default(false),
  date: eventFields.date,
  endDate: eventFields.endDate.optional(),
  start: eventFields.start.optional(),
  end: eventFields.end.optional(),
  recurrence: RecurrenceInputSchema.default({ freq: 'none' }),
});
type EventInput = z.infer<typeof EventInputSchema>;

export const EditScopeSchema = z.enum(['all', 'this', 'following']).describe('Recurring events: this occurrence, this and following, or the whole series');

export const EventPatchSchema = z.object({
  scope: EditScopeSchema.default('all'),
  occurrence: DateStr.optional().describe('The occurrence date being edited (required for this / following, and to move a series by drag)'),
  title: eventFields.title.optional(),
  categoryId: eventFields.categoryId.optional(),
  location: eventFields.location.optional(),
  notes: eventFields.notes.optional(),
  allDay: eventFields.allDay.optional(),
  date: eventFields.date.optional(),
  endDate: eventFields.endDate.optional(),
  start: eventFields.start.optional(),
  end: eventFields.end.optional(),
  recurrence: RecurrenceInputSchema.optional(),
});
type EventPatch = z.infer<typeof EventPatchSchema>;

export const EventViewSchema = z.object({
  id: z.string(),
  title: z.string(),
  categoryId: z.string().nullable(),
  location: z.string(),
  notes: z.string(),
  allDay: z.boolean(),
  date: z.string(),
  endDate: z.string().nullable(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  recurrence: z.object({
    freq: z.enum(FREQS),
    weekdays: z.array(z.number().int()),
    until: z.string().nullable(),
    label: z.string().describe('不重复 · 每天 · 工作日 · 每周一、三、五 · 每两周周二'),
  }),
  version: z.number().int(),
});
export type EventView = z.infer<typeof EventViewSchema>;

export const UndoSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('this'), occurrence: DateStr }),
  z.object({ kind: z.literal('following'), until: DateStr.nullable() }),
]);

export const CalendarItemSchema = z.object({
  key: z.string().describe('Unique per occurrence'),
  kind: z.enum(['course', 'event', 'assignment', 'task']),
  id: z.string().describe('course / event / assignment / task id'),
  occurrence: z.string().nullable().describe('Custom events: the occurrence date to pass back for scoped edits'),
  date: z.string(),
  endDate: z.string().describe('Same as date except multi-day all-day events'),
  allDay: z.boolean(),
  startMin: z.number().int().nullable().describe('Minutes after 00:00 (deadlines: the due minute)'),
  endMin: z.number().int().nullable().describe('null for deadlines and all-day items'),
  timeLabel: z.string().describe('14:00–15:35 · 23:59 截止 · 全天'),
  title: z.string(),
  subtitle: z.string().describe('Room, location or course name'),
  color: z.string().describe('course · deadline · none · c0…c7'),
  categoryId: z.string().nullable(),
  categoryName: z.string(),
  recurring: z.boolean(),
  editable: z.boolean(),
  state: z.enum(['past', 'ongoing', 'upcoming']),
  muted: z.boolean().describe('Submitted / handled deadlines'),
  urgent: z.boolean().describe('The single most urgent deadline left today (the one accent on screen)'),
  deadlineAdjusted: z.boolean(),
  version: z.number().int().nullable(),
  href: z.string().nullable(),
});
type CalendarItem = z.infer<typeof CalendarItemSchema>;

export const CalendarViewSchema = z.object({
  view: z.enum(['day', '3day', 'week', 'month']),
  anchor: z.string().describe('YYYY-MM-DD the view was asked for'),
  label: z.string().describe('11 月 19 日 · 星期四 · 11 月 16 日—22 日 · 2026 年 11 月'),
  teachingWeekLabel: z.string().nullable().describe('第 12 周 when the range falls in the current term'),
  prevDate: z.string(),
  nextDate: z.string(),
  today: z.string(),
  now: IsoTime,
  nowMinute: z.number().int(),
  range: z.object({ from: z.string(), to: z.string() }),
  days: z.array(
    z.object({
      date: z.string(),
      day: z.number().int(),
      weekday: z.number().int(),
      weekdayLabel: z.string().describe('周四'),
      dateLabel: z.string().describe('11 月 19 日 · 星期四'),
      isToday: z.boolean(),
      inMonth: z.boolean().describe('Month view: false for the leading/trailing days of the grid'),
    }),
  ),
  items: z.array(CalendarItemSchema),
  categories: z.array(CategorySchema),
  courseSource: z
    .object({ label: z.string(), lastImport: z.object({ fileName: z.string(), confirmedAt: IsoTime }).nullable() })
    .nullable(),
});

// ---------------------------------------------------------------- dates

const weekdayOf = (date: string) => bjParts(Date.parse(`${date}T12:00:00+08:00`)).weekday;
const mondayOf = (date: string) => addDays(date, 1 - weekdayOf(date));
const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const md = (date: string) => {
  const p = bjParts(Date.parse(`${date}T12:00:00+08:00`));
  return { y: p.year, m: p.month, d: p.day };
};
const WEEKDAY_ZH = ['', '一', '二', '三', '四', '五', '六', '日'];

function recurrenceLabel(freq: Freq, weekdays: number[]): string {
  const days = weekdays.map((d) => WEEKDAY_ZH[d]).join('、');
  switch (freq) {
    case 'none':
      return '不重复';
    case 'daily':
      return '每天';
    case 'weekdays':
      return '工作日';
    case 'weekly':
      return weekdays.length === 7 ? '每天' : `每周${days}`;
    case 'biweekly':
      return `每两周周${days}`;
  }
}

function rangeFor(view: z.infer<typeof CalendarViewSchema>['view'], anchor: string) {
  if (view === 'day') return { from: anchor, to: anchor, prev: addDays(anchor, -1), next: addDays(anchor, 1) };
  if (view === '3day') return { from: anchor, to: addDays(anchor, 2), prev: addDays(anchor, -3), next: addDays(anchor, 3) };
  if (view === 'week') {
    const from = mondayOf(anchor);
    return { from, to: addDays(from, 6), prev: addDays(from, -7), next: addDays(from, 7) };
  }
  const { y, m } = md(anchor);
  const first = `${y}-${String(m).padStart(2, '0')}-01`;
  const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const prevMonth = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`;
  const from = mondayOf(first);
  const last = addDays(nextMonth, -1);
  const to = addDays(mondayOf(last), 6);
  return { from, to, prev: prevMonth, next: nextMonth };
}

function rangeLabel(view: z.infer<typeof CalendarViewSchema>['view'], anchor: string, from: string, to: string): string {
  if (view === 'day') {
    const a = md(anchor);
    return `${a.m} 月 ${a.d} 日 · ${WEEKDAY_LABEL[weekdayOf(anchor)]}`;
  }
  if (view === 'month') {
    const a = md(anchor);
    return `${a.y} 年 ${a.m} 月`;
  }
  const f = md(from);
  const t = md(to);
  return f.m === t.m ? `${f.m} 月 ${f.d} 日—${t.d} 日` : `${f.m} 月 ${f.d} 日—${t.m} 月 ${t.d} 日`;
}

// ---------------------------------------------------------------- categories

export function ensureCalendarCategories(ctx: AppContext, ownerId: string): void {
  const any = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM calendar_categories WHERE owner_id = ?', [ownerId]);
  if ((any?.n ?? 0) > 0) return;
  const now = Date.now();
  PRESETS.forEach((p, i) => {
    ctx.db.run(
      `INSERT INTO calendar_categories (id, owner_id, name, color, preset, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('ccat'), ownerId, p.name, p.color, p.preset, i, now, now],
    );
  });
}

function categoryRows(ctx: AppContext, ownerId: string): CategoryRow[] {
  return ctx.db.all<CategoryRow>('SELECT * FROM calendar_categories WHERE owner_id = ? AND deleted_at IS NULL ORDER BY position, created_at', [ownerId]);
}

const toCategory = (c: CategoryRow): z.infer<typeof CategorySchema> => ({
  id: c.id,
  name: c.name,
  color: c.color as (typeof CALENDAR_COLORS)[number],
  builtIn: c.preset !== null,
});

export function listCategories(ctx: AppContext, ownerId: string) {
  ensureCalendarCategories(ctx, ownerId);
  return categoryRows(ctx, ownerId).map(toCategory);
}

function getCategory(ctx: AppContext, ownerId: string, id: string): CategoryRow {
  const c = ctx.db.get<CategoryRow>('SELECT * FROM calendar_categories WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', [id, ownerId]);
  if (!c) throw Errors.notFound('分类');
  return c;
}

function assertUniqueName(ctx: AppContext, ownerId: string, name: string, exceptId?: string) {
  const dup = ctx.db.get<{ id: string }>('SELECT id FROM calendar_categories WHERE owner_id = ? AND name = ? AND deleted_at IS NULL', [ownerId, name]);
  if (dup && dup.id !== exceptId) throw Errors.conflict('CATEGORY_EXISTS', `已经有叫「${name}」的分类了`);
}

export const CategoryInputSchema = z.object({ name: z.string().trim().min(1).max(12), color: z.enum(CALENDAR_COLORS) });
export const CategoryPatchSchema = CategoryInputSchema.partial();

export function createCategory(ctx: AppContext, ownerId: string, input: z.infer<typeof CategoryInputSchema>) {
  return ctx.db.tx(() => {
    ensureCalendarCategories(ctx, ownerId);
    assertUniqueName(ctx, ownerId, input.name);
    const pos = ctx.db.get<{ p: number | null }>('SELECT MAX(position) AS p FROM calendar_categories WHERE owner_id = ?', [ownerId])?.p ?? -1;
    const id = newId('ccat');
    const now = Date.now();
    ctx.db.run(
      `INSERT INTO calendar_categories (id, owner_id, name, color, preset, position, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      [id, ownerId, input.name, input.color, pos + 1, now, now],
    );
    ctx.events.record(ownerId, 'calendar.category_updated', 'calendar_category', id);
    return toCategory(getCategory(ctx, ownerId, id));
  });
}

export function patchCategory(ctx: AppContext, ownerId: string, id: string, patch: z.infer<typeof CategoryPatchSchema>) {
  return ctx.db.tx(() => {
    const c = getCategory(ctx, ownerId, id);
    if (patch.name !== undefined) assertUniqueName(ctx, ownerId, patch.name, id);
    ctx.db.run('UPDATE calendar_categories SET name = ?, color = ?, updated_at = ? WHERE id = ?', [patch.name ?? c.name, patch.color ?? c.color, Date.now(), id]);
    ctx.events.record(ownerId, 'calendar.category_updated', 'calendar_category', id);
    return toCategory(getCategory(ctx, ownerId, id));
  });
}

/** Events keep existing and fall back to「其他」. */
export function deleteCategory(ctx: AppContext, ownerId: string, id: string): { movedEvents: number } {
  return ctx.db.tx(() => {
    getCategory(ctx, ownerId, id);
    const moved = ctx.db.run('UPDATE calendar_events SET category_id = NULL, version = version + 1, updated_at = ? WHERE owner_id = ? AND category_id = ? AND deleted_at IS NULL', [
      Date.now(), ownerId, id,
    ]).changes;
    ctx.db.run('UPDATE calendar_categories SET deleted_at = ?, updated_at = ? WHERE id = ?', [Date.now(), Date.now(), id]);
    ctx.events.record(ownerId, 'calendar.category_updated', 'calendar_category', id, { deleted: true });
    return { movedEvents: moved };
  });
}

// ---------------------------------------------------------------- events

function getEventRow(ctx: AppContext, ownerId: string, id: string): EventRow {
  const e = ctx.db.get<EventRow>('SELECT * FROM calendar_events WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', [id, ownerId]);
  if (!e) throw Errors.notFound('日程');
  return e;
}

const weekdaysOf = (e: Pick<EventRow, 'weekdays'>) => parseJson<number[]>(e.weekdays, []);

export function toEventView(e: EventRow): EventView {
  const weekdays = weekdaysOf(e);
  return {
    id: e.id,
    title: e.title,
    categoryId: e.category_id,
    location: e.location,
    notes: e.notes,
    allDay: e.all_day === 1,
    date: e.start_date,
    endDate: e.all_day ? (e.end_date ?? e.start_date) : null,
    start: e.start_min == null ? null : hhmm(e.start_min),
    end: e.end_min == null ? null : hhmm(e.end_min),
    recurrence: { freq: e.freq, weekdays, until: e.until, label: recurrenceLabel(e.freq, weekdays) },
    version: e.version,
  };
}

export function getEvent(ctx: AppContext, ownerId: string, id: string): EventView {
  return toEventView(getEventRow(ctx, ownerId, id));
}

type Normalized = Pick<EventRow, 'category_id' | 'title' | 'location' | 'notes' | 'all_day' | 'start_date' | 'end_date' | 'start_min' | 'end_min' | 'freq' | 'weekdays' | 'until'>;

function invalid(path: string, message: string): never {
  throw Errors.validation([{ path, message }]);
}

function normalize(ctx: AppContext, ownerId: string, input: EventInput): Normalized {
  if (input.categoryId) getCategory(ctx, ownerId, input.categoryId);
  let endDate: string | null = null;
  let startMin: number | null = null;
  let endMin: number | null = null;
  if (input.allDay) {
    endDate = input.endDate ?? input.date;
    if (endDate < input.date) invalid('endDate', '结束日期不能早于开始日期');
    if (daysBetween(input.date, endDate) >= MAX_ALL_DAY_SPAN) invalid('endDate', `全天日程最长 ${MAX_ALL_DAY_SPAN} 天`);
  } else {
    if (!input.start || !input.end) invalid('start', '请填写开始和结束时间');
    startMin = toMin(input.start);
    endMin = toMin(input.end);
    if (startMin >= 24 * 60) invalid('start', '开始时间无效');
    if (endMin <= startMin) invalid('end', '结束时间要晚于开始时间');
  }
  const freq = input.recurrence.freq;
  let weekdays: number[] | null = null;
  if (freq === 'weekly' || freq === 'biweekly') {
    weekdays = [...new Set(input.recurrence.weekdays?.length ? input.recurrence.weekdays : [weekdayOf(input.date)])].sort((a, b) => a - b);
  }
  const until = freq === 'none' ? null : (input.recurrence.until ?? null);
  if (until && until < input.date) invalid('recurrence.until', '重复结束日期不能早于开始日期');
  return {
    category_id: input.categoryId ?? null,
    title: input.title,
    location: input.location,
    notes: input.notes,
    all_day: input.allDay ? 1 : 0,
    start_date: input.date,
    end_date: endDate,
    start_min: startMin,
    end_min: endMin,
    freq,
    weekdays: weekdays ? JSON.stringify(weekdays) : null,
    until,
  };
}

function insertEvent(ctx: AppContext, ownerId: string, n: Normalized): string {
  const id = newId('cev');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO calendar_events (id, owner_id, category_id, title, location, notes, all_day, start_date, end_date, start_min, end_min, freq, weekdays, until, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, n.category_id, n.title, n.location, n.notes, n.all_day, n.start_date, n.end_date, n.start_min, n.end_min, n.freq, n.weekdays, n.until, now, now],
  );
  return id;
}

function writeEvent(ctx: AppContext, id: string, n: Normalized): void {
  ctx.db.run(
    `UPDATE calendar_events SET category_id = ?, title = ?, location = ?, notes = ?, all_day = ?, start_date = ?, end_date = ?, start_min = ?, end_min = ?,
       freq = ?, weekdays = ?, until = ?, version = version + 1, updated_at = ? WHERE id = ?`,
    [n.category_id, n.title, n.location, n.notes, n.all_day, n.start_date, n.end_date, n.start_min, n.end_min, n.freq, n.weekdays, n.until, Date.now(), id],
  );
}

export function createEvent(ctx: AppContext, ownerId: string, input: EventInput): EventView {
  return ctx.db.tx(() => {
    ensureCalendarCategories(ctx, ownerId);
    const id = insertEvent(ctx, ownerId, normalize(ctx, ownerId, input));
    ctx.events.record(ownerId, 'calendar.created', 'calendar_event', id);
    return getEvent(ctx, ownerId, id);
  });
}

function asInput(e: EventRow): EventInput {
  const v = toEventView(e);
  return {
    title: v.title,
    categoryId: v.categoryId,
    location: v.location,
    notes: v.notes,
    allDay: v.allDay,
    date: v.date,
    endDate: v.endDate,
    start: v.start,
    end: v.end,
    recurrence: { freq: v.recurrence.freq, weekdays: v.recurrence.weekdays, until: v.recurrence.until },
  };
}

function isOccurrence(ctx: AppContext, e: EventRow, date: string): boolean {
  if (e.freq === 'none') return date === e.start_date;
  return occurrenceDates(e, date, date, skipsOf(ctx, [e.id]).get(e.id) ?? new Set()).includes(date);
}

/**
 * Scoped edit of a (possibly recurring) event.
 *  - this: the occurrence is skipped in the series and becomes a standalone event.
 *  - following: the series ends the day before; a new series starts at the occurrence.
 *  - all: the series itself changes; moving an occurrence by N days shifts the series by N days.
 */
export function patchEvent(ctx: AppContext, ownerId: string, id: string, patch: EventPatch, expectedVersion: number | null): EventView {
  return ctx.db.tx(() => {
    const e = getEventRow(ctx, ownerId, id);
    if (expectedVersion !== null && e.version !== expectedVersion) throw Errors.versionConflict(toEventView(e));
    const base = asInput(e);
    const { scope: rawScope, occurrence, ...fields } = patch;
    const recurring = e.freq !== 'none';
    const scope = recurring ? rawScope : 'all';
    if (scope !== 'all' && !occurrence) invalid('occurrence', '请指明要修改的是哪一次');
    if (occurrence && recurring && !isOccurrence(ctx, e, occurrence)) invalid('occurrence', '这一天没有这个日程');

    const merged: EventInput = { ...base, ...stripUndefined(fields) } as EventInput;
    if (fields.allDay === false && base.allDay) merged.endDate = null;

    if (scope === 'this') {
      merged.date = fields.date ?? occurrence!;
      if (merged.allDay && fields.endDate === undefined && base.endDate) merged.endDate = addDays(merged.date, daysBetween(base.date, base.endDate));
      merged.recurrence = { freq: 'none' }; // "仅这一次" always becomes a standalone event
      const n = normalize(ctx, ownerId, merged);
      ctx.db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, occurrence_date) VALUES (?, ?)', [e.id, occurrence!]);
      ctx.db.run('UPDATE calendar_events SET version = version + 1, updated_at = ? WHERE id = ?', [Date.now(), e.id]);
      const newId_ = insertEvent(ctx, ownerId, n);
      ctx.events.record(ownerId, 'calendar.updated', 'calendar_event', e.id, { scope });
      return getEvent(ctx, ownerId, newId_);
    }

    // A date change on an occurrence shifts the whole (remaining) series by the same number of days.
    const shift = recurring && fields.date && occurrence ? daysBetween(occurrence, fields.date) : 0;
    if (recurring) {
      if (scope === 'following' && occurrence! > e.start_date) merged.date = addDays(occurrence!, shift);
      else merged.date = addDays(base.date, shift);
      if (shift && !fields.recurrence?.weekdays && (merged.recurrence.freq === 'weekly' || merged.recurrence.freq === 'biweekly')) {
        merged.recurrence = { ...merged.recurrence, weekdays: (merged.recurrence.weekdays ?? []).map((d) => ((((d - 1 + shift) % 7) + 7) % 7) + 1) };
      }
      if (shift && merged.recurrence.until && !fields.recurrence) merged.recurrence = { ...merged.recurrence, until: addDays(merged.recurrence.until, shift) };
    }
    // Multi-day blocks: a given end date is read relative to the edited occurrence (its length is what
    // carries over to the series); without one the block keeps its length.
    if (merged.allDay) {
      const span = fields.endDate
        ? daysBetween(fields.date ?? occurrence ?? base.date, fields.endDate)
        : base.allDay && base.endDate ? daysBetween(base.date, base.endDate) : 0;
      merged.endDate = addDays(merged.date, Math.max(0, span));
    }
    const n = normalize(ctx, ownerId, merged);

    if (scope === 'following' && occurrence! > e.start_date) {
      ctx.db.run('UPDATE calendar_events SET until = ?, version = version + 1, updated_at = ? WHERE id = ?', [addDays(occurrence!, -1), Date.now(), e.id]);
      const nid = insertEvent(ctx, ownerId, n);
      ctx.db.run(
        `INSERT INTO calendar_event_skips (event_id, occurrence_date) SELECT ?, occurrence_date FROM calendar_event_skips WHERE event_id = ? AND occurrence_date >= ?`,
        [nid, e.id, occurrence!],
      );
      ctx.events.record(ownerId, 'calendar.updated', 'calendar_event', e.id, { scope });
      return getEvent(ctx, ownerId, nid);
    }

    writeEvent(ctx, e.id, n);
    if (shift) {
      const moved = ctx.db.all<{ occurrence_date: string }>('SELECT occurrence_date FROM calendar_event_skips WHERE event_id = ?', [e.id]);
      ctx.db.run('DELETE FROM calendar_event_skips WHERE event_id = ?', [e.id]);
      for (const s of moved) ctx.db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, occurrence_date) VALUES (?, ?)', [e.id, addDays(s.occurrence_date, shift)]);
    }
    ctx.events.record(ownerId, 'calendar.updated', 'calendar_event', e.id, { scope });
    return getEvent(ctx, ownerId, e.id);
  });
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function deleteEvent(
  ctx: AppContext,
  ownerId: string,
  id: string,
  scope: z.infer<typeof EditScopeSchema>,
  occurrence: string | undefined,
  expectedVersion: number | null,
): z.infer<typeof UndoSchema> {
  return ctx.db.tx(() => {
    const e = getEventRow(ctx, ownerId, id);
    if (expectedVersion !== null && e.version !== expectedVersion) throw Errors.versionConflict(toEventView(e));
    const effective = e.freq === 'none' ? 'all' : scope;
    if (effective !== 'all' && !occurrence) invalid('occurrence', '请指明要删除的是哪一次');
    let undo: z.infer<typeof UndoSchema>;
    if (effective === 'this') {
      ctx.db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, occurrence_date) VALUES (?, ?)', [e.id, occurrence!]);
      ctx.db.run('UPDATE calendar_events SET version = version + 1, updated_at = ? WHERE id = ?', [Date.now(), e.id]);
      undo = { kind: 'this', occurrence: occurrence! };
    } else if (effective === 'following' && occurrence! > e.start_date) {
      ctx.db.run('UPDATE calendar_events SET until = ?, version = version + 1, updated_at = ? WHERE id = ?', [addDays(occurrence!, -1), Date.now(), e.id]);
      undo = { kind: 'following', until: e.until };
    } else {
      ctx.db.run('UPDATE calendar_events SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?', [Date.now(), Date.now(), e.id]);
      undo = { kind: 'all' };
    }
    ctx.events.record(ownerId, 'calendar.deleted', 'calendar_event', e.id, { scope: undo.kind });
    return undo;
  });
}

export function restoreEvent(ctx: AppContext, ownerId: string, id: string, undo: z.infer<typeof UndoSchema>): EventView {
  return ctx.db.tx(() => {
    const e = ctx.db.get<EventRow>('SELECT * FROM calendar_events WHERE id = ? AND owner_id = ?', [id, ownerId]);
    if (!e) throw Errors.notFound('日程');
    if (undo.kind === 'all') ctx.db.run('UPDATE calendar_events SET deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ?', [Date.now(), id]);
    else if (e.deleted_at) throw Errors.notFound('日程');
    else if (undo.kind === 'this') ctx.db.run('DELETE FROM calendar_event_skips WHERE event_id = ? AND occurrence_date = ?', [id, undo.occurrence]);
    else ctx.db.run('UPDATE calendar_events SET until = ?, version = version + 1, updated_at = ? WHERE id = ?', [undo.until, Date.now(), id]);
    ctx.events.record(ownerId, 'calendar.updated', 'calendar_event', id, { restored: undo.kind });
    return getEvent(ctx, ownerId, id);
  });
}

// ---------------------------------------------------------------- expansion

function skipsOf(ctx: AppContext, ids: string[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (!ids.length) return map;
  const rows = ctx.db.all<{ event_id: string; occurrence_date: string }>(
    `SELECT event_id, occurrence_date FROM calendar_event_skips WHERE event_id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  for (const r of rows) {
    if (!map.has(r.event_id)) map.set(r.event_id, new Set());
    map.get(r.event_id)!.add(r.occurrence_date);
  }
  return map;
}

/** Start dates of occurrences that overlap [from, to] (multi-day all-day blocks included). */
export function occurrenceDates(e: Pick<EventRow, 'freq' | 'weekdays' | 'start_date' | 'end_date' | 'all_day' | 'until'>, from: string, to: string, skips: Set<string>): string[] {
  const span = e.all_day && e.end_date ? daysBetween(e.start_date, e.end_date) : 0;
  const lo = maxDate(e.start_date, addDays(from, -span));
  const hi = e.freq === 'none' ? minDate(e.start_date, to) : e.until ? minDate(e.until, to) : to;
  const out: string[] = [];
  if (lo > hi) return out;
  if (e.freq === 'none') return skips.has(e.start_date) ? out : [e.start_date];
  const weekdays = weekdaysOf(e);
  const anchorMonday = mondayOf(e.start_date);
  for (let d = lo; d <= hi; d = addDays(d, 1)) {
    if (skips.has(d)) continue;
    const wd = weekdayOf(d);
    const ok =
      e.freq === 'daily' ||
      (e.freq === 'weekdays' && wd <= 5) ||
      (e.freq === 'weekly' && weekdays.includes(wd)) ||
      (e.freq === 'biweekly' && weekdays.includes(wd) && (daysBetween(anchorMonday, mondayOf(d)) / 7) % 2 === 0);
    if (ok) out.push(d);
  }
  return out;
}

interface EventOccurrence {
  event: EventRow;
  date: string;
  endDate: string;
  start: number | null;
  end: number | null;
  category: CategoryRow | null;
}

export function eventOccurrences(ctx: AppContext, ownerId: string, from: string, to: string): EventOccurrence[] {
  const rows = ctx.db.all<EventRow>(
    `SELECT * FROM calendar_events WHERE owner_id = ? AND deleted_at IS NULL AND start_date <= ? AND (until IS NULL OR until >= ?)`,
    [ownerId, to, addDays(from, -MAX_ALL_DAY_SPAN)],
  );
  const skips = skipsOf(ctx, rows.map((r) => r.id));
  const cats = new Map(ctx.db.all<CategoryRow>('SELECT * FROM calendar_categories WHERE owner_id = ? AND deleted_at IS NULL', [ownerId]).map((c) => [c.id, c]));
  const out: EventOccurrence[] = [];
  for (const e of rows) {
    const span = e.all_day && e.end_date ? daysBetween(e.start_date, e.end_date) : 0;
    for (const date of occurrenceDates(e, from, to, skips.get(e.id) ?? new Set())) {
      out.push({ event: e, date, endDate: addDays(date, span), start: e.start_min, end: e.end_min, category: e.category_id ? (cats.get(e.category_id) ?? null) : null });
    }
  }
  return out;
}

// ---------------------------------------------------------------- range view

type View = z.infer<typeof CalendarViewSchema>['view'];

function stateOf(startMs: number, endMs: number, now: number): CalendarItem['state'] {
  return now >= endMs ? 'past' : now >= startMs ? 'ongoing' : 'upcoming';
}

export function buildCalendar(ctx: AppContext, ownerId: string, view: View, anchorIn: string | undefined): z.infer<typeof CalendarViewSchema> {
  const now = ctx.clock.now();
  const p = bjParts(now);
  const today = p.date;
  const anchor = anchorIn ?? today;
  const { from, to, prev, next } = rangeFor(view, anchor);
  if (daysBetween(from, to) >= MAX_RANGE_DAYS) invalid('date', '时间范围太大');
  const anchorMonth = md(anchor).m;
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const x = md(d);
    const wd = weekdayOf(d);
    days.push({
      date: d,
      day: x.d,
      weekday: wd,
      weekdayLabel: WEEKDAY_SHORT[wd]!,
      dateLabel: `${x.m} 月 ${x.d} 日 · ${WEEKDAY_LABEL[wd]}`,
      isToday: d === today,
      inMonth: view !== 'month' || x.m === anchorMonth,
    });
  }

  const items: CalendarItem[] = [];
  const base = { occurrence: null, categoryId: null, recurring: false, editable: false, muted: false, urgent: false, deadlineAdjusted: false, version: null };

  // Courses from the imported timetable (fixed; not editable here).
  const term = findCurrentTerm(ctx, ownerId);
  let courseSource: z.infer<typeof CalendarViewSchema>['courseSource'] = null;
  let teachingWeekLabel: string | null = null;
  if (term) {
    const meetings = ctx.db.all<MeetingRow & Pick<CourseRow, 'name' | 'origin'>>(
      `SELECT m.*, c.name, c.origin FROM course_meetings m JOIN courses c ON c.id = m.course_id WHERE c.owner_id = ? AND c.term_id = ? ORDER BY m.start_min`,
      [ownerId, term.id],
    );
    const weekOf = (d: string) => {
      const w = teachingWeek(term, d);
      return w >= 1 && w <= term.weeks_count ? w : null;
    };
    if (view !== 'month') {
      const w = weekOf(view === 'week' ? addDays(from, 3) : anchor);
      teachingWeekLabel = w ? `第 ${w} 周` : null;
    }
    for (const day of days) {
      const w = weekOf(day.date);
      if (!w) continue;
      for (const m of meetings) {
        if (m.weekday !== day.weekday || !meetsInWeek(m, w)) continue;
        items.push({
          ...base,
          key: `crs:${m.id}:${day.date}`,
          kind: 'course',
          id: m.course_id,
          date: day.date,
          endDate: day.date,
          allDay: false,
          startMin: m.start_min,
          endMin: m.end_min,
          timeLabel: `${hhmm(m.start_min)}–${hhmm(m.end_min)}`,
          title: m.name,
          subtitle: m.room,
          color: 'course',
          categoryName: '课程',
          state: stateOf(bjDateAt(day.date, m.start_min), bjDateAt(day.date, m.end_min), now),
          href: `/courses/${m.course_id}`,
        });
      }
    }
    const lastImport = ctx.db.get<{ file_name: string; confirmed_at: number; source: string | null }>(
      `SELECT file_name, confirmed_at, json_extract(parsed, '$.source') AS source FROM timetable_imports
        WHERE owner_id = ? AND term_id = ? AND status = 'confirmed' ORDER BY confirmed_at DESC, rowid DESC LIMIT 1`,
      [ownerId, term.id],
    );
    if (meetings.length) {
      courseSource = {
        label: (meetings.some((m) => m.origin === 'demo') ? '含演示数据 · ' : '') + courseOriginLabel('ics_snapshot', lastImport?.source) + '，不会自动跟随学校临时调课',
        lastImport: lastImport ? { fileName: lastImport.file_name, confirmedAt: toBjIsoOrNull(lastImport.confirmed_at)! } : null,
      };
    }
  }

  // The owner's own events.
  ensureCalendarCategories(ctx, ownerId);
  for (const o of eventOccurrences(ctx, ownerId, from, to)) {
    const e = o.event;
    const allDay = e.all_day === 1;
    const startMs = allDay ? bjDateAt(o.date, 0) : bjDateAt(o.date, o.start!);
    const endMs = allDay ? bjDateAt(addDays(o.endDate, 1), 0) : bjDateAt(o.date, o.end!);
    items.push({
      ...base,
      key: `evt:${e.id}:${o.date}`,
      kind: 'event',
      id: e.id,
      occurrence: o.date,
      date: o.date,
      endDate: o.endDate,
      allDay,
      startMin: allDay ? null : o.start,
      endMin: allDay ? null : o.end,
      timeLabel: allDay ? (o.endDate !== o.date ? `全天 · 至 ${md(o.endDate).m} 月 ${md(o.endDate).d} 日` : '全天') : `${hhmm(o.start!)}–${hhmm(o.end!)}`,
      title: e.title,
      subtitle: e.location,
      color: o.category?.color ?? 'none',
      categoryId: o.category?.id ?? null,
      categoryName: o.category?.name ?? '其他',
      recurring: e.freq !== 'none',
      editable: true,
      state: stateOf(startMs, endMs, now),
      version: e.version,
      href: null,
    });
  }

  // Deadlines: 畅课 assignments and timed tasks, as point markers.
  const fromMs = bjDateAt(from, 0);
  const toMs = bjDateAt(addDays(to, 1), 0);
  const deadlines: CalendarItem[] = [];
  for (const row of listAssignmentRows(ctx, ownerId)) {
    if (row.deadline_at == null || row.deadline_precision === 'none' || row.deadline_at < fromMs || row.deadline_at >= toMs) continue;
    const s = toAssignmentSummary(ctx, row);
    const dp = bjParts(row.deadline_at);
    const dateOnly = row.deadline_precision === 'date';
    deadlines.push({
      ...base,
      key: `asg:${row.id}`,
      kind: 'assignment',
      id: row.id,
      date: dp.date,
      endDate: dp.date,
      allDay: dateOnly,
      startMin: dateOnly ? null : dp.minuteOfDay,
      endMin: null,
      timeLabel: dateOnly ? '当天截止' : `${hhmm(dp.minuteOfDay)} 截止`,
      title: row.title,
      subtitle: row.course_name,
      color: 'deadline',
      categoryName: '作业',
      state: row.deadline_at < now ? 'past' : 'upcoming',
      muted: row.platform_status === 'submitted' || s.personal.handled,
      deadlineAdjusted: s.deadlineAdjusted,
      href: `/assignments/${row.id}`,
    });
  }
  const tasks = ctx.db.all<{ id: string; title: string; due_at: number }>(
    'SELECT id, title, due_at FROM tasks WHERE owner_id = ? AND completed = 0 AND due_at >= ? AND due_at < ? ORDER BY due_at',
    [ownerId, fromMs, toMs],
  );
  for (const t of tasks) {
    const dp = bjParts(t.due_at);
    deadlines.push({
      ...base,
      key: `tsk:${t.id}`,
      kind: 'task',
      id: t.id,
      date: dp.date,
      endDate: dp.date,
      allDay: false,
      startMin: dp.minuteOfDay,
      endMin: null,
      timeLabel: `${hhmm(dp.minuteOfDay)} 截止`,
      title: t.title,
      subtitle: '待办',
      color: 'deadline',
      categoryName: '待办',
      state: t.due_at < now ? 'past' : 'upcoming',
      href: `/tasks/${t.id}/edit`,
    });
  }
  // Exactly one accent per screen: the nearest open deadline still ahead today.
  const urgent = deadlines
    .filter((d) => d.date === today && d.state === 'upcoming' && !d.muted && d.startMin != null)
    .sort((a, b) => a.startMin! - b.startMin!)[0];
  if (urgent) urgent.urgent = true;
  items.push(...deadlines);

  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || Number(b.allDay) - Number(a.allDay) || (a.startMin ?? 0) - (b.startMin ?? 0) || a.key.localeCompare(b.key));

  return {
    view,
    anchor,
    label: rangeLabel(view, anchor, from, to),
    teachingWeekLabel,
    prevDate: prev,
    nextDate: next,
    today,
    now: toBjIso(now),
    nowMinute: p.minuteOfDay,
    range: { from, to },
    days,
    items,
    categories: categoryRows(ctx, ownerId).map(toCategory),
    courseSource,
  };
}

/** Timed custom events for the「今天」timeline. */
export function todayEventOccurrences(ctx: AppContext, ownerId: string, date: string) {
  return eventOccurrences(ctx, ownerId, date, date).filter((o) => o.event.all_day === 0 && o.date === date);
}
