import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { bjParts, WEEKDAY_SHORT } from '../../platform/time.js';
import { chatRows } from '../ai/chat-reader.js';
import { redactValues } from '../ai/redact-secrets.js';
import { retentionStatus } from '../ai/source-retention.js';
import { canReadAccount, type SourceRef } from '../ai/source-access.js';
import { buildTimetableWeek } from '../campus/courses.js';
import { confirmedInstructorChangeUntil } from './watchdog-instructor.js';
import { taskOriginal } from './dream-task-source.js';
import { materialRefs, mergeMaterialRefs } from './materials-access.js';
import type { TimeoutAction, WatchEvent, WatchWake } from './protocol.js';
import type { Assignment } from './store.js';

const minute = 60_000;
const hour = 60 * minute;
const faultInterval = 20 * minute;
interface Receipt {
  seq: number;
  id: string;
}
interface Occurrence {
  kind: string;
  entity_id: string;
  watch_started_at: number;
  watch_since_seq: number;
  source_refs: string;
}
type WatchTask = Pick<Assignment, 'owner_id' | 'task_id' | 'watch_started_at' | 'watch_since_seq' | 'timeout_at'>;

export function validateWatchdog(ctx: AppContext, owner: string, watch: WatchEvent, timeout?: number, now = ctx.clock.now()) {
  if (timeout !== undefined && timeout <= now) throw Errors.validation('等待的超时时刻必须晚于开始时刻。');
  // Validate a local target against the owner's actual records. An unfamiliar sender or a future
  // incident fingerprint is valid, while a foreign account, thread, linked task or course is not.
  let valid = true;
  if (watch.kind === 'mail.received' || watch.kind === 'message.received') {
    valid = !!ctx.db.get('SELECT 1 FROM connections WHERE owner_id=? AND id=? AND category=? AND ' + canReadAccount, [
      owner,
      watch.connectionId,
      watch.kind === 'mail.received' ? 'email' : 'chat',
    ]);
    if (valid && watch.kind === 'mail.received' && watch.threadId)
      valid = !!ctx.db.get(
        "SELECT 1 FROM mail_messages WHERE owner_id=? AND connection_id=? AND id=? AND body_state<>'removed'",
        [owner, watch.connectionId, watch.threadId],
      );
    if (valid && watch.kind === 'message.received')
      valid = !!chatRows(ctx, 'SELECT 1 FROM conversations WHERE owner_id=? AND connection_id=? AND id=?', [
        owner,
        watch.connectionId,
        watch.conversationId,
      ])?.length;
  } else if (watch.kind === 'assignment.updated') {
    valid = !!ctx.db.get('SELECT 1 FROM assignments WHERE owner_id=? AND id=?', [owner, watch.assignmentId]);
  } else if (watch.kind === 'timetable.imported') {
    valid = !!ctx.db.get('SELECT 1 FROM courses WHERE owner_id=? AND id=?', [owner, watch.courseId]);
  } else if (watch.kind === 'assistant.material.ready' && watch.fileId) {
    valid = !!ctx.db.get(
      `SELECT 1 FROM agent_material_files f JOIN agent_file_grants g ON g.id=f.grant_id
      WHERE g.owner_id=? AND g.revoked_at IS NULL AND f.id=?`,
      [owner, watch.fileId],
    );
  }
  if (!valid) throw Errors.validation('等待目标当前不可读，请核对账户和原记录。');
}

export function armWatchdog(
  ctx: AppContext,
  owner: string,
  task: string,
  watch: WatchEvent,
  timeout: number | undefined,
  action: TimeoutAction | undefined,
  sinceSeq: number,
  startedAt: number,
  ownerBound = false,
) {
  validateWatchdog(ctx, owner, watch, timeout, startedAt);
  ctx.db.run(
    `UPDATE personal_agent_tasks SET watch_event=?,watch_owner_bound=?,watch_started_at=?,watch_since_seq=?,watch_event_seq=NULL,
    timeout_at=?,timeout_action=? WHERE owner_id=? AND task_id=?`,
    [JSON.stringify(watch), ownerBound, startedAt, sinceSeq, timeout, action, owner, task],
  );
}

