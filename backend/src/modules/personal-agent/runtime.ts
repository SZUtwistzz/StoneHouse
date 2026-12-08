import { claimDreaming } from './dreaming.js';
import { memoryQueryVector, recallMemory } from './memory.js';
import { suggestAssignment, suggestPreference } from './suggestions.js';
import { createHash, randomUUID } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { getTaskRow } from '../tasks/service.js';
import { loadAiPrefsRow } from '../ai/model-resolver.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import type { SourceRef } from '../ai/source-access.js';
import { retentionStatus } from '../ai/source-retention.js';
import { RunAudit, runFailure, type RunTrigger } from './run-audit.js';
import { nextCandidateReview, reconcileCandidateOutcomes, settleStalePeriods, stageCandidate } from './candidates.js';
import { linkedReplyWatch } from './pi-source-watch.js';
import { armWatchdog, readWatchWake, wakeWatchdogs } from './watchdog.js';
import { mergeMaterialRefs } from './materials-access.js';
import { reconcileEffects, requestEffect, requestWatchResult } from './effects.js';
import { hasCurrentUrgency } from './quiet.js';
import { fireDueTaskReminders } from './reminders.js';
import { emitProactiveTurn, maybeEmitMorningBriefing } from './stream-projector.js';
import {
  ExecutionDecisionSchema,
  ReviewDecisionSchema,
  reviewEventLimit,
  type AgentDriver,
  type ExecutionDecision,
  type ReviewDecision,
  type ReviewInput,
} from './protocol.js';
import {
  assignmentContext,
  historicalSuggestions,
  safeWaitReason,
  enqueueNotice,
  findAssignment,
  notifyChange,
  openPeriods,
  ownerState,
  preferences,
  type Assignment,
} from './store.js';

const minute = 60_000;
const leaseMs = 90_000;
const boundedNext = (now: number, requested: number) =>
  Math.max(now + minute, Math.min(requested, now + 24 * 60 * minute));
const retryDelay = (failures: number) => Math.min(15 * minute, 5_000 * 2 ** Math.min(8, failures));
const observationTypes = ['workbench.viewed', 'assistant.delegated'];
type ReviewLease = { id: string; through: number; input: ReviewInput };
type TaskLease = { id: string; task: Assignment; trigger: RunTrigger; version: number; eventSeq: number; startedAt: number };

