import { randomUUID } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { getTaskRow, patchTask } from '../tasks/service.js';
import { loadAiPrefsRow } from '../ai/model-resolver.js';
import {
  hasNewEvidence,
  noteEvidence,
  openOrderingWindow,
  rememberSources,
  reviewableEvent,
  sourceTasks,
} from './dispatch.js';
import { artifactProblem, deliveryStatus, readableDraft, recordQuestion } from './delivery-contract.js';
import { reconcileEffects, requestEffect } from './effects.js';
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
  enqueueNotice,
  ensureAssignment,
  findAssignment,
  notifyChange,
  openPeriods,
  ownerState,
  preferences,
  publish,
  type Assignment,
} from './store.js';

const minute = 60_000;
const leaseMs = 90_000;
const boundedNext = (now: number, requested: number) =>
  Math.max(now + minute, Math.min(requested, now + 24 * 60 * minute));
const retryDelay = (failures: number, limit: number) => Math.min(limit, 5_000 * 2 ** failures);
const reviewRetryLimit = 6 * 60 * minute;
const observationTypes = ['workbench.viewed', 'assistant.delegated'];
type TaskFence = { generation: number; version: number; state: Assignment['state'] };
type ReviewLease = { id: string; through: number; input: ReviewInput; fences: Map<string, TaskFence> };
type TaskLease = { id: string; task: Assignment; version: number; revisionNumber: number; eventSeq: number };

function deferReview(ctx: AppContext, ownerId: string, leaseId: string, wall: number): void {
  ctx.db.tx(() => {
    const state = ownerState(ctx, ownerId);
    if (state.lease_id !== leaseId) return;
    ctx.db.run(
      'UPDATE personal_agent_owners SET lease_id=NULL,lease_until=NULL,review_deadline=NULL,retry_at=?,failures=failures+1 WHERE owner_id=?',
      [wall + retryDelay(state.failures, reviewRetryLimit), ownerId],
    );
    ctx.db.run('UPDATE personal_agent_tasks SET order_until=? WHERE owner_id=? AND order_until IS NOT NULL', [
      wall,
      ownerId,
    ]);
  });
}

