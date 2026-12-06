import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { addDays, bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';
import { getDaySettings, type DaySettings } from './day-settings.js';
import { watchdogUrgencyUntil } from './watchdog.js';

export function quietWindowEnd(settings: DaySettings, at: number): number {
  if (!settings.quietEnabled) return 0;
  const { date, minuteOfDay } = bjParts(at);
  const start = parseHHmm(settings.quietStart), end = parseHHmm(settings.quietEnd);
  if (start < end) return minuteOfDay >= start && minuteOfDay < end ? bjDateAt(date, end) : 0;
  if (minuteOfDay >= start) return bjDateAt(addDays(date, 1), end);
  return minuteOfDay < end ? bjDateAt(date, end) : 0;
}

export function noticeId(owner: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([owner, key])).digest('hex');
}

export function pendingWatchUrgencyUntil(ctx: AppContext, owner: string, task: string, eventSeq: number, now: number): number | undefined {
  const pending = ctx.db.get<{expires_at:number|null}>(`SELECT p.expires_at FROM personal_agent_tasks t
    LEFT JOIN personal_agent_effects f ON f.task_id=t.task_id AND f.id=t.awaiting_effect_id
    LEFT JOIN ai_proposals p ON p.owner_id=t.owner_id AND p.id=f.proposal_id
    WHERE t.owner_id=? AND t.task_id=? AND t.watch_event_seq=? AND t.state IN ('queued','running','waiting')
      AND (t.awaiting_effect_id IS NULL OR (p.status='pending' AND p.expires_at>?))`, [owner,task,eventSeq,now]);
  if (!pending) return;
  const until = watchdogUrgencyUntil(ctx,owner,task,eventSeq,now);
  return until === undefined ? undefined : Math.min(until,pending.expires_at ?? until);
}

export function pendingWatchUrgency(ctx: AppContext, owner: string, task: string, eventSeq: number, now: number): boolean {
  return pendingWatchUrgencyUntil(ctx,owner,task,eventSeq,now) !== undefined;
}

export function enqueueTaskNotice(ctx: AppContext, owner: string, task: string, key: string,
  message: string, evidence?: { eventSeq: number }): void {
  const now = ctx.clock.now();
  const end = quietWindowEnd(getDaySettings(ctx, owner), now);
  // An unverified sequence cannot become a bypass later when a real event arrives.
  const seq = evidence && ctx.db.get(`SELECT 1 FROM housebot_watch_occurrences
    WHERE owner_id=? AND task_id=? AND event_seq=?`, [owner,task,evidence.eventSeq]) ? evidence.eventSeq : null;
  const urgent = end && seq !== null && pendingWatchUrgency(ctx, owner, task, seq, now);
  ctx.db.run(`INSERT OR IGNORE INTO personal_agent_outbox(id,owner_id,task_id,message,created_at,quiet_until,watch_event_seq)
    VALUES(?,?,?,?,?,?,?)`, [noticeId(owner,key),owner,task,message,now,urgent ? 0 : end,seq]);
}

export function enqueueBoardNotice(ctx: AppContext, owner: string, key: string, kind: 'discovery' | 'suggestion', suggestionKey?: string): void {
  const now = ctx.clock.now();
  const message = kind === 'suggestion' ? '有一项长期委托建议，等你决定。' : '助手发现了一件值得处理的事。';
  ctx.db.run(`INSERT OR IGNORE INTO personal_agent_outbox(id,owner_id,task_id,message,created_at,kind,quiet_until,suggestion_key)
    VALUES(?,?,NULL,?,?,?,?,?)`, [noticeId(owner,'board:' + kind + ':' + key),owner,message,now,kind,
    quietWindowEnd(getDaySettings(ctx,owner),now),suggestionKey]);
}

export const reminderNotice = '你设的提醒到时间了。';

// The outbox kind list predates todo reminders. A reminder rides the task-less board kind, which
// already targets HouseBot, follows quiet hours and joins the morning digest.
export function enqueueReminderNotice(ctx: AppContext, owner: string, key: string): void {
  const now = ctx.clock.now();
  ctx.db.run(`INSERT OR IGNORE INTO personal_agent_outbox(id,owner_id,task_id,message,created_at,kind,quiet_until)
    VALUES(?,?,NULL,?,?,'discovery',?)`, [noticeId(owner,'reminder:' + key),owner,reminderNotice,now,
    quietWindowEnd(getDaySettings(ctx,owner),now)]);
}

export function hasCurrentUrgency(ctx: AppContext, owner: string, now: number): boolean {
  return ctx.db.all<{task_id: string; watch_event_seq: number}>(`SELECT e.task_id,e.watch_event_seq FROM personal_agent_outbox e
    JOIN personal_agent_tasks t ON t.task_id=e.task_id AND t.owner_id=e.owner_id AND t.watch_event_seq=e.watch_event_seq
    WHERE e.owner_id=? AND e.watch_event_seq IS NOT NULL AND t.state IN ('queued','running','waiting')
    ORDER BY e.watch_event_seq DESC`, [owner])
    .some(event => pendingWatchUrgency(ctx,owner,event.task_id,event.watch_event_seq,now));
}