function reviewClaim(ctx: AppContext, ownerId: string, wall: number): ReviewLease | undefined {
  return ctx.db.tx(() => {
    const state = ownerState(ctx, ownerId);
    if (!state.enabled || state.needs_attention || state.retry_at > wall || (state.lease_until ?? 0) > wall) return;
    const now = ctx.clock.now();
    const page = ctx.events.since(ownerId, state.event_seq, reviewEventLimit);
    const through = page.at(-1)?.seq ?? state.event_seq;
    // A background delivery emits normal task invalidations for open clients. It must not
    // schedule a new model review of its own answer.
    const events = page
      .filter(
        (e) =>
          e.payload.actor !== 'personal_agent' &&
          e.type !== 'assistant.updated' &&
          e.type !== 'workbench.viewed' &&
          (!e.type.startsWith('assistant.') ||
            e.type.startsWith('assistant.material.') ||
            e.type === 'assistant.delegated' ||
            e.type === 'assistant.periods'),
      )
      .map(({ seq, type, entityType, entityId, createdAt }) => ({ seq, type, entityType, entityId, createdAt }));
    if (!events.length && state.next_review_at > now) {
      if (through !== state.event_seq)
        ctx.db.run('UPDATE personal_agent_owners SET event_seq=? WHERE owner_id=?', [through, ownerId]);
      return;
    }
    for (const event of events) {
      if (event.type === 'assistant.material.ready' || event.type === 'assistant.material.unavailable') {
        ctx.db.run(
          `UPDATE personal_agent_tasks SET next_at=?,retry_at=0 WHERE owner_id=? AND task_id=? AND state='waiting' AND next_at IS NOT NULL AND watch_event IS NULL`,
          [now, ownerId, event.entityId],
        );
      }
    }
    const id = randomUUID();
    ctx.db.run('UPDATE personal_agent_owners SET lease_id=?,lease_until=? WHERE owner_id=?', [
      id,
      wall + leaseMs,
      ownerId,
    ]);
    // Bring a previously delivered task back into the bounded review context when
    // its latest revision cited the changed record, even after many newer tasks.
    const changedIds = JSON.stringify([...new Set(events.map((event) => event.entityId))]);
    const tasks = ctx.db.all<Assignment>(
      `WITH changed(id) AS (SELECT value FROM json_each(?)),
        related(id) AS (SELECT r.task_id FROM personal_agent_tasks prior
          JOIN personal_agent_revisions r ON r.id=(SELECT last.id FROM personal_agent_revisions last
            WHERE last.task_id=prior.task_id ORDER BY last.number DESC LIMIT 1)
          JOIN json_each(r.citations) link JOIN changed
          ON instr(replace(link.value->>'href','?','/')||'/', '/'||changed.id||'/')>0
          WHERE prior.owner_id=? AND substr(link.value->>'href',1,1)='/')
      SELECT a.* FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
      WHERE a.owner_id=? AND state NOT IN ('dismissed','skipped')
      ORDER BY (a.task_id IN changed OR a.task_id IN related) DESC,(state='queued') DESC,t.updated_at DESC LIMIT 32`,
      [changedIds, ownerId, ownerId],
    );
    const observations = ctx.db.all<ReviewInput['events'][number]>(
      `SELECT seq,type,entity_type AS entityType,entity_id AS entityId,created_at AS createdAt
      FROM domain_events WHERE owner_id=? AND type IN ('workbench.viewed','assistant.delegated') AND seq<=? ORDER BY seq DESC LIMIT 96`,
      [ownerId, through],
    );
    const previousSuggestions = historicalSuggestions(ctx, ownerId);
    return {
      id,
      through,
      input: {
        now,
        reason: events.length ? 'events' : 'review',
        events,
        observations,
        previousSuggestions,
        tasks: tasks.map((a) => assignmentContext(ctx, a, false)),
        preferences: preferences(ctx, ownerId),
      },
    };
  });
}

function applyReview(ctx: AppContext, ownerId: string, lease: ReviewLease, result: ReviewDecision): void {
  ctx.db.tx(() => {
    const state = ownerState(ctx, ownerId);
    if (!state.enabled || state.lease_id !== lease.id) return;
    const now = ctx.clock.now();
    const observations = new Set(
      lease.input.observations?.filter((e) => observationTypes.includes(e.type)).map((e) => e.seq),
    );
    for (const action of result.actions) {
      if (action.kind === 'preference') {
        const evidence = [...new Set(action.evidence.filter((seq) => observations.has(seq)))];
        if (evidence.length < 2) continue;
        suggestPreference(ctx, ownerId, { ...action, evidence }, result.sourceRefs);
        continue;
      }
      if (action.kind === 'suggest') {
        suggestAssignment(ctx, ownerId, action, { key: 'habit:' + action.key, kind: 'suggestion', origin: 'habit' }, result.sourceRefs);
        continue;
      }
      const assigned = action.taskId ? findAssignment(ctx, ownerId, action.taskId) : undefined;
      if (!assigned) {
        if (action.taskId && !ctx.db.get('SELECT 1 FROM tasks WHERE id=? AND owner_id=?', [action.taskId, ownerId])) continue;
        suggestAssignment(ctx, ownerId, action, { key: action.taskId ? 'adopt:' + action.taskId : 'discovery:' + action.key,
          kind: 'once', origin: 'discovery', priority: action.priority }, result.sourceRefs);
        continue;
      }
      if (
        !assigned ||
        assigned.needs_attention ||
        assigned.watch_event !== null ||
        assigned.dispatch_after_seq > lease.through ||
        assigned.owner_priority_seq > lease.through ||
        (assigned.kind !== 'once' && assigned.kind !== 'period') ||
        ['paused', 'dismissed', 'suggested'].includes(assigned.state)
      )
        continue;
      if (assigned.kind === 'once' && assigned.anchor_at !== null && assigned.anchor_at > now) continue;
      if (assigned.state === 'waiting' && assigned.next_at === null) continue;
      if (assigned.state === 'running' && (!action.taskId || !lease.input.events.length)) continue;
      ctx.db.run(
        `UPDATE personal_agent_tasks SET priority=CASE WHEN owner_priority_seq>0 THEN priority ELSE ? END,
          next_at=?,state='queued',reason=?,retry_at=0,lease_id=NULL,lease_until=NULL WHERE task_id=?`,
        [action.priority, now, result.sourceRefs?.length ? '根据最新资料安排本次处理。' : action.instruction, assigned.task_id],
      );
    }
    ctx.db.run(
      `UPDATE personal_agent_owners SET event_seq=?,last_review_at=?,next_review_at=?,lease_id=NULL,lease_until=NULL,retry_at=0,failures=0
      WHERE owner_id=? AND lease_id=?`,
      [lease.through, now, boundedNext(now, result.nextReviewAt), ownerId, lease.id],
    );
  });
}