function reviewClaim(ctx: AppContext, ownerId: string, wall: number): ReviewLease | undefined {
  return ctx.db.tx(() => {
    let state = ownerState(ctx, ownerId);
    if (!state.enabled) return;
    if (state.lease_id && state.review_deadline != null && wall >= state.review_deadline) {
      deferReview(ctx, ownerId, state.lease_id, wall);
      state = ownerState(ctx, ownerId);
    }
    if ((state.lease_until ?? 0) > wall) return;
    // A failed page remains pending. Only evidence arriving after the previous
    // claim can wake it early, including while the model was running.
    const latest = ctx.events.latestSeq(ownerId);
    const freshEvidence =
      state.failures > 0 &&
      latest > state.review_retry_seen_seq &&
      !!ctx.db.get(
        `SELECT 1 FROM domain_events WHERE owner_id=? AND seq>? AND ${reviewableEvent}
         AND type!='assistant.periods' LIMIT 1`,
        [ownerId, state.review_retry_seen_seq],
      );
    if (state.retry_at > wall && !freshEvidence) {
      if (latest > state.review_retry_seen_seq)
        ctx.db.run('UPDATE personal_agent_owners SET review_retry_seen_seq=? WHERE owner_id=?', [latest, ownerId]);
      return;
    }
    const now = ctx.clock.now();
    const page = ctx.events.since(ownerId, state.event_seq, reviewEventLimit);
    const through = page.at(-1)?.seq ?? state.event_seq;
    // A background delivery emits normal task invalidations for open clients. It must not
    // schedule a new model review of its own answer.
    const events = ctx.db.all<ReviewInput['events'][number]>(
      `SELECT seq,type,entity_type AS entityType,entity_id AS entityId,created_at AS createdAt FROM domain_events
       WHERE owner_id=? AND seq>? AND seq<=? AND ${reviewableEvent} ORDER BY seq`,
      [ownerId, state.event_seq, through],
    );
    if (!events.length && state.next_review_at > now) {
      if (through !== state.event_seq)
        ctx.db.run('UPDATE personal_agent_owners SET event_seq=? WHERE owner_id=?', [through, ownerId]);
      return;
    }
    for (const event of events) {
      if (!event.type.startsWith('assistant.') || event.type.startsWith('assistant.material.')) {
        for (const id of sourceTasks(ctx, ownerId, event)) noteEvidence(ctx, ownerId, id, event.seq);
      }
      if (event.type === 'assistant.material.ready' || event.type === 'assistant.material.unavailable') {
        ctx.db.run(
          `UPDATE personal_agent_tasks SET next_at=?,retry_at=0 WHERE owner_id=? AND task_id=? AND state='waiting' AND next_at IS NOT NULL`,
          [now, ownerId, event.entityId],
        );
      }
    }
    const id = randomUUID();
    ctx.db.run(
      `UPDATE personal_agent_owners SET lease_id=?,lease_until=?,review_deadline=?,review_retry_seen_seq=?,retry_at=0,failures=?
       WHERE owner_id=?`,
      [id, wall + leaseMs, wall + 5 * minute, latest, freshEvidence ? 0 : state.failures, ownerId],
    );
    // Bring a previously delivered task back into the bounded review context when
    // its latest revision cited the changed record, even after many newer tasks.
    const changedIds = JSON.stringify([...new Set(events.map((event) => event.entityId))]);
    const tasks = ctx.db.all<Assignment & { version: number }>(
      `WITH changed(id) AS (SELECT value FROM json_each(?)),
        related(id) AS (SELECT r.task_id FROM personal_agent_tasks prior
          JOIN personal_agent_revisions r ON r.id=(SELECT last.id FROM personal_agent_revisions last
            WHERE last.task_id=prior.task_id ORDER BY last.number DESC LIMIT 1)
          JOIN json_each(r.citations) link JOIN changed
          ON instr(replace(link.value->>'href','?','/')||'/', '/'||changed.id||'/')>0
          WHERE prior.owner_id=? AND substr(link.value->>'href',1,1)='/')
      SELECT a.*,t.version FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
      WHERE a.owner_id=? AND state NOT IN ('dismissed','skipped')
      ORDER BY (a.task_id IN changed OR a.task_id IN related) DESC,(state='queued') DESC,t.updated_at DESC LIMIT 32`,
      [changedIds, ownerId, ownerId],
    );
    const observations = ctx.db.all<ReviewInput['events'][number]>(
      `SELECT seq,type,entity_type AS entityType,entity_id AS entityId,created_at AS createdAt
      FROM domain_events WHERE owner_id=? AND type IN ('workbench.viewed','assistant.delegated') AND seq<=? ORDER BY seq DESC LIMIT 96`,
      [ownerId, through],
    );
    const previousSuggestions = ctx.db.all<{ key: string; state: Assignment['state'] }>(
      `SELECT substr(logical_key,6) AS key,state
      FROM personal_agent_tasks WHERE owner_id=? AND origin='habit' ORDER BY rowid DESC LIMIT 64`,
      [ownerId],
    );
    return {
      id,
      through,
      fences: new Map(
        tasks.map((t) => [t.task_id, { generation: t.execution_generation, version: t.version, state: t.state }]),
      ),
      input: {
        now,
        reason: events.length ? 'events' : 'review',
        events,
        observations,
        previousSuggestions,
        tasks: tasks.map((a) => assignmentContext(ctx, a)),
        preferences: preferences(ctx, ownerId),
      },
    };
  });
}

