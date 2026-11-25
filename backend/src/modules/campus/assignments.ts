import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { LmsAssignment } from '../../connectors/types.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts, dateTimeLabel, monthDayLabel, relativeLabel, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, ProvenanceSchema, agoLabel, parseJson, reminderLabel, type Provenance } from '../shared.js';

export interface AssignmentRow {
  id: string;
  owner_id: string;
  connection_id: string;
  external_id: string;
  external_course_id: string;
  course_id: string | null;
  course_name: string;
  title: string;
  description: string;
  deadline_at: number | null;
  deadline_precision: 'datetime' | 'date' | 'none';
  platform_status: 'pending' | 'submitted' | 'unknown';
  attachments: string;
  source_url: string;
  source_hash: string;
  source_listed: number;
  source_version: number;
  synced_at: number;
  created_at: number;
  updated_at: number;
}

interface PersonalRow {
  assignment_id: string;
  handled: number;
  handled_at: number | null;
  reminder_offset_minutes: number | null;
  version: number;
}

interface HistoryRow {
  previous_deadline_at: number | null;
  previous_precision: string;
  new_deadline_at: number | null;
  new_precision: string;
  detected_at: number;
}

export const PLATFORM_STATUS_LABEL = { pending: '待提交', submitted: '已提交', unknown: '提交状态未知' } as const;
export const DISPLAY_STATUS_LABEL = { pending: '待提交', overdue: '逾期未交', submitted: '已提交', unknown: '提交状态未知' } as const;
export const DisplayStatusSchema = z.enum(['pending', 'overdue', 'submitted', 'unknown']);
export type DisplayStatus = z.infer<typeof DisplayStatusSchema>;
export const UrgencySchema = z.enum(['overdue', 'soon', 'upcoming', 'none']);
export type AssignmentUrgency = z.infer<typeof UrgencySchema>;

export const DeadlineSchema = z.object({
  at: IsoTime.nullable().describe('Source platform deadline. For precision=date this is 23:59:59 of that day.'),
  precision: z.enum(['datetime', 'date', 'none']),
  label: z.string().describe('11 月 19 日 23:59 · 11 月 22 日 · 未设截止'),
  shortLabel: z.string().describe('今晚 23:59 · 今天 13:50 · 明天 20:00 · 未设截止'),
  remainingMinutes: z.number().int().nullable(),
  overdue: z.boolean(),
});

export const AssignmentSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  course: z.object({ id: z.string().nullable(), externalCourseId: z.string(), name: z.string() }),
  deadline: DeadlineSchema,
  deadlineAdjusted: z.boolean(),
  previousDeadline: z.object({ at: IsoTime.nullable(), label: z.string() }).nullable(),
  platformStatus: z.enum(['pending', 'submitted', 'unknown']).describe('Truth from 畅课. Never changed by personal actions.'),
  platformStatusLabel: z.string(),
  displayStatus: DisplayStatusSchema.describe('Server-derived status combining 畅课 submission state and overdue state.'),
  displayStatusLabel: z.string(),
  urgency: UrgencySchema.describe('Server-derived deadline urgency for pending assignments.'),
  personal: z.object({
    handled: z.boolean().describe('Personal 已处理 flag; independent of platformStatus'),
    reminderOffsetMinutes: z.number().int().nullable(),
    reminderLabel: z.string(),
    version: z.number().int(),
  }),
  sourceVersion: z.number().int(),
  provenance: ProvenanceSchema,
  href: z.string(),
});
export type AssignmentSummary = z.infer<typeof AssignmentSummarySchema>;

export const AssignmentDetailSchema = AssignmentSummarySchema.extend({
  sourceExternalId: z.string(),
  description: z.string(),
  attachments: z.array(z.object({ name: z.string(), size: z.string() })),
  sourceUrl: z.string(),
  deadlineHistory: z.array(
    z.object({ previousLabel: z.string(), newLabel: z.string(), detectedAt: IsoTime, detectedLabel: z.string().nullable() }),
  ),
  lastSyncLabel: z.string().nullable(),
});
export type AssignmentDetail = z.infer<typeof AssignmentDetailSchema>;

const DAY_END = 24 * 60 * 60_000 - 1000;