// Watch leases keep the legacy queue's state and next_at closed, including while
// the model is running or a crashed worker's lease is waiting to be recovered.
const readyWatch = `watch_event IS NOT NULL AND watch_event_seq IS NOT NULL AND state='waiting'
  AND question IS NULL AND awaiting_effect_id IS NULL AND (lease_until IS NULL OR lease_until<=?)`;

function claimTask(ctx: AppContext, ownerId: string, wall: number, slots: number): TaskLease | undefined {
  return ctx.db.tx(() => {
    const now = ctx.clock.now();
    const active = ctx.db.get<{ n: number }>(
      `SELECT COUNT(*) n FROM personal_agent_tasks WHERE owner_id=? AND lease_until>?
      AND (state='running' OR (state='waiting' AND watch_event_seq IS NOT NULL))`,
      [ownerId, wall],
    )!.n;
    if (active >= slots) return;
    const id = randomUUID();
    const task = ctx.db.get<Assignment>(
      `SELECT * FROM personal_agent_tasks WHERE owner_id=? AND kind IN ('once','period') AND needs_attention=0 AND retry_at<=?
      AND (kind!='once' OR anchor_at IS NULL OR anchor_at<=?)
      AND ( (watch_event IS NULL AND EXISTS(SELECT 1 FROM personal_agent_owners o WHERE o.owner_id=personal_agent_tasks.owner_id
        AND (o.needs_attention=1 OR o.event_seq>=dispatch_after_seq))
        AND ((state IN ('queued','waiting') AND next_at<=?) OR (state='running' AND lease_until<=?)))
        OR (${readyWatch}) )
      ORDER BY owner_priority_seq DESC, priority DESC, next_at, rowid LIMIT 1`,
      [ownerId, wall, now, now, wall, wall],
    );
    if (!task) return;
    const trigger = task.lease_id !== null ? 'lease_recovery' : task.failures ? 'retry' :
      task.watch_event_seq !== null ? task.watch_event_seq < 0 ? 'watch_timeout' : 'watch_event' :
      task.state === 'waiting' ? 'waiting' : task.revision_instruction ? 'revision' :
      task.kind === 'period' ? 'period' : task.origin === 'discovery' ? 'discovery' : 'delegated';
    ctx.db.run('UPDATE personal_agent_tasks SET state=?,lease_id=?,lease_until=? WHERE task_id=?',
      [task.watch_event_seq === null ? 'running' : 'waiting', id,wall + leaseMs,task.task_id]);
    return {
      id, trigger,
      task: {...task, state:'running', lease_id:id, lease_until:wall + leaseMs},
      startedAt: now,
      version: getTaskRow(ctx, ownerId, task.task_id).version,
      eventSeq: ctx.events.latestSeq(ownerId),
    };
  });
}