function applyReview(
  ctx: AppContext,
  ownerId: string,
  lease: ReviewLease,
  result: ReviewDecision,
  wallNow: () => number,
): void {
  ctx.db.tx(() => {
    const state = ownerState(ctx, ownerId);
    const wall = wallNow();
    if (
      !state.enabled ||
      state.lease_id !== lease.id ||
      (state.lease_until ?? 0) <= wall ||
      (state.review_deadline ?? 0) <= wall
    )
      return;
    const now = ctx.clock.now();
    const observations = new Set(
      lease.input.observations?.filter((e) => observationTypes.includes(e.type)).map((e) => e.seq),
    );
    for (const action of result.actions) {
      if (action.kind === 'preference') {
        const evidence = [...new Set(action.evidence.filter((seq) => observations.has(seq)))];
        if (evidence.length < 2) continue;
        ctx.db.run(
          `INSERT INTO personal_agent_preferences(owner_id,key,value,evidence,updated_at) VALUES(?,?,?,?,?)
          ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value,evidence=excluded.evidence,updated_at=excluded.updated_at
          WHERE personal_agent_preferences.dismissed=0`,
          [ownerId, action.key, action.value, JSON.stringify(evidence), now],
        );
        continue;
      }
      if (action.kind === 'suggest') {
        ensureAssignment(ctx, ownerId, action, { key: 'habit:' + action.key, kind: 'suggestion', origin: 'habit' });
        continue;
      }
      const events = lease.input.events.filter((e) => action.evidence?.includes(e.seq));
      const owners = new Set(events.flatMap((e) => sourceTasks(ctx, ownerId, e)));
      const target = action.taskId ?? (owners.size === 1 ? [...owners][0] : undefined);
      if (owners.size && (!target || !owners.has(target))) continue;
      let assigned = target ? findAssignment(ctx, ownerId, target) : undefined;
      // A model may revise its own deliverables. An ordinary existing task requires
      // task-module auto-execution permission before a background run can take it over.
      if (target && !assigned) {
        if (!ctx.db.get('SELECT 1 FROM tasks WHERE id=? AND owner_id=?', [target, ownerId])) continue;
        const permitted: unknown = JSON.parse(loadAiPrefsRow(ctx, ownerId).auto_execute_modules);
        if (!Array.isArray(permitted) || !permitted.includes('tasks')) {
          ensureAssignment(
            ctx,
            ownerId,
            { ...action, taskId: target },
            {
              key: 'adopt:' + target,
              kind: 'once',
              origin: 'discovery',
              priority: action.priority,
              needsConsent: true,
            },
          );
          continue;
        }
      }
      if (!assigned && !target)
        assigned = ctx.db.get<Assignment>('SELECT * FROM personal_agent_tasks WHERE owner_id=? AND logical_key=?', [
          ownerId,
          'discovery:' + action.key,
        ]);
      const existed = !!assigned;
      if (!assigned) {
        const id = ensureAssignment(
          ctx,
          ownerId,
          { ...action, taskId: target },
          {
            key: 'discovery:' + action.key,
            kind: 'once',
            origin: 'discovery',
            priority: action.priority,
          },
        );
        assigned = findAssignment(ctx, ownerId, id);
        // Stable discovery keys survive event replay. A completed result is revised
        // only when the model explicitly selects its actual task ID and new evidence.
        if (!target && assigned?.state !== 'queued') continue;
      }
      if (
        !assigned ||
        assigned.dispatch_after_seq > lease.through ||
        assigned.owner_priority_seq > lease.through ||
        (assigned.kind !== 'once' && assigned.kind !== 'period') ||
        ['paused', 'dismissed', 'suggested'].includes(assigned.state)
      )
        continue;
      if (assigned.kind === 'once' && assigned.anchor_at !== null && assigned.anchor_at > now) continue;
      if (assigned.state === 'waiting' && assigned.next_at === null) continue;
      const fence = lease.fences.get(assigned.task_id);
      if (
        assigned.state === 'running' ||
        (existed &&
          (!fence ||
            fence.generation !== assigned.execution_generation ||
            fence.state !== assigned.state ||
            fence.version !== getTaskRow(ctx, ownerId, assigned.task_id).version))
      )
        continue;
      rememberSources(ctx, assigned.task_id, events);
      for (const e of events) noteEvidence(ctx, ownerId, assigned.task_id, e.seq);
      if (['done', 'skipped'].includes(assigned.state) && (!target || !lease.input.events.length)) continue;
      if (existed && !target && assigned.state !== 'queued') continue;
      ctx.db.run(
        `UPDATE personal_agent_tasks SET priority=CASE WHEN owner_priority_seq>0 THEN priority ELSE ? END,
          next_at=?,state='queued',reason=?,retry_at=0,lease_id=NULL,lease_until=NULL WHERE task_id=?`,
        [action.priority, now, action.instruction, assigned.task_id],
      );
    }
    ctx.db.run(
      `UPDATE personal_agent_owners SET event_seq=?,last_review_at=?,next_review_at=?,lease_id=NULL,lease_until=NULL,review_deadline=NULL,retry_at=0,failures=0
      WHERE owner_id=? AND lease_id=?`,
      [lease.through, now, boundedNext(now, result.nextReviewAt), ownerId, lease.id],
    );
  });
}