function changedRoom(ctx: AppContext, owner: string, course: string, since: number, before: number) {
  // Confirmed snapshot diff + current slot from the same import. A room in an email or
  // an unconfirmed ICS preview cannot substantiate a changed room.
  return ctx.db.all<{ id: string; seq: number; meeting_id: string; room: string }>(
    `SELECT i.id,e.seq,m.id meeting_id,m.room
    FROM course_meetings m JOIN courses c ON c.id=m.course_id AND c.owner_id=m.owner_id
    JOIN timetable_imports i ON i.id=m.origin_ref AND i.owner_id=c.owner_id AND i.term_id=c.term_id
    JOIN domain_events e ON e.owner_id=i.owner_id AND e.entity_id=i.id AND e.type='timetable.imported' AND e.entity_type='timetable_import'
    JOIN json_each(i.applied_diff,'$.changedMeetings') d
    WHERE c.owner_id=? AND c.id=? AND i.status='confirmed' AND i.confirmed_at BETWEEN ? AND ?
    AND d.value->>'courseName'=c.name AND d.value->>'room'=m.room AND d.value->>'$.before.room'<>m.room
    AND d.value->>'weekdayLabel'=json_extract(?, '$['||m.weekday||']')
    AND d.value->>'timeLabel'=printf('%02d:%02d–%02d:%02d',m.start_min/60,m.start_min%60,m.end_min/60,m.end_min%60)
    ORDER BY e.seq DESC`,
    [owner, course, since, before, JSON.stringify(WEEKDAY_SHORT)],
  );
}

