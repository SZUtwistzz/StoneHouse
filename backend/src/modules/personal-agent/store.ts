import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import {
  amendContract,
  answerQuestion,
  freezeContract,
  inferRequirements,
  openQuestion,
  readContract,
  readableDraft,
} from './delivery-contract.js';
import type { Requirements } from './delivery-requirements.js';
import { taskEffects } from './effects.js';
import { reviewTaskText } from '../tasks/model-privacy.js';
import { canComparePrivateCommunications, protectedInput } from './pi-guard.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts } from '../../platform/time.js';
import { createTask, getTaskRow, patchTask } from '../tasks/service.js';
import type { z } from 'zod';
import { Delegation } from './protocol.js';
import type {
  AssignmentContext,
  AssignmentAction,
  AssignmentView,
  Cadence,
  ExecutionDecision,
  Kind,
  Origin,
  State,
} from './protocol.js';

export interface Assignment {
  task_id: string;
  owner_id: string;
  logical_key: string;
  kind: Kind;
  origin: Origin;
  state: State;
  instruction: string;
  reason: string;
  question: string | null;
  clarification: string | null;
  revision_instruction: string | null;
  private_input: number;
  priority: number;
  owner_priority_seq: number;
  dispatch_after_seq: number;
  execution_generation: number;
  evidence_seq: number;
  received_revision_number: number;
  discovery_opened_at: number | null;
  parent_id: string | null;
  period_at: number | null;
  cadence: string | null;
  anchor_at: number | null;
  period_index: number;
  next_at: number | null;
  lease_id: string | null;
  lease_until: number | null;
  retry_at: number;
  failures: number;
}
export interface OwnerState {
  owner_id: string;
  enabled: number;
  event_seq: number;
  review_retry_seen_seq: number;
  review_deadline: number | null;
  next_review_at: number;
  last_review_at: number | null;
  last_worker_at: number | null;
  lease_id: string | null;
  lease_until: number | null;
  retry_at: number;
  failures: number;
}
export function ownerState(ctx: AppContext, ownerId: string): OwnerState {
  const current = ctx.db.get<OwnerState>('SELECT * FROM personal_agent_owners WHERE owner_id=?', [ownerId]);
  if (current) return current;
  ctx.db.run('INSERT OR IGNORE INTO personal_agent_owners(owner_id,next_review_at) VALUES(?,?)', [
    ownerId,
    ctx.clock.now(),
  ]);
  return ctx.db.get<OwnerState>('SELECT * FROM personal_agent_owners WHERE owner_id=?', [ownerId])!;
}
export function notifyChange(ctx: AppContext, ownerId: string, taskId: string): void {
  ctx.events.record(ownerId, 'assistant.updated', 'task', taskId);
}
export function findAssignment(ctx: AppContext, ownerId: string, id: string): Assignment | undefined {
  return ctx.db.get<Assignment>('SELECT * FROM personal_agent_tasks WHERE owner_id=? AND task_id=?', [ownerId, id]);
}
export function preferences(ctx: AppContext, ownerId: string) {
  return ctx.db.all<{ key: string; value: string }>(
    'SELECT key,value FROM personal_agent_preferences WHERE owner_id=? AND dismissed=0 ORDER BY updated_at DESC LIMIT 64',
    [ownerId],
  );
}
export function assignmentContext(ctx: AppContext, row: Assignment): AssignmentContext {
  const t = getTaskRow(ctx, row.owner_id, row.task_id);
  const last = ctx.db.get<{ body: string; citations: string }>(
    'SELECT body,citations FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC LIMIT 1',
    [row.task_id],
  );
  const retained = readContract(ctx, row.owner_id, row.task_id).draft;
  const draft = retained && readableDraft(ctx, row.owner_id, retained) ? retained : null;
  const instruction = [
    row.instruction,
    row.clarification && '主人补充：' + row.clarification,
    row.revision_instruction && '主人要求修订原成果：' + row.revision_instruction,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    id: t.id,
    title: t.title,
    instruction,
    kind: row.kind,
    state: row.state,
    origin: row.origin,
    priority: row.priority,
    logicalKey:
      row.origin === 'discovery' || row.origin === 'habit'
        ? row.logical_key.replace(/^(?:discovery|habit):/, '')
        : undefined,
    priorSources: draft
      ? draft.citations.map((c) => c.href)
      : last
        ? (JSON.parse(last.citations) as { href: string }[]).map((c) => c.href)
        : [],
    // An explicit edit can target the final paragraph. Keep ordinary background reviews bounded.
    lastResult: (draft?.body ?? last?.body)?.slice(0, row.revision_instruction || draft ? 40000 : 2000) ?? null,
  };
}
export function listSuggestions(ctx: AppContext, ownerId: string) {
  return ctx.db.all<{ id: string; title: string }>(
    `SELECT t.id,t.title FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
    WHERE a.owner_id=? AND a.state='suggested' ORDER BY t.created_at DESC`,
    [ownerId],
  );
}
type AssignmentOptions = {
  key: string;
  kind: Kind;
  origin: Origin;
  parentId?: string;
  periodAt?: number;
  priority?: number;
  needsConsent?: boolean;
};
export function ensureAssignment(
  ctx: AppContext,
  ownerId: string,
  body: z.infer<typeof Delegation>,
  options: AssignmentOptions,
): string {
  return ctx.db.tx(() => {
    const existing = ctx.db.get<{ task_id: string }>(
      'SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND logical_key=?',
      [ownerId, options.key],
    );
    if (existing) return existing.task_id;
    const id = body.taskId
      ? getTaskRow(ctx, ownerId, body.taskId).id
      : createTask(
          ctx,
          ownerId,
          {
            title: body.title,
            notes: '',
            dueAt: null,
            reminderOffsetMinutes: null,
          },
          'personal_agent',
          options.origin !== 'user' &&
            (!options.parentId || !findAssignment(ctx, ownerId, options.parentId)?.private_input),
        ).id;
    const current = findAssignment(ctx, ownerId, id);
    if (current) return id;
    const now = ctx.clock.now();
    const state: State =
      options.kind === 'suggestion' || options.needsConsent
        ? 'suggested'
        : options.kind === 'standing'
          ? 'waiting'
          : 'queued';
    const next = body.firstAt ?? now;
    ctx.db.run(
      `INSERT INTO personal_agent_tasks(task_id,owner_id,logical_key,kind,origin,state,instruction,priority,
      parent_id,period_at,cadence,anchor_at,next_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        ownerId,
        options.key,
        options.kind,
        options.origin,
        state,
        body.instruction,
        options.priority ?? 50,
        options.parentId,
        options.periodAt,
        body.cadence ? JSON.stringify(body.cadence) : null,
        body.cadence || body.firstAt !== undefined ? next : null,
        next,
      ],
    );
    freezeContract(
      ctx,
      id,
      body.requirements ??
        (options.parentId
          ? readContract(ctx, ownerId, options.parentId).requirements
          : inferRequirements(body.instruction)),
    );
    if (options.kind === 'suggestion')
      enqueueNotice(ctx, ownerId, id, 'suggestion:' + id, '有一项长期委托建议，等你决定。');
    if (options.needsConsent) enqueueNotice(ctx, ownerId, id, 'adopt:' + id, '待办里有一项操作等你确认。');
    else if (options.origin === 'discovery')
      enqueueNotice(ctx, ownerId, id, 'discovery:' + id, '助手发现了一件值得处理的事。');
    notifyChange(ctx, ownerId, id);
    return id;
  });
}
export function delegate(ctx: AppContext, ownerId: string, body: z.infer<typeof Delegation>): string {
  return ctx.db.tx(() => {
    ownerState(ctx, ownerId);
    if (body.taskId && findAssignment(ctx, ownerId, body.taskId))
      throw Errors.conflict('ALREADY_DELEGATED', '这条待办已经交给助手。');
    const id = ensureAssignment(ctx, ownerId, body, {
      key: 'user:' + newId('req'),
      kind: body.cadence ? 'standing' : 'once',
      origin: 'user',
    });
    const task = getTaskRow(ctx, ownerId, id);
    // Old workbench tasks predate the per-version review table. Certify their exact
    // current title/notes while the owner-facing process still has the chat volume.
    if (body.taskId) reviewTaskText(ctx, ownerId, id);
    const privateInput =
      !canComparePrivateCommunications(ctx, ownerId) ||
      [
        task.title,
        task.notes,
        body.instruction,
        ...(body.requirements ? [JSON.stringify(body.requirements)] : []),
      ].some((value) => value && protectedInput(ctx, ownerId, value));
    ctx.events.record(ownerId, 'assistant.delegated', 'task', id);
    ctx.db.run('UPDATE personal_agent_tasks SET dispatch_after_seq=?,private_input=? WHERE task_id=?', [
      ctx.events.latestSeq(ownerId),
      privateInput ? 1 : 0,
      id,
    ]);
    return id;
  });
}
export function assignmentDetail(ctx: AppContext, ownerId: string, id: string): z.infer<typeof AssignmentView> | null {
  const t = getTaskRow(ctx, ownerId, id);
  const a = findAssignment(ctx, ownerId, id);
  if (!a) return null;
  const children = ctx.db.all<{ id: string; title: string; state: State; periodAt: number | null }>(
    `SELECT t.id,t.title,a.state,a.period_at AS periodAt
    FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id WHERE a.parent_id=? AND a.owner_id=? ORDER BY a.period_at DESC`,
    [id, ownerId],
  );
  const revisions = ctx.db
    .all<{
      id: string;
      number: number;
      body: string;
      citations: string;
      run_ids: string;
      created_at: number;
    }>('SELECT * FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC', [id])
    .map((r) => ({
      id: r.id,
      number: r.number,
      body: r.body,
      citations: JSON.parse(r.citations),
      runIds: JSON.parse(r.run_ids),
      createdAt: r.created_at,
    }));
  const contract = readContract(ctx, ownerId, id);
  const pending = openQuestion(ctx, id, contract.version);
  return {
    id,
    title: t.title,
    deliveryVersion: contract.version,
    draft: contract.draft && readableDraft(ctx, ownerId, contract.draft) ? contract.draft : null,
    questionId: pending?.id ?? null,
    instruction: a.instruction,
    kind: a.kind,
    state: a.state,
    origin: a.origin,
    receivedRevisionNumber: a.received_revision_number,
    discoveryOpened: a.discovery_opened_at !== null,
    parentId: a.parent_id,
    periodAt: a.period_at,
    nextAt: a.next_at,
    reason: a.reason,
    question: a.question,
    cadence: a.cadence ? JSON.parse(a.cadence) : null,
    children,
    actions: taskEffects(ctx, ownerId, id),
    revisions,
  };
}
export function clarifyAssignment(
  ctx: AppContext,
  ownerId: string,
  id: string,
  answer: string,
  questionId?: string,
  viaHttp = false,
): void {
  ctx.db.tx(() => {
    const a = findAssignment(ctx, ownerId, id);
    if (!a) throw Errors.notFound('助手委托');
    if (a.state !== 'waiting' || !a.question) throw Errors.conflict('CLARIFICATION_STATE', '请刷新待办查看当前问题。');
    answerQuestion(ctx, ownerId, id, answer, questionId, viaHttp);
    const clarification = [a.clarification, [a.question, answer].join('\n')].filter(Boolean).join('\n').slice(-6000);
    const blocked =
      a.private_input || !canComparePrivateCommunications(ctx, ownerId) || protectedInput(ctx, ownerId, answer);
    ctx.db.run(
      `UPDATE personal_agent_tasks SET clarification=?,private_input=?,question=NULL,state='queued',
      next_at=?,retry_at=0,failures=0,reason='主人已补充本次委托的信息。' WHERE task_id=?`,
      [clarification, blocked ? 1 : 0, ctx.clock.now(), id],
    );
    ctx.events.record(ownerId, 'assistant.clarified', 'task', id);
    notifyChange(ctx, ownerId, id);
  });
}
export function changeAssignment(
  ctx: AppContext,
  ownerId: string,
  id: string,
  action: z.infer<typeof AssignmentAction>,
): void {
  if (action === 'prioritize') return prioritizeAssignment(ctx, ownerId, id);
  ctx.db.tx(() => {
    const a = findAssignment(ctx, ownerId, id);
    if (!a) throw Errors.notFound('助手委托');
    let kind = a.kind,
      state: State,
      nextAt: number | null = a.next_at;
    const now = ctx.clock.now();
    if (action === 'accept' && a.kind === 'suggestion' && a.state === 'suggested') {
      kind = 'standing';
      state = 'waiting';
    } else if (action === 'accept' && a.kind === 'once' && a.state === 'suggested') {
      state = 'queued';
      nextAt = now;
    } else if (action === 'dismiss' && a.state === 'suggested') {
      state = 'dismissed';
      nextAt = null;
    } else if (action === 'pause' && ['queued', 'waiting', 'running'].includes(a.state)) state = 'paused';
    else if (action === 'resume' && a.state === 'paused') {
      state = kind === 'standing' || a.question || a.next_at === null ? 'waiting' : 'queued';
      if (state === 'queued') nextAt = now;
    } else if (
      action === 'retry' &&
      (kind === 'once' || kind === 'period') &&
      ['waiting', 'done', 'skipped'].includes(a.state) &&
      !a.question &&
      !(a.state === 'waiting' && a.next_at === null)
    ) {
      state = 'queued';
      nextAt = now;
    } else throw Errors.conflict('ASSIGNMENT_STATE', '当前委托状态不支持这个操作。');
    ctx.db.run(
      `UPDATE personal_agent_tasks SET kind=?,state=?,next_at=?,lease_id=NULL,lease_until=NULL,reason='',retry_at=0,failures=0 WHERE task_id=?`,
      [kind, state, nextAt, id],
    );
    if (state === 'dismissed' && a.kind === 'suggestion')
      patchTask(ctx, ownerId, id, { completed: true }, null, 'personal_agent');
    notifyChange(ctx, ownerId, id);
  });
}

function concreteAssignment(ctx: AppContext, ownerId: string, id: string): Assignment {
  const a = findAssignment(ctx, ownerId, id);
  if (!a) throw Errors.notFound('助手委托');
  if ((a.kind !== 'once' && a.kind !== 'period') || a.state === 'suggested' || a.state === 'dismissed') {
    throw Errors.conflict('ASSIGNMENT_STATE', '请选择已经交办的单次或具体某一期委托。');
  }
  return a;
}

function waitingForOwner(a: Assignment): boolean {
  return a.question !== null || (a.state === 'waiting' && a.next_at === null);
}

export function prioritizeAssignment(ctx: AppContext, ownerId: string, id: string): void {
  ctx.db.tx(() => {
    const a = concreteAssignment(ctx, ownerId, id);
    if (a.state === 'done' || a.state === 'skipped') {
      throw Errors.conflict('ASSIGNMENT_STATE', '这次委托已结束，可以提出修订要求。');
    }
    // Preserve an active execution, an explicit start time and owner decisions still due.
    const queue = (a.state === 'queued' || a.state === 'waiting') && !waitingForOwner(a);
    notifyChange(ctx, ownerId, id);
    ctx.db.run(
      `UPDATE personal_agent_tasks SET priority=100,owner_priority_seq=?,state=?,next_at=?,retry_at=CASE WHEN ? THEN 0 ELSE retry_at END
       WHERE owner_id=? AND task_id=?`,
      [
        ctx.events.latestSeq(ownerId),
        queue ? 'queued' : a.state,
        queue ? Math.max(ctx.clock.now(), a.anchor_at ?? 0) : a.next_at,
        queue,
        ownerId,
        id,
      ],
    );
  });
}

export function amendAssignment(
  ctx: AppContext,
  ownerId: string,
  id: string,
  instruction: string,
  requirements?: Requirements,
  expectedVersion?: number,
): void {
  ctx.db.tx(() => {
    const a = concreteAssignment(ctx, ownerId, id);
    const parsed = Delegation.shape.instruction.safeParse(instruction);
    if (!parsed.success) throw Errors.validation('请输入 1 至 5000 字的修订要求。');
    const text = parsed.data;
    const previous = readContract(ctx, ownerId, id);
    if (expectedVersion !== undefined && expectedVersion !== previous.version)
      throw Errors.conflict('DELIVERY_VERSION_CHANGED', '委托已经修订，请查看当前版本。');
    if (!requirements && (a.revision_instruction === text || a.revision_instruction?.endsWith('\n' + text))) return;
    const priorQuestion = openQuestion(ctx, id, previous.version);
    const pending = amendContract(ctx, ownerId, id, text, requirements);
    const question = priorQuestion ? (pending ?? null) : a.question;
    const revision = [a.revision_instruction, text].filter(Boolean).join('\n');
    const blocked =
      a.private_input ||
      !canComparePrivateCommunications(ctx, ownerId) ||
      protectedInput(ctx, ownerId, text) ||
      (requirements && protectedInput(ctx, ownerId, JSON.stringify(requirements)));
    const hold = a.state === 'paused' || (priorQuestion ? !!question : waitingForOwner(a));
    notifyChange(ctx, ownerId, id);
    ctx.db.run(
      `UPDATE personal_agent_tasks SET revision_instruction=?,private_input=?,question=?,state=?,next_at=?,reason=?,dispatch_after_seq=?,
        lease_id=NULL,lease_until=NULL,retry_at=0,failures=0 WHERE owner_id=? AND task_id=?`,
      [
        revision,
        !!blocked,
        question,
        hold ? a.state : 'queued',
        hold ? a.next_at : Math.max(ctx.clock.now(), a.anchor_at ?? 0),
        hold ? a.reason : '主人已提出修订要求。',
        ctx.events.latestSeq(ownerId),
        ownerId,
        id,
      ],
    );
  });
}

export function enqueueNotice(ctx: AppContext, ownerId: string, task: string, key: string, message: string): void {
  const id = createHash('sha256')
    .update(JSON.stringify([ownerId, key]))
    .digest('hex');
  ctx.db.run('INSERT OR IGNORE INTO personal_agent_outbox(id,owner_id,task_id,message,created_at) VALUES(?,?,?,?,?)', [
    id,
    ownerId,
    task,
    message,
    ctx.clock.now(),
  ]);
}
export function publish(ctx: AppContext, a: Assignment, output: Extract<ExecutionDecision, { kind: 'deliver' }>): void {
  const id = a.task_id;
  ctx.db.run('UPDATE personal_agent_delivery_contracts SET draft=NULL WHERE task_id=?', [id]);
  const hash = createHash('sha256')
    .update(JSON.stringify([output.body, output.citations, output.runIds]))
    .digest('hex');
  const prev = ctx.db.get<{ digest: string; number: number }>(
    'SELECT digest,number FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC LIMIT 1',
    [id],
  );
  if (prev?.digest !== hash) {
    const revision = newId('rev');
    ctx.db.run(
      `INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at,changes_next_action)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [
        revision,
        id,
        (prev?.number ?? 0) + 1,
        output.body,
        JSON.stringify(output.citations),
        JSON.stringify(output.runIds),
        hash,
        ctx.clock.now(),
        output.changesNextAction === true,
      ],
    );
    if (!prev || output.changesNextAction === true)
      enqueueNotice(
        ctx,
        a.owner_id,
        id,
        'revision:' + revision,
        prev ? '原待办的成果已修订。' : '助手已把成果放回你的待办。',
      );
  }
  const t = getTaskRow(ctx, a.owner_id, id);
  if (!t.completed) patchTask(ctx, a.owner_id, id, { completed: true }, t.version, 'personal_agent');
  ctx.search.upsert(
    a.owner_id,
    'task',
    id,
    t.title,
    [t.notes, output.body, ...output.citations.map((c) => c.label)].join(' '),
  );
}
export function periodTime(anchor: number, cadence: Cadence, index: number): number {
  const count = cadence.every * index;
  if (cadence.unit !== 'month') return anchor + count * (cadence.unit === 'week' ? 7 : 1) * 86_400_000;
  const offset = 8 * 3_600_000;
  const date = new Date(anchor + offset);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + count);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.getTime() - offset;
}
export function openPeriods(ctx: AppContext, ownerId: string, now: number): void {
  ctx.db.tx(() => {
    const parents = ctx.db.all<Assignment>(
      `SELECT * FROM personal_agent_tasks WHERE owner_id=? AND kind='standing' AND state='waiting' AND next_at<=? ORDER BY next_at LIMIT 16`,
      [ownerId, now],
    );
    for (const parent of parents) {
      const openedIds: string[] = [];
      let index = parent.period_index,
        at = parent.next_at!;
      const cadence: Cadence = JSON.parse(parent.cadence!);
      const title = getTaskRow(ctx, ownerId, parent.task_id).title;
      for (let opened = 0; at <= now && opened < 12; opened++) {
        const periodTitle = title.slice(0, 180) + ' · ' + bjParts(at).date;
        openedIds.push(
          ensureAssignment(
            ctx,
            ownerId,
            { title: periodTitle, instruction: parent.instruction },
            {
              key: 'period:' + parent.task_id + ':' + at,
              kind: 'period',
              origin: 'period',
              parentId: parent.task_id,
              periodAt: at,
            },
          ),
        );
        at = periodTime(parent.anchor_at!, cadence, ++index);
      }
      ctx.events.record(ownerId, 'assistant.periods', 'task', parent.task_id);
      const seq = ctx.events.latestSeq(ownerId);
      for (const id of openedIds)
        ctx.db.run('UPDATE personal_agent_tasks SET dispatch_after_seq=?,private_input=? WHERE task_id=?', [
          seq,
          parent.private_input,
          id,
        ]);
      ctx.db.run('UPDATE personal_agent_tasks SET next_at=?,period_index=? WHERE task_id=?', [
        at,
        index,
        parent.task_id,
      ]);
      notifyChange(ctx, ownerId, parent.task_id);
    }
  });
}