function claimTask(ctx: AppContext, ownerId: string, wall: number, slots: number): TaskLease | undefined {
  return ctx.db.tx(() => {
    const now = ctx.clock.now();
    const active = ctx.db.get<{ n: number }>(
      `SELECT COUNT(*) n FROM personal_agent_tasks WHERE owner_id=? AND state='running' AND lease_until>?`,
      [ownerId, wall],
    )!.n;
    if (active >= slots) return;
    const id = randomUUID();
    const task = ctx.db.get<Assignment>(
      `UPDATE personal_agent_tasks SET state='running',lease_id=?,lease_until=?,execution_generation=execution_generation+1,
      order_until=NULL,claimed_through=? WHERE task_id=(
      SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind IN ('once','period') AND retry_at<=?
      AND (kind!='once' OR anchor_at IS NULL OR anchor_at<=?)
      AND (state='running' OR order_until<=? OR EXISTS(SELECT 1 FROM personal_agent_owners o
           WHERE o.owner_id=personal_agent_tasks.owner_id AND (o.event_seq>=dispatch_after_seq OR o.retry_at>?)))
      AND ((state IN ('queued','waiting') AND next_at<=?) OR (state='running' AND lease_until<=?))
      ORDER BY owner_priority_seq DESC, priority DESC, next_at, rowid LIMIT 1) RETURNING *`,
      [id, wall + leaseMs, ctx.events.latestSeq(ownerId), ownerId, wall, now, wall, wall, now, wall],
    );
    if (task)
      return {
        id,
        task,
        version: getTaskRow(ctx, ownerId, task.task_id).version,
        revisionNumber: ctx.db.get<{ n: number }>(
          'SELECT COALESCE(MAX(number),0) n FROM personal_agent_revisions WHERE task_id=?',
          [task.task_id],
        )!.n,
        eventSeq: ctx.events.latestSeq(ownerId),
      };
  });
}