function findReceipt(ctx: AppContext, a: WatchTask, watch: WatchEvent, now: number): Receipt | undefined {
  const since = a.watch_started_at!,
    until = Math.min(now, a.timeout_at ?? now);
  const owner = a.owner_id;
  switch (watch.kind) {
    case 'mail.received':
      return ctx.db.get<Receipt>(
        `SELECT e.seq,m.id FROM domain_events e
        JOIN mail_messages m ON m.owner_id=e.owner_id AND m.id=e.entity_id
        JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
        LEFT JOIN mail_messages original ON original.owner_id=m.owner_id AND original.connection_id=m.connection_id AND original.id=?
        WHERE e.owner_id=? AND e.type='mail.received' AND e.entity_type='email' AND e.seq>? AND m.connection_id=?
        AND m.received_at BETWEEN ? AND ? AND m.body_state<>'removed' AND ` +
          canReadAccount +
          `
        AND lower(m.from_email)<>lower(COALESCE(c.external_account_id,'')) AND instr(m.from_email,'@')>1
        AND (? IS NULL OR lower(m.from_email)=lower(?))
        AND (? IS NULL OR (original.body_state<>'removed' AND original.id<>m.id AND original.thread_external_id<>''
          AND original.thread_external_id=m.thread_external_id)) ORDER BY e.seq LIMIT 1`,
        [
          watch.threadId,
          owner,
          a.watch_since_seq,
          watch.connectionId,
          since,
          until,
          watch.sender,
          watch.sender,
          watch.threadId,
        ],
      );
    case 'message.received': {
      const account = ctx.db.get<{ is_demo: number }>(
        `SELECT is_demo FROM connections WHERE owner_id=? AND id=? AND ` + canReadAccount,
        [owner, watch.connectionId],
      );
      if (!account || (!account.is_demo && !ctx.readonlyChatPath && !ctx.db.chatStorageReady)) return;
      // The worker and API may mount different databases. Match the API's scoped ingestion
      // receipt first, then independently verify the exact local message and its live grant.
      let cursor = a.watch_since_seq;
      for (;;) {
        const receipts = ctx.db.all<Receipt>(
          `SELECT seq,entity_id id FROM domain_events WHERE owner_id=? AND type='message.received'
          AND entity_type='message' AND seq>? AND payload->>'connectionId'=? AND payload->>'conversationId'=?
          AND payload->>'newIncoming'=1 AND payload->>'direction'='in' AND payload->>'sentAt' BETWEEN ? AND ?
          ORDER BY seq LIMIT 64`,
          [owner, cursor, watch.connectionId, watch.conversationId, since, until],
        );
        if (!receipts.length) return;
        const ids = chatRows<{ id: string }>(
          ctx,
          `SELECT id FROM messages m WHERE owner_id=? AND connection_id=? AND conversation_id=?
          AND direction='in' AND sent_at BETWEEN ? AND ? AND (? IS NULL OR author_name=?) AND id IN (SELECT value FROM json_each(?))
          AND m.text<>'' AND m.text NOT IN ('消息已撤回','你撤回了一条消息',m.author_name||' 撤回了一条消息')`,
          [
            owner,
            watch.connectionId,
            watch.conversationId,
            since,
            until,
            watch.sender ?? null,
            watch.sender ?? null,
            JSON.stringify(receipts.map((r) => r.id)),
          ],
        );
        if (!ids) return;
        const found = receipts.find((receipt) => ids.some((row) => row.id === receipt.id));
        if (found) return found;
        if (receipts.length < 64) return;
        cursor = receipts.at(-1)!.seq;
      }
    }
    case 'assistant.material.ready':
      return ctx.db.get<Receipt>(
        `SELECT e.seq,s.id FROM domain_events e
        JOIN agent_file_requests r ON r.task_id=e.entity_id AND r.file_id=e.payload->>'fileId' AND r.state='ready'
        JOIN agent_material_snapshots s ON s.id=r.snapshot_id AND s.owner_id=e.owner_id AND s.file_id=r.file_id AND s.retired=0
        WHERE e.owner_id=? AND e.type='assistant.material.ready' AND e.entity_type='task' AND e.entity_id=? AND e.seq>?
        AND (? IS NULL OR r.file_id=?) AND s.created_at<=? ORDER BY e.seq LIMIT 1`,
        [owner, a.task_id, a.watch_since_seq, watch.fileId, watch.fileId, until],
      );
    case 'assignment.updated':
      return ctx.db.get<Receipt>(
        `SELECT e.seq,r.id FROM domain_events e JOIN assignments r ON r.owner_id=e.owner_id AND r.id=e.entity_id
        JOIN assignment_deadline_history h ON h.assignment_id=r.id AND h.owner_id=r.owner_id AND h.sync_run_id=e.payload->>'syncRunId'
        WHERE e.owner_id=? AND e.type='assignment.updated' AND e.entity_type='assignment' AND e.seq>? AND r.id=?
        AND h.detected_at BETWEEN ? AND ? AND h.new_deadline_at IS r.deadline_at
        AND EXISTS (SELECT 1 FROM json_each(e.payload,'$.changedFields') WHERE value='deadline')
        ORDER BY e.seq DESC LIMIT 1`,
        [owner, a.watch_since_seq, watch.assignmentId, since, until],
      );
    case 'timetable.imported':
      return changedRoom(ctx, owner, watch.courseId, since, until).find((r) => r.seq > a.watch_since_seq);
    case 'homelab.event':
      // A late worker can see many opened/resolved cycles. A repeated measurement must
      // confirm the same still-open incident across the entire 20-minute interval.
      return ctx.db.get<Receipt>(
        `SELECT e.seq,h.id FROM hl_events h JOIN domain_events e ON e.entity_id=h.id AND e.owner_id=h.owner_id
        WHERE h.owner_id=? AND h.fingerprint=? AND e.type='homelab.event' AND e.entity_type='event'
        AND e.payload->>'change'='opened' AND h.status='firing'
        AND h.updated_at>=MAX(h.started_at,?)+? AND h.updated_at BETWEEN ? AND ?
        ORDER BY e.seq DESC LIMIT 1`,
        [owner, watch.fingerprint, since, faultInterval, now - faultInterval, until],
      );
  }
}