function finishTask(ctx: AppContext, lease: TaskLease, output: ExecutionDecision, wall: number): void {
  const a = lease.task,
    now = ctx.clock.now();
  ctx.db.tx(() => {
    if (findAssignment(ctx, a.owner_id, a.task_id)?.lease_id !== lease.id || !ownerState(ctx, a.owner_id).enabled)
      return;
    const task = getTaskRow(ctx, a.owner_id, a.task_id);
    const watch = output.kind === 'wait' && !output.needsOwner
      ? output.watchEvent ?? linkedReplyWatch(ctx,a.owner_id,a.task_id) : undefined;
    let state: Assignment['state'] = 'done',
      nextAt: number | null = null,
      reason = '',
      question: string | null = null;
    if (task.version !== lease.version) {
      state = 'queued';
      nextAt = now;
      reason = '待办在运行期间发生变化，请根据最新内容继续。';
    } else if (a.watch_event_seq !== null && output.kind === 'deliver') {
      state = 'waiting';
      if (retentionStatus(ctx,a.owner_id,output.sourceRefs ?? []) !== 'readable') {
        reason = question = '原件当前不可读，请核对等待依据。';
      } else {
        const effect = requestWatchResult(ctx, a, output);
        ctx.db.run('UPDATE personal_agent_tasks SET awaiting_effect_id=? WHERE task_id=? AND lease_id=?',
          [effect.id,a.task_id,lease.id]);
        reason = a.watch_event_seq < 0 && a.timeout_action === 'draft_followup'
          ? '跟进草稿已备好，请打开原待办查看。' : '请确认原待办里的下一步安排。';
        enqueueNotice(ctx,a.owner_id,a.task_id,'watch:'+a.task_id+':'+a.watch_event_seq,'待办里有一项操作等你确认。',{eventSeq:a.watch_event_seq});
        const instRefs = JSON.parse(a.instruction_source_refs ?? '[]') as SourceRef[];
        const safeTitle = retentionStatus(ctx, a.owner_id, instRefs) === 'readable' ? (a.source_title ?? task.title) : task.title;
        emitProactiveTurn(ctx, a.owner_id, {
          origin: hasCurrentUrgency(ctx, a.owner_id, now) ? 'urgent' : 'watch',
          dedupeKey: `watch:${a.task_id}:${a.watch_event_seq}:${effect.id}`,
          headline: '守候命中 · ' + safeTitle,
          text: output.body,
          citations: output.citations,
          sourceRefs: output.sourceRefs,
          anchor: {
            taskId: a.task_id,
            ...(effect.proposalId ? { proposalId: effect.proposalId } : {}),
            watchEventSeq: a.watch_event_seq,
          },
        });
      }
    } else if (a.watch_event_seq !== null && (output.kind === 'action' || output.kind === 'skip')) {
      state = 'waiting';
      reason = question = '这次跟进需要你决定下一步，请查看原待办。';
    } else if (output.kind === 'deliver' || (output.kind === 'skip' && (a.kind === 'period' || a.origin === 'discovery'))) {
      const staged = stageCandidate(ctx, a, output, task.version);
      if (staged === 'published' && task.completed) {
        state = output.kind === 'deliver' ? 'done' : 'skipped';
      } else {
        state = 'waiting';
        if (staged === 'revoked') reason = question = '原件已删除或授权已撤回，请更新委托依据。';
        else reason = output.kind === 'skip' ? '请查看跳过本期的原因后确认。' : '草稿已保存，请查看核对结果和拟保存的改动。';
      }
    } else if (output.kind === 'action') {
      const effect = requestEffect(ctx, a, output);
      reason = effect.reason;
      state = 'waiting';
      if (effect.pending) {
        ctx.db.run('UPDATE personal_agent_tasks SET awaiting_effect_id=? WHERE owner_id=? AND task_id=? AND lease_id=?',
          [effect.id, a.owner_id, a.task_id, lease.id]);
        enqueueNotice(ctx, a.owner_id, a.task_id, 'effect:' + effect.id, '待办里有一项操作等你确认。');
        const instRefs = JSON.parse(a.instruction_source_refs ?? '[]') as SourceRef[];
        const safeTitle = retentionStatus(ctx, a.owner_id, instRefs) === 'readable' ? (a.source_title ?? task.title) : task.title;
        emitProactiveTurn(ctx, a.owner_id, {
          origin: 'watch',
          dedupeKey: 'effect:' + effect.id,
          headline: '待你确认 · ' + safeTitle,
          text: effect.summary || effect.reason,
          sourceRefs: output.sourceRefs,
          anchor: {
            taskId: a.task_id,
            ...(effect.proposalId ? { proposalId: effect.proposalId } : {}),
          },
        });
      } else nextAt = effect.alreadySeen ? boundedNext(now, now + 15 * minute) : now;
    } else if (output.kind === 'wait' && output.needsOwner) {
      state = 'waiting';
      reason = question = output.sourceRefs?.length ? safeWaitReason(true) : redactSecrets(output.reason);
      const digest = createHash('sha256')
        .update(JSON.stringify([a.task_id, question, a.clarification]))
        .digest('hex');
      enqueueNotice(ctx, a.owner_id, a.task_id, 'question:' + digest, '助手需要你补充这条待办的信息。');
      const instRefs = JSON.parse(a.instruction_source_refs ?? '[]') as SourceRef[];
      const safeTitle = retentionStatus(ctx, a.owner_id, instRefs) === 'readable' ? (a.source_title ?? task.title) : task.title;
      emitProactiveTurn(ctx, a.owner_id, {
        origin: 'watch',
        dedupeKey: `question:${a.task_id}:${digest}`,
        headline: '需要你确认 · ' + safeTitle,
        text: output.sourceRefs?.length ? redactSecrets(output.reason) : question,
        sourceRefs: output.sourceRefs,
        anchor: { taskId: a.task_id },
      });
    } else if (output.kind === 'wait' && watch) {
      state = 'waiting';
      reason = '等待指定来源的变化。';
      const firstWatch = !a.watch_event && a.watch_started_at !== null;
      armWatchdog(ctx,a.owner_id,a.task_id,watch,output.timeoutAt,output.timeoutAction,
        firstWatch ? a.watch_since_seq : lease.eventSeq, firstWatch ? a.watch_started_at! : lease.startedAt);
    } else {
      state = 'waiting';
      reason = output.sourceRefs?.length ? safeWaitReason(false) : redactSecrets(output.reason);
      const materialArrived = ctx.db.get(
        `SELECT 1 FROM domain_events WHERE owner_id=? AND entity_id=? AND seq>?
        AND type IN ('assistant.material.ready','assistant.material.unavailable') LIMIT 1`,
        [a.owner_id, a.task_id, lease.eventSeq],
      );
      nextAt = materialArrived
        ? now
        : boundedNext(now, output.kind === 'wait' ? output.nextCheckAt : now + 60 * minute);
    }
    const refs = output.sourceRefs ?? [];
    const validWait = output.kind === 'wait' && task.version === lease.version &&
      retentionStatus(ctx, a.owner_id, refs) === 'readable';
    if (validWait && (output.workingNotes !== undefined || output.checkpoint !== undefined)) {
      // An unavailable disk hides its previous notes for this run. Do not overwrite
      // them with a new model's uninformed guess before the disk returns.
      const previous = JSON.parse(a.working_note_refs) as SourceRef[];
      if (retentionStatus(ctx, a.owner_id, previous) !== 'unavailable') {
        if (output.workingNotes !== undefined)
          ctx.db.run('UPDATE personal_agent_tasks SET working_notes=? WHERE task_id=? AND lease_id=?',
            [redactSecrets(output.workingNotes), a.task_id, lease.id]);
        if (output.checkpoint !== undefined)
          ctx.db.run('UPDATE personal_agent_tasks SET progress_json=? WHERE task_id=? AND lease_id=?',
            [JSON.stringify(redactValues({ ...output.checkpoint, updatedAt: now })), a.task_id, lease.id]);
        ctx.db.run('UPDATE personal_agent_tasks SET working_note_refs=? WHERE task_id=? AND lease_id=?',
          [JSON.stringify(refs), a.task_id, lease.id]);
      }
    }
    const privateReason = validWait && refs.length ? redactSecrets(output.reason) : null;
    ctx.db.run(
      `UPDATE personal_agent_tasks SET state=?,next_at=?,reason=?,question=?,private_wait_reason=?,wait_source_refs=?,
        lease_id=NULL,lease_until=NULL,retry_at=0,failures=0 WHERE task_id=? AND lease_id=?`,
      [state, nextAt, reason, question, privateReason, JSON.stringify(privateReason ? refs : []), a.task_id, lease.id],
    );
    if (state === 'waiting' && (output.kind === 'deliver' || output.kind === 'skip')) {
      reconcileCandidateOutcomes(ctx, a.owner_id, wall, a.task_id);
    }
    notifyChange(ctx, a.owner_id, a.task_id);
  });
}