function finishTask(ctx: AppContext, lease: TaskLease, output: ExecutionDecision, wallNow: () => number, guardDecision?: () => void): void {
  const a = lease.task,
    now = ctx.clock.now();
  ctx.db.tx(() => {
    const current = findAssignment(ctx, a.owner_id, a.task_id);
    if (
      current?.lease_id !== lease.id ||
      (current.lease_until ?? 0) <= wallNow() ||
      current.execution_generation !== a.execution_generation ||
      !ownerState(ctx, a.owner_id).enabled ||
      !loadAiPrefsRow(ctx, a.owner_id).enabled
    )
      return;
    const task = getTaskRow(ctx, a.owner_id, a.task_id);
    const citations = output.kind === 'deliver' ? output.citations
      : output.kind === 'wait' && output.draft ? output.draft.citations : undefined;
    const stale = task.version !== lease.version || (citations !== undefined &&
      (current.evidence_seq > lease.eventSeq || hasNewEvidence(ctx, a.owner_id, a.task_id, lease.eventSeq, citations)));
    if (!stale) guardDecision?.();
    if ((output.kind === 'deliver' || output.kind === 'skip') && !stale) {
      const status = deliveryStatus(ctx, a.owner_id, a.task_id);
      const decision = status.decisions.find((d) => !d.answered);
      const missing = artifactProblem(ctx, a.owner_id, a.task_id, output.kind === 'deliver' ? output.runIds : [], true);
      if (decision) {
        const candidate =
          output.kind === 'deliver' && !artifactProblem(ctx, a.owner_id, a.task_id, output.runIds, false)
            ? { body: output.body, citations: output.citations, runIds: output.runIds }
            : undefined;
        output = {
          kind: 'wait',
          reason: decision.question,
          decisionKey: decision.key,
          needsOwner: true,
          nextCheckAt: now,
          draft: candidate && readableDraft(ctx, a.owner_id, candidate) ? candidate : undefined,
        };
      } else if (missing || (output.kind === 'skip' && status.decisions.length))
        output = {
          kind: 'wait',
          reason: missing ?? '本人决定已记录，请按本版要求交回成果。',
          nextCheckAt: now + 15 * minute,
        };
    }
    let state: Assignment['state'] = 'done',
      nextAt: number | null = null,
      reason = '',
      question: string | null = null;
    if (stale) {
      state = 'queued';
      nextAt = now;
      reason = '待办在运行期间发生变化，请根据最新内容继续。';
    } else if (output.kind === 'deliver') {
      publish(ctx, a, output);
    } else if (output.kind === 'action') {
      const effect = requestEffect(ctx, a, output);
      reason = effect.reason;
      state = 'waiting';
      if (effect.pending)
        enqueueNotice(ctx, a.owner_id, a.task_id, 'effect:' + effect.id, '待办里有一项操作等你确认。');
      else nextAt = effect.alreadySeen ? boundedNext(now, now + 15 * minute) : now;
    } else if (output.kind === 'skip' && (a.kind === 'period' || a.origin === 'discovery')) {
      state = 'skipped';
      reason = output.reason;
      if (!task.completed) patchTask(ctx, a.owner_id, a.task_id, { completed: true }, task.version, 'personal_agent');
    } else if (output.kind === 'wait' && output.needsOwner) {
      state = 'waiting';
      const pending = recordQuestion(ctx, a.owner_id, a.task_id, output.reason, output.decisionKey, output.draft);
      reason = question = pending.question;
      enqueueNotice(ctx, a.owner_id, a.task_id, 'question:' + pending.id, '助手需要你补充这条待办的信息。');
    } else {
      state = 'waiting';
      reason = output.reason;
      const materialArrived = ctx.db.get(
        `SELECT 1 FROM domain_events WHERE owner_id=? AND entity_id=? AND seq>?
        AND type IN ('assistant.material.ready','assistant.material.unavailable') LIMIT 1`,
        [a.owner_id, a.task_id, lease.eventSeq],
      );
      nextAt = materialArrived
        ? now
        : boundedNext(now, output.kind === 'wait' ? output.nextCheckAt : now + 60 * minute);
    }
    const finished = state === 'done' || state === 'skipped';
    ctx.db.run(
      `UPDATE personal_agent_tasks SET state=?,next_at=?,reason=?,question=?,lease_id=NULL,lease_until=NULL,retry_at=0,failures=0,
        owner_priority_seq=CASE WHEN ? THEN 0 ELSE owner_priority_seq END,
        revision_instruction=CASE WHEN ? THEN NULL ELSE revision_instruction END WHERE task_id=? AND lease_id=?`,
      [state, nextAt, reason, question, finished, finished, a.task_id, lease.id],
    );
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
    work: (signal: AbortSignal, assertActive: () => void) => Promise<void>,
  ): void {
    const ctx = this.ctx,
      controller = new AbortController();
    this.controllers.add(controller);
    const deadline = this.now() + 5 * minute;
    const timeout = setTimeout(() => controller.abort(), 5 * minute);
    const table = taskId ? 'personal_agent_tasks' : 'personal_agent_owners';
    const key = taskId ? 'task_id' : 'owner_id';
    const heartbeat = setInterval(() => {
      try {
        const wall = this.now();
        if (wall >= deadline) return controller.abort();
        const current = ctx.db.run(
          'UPDATE ' + table + ' SET lease_until=? WHERE ' + key + '=? AND lease_id=? AND lease_until>?',
          [Math.min(wall + leaseMs, deadline), taskId ?? ownerId, id, wall],
        );
        if (!current.changes) controller.abort();
      } catch {
        controller.abort();
      }
    }, leaseMs / 3);
    const assertActive = () => {
      if (this.now() >= deadline) controller.abort();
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
    const interrupted = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(new Error('lease interrupted')), { once: true }),
    );
    const promise = Promise.race([work(controller.signal, assertActive), interrupted])
      .catch(() => {
        // Provider errors can include prompts or keys. Persist only a recovery reason.
        if (!taskId) return deferReview(ctx, ownerId, id, this.now());
        const row = ctx.db.get<{ failures: number }>(
          'SELECT failures FROM personal_agent_tasks WHERE task_id=? AND lease_id=?',
          [taskId, id],
        );
        if (row)
          ctx.db.run(
            `UPDATE personal_agent_tasks SET lease_id=NULL,lease_until=NULL,failures=failures+1,retry_at=?,
             state='waiting',reason='本轮未完成，稍后重试。',next_at=? WHERE task_id=? AND lease_id=?`,
            [this.now() + retryDelay(row.failures, 15 * minute), ctx.clock.now(), taskId, id],
          );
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
      if (!s.enabled || loadAiPrefsRow(ctx, owner).enabled !== 1) continue;
      const now = ctx.clock.now();
      reconcileEffects(ctx, owner);
      const due = ctx.db.get(
        `SELECT 1 FROM personal_agent_tasks WHERE owner_id=? AND ((state IN ('queued','waiting') AND next_at<=? AND retry_at<=?) OR (state='running' AND lease_until<=?)) LIMIT 1`,
        [owner, now, wall, wall],
      );
      if (!due && s.next_review_at > now && ctx.events.latestSeq(owner) <= s.event_seq) continue;
      if (due) openPeriods(ctx, owner, now);
      if (this.options.ready && !this.options.ready(owner)) continue;
      if (due) openOrderingWindow(ctx, owner, now, wall, s.event_seq);
      const review = reviewClaim(ctx, owner, wall);
      if (review) {
        count++;
        this.launch(owner, review.id, null, async (signal, assertActive) => {
          const decision = ReviewDecisionSchema.parse(
            await this.driver.review(owner, { ...review.input, assertActive }, signal),
          );
          assertActive();
          applyReview(ctx, owner, review, decision, () => this.now());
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
        this.launch(owner, claim.id, a.task_id, async (signal, assertActive) => {
          let guardDecision: (() => void) | undefined;
          const input = {
            now: ctx.clock.now(),
            task: assignmentContext(ctx, a),
            preferences: preferences(ctx, owner),
            periodAt: a.period_at,
            reason: a.reason,
            guardDecision: (check: () => void) => {
              guardDecision = check;
            },
            progressLease: {
              id: claim.id,
              taskVersion: claim.version,
              revisionNumber: claim.revisionNumber,
              wallNow: () => this.now(),
            },
            assertActive,
          };
          // The owner can resolve ambiguous file counts and formats before any provider call.
          const clarification = deliveryStatus(ctx, owner, a.task_id).decisions.find(
            (d) => !d.answered && /^(?:formats|count)\d+$/.test(d.key),
          );
          const decision: ExecutionDecision = clarification
            ? {
                kind: 'wait',
                needsOwner: true,
                decisionKey: clarification.key,
                reason: clarification.question,
                nextCheckAt: input.now,
              }
            : ExecutionDecisionSchema.parse(await this.driver.execute(owner, input, signal));
          assertActive();
          if (decision.kind === 'deliver' && decision.runIds.length) {
            if (!this.options.validateRuns) throw new Error('material store unavailable');
            this.options.validateRuns(ctx, owner, a.task_id, decision.runIds);
          }
          finishTask(ctx, claim, decision, () => this.now(), guardDecision);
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
      if (!this.active.size) continue;
      const wall = this.now();
      const next = this.ctx.db.get<{ at: number | null }>(
        'SELECT MIN(order_until) at FROM personal_agent_tasks WHERE order_until>?',
        [wall],
      )?.at;
      let wake: NodeJS.Timeout | undefined;
      try {
        const active = [...this.active];
        if (next != null)
          active.push(
            new Promise((resolve) => {
              wake = setTimeout(resolve, next - wall);
            }),
          );
        await Promise.race(active);
      } finally {
        clearTimeout(wake);
      }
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