/** Each wake receipt and the runnable assignment transition commit together under BEGIN IMMEDIATE. */
export function wakeWatchdogs(ctx: AppContext, owner: string, now: number): void {
  const waiting = ctx.db.all<Assignment>(
    `SELECT * FROM personal_agent_tasks WHERE owner_id=? AND state='waiting'
    AND needs_attention=0 AND watch_event IS NOT NULL AND watch_event_seq IS NULL AND question IS NULL
    AND awaiting_effect_id IS NULL AND (anchor_at IS NULL OR anchor_at<=?)`,
    [owner, now],
  );
  for (const a of waiting) {
    const watch = JSON.parse(a.watch_event!) as WatchEvent;
    ctx.db.tx(() => {
      const event = findReceipt(ctx, a, watch, now);
      if (!event && (a.timeout_at === null || now < a.timeout_at)) return;
      const seq = event?.seq ?? -a.timeout_at!;
      const change = ctx.db.run(
        `UPDATE personal_agent_tasks SET watch_event_seq=?,retry_at=0,
        reason=? WHERE owner_id=? AND task_id=? AND state='waiting' AND watch_event_seq IS NULL AND watch_event=?
        AND watch_since_seq=? AND needs_attention=0 AND awaiting_effect_id IS NULL AND question IS NULL`,
        [
          seq,
          event ? '指定的来源有了变化。' : '已到委托约定的跟进时刻。',
          owner,
          a.task_id,
          a.watch_event,
          a.watch_since_seq,
        ],
      );
      if (!change.changes) return;
      ctx.db.run(
        `INSERT OR IGNORE INTO housebot_watch_occurrences(owner_id,task_id,event_seq,kind,entity_id,recorded_at,watch_started_at,watch_since_seq)
        VALUES(?,?,?,?,?,?,?,?)`,
        [
          owner,
          a.task_id,
          seq,
          event ? watch.kind : 'timeout',
          event?.id ?? a.task_id,
          now,
          a.watch_started_at,
          a.watch_since_seq,
        ],
      );
    });
  }
}

function occurrence(ctx: AppContext, owner: string, task: string, seq: number) {
  return ctx.db.get<Occurrence>(
    'SELECT kind,entity_id,watch_started_at,watch_since_seq,source_refs FROM housebot_watch_occurrences WHERE owner_id=? AND task_id=? AND event_seq=?',
    [owner, task, seq],
  );
}