export interface RuntimeOptions {
  ready?: (ownerId: string) => boolean;
  onHeartbeat?: (wallTime: number) => void;
  validateRuns?: (ctx: AppContext, ownerId: string, taskId: string, runIds: string[]) => void;
  wallNow?: () => number;
  concurrency?: number;
}

/** Per-owner review plus independent task leases. The wall clock fences running work;
 * business time controls timers and can be advanced in integration tests. */
export class PersonalAgentRuntime {
  private readonly active = new Set<Promise<void>>();
  private readonly controllers = new Set<AbortController>();
  private timer?: NodeJS.Timeout;
  private stopping = false;
  constructor(
    private readonly ctx: AppContext,
    private readonly driver: AgentDriver,
    private readonly options: RuntimeOptions = {},
  ) {}

  private now(): number {
    return this.options.wallNow?.() ?? Date.now();
  }
  private launch(
    ownerId: string,
    id: string,
    taskId: string | null,
    trigger: RunTrigger,
    work: (signal: AbortSignal, assertActive: () => void, audit: RunAudit) => Promise<void>,
  ): void {
    const ctx = this.ctx,
      controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 5 * minute);
    const table = taskId ? 'personal_agent_tasks' : 'personal_agent_owners';
    const key = taskId ? 'task_id' : 'owner_id';
    const heartbeat = setInterval(() => {
      try {
        const current = ctx.db.run('UPDATE ' + table + ' SET lease_until=? WHERE ' + key + '=? AND lease_id=?', [
          this.now() + leaseMs,
          taskId ?? ownerId,
          id,
        ]);
        if (!current.changes) controller.abort();
      } catch {
        controller.abort();
      }
    }, leaseMs / 3);
    const assertActive = () => {
      controller.signal.throwIfAborted();
      const current = ctx.db.get('SELECT 1 FROM ' + table + ' WHERE ' + key + '=? AND lease_id=? AND lease_until>?', [
        taskId ?? ownerId,
        id,
        this.now(),
      ]);
      if (!current || !ownerState(ctx, ownerId).enabled || !loadAiPrefsRow(ctx, ownerId).enabled) {
        controller.abort();
        controller.signal.throwIfAborted();
      }
    };
    const audit = new RunAudit(ctx, id, () => this.now(), ownerId, taskId, trigger);
    const promise = work(controller.signal, assertActive, audit)
      .then(() => audit.finish('succeeded'))
      .catch((err: unknown) => {
        ctx.db.tx(() => {
          const row = ctx.db.get<{ failures: number }>(
            'SELECT failures FROM ' + table + ' WHERE ' + key + '=? AND lease_id=? AND lease_until>?',
            [taskId ?? ownerId, id,this.now()],
          );
          if (!row || this.stopping || !ownerState(ctx, ownerId).enabled) {
            audit.finish('interrupted', 'LEASE_ENDED');
            return;
          }
          const failure = runFailure(err);
          const stopped = !failure.retryable || row.failures + 1 >= 5;
          const retry = stopped ? 0 : this.now() + retryDelay(row.failures);
          const fields = taskId ? ",state='waiting',reason=?,next_at=?" : '';
          const reason = stopped ? '本轮已暂停，请检查后重试。' : '本轮未完成，稍后重试。';
          ctx.db.run(
            'UPDATE ' + table + ' SET lease_id=NULL,lease_until=NULL,failures=failures+1,retry_at=?,needs_attention=?' +
              fields + ' WHERE ' + key + '=? AND lease_id=?',
            [retry,stopped,...(taskId ? [reason,stopped ? null : ctx.clock.now()] : []), taskId ?? ownerId,id],
          );
          audit.finish('failed', failure.code);
          if (stopped) {
            if (taskId) {
              enqueueNotice(ctx,ownerId,taskId,'run-stopped:' + id,'这项委托已暂停，请打开待办查看。');
              notifyChange(ctx,ownerId,taskId);
            } else {
              ctx.events.record(ownerId, 'assistant.updated', 'owner', ownerId, {
                needsAttention: true, message: '后台回顾已暂停，请打开助手设置查看。',
              });
            }
          }
        });
      })
      .finally(() => {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        this.controllers.delete(controller);
        this.active.delete(promise);
      });
    this.active.add(promise);
  }
  private pump(): number {
    if (this.stopping) return 0;
    const ctx = this.ctx,
      wall = this.now(),
      slots = Math.max(1, Math.min(8, this.options.concurrency ?? 3));
    if (ctx.config.devRoutesEnabled) {
      const demo = ctx.db.get<{ pinned_at: number | null }>(
        'SELECT pinned_at FROM personal_agent_demo_clock WHERE singleton=1',
      );
      if (demo && demo.pinned_at !== null) ctx.clock.pin(demo.pinned_at);
      else if (demo && ctx.clock.fixed) ctx.clock.unpin();
    }
    let count = 0;
    for (const { id: owner } of ctx.db.all<{ id: string }>('SELECT id FROM owners')) {
      const s = ownerState(ctx, owner);
      if (!s.last_worker_at || wall - s.last_worker_at > 15_000)
        ctx.db.run('UPDATE personal_agent_owners SET last_worker_at=? WHERE owner_id=?', [wall, owner]);
      fireDueTaskReminders(ctx, owner);
      if (!s.enabled || loadAiPrefsRow(ctx, owner).enabled !== 1) continue;
      const now = ctx.clock.now();
      wakeWatchdogs(ctx,owner,now);
      maybeEmitMorningBriefing(ctx, owner);
      const dream = claimDreaming(ctx, owner, wall);
      if (dream) {
        const running = dream.finally(() => this.active.delete(running));
        this.active.add(running);
        count++;
      }
      reconcileEffects(ctx, owner);
      settleStalePeriods(ctx, owner);
      count += reconcileCandidateOutcomes(ctx, owner, wall);
      const reviewCandidate = nextCandidateReview(ctx, owner, wall);
      if (reviewCandidate) {
        const running = reviewCandidate.finally(() => this.active.delete(running));
        this.active.add(running);
        count++;
      }
      const due = ctx.db.get(
        `SELECT 1 FROM personal_agent_tasks WHERE owner_id=? AND needs_attention=0 AND
          ((state IN ('queued','waiting') AND next_at<=? AND retry_at<=?) OR (state='running' AND lease_until<=?)
            OR (retry_at<=? AND ${readyWatch})) LIMIT 1`,
        [owner, now, wall, wall, wall, wall],
      );
      if (!due && s.next_review_at > now && ctx.events.latestSeq(owner) <= s.event_seq) continue;
      if (due) openPeriods(ctx, owner, now);
      if (this.options.ready && !this.options.ready(owner)) continue;
      const review = reviewClaim(ctx, owner, wall);
      if (review) {
        count++;
        this.launch(owner, review.id, null, review.input.reason, async (signal, assertActive, audit) => {
          assertActive();
          const raw = await this.driver.review(owner, { ...review.input, assertActive, audit }, signal);
          const decision = { ...ReviewDecisionSchema.parse(raw), sourceRefs: raw.sourceRefs, evidence: raw.evidence };
          if (raw.sourceRefs?.length) audit.sensitiveSource();
          assertActive();
          audit.decision('review');
          applyReview(ctx, owner, review, decision);
        });
      } else if (ownerState(ctx, owner).event_seq > s.event_seq && ctx.events.latestSeq(owner) > s.event_seq) {
        // A page containing only our own invalidations advanced the cursor without
        // launching Pi. Keep draining in --once mode as well as the continuous worker.
        count++;
      }
      let lease: TaskLease | undefined;
      while ((lease = claimTask(ctx, owner, wall, slots))) {
        const claim = lease,
          a = claim.task;
        count++;
        this.launch(owner, claim.id, a.task_id, claim.trigger, async (signal, assertActive, audit) => {
          assertActive();
          const watchdog = await readWatchWake(ctx, a);
          assertActive();
          const task = assignmentContext(ctx, a);
          const memoryText = task.title + '\n' + task.instruction;
          const memoryVector = await memoryQueryVector(ctx, owner, memoryText, !task.ownerDirect);
          assertActive();
          const input = {
            now: ctx.clock.now(),
            watchdog,
            task,
            preferences: [...recallMemory(ctx, owner, memoryText, memoryVector), ...preferences(ctx, owner)],
            periodAt: a.period_at,
            reason: a.reason,
            assertActive,
            audit,
          };
          if (input.task.workingNoteRefs?.length || watchdog?.sourceRefs.length) audit.sensitiveSource();
          const raw = await this.driver.execute(owner, input, signal);
          const sourceRefs = watchdog ? mergeMaterialRefs([...watchdog.sourceRefs, ...(input.task.workingNoteRefs ?? []),
            ...(input.task.instructionSourceRefs ?? []), ...(raw.sourceRefs ?? [])]) : raw.sourceRefs;
          const decision = { ...ExecutionDecisionSchema.parse(raw), sourceRefs, evidence: raw.evidence, crossSource: raw.crossSource };
          if (watchdog?.evidence && decision.kind === 'deliver') decision.citations = watchdog.evidence.citations;
          if (raw.sourceRefs?.length) audit.sensitiveSource();
          assertActive();
          audit.decision(decision.kind);
          if (decision.kind === 'deliver' && decision.runIds.length) {
            if (!this.options.validateRuns) throw new Error('material store unavailable');
            this.options.validateRuns(ctx, owner, a.task_id, decision.runIds);
          }
          finishTask(ctx, claim, decision, this.now());
        });
      }
    }
    this.options.onHeartbeat?.(wall);
    return count;
  }
  /** Drain work due at the current time. Long-running production jobs never block the next poll. */
  async tick(): Promise<void> {
    for (let pass = 0; pass < 20; pass++) {
      const started = this.pump();
      if (!started && !this.active.size) break;
      await Promise.allSettled([...this.active]);
    }
  }
  start(interval = 750): void {
    if (this.timer) return;
    const poll = () => {
      try {
        this.pump();
      } catch {
        this.ctx.log.error('个人助手调度暂不可用。');
      }
    };
    this.stopping = false;
    this.timer = setInterval(poll, interval);
    poll();
  }
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.controllers) controller.abort();
    await Promise.allSettled([...this.active]);
  }
}