export function deadlineView(at: number | null, precision: AssignmentRow['deadline_precision'], now: number): z.infer<typeof DeadlineSchema> {
  if (at == null || precision === 'none') {
    return { at: null, precision: 'none', label: '未设截止', shortLabel: '未设截止', remainingMinutes: null, overdue: false };
  }
  if (precision === 'date') {
    const label = monthDayLabel(at);
    const endOfDay = at; // stored as 23:59:59 of that day
    const d = bjParts(at).date === bjParts(now).date ? '今天' : label;
    return {
      at: toBjIso(endOfDay),
      precision,
      label,
      shortLabel: `${d}截止`,
      remainingMinutes: Math.floor((endOfDay - now) / 60_000),
      overdue: endOfDay < now,
    };
  }
  return {
    at: toBjIso(at),
    precision,
    label: dateTimeLabel(at),
    shortLabel: relativeLabel(at, now),
    remainingMinutes: Math.floor((at - now) / 60_000),
    overdue: at < now,
  };
}

function precisionLabel(at: number | null, precision: string): string {
  if (at == null || precision === 'none') return '未设截止';
  return precision === 'date' ? monthDayLabel(at) : dateTimeLabel(at);
}

export function assignmentProvenance(ctx: AppContext, row: AssignmentRow): Provenance {
  const meta = ctx.db.get<{ display_name: string; provider: string; is_demo: number; scope_status: string | null }>(
    `SELECT c.display_name, c.provider, c.is_demo, s.status AS scope_status
       FROM connections c LEFT JOIN sync_scopes s ON s.connection_id = c.id AND s.scope_key = ?
      WHERE c.id = ?`,
    [row.external_course_id, row.connection_id],
  );
  return {
    connectionId: row.connection_id,
    provider: meta?.provider ?? 'unknown',
    sourceName: meta?.display_name ?? '未知来源',
    syncedAt: toBjIso(row.synced_at),
    freshness: row.source_listed === 0 || meta?.scope_status === 'failed' ? 'cached' : 'live',
    demo: meta?.is_demo === 1,
    sourceUrl: row.source_url || null,
  };
}

export function assignmentDisplayStatus(platformStatus: AssignmentRow['platform_status'], overdue: boolean): DisplayStatus {
  if (platformStatus === 'submitted') return 'submitted';
  if (platformStatus === 'pending') return overdue ? 'overdue' : 'pending';
  return 'unknown';
}

export function assignmentUrgency(
  platformStatus: AssignmentRow['platform_status'],
  deadline: z.infer<typeof DeadlineSchema>,
): AssignmentUrgency {
  if (platformStatus !== 'pending') return 'none';
  if (deadline.overdue) return 'overdue';
  if (deadline.remainingMinutes !== null && deadline.remainingMinutes <= 24 * 60) return 'soon';
  if (deadline.at !== null) return 'upcoming';
  return 'none';
}

export function toAssignmentSummary(ctx: AppContext, row: AssignmentRow): AssignmentSummary {
  const now = ctx.clock.now();
  const personal = ctx.db.get<PersonalRow>('SELECT * FROM assignment_personal WHERE assignment_id = ?', [row.id]);
  const lastChange = ctx.db.get<HistoryRow>(
    'SELECT * FROM assignment_deadline_history WHERE assignment_id = ? ORDER BY detected_at DESC, rowid DESC LIMIT 1',
    [row.id],
  );
  const deadline = deadlineView(row.deadline_at, row.deadline_precision, now);
  const displayStatus = assignmentDisplayStatus(row.platform_status, deadline.overdue);
  return {
    id: row.id,
    title: row.title,
    course: { id: row.course_id, externalCourseId: row.external_course_id, name: row.course_name },
    deadline,
    deadlineAdjusted: !!lastChange,
    previousDeadline: lastChange
      ? { at: toBjIsoOrNull(lastChange.previous_deadline_at), label: precisionLabel(lastChange.previous_deadline_at, lastChange.previous_precision) }
      : null,
    platformStatus: row.platform_status,
    platformStatusLabel: PLATFORM_STATUS_LABEL[row.platform_status],
    displayStatus,
    displayStatusLabel: DISPLAY_STATUS_LABEL[displayStatus],
    urgency: assignmentUrgency(row.platform_status, deadline),
    personal: {
      handled: personal?.handled === 1,
      reminderOffsetMinutes: personal ? personal.reminder_offset_minutes : null,
      reminderLabel: reminderLabel(personal ? personal.reminder_offset_minutes : null),
      version: personal?.version ?? 0,
    },
    sourceVersion: row.source_version,
    provenance: assignmentProvenance(ctx, row),
    href: `/assignments/${row.id}`,
  };
}