export async function readWatchWake(ctx: AppContext, a: Assignment): Promise<WatchWake | undefined> {
  if (a.watch_event_seq === null || a.watch_event === null) return;
  const watch = JSON.parse(a.watch_event) as WatchEvent;
  const eventSeq = a.watch_event_seq;
  const item = occurrence(ctx, a.owner_id, a.task_id, eventSeq);
  if (!item) throw Errors.conflict('WATCH_RECEIPT_MISSING', '请重新核对本次等待条件。');
  const id = item.entity_id,
    owner = a.owner_id;
  const original = taskOriginal(ctx, owner, a.task_id);
  if (original === null || retentionStatus(ctx, owner, JSON.parse(item.source_refs)) !== 'readable')
    throw Errors.conflict('WATCH_SOURCE_UNAVAILABLE', '原件当前不可读，请核对来源授权。');
  if (item.kind === 'timeout')
    return {
      kind: 'timeout',
      eventSeq,
      watchEvent: watch,
      timeoutAction: a.timeout_action ?? 'notify',
      sourceRefs: original?.sourceRefs ?? [],
    };
  let evidence: NonNullable<WatchWake['evidence']>;
  switch (watch.kind) {
    case 'mail.received':
    case 'message.received': {
      const href =
        watch.kind === 'mail.received'
          ? '/email/' + id
          : '/messages/' + watch.conversationId + '?highlightMessage=' + id;
      const { openEvidenceRecord } = await import('./pi-workspace.js');
      evidence = await openEvidenceRecord(ctx, owner, href);
      if (!evidence.sourceRefs?.some((ref) => ref.id === id && ref.accountId === watch.connectionId))
        throw Errors.conflict('WATCH_SOURCE_UNAVAILABLE', '原件当前不可读，请核对来源授权。');
      break;
    }
    case 'assistant.material.ready':
      evidence = {
        data: { snapshotId: id },
        citations: [{ label: '原待办材料', href: '/tasks/' + a.task_id + '/edit' }],
        sourceRefs: materialRefs(ctx, owner, id, 'snapshot'),
      };
      break;
    case 'assignment.updated':
      evidence = {
        data: ctx.db.get('SELECT title,deadline_at AS deadlineAt FROM assignments WHERE owner_id=? AND id=?', [
          owner,
          id,
        ]),
        citations: [{ label: '作业截止', href: '/assignments/' + id }],
      };
      break;
    case 'timetable.imported':
      evidence = {
        data: changedRoom(ctx, owner, watch.courseId, item.watch_started_at, ctx.clock.now())
          .filter((r) => r.seq === eventSeq)
          .map((r) => ({ room: r.room })),
        citations: [{ label: '课程教室', href: '/courses/' + watch.courseId }],
      };
      break;
    case 'homelab.event':
      evidence = {
        data: ctx.db.get(
          'SELECT service,status,started_at AS startedAt,updated_at AS checkedAt FROM hl_events WHERE owner_id=? AND id=?',
          [owner, id],
        ),
        citations: [{ label: '设备告警', href: '/events/' + id }],
      };
      break;
  }
  const sourceRefs = mergeMaterialRefs([...(original?.sourceRefs ?? []), ...(evidence.sourceRefs ?? [])]);
  if (retentionStatus(ctx, owner, sourceRefs) !== 'readable')
    throw Errors.conflict('WATCH_SOURCE_UNAVAILABLE', '原件当前不可读，请核对来源授权。');
  if (sourceRefs.length) {
    ctx.db.run(
      `UPDATE housebot_watch_occurrences SET source_refs=? WHERE owner_id=? AND task_id=? AND event_seq=? AND source_refs='[]'`,
      [JSON.stringify(sourceRefs), owner, a.task_id, eventSeq],
    );
  }
  return { kind: 'event', eventSeq, watchEvent: watch, sourceRefs, evidence: redactValues(evidence) };
}

