import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts, daysBetween, relativeLabel, dateTimeLabel, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, parseJson, reminderLabel } from '../shared.js';
import { SourceRefSchema, resolveSource, type SourceRef, SourceInputSchema } from './sources.js';
import { reviewTaskText } from './model-privacy.js';

interface TaskRow {
  id: string;
  owner_id: string;
  title: string;
  notes: string;
  due_at: number | null;
  reminder_offset_minutes: number | null;
  completed: number;
  completed_at: number | null;
  source_key: string | null;
  source: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  reminded_for: number | null;
  reminded_at: number | null;
}

/**
 * The single moment a todo's reminder fires: `offset` minutes before the due time, or the due time
 * itself when that moment had already passed when the todo was created. A todo created after its due
 * time, or without a due time or reminder, never fires.
 */
export function reminderFireAt(t: Pick<TaskRow, 'due_at' | 'reminder_offset_minutes' | 'created_at'>): number | null {
  if (t.due_at == null || t.reminder_offset_minutes == null) return null;
  const early = t.due_at - t.reminder_offset_minutes * 60_000;
  if (early > t.created_at) return early;
  return t.due_at > t.created_at ? t.due_at : null;
}

export const TaskViewSchema = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string(),
  due: z.object({
    at: IsoTime.nullable(),
    label: z.string().nullable().describe('今天 17:00 · 明天 18:00 · 11 月 24 日 23:59'),
    fullLabel: z.string().nullable().describe('11 月 19 日 17:00'),
    bucket: z.enum(['overdue', 'today', 'upcoming', 'someday']),
  }),
  reminderOffsetMinutes: z.number().int().nullable(),
  reminderLabel: z.string(),
  remindedAt: IsoTime.nullable().describe('HouseBot 按当前截止与提醒设置提醒过的时刻；改期或改提醒后清空'),
  completed: z.boolean(),
  completedAt: IsoTime.nullable(),
  source: SourceRefSchema.nullable(),
  version: z.number().int(),
  href: z.string(),
});
export type TaskView = z.infer<typeof TaskViewSchema>;

export function toTaskView(ctx: AppContext, t: TaskRow): TaskView {
  const now = ctx.clock.now();
  let bucket: TaskView['due']['bucket'] = 'someday';
  if (t.due_at != null) {
    const d = daysBetween(bjParts(now).date, bjParts(t.due_at).date);
    bucket = t.due_at < now && !t.completed ? (d < 0 ? 'overdue' : 'today') : d <= 0 ? 'today' : 'upcoming';
  }
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    due: {
      at: toBjIsoOrNull(t.due_at),
      label: t.due_at != null ? relativeLabel(t.due_at, now).replace(/^今晚/, '今天') : null,
      fullLabel: t.due_at != null ? dateTimeLabel(t.due_at) : null,
      bucket,
    },
    reminderOffsetMinutes: t.reminder_offset_minutes,
    reminderLabel: reminderLabel(t.reminder_offset_minutes),
    remindedAt: t.reminded_for != null && t.reminded_for === reminderFireAt(t) ? toBjIsoOrNull(t.reminded_at) : null,
    completed: t.completed === 1,
    completedAt: toBjIsoOrNull(t.completed_at),
    source: parseJson<SourceRef | null>(t.source, null),
    version: t.version,
    href: `/tasks/${t.id}/edit`,
  };
}

export function getTaskRow(ctx: AppContext, ownerId: string, id: string): TaskRow {
  const t = ctx.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!t) throw Errors.notFound('待办');
  return t;
}

/**
 * The owner's 待办. Routines are not among them: a routine set up in conversation and each of its periods live under
 * 例行任务, and every period's result arrives as a HouseBot message; their records open only by id. A standing
 * delegation attached to one of the owner's own 待办 has no schedule of its own, so that 待办 stays.
 */
export function listTasks(ctx: AppContext, ownerId: string): TaskView[] {
  return ctx.db
    .all<TaskRow>(
      `SELECT t.* FROM tasks t WHERE t.owner_id = ? AND NOT EXISTS
      (SELECT 1 FROM personal_agent_tasks a WHERE a.task_id = t.id AND a.owner_id = t.owner_id
        AND (a.kind = 'period' OR a.routine_schedule IS NOT NULL))
      ORDER BY t.completed, t.due_at IS NULL, t.due_at, t.created_at`,
      [ownerId],
    )
    .map((t) => toTaskView(ctx, t));
}

export const FromSourceSchema = z.object({
  source: SourceInputSchema,
  title: z.string().trim().min(1).max(200).optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  reminderOffsetMinutes: z.number().int().min(0).max(20160).nullable().optional(),
});

/**
 * 转待办. Deduplicated on the original record: the same message converted from 收件箱 and
 * from the conversation yields one task; two different messages in one conversation yield two.
 */
