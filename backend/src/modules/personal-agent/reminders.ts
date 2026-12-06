import type { AppContext } from '../../context.js';
import { relativeLabel } from '../../platform/time.js';
import { reminderFireAt } from '../tasks/service.js';
import { enqueueReminderNotice } from './quiet.js';
import { emitProactiveTurn } from './stream-projector.js';

/** A reminder older than this is history, not news: a worker that was down for a day stays quiet about it. */
export const REMINDER_GRACE_MS = 6 * 60 * 60_000;

interface DueRow {
  id: string;
  title: string;
  due_at: number;
  reminder_offset_minutes: number;
  created_at: number;
  reminded_for: number | null;
}

/**
 * Announces every open todo whose reminder moment has arrived, once per moment: a HouseBot turn in the
 * primary stream, a mark on the todo, and a neutral phone notice. No model is involved, so a paused
 * assistant still keeps the owner's own reminders.
 */
export function fireDueTaskReminders(ctx: AppContext, owner: string): number {
  const now = ctx.clock.now();
  const rows = ctx.db.all<DueRow>(
    `SELECT id,title,due_at,reminder_offset_minutes,created_at,reminded_for FROM tasks
     WHERE owner_id=? AND completed=0 AND reminder_offset_minutes IS NOT NULL AND due_at IS NOT NULL
       AND due_at-reminder_offset_minutes*60000<=? AND due_at>=?`,
    [owner, now, now - REMINDER_GRACE_MS],
  );
  let fired = 0;
  for (const row of rows) {
    const at = reminderFireAt(row);
    if (at === null || at > now || at < now - REMINDER_GRACE_MS || row.reminded_for === at) continue;
    ctx.db.tx(() => {
      const claimed = ctx.db.run(
        `UPDATE tasks SET reminded_for=?,reminded_at=? WHERE id=? AND owner_id=? AND completed=0
           AND due_at=? AND reminder_offset_minutes=? AND reminded_for IS NOT ?`,
        [at, now, row.id, owner, row.due_at, row.reminder_offset_minutes, at],
      );
      if (!claimed.changes) return;
      const key = row.id + ':' + at;
      const early = row.due_at > now;
      emitProactiveTurn(ctx, owner, {
        origin: 'reminder',
        dedupeKey: 'reminder:' + key,
        headline: row.title,
        text: early
          ? `「${row.title}」${relativeLabel(row.due_at, now)} 截止。`
          : `该「${row.title}」了。`,
        answeredAt: now,
      });
      enqueueReminderNotice(ctx, owner, key);
      ctx.events.record(owner, 'task.updated', 'task', row.id, { fields: ['remindedAt'], actor: 'personal_agent' });
      fired++;
    });
  }
  return fired;
}