export function toAssignmentDetail(ctx: AppContext, row: AssignmentRow): AssignmentDetail {
  const now = ctx.clock.now();
  const history = ctx.db.all<HistoryRow>(
    'SELECT * FROM assignment_deadline_history WHERE assignment_id = ? ORDER BY detected_at DESC, rowid DESC',
    [row.id],
  );
  return {
    ...toAssignmentSummary(ctx, row),
    sourceExternalId: row.external_id,
    description: row.description,
    attachments: parseJson(row.attachments, []),
    sourceUrl: row.source_url,
    deadlineHistory: history.map((h) => ({
      previousLabel: precisionLabel(h.previous_deadline_at, h.previous_precision),
      newLabel: precisionLabel(h.new_deadline_at, h.new_precision),
      detectedAt: toBjIso(h.detected_at),
      detectedLabel: agoLabel(h.detected_at, now),
    })),
    lastSyncLabel: agoLabel(row.synced_at, now),
  };
}

export function getAssignmentRow(ctx: AppContext, ownerId: string, id: string): AssignmentRow {
  const row = ctx.db.get<AssignmentRow>('SELECT * FROM assignments WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('作业');
  return row;
}

/** Active source records. Archived records remain addressable from deep links and personal tasks. */
const currentAssignments = `SELECT a.* FROM assignments a JOIN connections c ON c.id=a.connection_id
  LEFT JOIN szu_profile p ON p.owner_id=a.owner_id
  WHERE a.owner_id=? AND a.source_listed=1 AND (c.provider<>'changke' OR p.connection_id IS NULL OR a.connection_id=p.connection_id)`;

export function findListedAssignment(ctx: AppContext, ownerId: string, id: string): AssignmentRow | undefined {
  return ctx.db.get<AssignmentRow>(currentAssignments + ' AND a.id=?', [ownerId,id]);
}

export function listAssignmentRows(ctx: AppContext, ownerId: string): AssignmentRow[] {
  return ctx.db.all<AssignmentRow>(
    currentAssignments + ' ORDER BY a.deadline_at IS NULL, a.deadline_at, a.title',
    [ownerId],
  );
}

function sourceHash(a: LmsAssignment): string {
  return createHash('sha256')
    .update(
      JSON.stringify([a.title, a.description, a.deadlineAt, a.deadlinePrecision, a.platformStatus, a.attachments, a.sourceUrl, a.courseName]),
    )
    .digest('base64url');
}

/** Normalises a date-precision deadline to 23:59:59 of that Beijing day. */
function normaliseDeadline(a: LmsAssignment): number | null {
  if (a.deadlinePrecision === 'none' || a.deadlineAt == null) return null;
  if (a.deadlinePrecision === 'date') {
    const p = bjParts(a.deadlineAt);
    return Date.parse(`${p.date}T00:00:00+08:00`) + DAY_END;
  }
  return a.deadlineAt;
}

export interface UpsertOutcome {
  assignmentId: string;
  change: 'created' | 'updated' | 'unchanged';
  deadlineChanged: boolean;
}

/**
 * Applies one source record. Touches only source columns; `assignment_personal` is never
 * written here except to create the default row for a brand-new assignment.
 * Must run inside a transaction.
 */
export function upsertFromSource(
  ctx: AppContext,
  ownerId: string,
  connectionId: string,
  a: LmsAssignment,
  courseId: string | null,
  syncRunId: string,
  defaultReminderMinutes: number | null = 120,
): UpsertOutcome {
  const now = ctx.clock.now();
  const hash = sourceHash(a);
  const deadline = normaliseDeadline(a);
  const existing = ctx.db.get<AssignmentRow>('SELECT * FROM assignments WHERE connection_id = ? AND external_id = ?', [connectionId, a.externalId]);

  if (!existing) {
    const id = newId('asg');
    ctx.db.run(
      `INSERT INTO assignments (id, owner_id, connection_id, external_id, external_course_id, course_id, course_name, title, description,
         deadline_at, deadline_precision, platform_status, attachments, source_url, source_hash, source_version, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [id, ownerId, connectionId, a.externalId, a.externalCourseId, courseId, a.courseName, a.title, a.description, deadline,
        deadline == null ? 'none' : a.deadlinePrecision, a.platformStatus, JSON.stringify(a.attachments), a.sourceUrl, hash, now, now, now],
    );
    ctx.db.run(
      `INSERT INTO assignment_personal (assignment_id, owner_id, handled, reminder_offset_minutes, version, updated_at) VALUES (?, ?, 0, ?, 1, ?)`,
      [id, ownerId, defaultReminderMinutes, now],
    );
    ctx.search.upsert(ownerId, 'assignment', id, a.title, `${a.courseName} ${a.description}`);
    ctx.events.record(ownerId, 'assignment.created', 'assignment', id, { syncRunId });
    return { assignmentId: id, change: 'created', deadlineChanged: false };
  }

  if (existing.source_hash === hash && existing.course_id === courseId) {
    ctx.db.run('UPDATE assignments SET synced_at = ? WHERE id = ?', [now, existing.id]);
    return { assignmentId: existing.id, change: 'unchanged', deadlineChanged: false };
  }

  const newPrecision = deadline == null ? 'none' : a.deadlinePrecision;
  const deadlineChanged = existing.deadline_at !== deadline || existing.deadline_precision !== newPrecision;
  if (deadlineChanged) {
    ctx.db.run(
      `INSERT INTO assignment_deadline_history (id, owner_id, assignment_id, previous_deadline_at, previous_precision, new_deadline_at, new_precision, detected_at, sync_run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('dlh'), ownerId, existing.id, existing.deadline_at, existing.deadline_precision, deadline, newPrecision, now, syncRunId],
    );
  }
  const changedFields: string[] = [];
  if (deadlineChanged) changedFields.push('deadline');
  if (existing.platform_status !== a.platformStatus) changedFields.push('platformStatus');
  if (existing.title !== a.title || existing.description !== a.description) changedFields.push('content');

  ctx.db.run(
    `UPDATE assignments SET course_id = ?, course_name = ?, title = ?, description = ?, deadline_at = ?, deadline_precision = ?,
       platform_status = ?, attachments = ?, source_url = ?, source_hash = ?, source_version = source_version + 1,
       synced_at = ?, updated_at = ? WHERE id = ?`,
    [courseId, a.courseName, a.title, a.description, deadline, newPrecision, a.platformStatus, JSON.stringify(a.attachments), a.sourceUrl,
      hash, now, now, existing.id],
  );
  ctx.search.upsert(ownerId, 'assignment', existing.id, a.title, `${a.courseName} ${a.description}`);
  ctx.events.record(ownerId, 'assignment.updated', 'assignment', existing.id, { syncRunId, changedFields });
  return { assignmentId: existing.id, change: 'updated', deadlineChanged };
}

export const PersonalPatchSchema = z
  .object({
    handled: z.boolean().optional(),
    reminderOffsetMinutes: z.number().int().min(0).max(60 * 24 * 14).nullable().optional(),
  })
  .refine((v) => v.handled !== undefined || v.reminderOffsetMinutes !== undefined, { message: 'nothing to update' });

/** Updates only the owner's personal state. Source deadline and platform status are untouched. */
export function updatePersonal(
  ctx: AppContext,
  ownerId: string,
  assignmentId: string,
  patch: z.infer<typeof PersonalPatchSchema>,
  expectedVersion: number | null,
): AssignmentDetail {
  return ctx.db.tx(() => {
    const row = getAssignmentRow(ctx, ownerId, assignmentId);
    const current = ctx.db.get<PersonalRow>('SELECT * FROM assignment_personal WHERE assignment_id = ?', [assignmentId]);
    if (expectedVersion !== null && (current?.version ?? 0) !== expectedVersion) {
      throw Errors.versionConflict(toAssignmentDetail(ctx, row));
    }
    const now = ctx.clock.now();
    const handled = patch.handled ?? current?.handled === 1;
    const reminder = patch.reminderOffsetMinutes !== undefined ? patch.reminderOffsetMinutes : (current?.reminder_offset_minutes ?? null);
    ctx.db.run(
      `INSERT INTO assignment_personal (assignment_id, owner_id, handled, handled_at, reminder_offset_minutes, version, updated_at)
       VALUES (@id, @owner, @handled, @handledAt, @reminder, 1, @now)
       ON CONFLICT(assignment_id) DO UPDATE SET handled = @handled, handled_at = @handledAt,
         reminder_offset_minutes = @reminder, version = version + 1, updated_at = @now`,
      { id: assignmentId, owner: ownerId, handled, handledAt: handled ? (current?.handled_at ?? now) : null, reminder, now },
    );
    ctx.events.record(ownerId, 'assignment.personal_updated', 'assignment', assignmentId, { fields: Object.keys(patch) });
    return toAssignmentDetail(ctx, row);
  });
}
