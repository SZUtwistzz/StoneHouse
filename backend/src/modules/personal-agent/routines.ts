import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso } from '../../platform/time.js';
import { redactSecrets } from '../ai/redact-secrets.js';
import type { SourceRef } from '../ai/source-access.js';
import type { TimelineEventItem } from '../ai/stream-schema.js';
import { checkHardBlockedIntent } from '../ai/tools.js';
import type { Cadence } from './protocol.js';
import { changeAssignment, delegate, findAssignment } from './store.js';

const BJ_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

export const RoutineScheduleSchema = z.strictObject({
  freq: z.enum(['daily', 'weekdays', 'weekly', 'monthly']),
  timeHHmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('09:00'),
  weekday: z.number().int().min(1).max(7).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
});
export type RoutineSchedule = z.infer<typeof RoutineScheduleSchema>;

const WEEKDAY_NAMES = ['', '一', '二', '三', '四', '五', '六', '日'] as const;

function parseClock(timeHHmm: string): { hour: number; minute: number } {
  const [h, m] = timeHHmm.split(':');
  return { hour: Number(h), minute: Number(m) };
}

function bjTimestamp(year: number, monthIndex: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, monthIndex, day, hour, minute, 0, 0) - BJ_OFFSET_MS;
}

function bjIsoWeekday(ms: number): number {
  const day = new Date(ms + BJ_OFFSET_MS).getUTCDay();
  return day === 0 ? 7 : day; // 1=Mon .. 7=Sun
}

/**
 * Computes the next Beijing-time (UTC+8) execution timestamp strictly greater than `afterMs`.
 */
export function computeNextRoutineAt(schedule: RoutineSchedule, afterMs: number): number {
  const { hour, minute } = parseClock(schedule.timeHHmm);
  const bj = new Date(afterMs + BJ_OFFSET_MS);
  const year = bj.getUTCFullYear();
  const month = bj.getUTCMonth();
  const day = bj.getUTCDate();

  if (schedule.freq === 'daily') {
    let candidate = bjTimestamp(year, month, day, hour, minute);
    if (candidate <= afterMs) candidate += DAY_MS;
    return candidate;
  }

  if (schedule.freq === 'weekdays') {
    let candidate = bjTimestamp(year, month, day, hour, minute);
    if (candidate <= afterMs) candidate += DAY_MS;
    while (bjIsoWeekday(candidate) >= 6) {
      candidate += DAY_MS;
    }
    return candidate;
  }

  if (schedule.freq === 'weekly') {
    const targetWeekday = schedule.weekday ?? bjIsoWeekday(afterMs);
    let candidate = bjTimestamp(year, month, day, hour, minute);
    const currentWeekday = bjIsoWeekday(candidate);
    let delta = (targetWeekday - currentWeekday + 7) % 7;
    candidate += delta * DAY_MS;
    if (candidate <= afterMs) candidate += 7 * DAY_MS;
    return candidate;
  }

  // monthly
  const targetDay = schedule.dayOfMonth ?? day;
  const makeMonthly = (monthOffset: number) => {
    const base = new Date(Date.UTC(year, month + monthOffset, 1));
    const y = base.getUTCFullYear();
    const m = base.getUTCMonth();
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return bjTimestamp(y, m, Math.min(targetDay, lastDay), hour, minute);
  };
  const currentMonth = makeMonthly(0);
  return currentMonth > afterMs ? currentMonth : makeMonthly(1);
}

export function formatRoutineSchedule(schedule: RoutineSchedule): string {
  if (schedule.freq === 'daily') return `每天 ${schedule.timeHHmm}`;
  if (schedule.freq === 'weekdays') return `每个工作日 ${schedule.timeHHmm}`;
  if (schedule.freq === 'weekly') return `每周${WEEKDAY_NAMES[schedule.weekday ?? 1]} ${schedule.timeHHmm}`;
  return `每月 ${schedule.dayOfMonth ?? 1} 日 ${schedule.timeHHmm}`;
}

function scheduleToCadence(schedule: RoutineSchedule): Cadence {
  if (schedule.freq === 'weekly') return { unit: 'week', every: 1 };
  if (schedule.freq === 'monthly') return { unit: 'month', every: 1 };
  return { unit: 'day', every: 1 };
}

export const CreateRoutineInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  instruction: z.string().trim().min(1).max(5000),
  schedule: RoutineScheduleSchema,
  quietIfUnchanged: z.boolean().default(true),
  startNow: z.boolean().default(false),
});
export type CreateRoutineInput = z.infer<typeof CreateRoutineInputSchema>;

export interface RoutineOperationResult {
  taskId: string;
  title: string;
  scheduleLabel?: string;
  nextRunAt?: string;
  quietIfUnchanged?: boolean;
  event: TimelineEventItem;
}