export function taskFromSource(ctx: AppContext, ownerId: string, input: z.infer<typeof FromSourceSchema>): { task: TaskView; created: boolean } {
  return ctx.db.tx(() => {
    const src = resolveSource(ctx, ownerId, input.source);
    const existing = ctx.db.get<TaskRow>('SELECT * FROM tasks WHERE owner_id = ? AND source_key = ?', [ownerId, src.key]);
    let taskId: string;
    let created = false;
    if (existing) {
      taskId = existing.id;
    } else {
      taskId = newId('tsk');
      const now = ctx.clock.now();
      ctx.db.run(
        `INSERT INTO tasks (id, owner_id, title, notes, due_at, reminder_offset_minutes, source_key, source, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?)`,
        [taskId, ownerId, input.title ?? src.defaultTitle, input.dueAt !== undefined ? (input.dueAt ? Date.parse(input.dueAt) : null) : src.defaultDueAt,
          input.reminderOffsetMinutes ?? 30, src.key, JSON.stringify(src.ref), now, now],
      );
      reviewTaskText(ctx, ownerId, taskId);
      ctx.search.upsert(ownerId, 'task', taskId, input.title ?? src.defaultTitle, src.ref.label);
      ctx.events.record(ownerId, 'task.created', 'task', taskId, { sourceKey: src.key });
      created = true;
    }
    // Any inbox item about the same original is now handled by this task.
    ctx.db.run(`UPDATE inbox_items SET task_id = ?, status = 'done', version = version + 1 WHERE owner_id = ? AND source_key = ? AND EXISTS (SELECT 1 FROM priority_inbox_items p WHERE p.id = inbox_items.id)
       AND (task_id IS NULL OR status <> 'done')`, [
      taskId, ownerId, src.key,
    ]);
    return { task: toTaskView(ctx, getTaskRow(ctx, ownerId, taskId)), created };
  });
}

export const TaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(5000).default(''),
  dueAt: z.string().datetime({ offset: true }).nullable().default(null),
  reminderOffsetMinutes: z.number().int().min(0).max(20160).nullable().default(30),
});

export function createTask(ctx: AppContext, ownerId: string, input: z.infer<typeof TaskInputSchema>, actor?: 'personal_agent', modelGenerated = false): TaskView {
  return ctx.db.tx(() => {
    const id = newId('tsk');
    const now = ctx.clock.now();
    ctx.db.run(
      `INSERT INTO tasks (id, owner_id, title, notes, due_at, reminder_offset_minutes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, ownerId, input.title, input.notes, input.dueAt ? Date.parse(input.dueAt) : null, input.reminderOffsetMinutes, now, now],
    );
    reviewTaskText(ctx, ownerId, id, modelGenerated);
    ctx.search.upsert(ownerId, 'task', id, input.title, input.notes);
    ctx.events.record(ownerId, 'task.created', 'task', id, actor ? { actor } : {});
    return toTaskView(ctx, getTaskRow(ctx, ownerId, id));
  });
}

export const TaskPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(5000).optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  reminderOffsetMinutes: z.number().int().min(0).max(20160).nullable().optional(),
  completed: z.boolean().optional(),
});

export function patchTask(ctx: AppContext, ownerId: string, id: string, patch: z.infer<typeof TaskPatchSchema>, expectedVersion: number | null, actor?: 'personal_agent'): TaskView {
  return ctx.db.tx(() => {
    const t = getTaskRow(ctx, ownerId, id);
    if (expectedVersion !== null && t.version !== expectedVersion) throw Errors.versionConflict(toTaskView(ctx, t));
    const next = {
      title: patch.title ?? t.title,
      notes: patch.notes ?? t.notes,
      due_at: patch.dueAt !== undefined ? (patch.dueAt ? Date.parse(patch.dueAt) : null) : t.due_at,
      reminder: patch.reminderOffsetMinutes !== undefined ? patch.reminderOffsetMinutes : t.reminder_offset_minutes,
      completed: patch.completed !== undefined ? (patch.completed ? 1 : 0) : t.completed,
    };
    const completedAt = next.completed ? (t.completed_at ?? ctx.clock.now()) : null;
    ctx.db.run(
      `UPDATE tasks SET title = ?, notes = ?, due_at = ?, reminder_offset_minutes = ?, completed = ?, completed_at = ?, version = version + 1, updated_at = ? WHERE id = ?`,
      [next.title, next.notes, next.due_at, next.reminder, next.completed, completedAt, Date.now(), id],
    );
    if (patch.title !== undefined || patch.notes !== undefined) reviewTaskText(ctx, ownerId, id);
    ctx.search.upsert(ownerId, 'task', id, next.title, next.notes);
    ctx.events.record(ownerId, 'task.updated', 'task', id, { fields: Object.keys(patch), ...(actor ? { actor } : {}) });
    return toTaskView(ctx, getTaskRow(ctx, ownerId, id));
  });
}

export function deleteTask(ctx: AppContext, ownerId: string, id: string, expectedVersion: number | null): void {
  ctx.db.tx(() => {
    const current = getTaskRow(ctx, ownerId, id);
    if (expectedVersion !== null && current.version !== expectedVersion) throw Errors.versionConflict(toTaskView(ctx, current));
    ctx.db.run('DELETE FROM tasks WHERE id = ?', [id]);
    ctx.search.remove(ownerId, 'task', id);
    ctx.events.record(ownerId, 'task.deleted', 'task', id);
  });
}