/** Called again at notification claim. No urgency flag, message text or model field is accepted. */
export function watchdogUrgencyUntil(ctx: AppContext, owner: string, task: string, eventSeq: number, now: number): number | undefined {
  const item = occurrence(ctx, owner, task, eventSeq);
  if (!item) return;
  const instructor = item.kind === 'mail.received' || item.kind === 'message.received';
  if (instructor) {
    const refs = JSON.parse(item.source_refs) as SourceRef[];
    if (!refs.length || retentionStatus(ctx, owner, refs) !== 'readable') return;
  }
  if (item.kind === 'homelab.event') {
    const sample = ctx.db.get<{updated_at:number}>(
      `SELECT h.updated_at FROM hl_events h WHERE h.owner_id=? AND h.id=? AND h.status='firing'
    AND h.updated_at>=MAX(h.started_at,?)+? AND h.updated_at>? AND h.updated_at<=?`,
      [owner, item.entity_id, item.watch_started_at, faultInterval, now - faultInterval, now],
    );
    return sample && sample.updated_at + faultInterval;
  }
  if (!instructor && item.kind !== 'assignment.updated' && item.kind !== 'timetable.imported') return;
  const linked = ctx.db.get<{ assignment_id: string | null; course_id: string | null }>(
    `SELECT a.id assignment_id,c.id course_id
    FROM tasks t LEFT JOIN mail_messages m ON m.owner_id=t.owner_id AND ?='mail.received' AND m.id=?
    LEFT JOIN mail_messages original ON original.owner_id=t.owner_id AND original.id=t.source->>'mailId'
      AND original.body_state<>'removed' AND original.connection_id=m.connection_id
      AND (original.thread_external_id=m.thread_external_id OR lower(original.from_email)=lower(m.from_email))
    LEFT JOIN assignments a ON a.owner_id=t.owner_id AND a.id=CASE WHEN ?='assignment.updated' THEN ?
      ELSE COALESCE(m.linked_assignment_id,original.linked_assignment_id,t.source->>'assignmentId') END
    LEFT JOIN courses c ON c.owner_id=t.owner_id AND c.id=CASE WHEN ?='timetable.imported' THEN
      (SELECT watch_event->>'courseId' FROM personal_agent_tasks WHERE owner_id=t.owner_id AND task_id=t.id) ELSE a.course_id END
    WHERE t.owner_id=? AND t.id=?`,
    [item.kind, item.entity_id, item.kind, item.entity_id, item.kind, owner, task],
  );
  if (linked?.assignment_id && item.kind !== 'timetable.imported') {
    const changed = ctx.db.get<{new_deadline_at:number}>(
      `SELECT h.new_deadline_at FROM assignment_deadline_history h JOIN assignments a ON a.id=h.assignment_id AND a.owner_id=h.owner_id
    JOIN domain_events e ON e.owner_id=h.owner_id AND e.type='assignment.updated' AND e.entity_type='assignment'
      AND e.entity_id=h.assignment_id AND e.payload->>'syncRunId'=h.sync_run_id AND e.seq>?
    AND (?!='assignment.updated' OR e.seq=?)
    WHERE h.owner_id=? AND h.assignment_id=? AND h.new_deadline_at=a.deadline_at AND a.deadline_precision='datetime'
    AND h.detected_at BETWEEN ? AND ? AND h.previous_deadline_at>h.new_deadline_at
    AND h.new_deadline_at>? AND h.new_deadline_at<=? AND a.platform_status<>'submitted'
    AND NOT EXISTS(SELECT 1 FROM assignment_personal p WHERE p.owner_id=a.owner_id AND p.assignment_id=a.id AND p.handled=1)
    ORDER BY h.detected_at DESC LIMIT 1`,
      [item.watch_since_seq, item.kind, eventSeq, owner, linked.assignment_id, item.watch_started_at, now, now, now + hour],
    );
    if (changed) return changed.new_deadline_at;
  }
  if (item.kind === 'assignment.updated') return;
  if (instructor) {
    const ref = (JSON.parse(item.source_refs) as SourceRef[]).find((r) => r.id === item.entity_id);
    const until = ref && confirmedInstructorChangeUntil(ctx, owner, task, eventSeq, ref, now);
    if (until !== undefined) return until;
  }
  if (!linked?.course_id) return;
  const changed = changedRoom(ctx, owner, linked.course_id, item.watch_started_at, now).filter(
    (r) => item.kind === 'timetable.imported' ? r.seq === eventSeq : r.seq > item.watch_since_seq,
  );
  if (!changed.length) return;
  const dates = [...new Set([bjParts(now).date, bjParts(now + hour).date])];
  let first: number | undefined;
  for (const date of dates) {
    const day = buildTimetableWeek(ctx, owner, date, undefined).days.find(d => d.date === date);
    for (const slot of day?.entries ?? []) {
      const at = Date.parse(date + 'T' + slot.startTime + ':00+08:00');
      if (at > now && at <= now + hour && changed.some(r => r.meeting_id === slot.meetingId && r.room === slot.room))
        first = Math.min(first ?? at, at);
    }
  }
  return first;
}

export function watchdogUrgency(ctx: AppContext, owner: string, task: string, eventSeq: number, now: number): boolean {
  return watchdogUrgencyUntil(ctx, owner, task, eventSeq, now) !== undefined;
}