export function createRoutine(
  ctx: AppContext,
  ownerId: string,
  rawInput: z.input<typeof CreateRoutineInputSchema>,
  options?: { sourceRefs?: SourceRef[]; ownerRequest?: string },
): RoutineOperationResult {
  const input = CreateRoutineInputSchema.parse(rawInput);
  const blocked = checkHardBlockedIntent(input.title + '\n' + input.instruction);
  if (blocked) {
    throw new AppError(403, blocked.code, blocked.reason);
  }
  const now = ctx.clock.now();
  const nextAt = input.startNow ? now : computeNextRoutineAt(input.schedule, now);
  const title = redactSecrets(input.title);
  const instruction = redactSecrets(input.instruction);
  const cadence = scheduleToCadence(input.schedule);
  const taskId = ctx.db.tx(() => {
    const id = delegate(
      ctx,
      ownerId,
      { title, instruction, cadence, firstAt: nextAt },
      options?.sourceRefs,
      options?.ownerRequest ?? instruction,
    );
    ctx.db.run(
      'UPDATE personal_agent_tasks SET routine_schedule=?, quiet_if_unchanged=? WHERE owner_id=? AND task_id=?',
      [JSON.stringify(input.schedule), input.quietIfUnchanged ? 1 : 0, ownerId, id],
    );
    return id;
  });
  return {
    taskId,
    title,
    scheduleLabel: formatRoutineSchedule(input.schedule),
    nextRunAt: toBjIso(nextAt),
    quietIfUnchanged: input.quietIfUnchanged,
    event: {
      id: newId('tev'),
      kind: 'routine_created',
      title: '已建立例行任务',
      detail: title,
      at: toBjIso(now),
      targetId: taskId,
    },
  };
}

interface StandingRow {
  task_id: string;
  title: string;
  source_title: string | null;
  state: string;
  routine_schedule: string | null;
  next_at: number | null;
}

function findStandingRoutine(ctx: AppContext, ownerId: string, target: string): StandingRow {
  const q = target.trim().toLowerCase();
  if (!q) throw Errors.validation('请提供要调整的例行任务名称。');
  const rows = ctx.db.all<StandingRow>(
    `SELECT a.task_id, t.title, a.source_title, a.state, a.routine_schedule, a.next_at
     FROM personal_agent_tasks a JOIN tasks t ON t.id = a.task_id
     WHERE a.owner_id = ? AND a.kind = 'standing' AND a.state <> 'dismissed'
     ORDER BY a.rowid DESC`,
    [ownerId],
  );
  const byId = rows.find(r => r.task_id === target.trim());
  if (byId) return byId;
  const label = (r: StandingRow) => (r.source_title ?? r.title).trim();
  const exact = rows.filter(r => label(r).toLowerCase() === q);
  if (exact.length === 1) return exact[0]!;
  const matched = rows.filter(r => label(r).toLowerCase().includes(q) || q.includes(label(r).toLowerCase()));
  if (!matched.length) throw Errors.notFound('例行任务');
  if (matched.length > 1) {
    throw Errors.conflict(
      'AMBIGUOUS_ROUTINE',
      '找到多条匹配的例行任务：' + matched.slice(0, 4).map(r => `「${label(r)}」`).join('、') + '，请说明具体名称。',
    );
  }
  return matched[0]!;
}

export function pauseRoutine(ctx: AppContext, ownerId: string, target: string): RoutineOperationResult {
  const row = findStandingRoutine(ctx, ownerId, target);
  const displayTitle = redactSecrets(row.source_title ?? row.title);
  if (row.state !== 'paused') {
    changeAssignment(ctx, ownerId, row.task_id, 'pause');
  }
  return {
    taskId: row.task_id,
    title: displayTitle,
    event: {
      id: newId('tev'),
      kind: 'routine_paused',
      title: '已暂停例行任务',
      detail: displayTitle,
      at: toBjIso(ctx.clock.now()),
      targetId: row.task_id,
    },
  };
}

export function resumeRoutine(ctx: AppContext, ownerId: string, target: string): RoutineOperationResult {
  const row = findStandingRoutine(ctx, ownerId, target);
  const displayTitle = redactSecrets(row.source_title ?? row.title);
  const now = ctx.clock.now();
  let nextRunAt: string | undefined;
  ctx.db.tx(() => {
    const current = findAssignment(ctx, ownerId, row.task_id);
    if (current?.state === 'paused') {
      changeAssignment(ctx, ownerId, row.task_id, 'resume');
    }
    if (row.routine_schedule) {
      const parsed = RoutineScheduleSchema.safeParse(JSON.parse(row.routine_schedule));
      if (parsed.success) {
        const nextAt = computeNextRoutineAt(parsed.data, now);
        ctx.db.run('UPDATE personal_agent_tasks SET next_at=? WHERE owner_id=? AND task_id=?', [nextAt, ownerId, row.task_id]);
        nextRunAt = toBjIso(nextAt);
      }
    }
  });
  return {
    taskId: row.task_id,
    title: displayTitle,
    nextRunAt,
    event: {
      id: newId('tev'),
      kind: 'routine_resumed',
      title: '已恢复例行任务',
      detail: displayTitle,
      at: toBjIso(now),
      targetId: row.task_id,
    },
  };
}
