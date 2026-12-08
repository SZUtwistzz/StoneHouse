import { armWatchdog } from './watchdog.js';
import { publicResearch } from './pi-web.js';
import { enqueueTaskNotice } from './quiet.js';
import { suggestAssignment } from './suggestions.js';
import type { SourceRef } from '../ai/source-access.js';
import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { taskEffects } from './effects.js';
import { reviewTaskText } from '../tasks/model-privacy.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts } from '../../platform/time.js';
import { recordDreamFeedback } from './dream-evidence.js';
import { createTask, getTaskRow, patchTask } from '../tasks/service.js';
import type { z } from 'zod';
import { indexSources, retainedRevision, retentionStatus, type RetainedRevisionRow } from '../ai/source-retention.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import { blockCitations, DeliverableBlocks, readBlocks } from './deliverables.js';
import { checkedItems } from './checklist.js';
import { candidateView, cancelCandidateForAmendment, hasCancelledCandidate } from './candidates.js';
import { Delegation, TaskCheckpoint } from './protocol.js';
import { computeNextRoutineAt, RoutineScheduleSchema } from './routines.js';
import { emitProactiveTurn } from './stream-projector.js';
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
  watch_event: string | null;
  watch_since_seq: number;
  watch_started_at: number | null;
  watch_event_seq: number | null;
  timeout_at: number | null;
  timeout_action: import('./protocol.js').TimeoutAction | null;
  instruction_source_refs: string;
  source_title: string | null;
  owner_public_instruction: string | null;
  private_wait_reason: string | null;
  wait_source_refs: string;
  working_notes: string | null;
  working_note_refs: string;
  progress_json?: string | null;
  owner_id: string;
  logical_key: string;
  kind: Kind;
  origin: Origin;
  state: State;
  instruction: string;
  reason: string;
  question: string | null;
  awaiting_effect_id: string | null;
  clarification: string | null;
  revision_instruction: string | null;
  private_input: number;
  priority: number;
  owner_priority_seq: number;
  dispatch_after_seq: number;
  received_revision_number: number;
  discovery_opened_at: number | null;
  parent_id: string | null;
  period_at: number | null;
  cadence: string | null;
  routine_schedule?: string | null;
  quiet_if_unchanged?: number;
  anchor_at: number | null;
  period_index: number;
  next_at: number | null;
  lease_id: string | null;
  lease_until: number | null;
  failures: number;
  needs_attention: number;
}
export interface OwnerState {
  owner_id: string;
  enabled: number;
  event_seq: number;
  next_review_at: number;
  last_review_at: number | null;
  last_worker_at: number | null;
  lease_id: string | null;
  lease_until: number | null;
  retry_at: number;
  failures: number;
  needs_attention: number;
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
export function displayAssignmentState(a: Pick<Assignment, 'state' | 'watch_event_seq' | 'lease_id'>): State {
  return a.state === 'waiting' && a.watch_event_seq !== null && a.lease_id !== null ? 'running' : a.state;
}
export function preferences(ctx: AppContext, ownerId: string) {
  return ctx.db.all<{ key: string; value: string; source_refs: string }>(
    'SELECT key,value,source_refs FROM personal_agent_preferences WHERE owner_id=? AND dismissed=0 ORDER BY updated_at DESC LIMIT 64',
    [ownerId],
  ).flatMap(({ key, value, source_refs }) => {
    const sourceRefs = JSON.parse(source_refs) as SourceRef[];
    return retentionStatus(ctx, ownerId, sourceRefs) === 'readable' ? [{ key, value, ...(sourceRefs.length ? { sourceRefs } : {}) }] : [];
  });
}

export function historicalSuggestions(ctx: AppContext, ownerId: string) {
  return ctx.db.all<{ key: string; state: Assignment['state']; refs: string }>(
    `SELECT key,state,refs FROM (
      SELECT substr(logical_key,7) AS key,state,instruction_source_refs AS refs,rowid AS seq
      FROM personal_agent_tasks WHERE owner_id=? AND origin='habit'
      UNION ALL
      SELECT substr(s.logical_key,7),CASE p.status WHEN 'cancelled' THEN 'dismissed' ELSE 'suggested' END,
        COALESCE(p.payload_json->'$._sourceRefs','[]'),s.rowid
      FROM personal_agent_suggestions s JOIN ai_proposals p ON p.id=s.proposal_id
      WHERE s.owner_id=? AND s.logical_key LIKE 'habit:%' AND p.status<>'committed'
    ) ORDER BY seq DESC LIMIT 64`, [ownerId, ownerId],
  ).flatMap(({ key, state, refs }) => {
    const sourceRefs = JSON.parse(refs) as SourceRef[];
    return retentionStatus(ctx, ownerId, sourceRefs) === 'readable' ? [{ key, state, ...(sourceRefs.length ? { sourceRefs } : {}) }] : [];
  });
}
function isUserRoutine(ctx: AppContext, row: Assignment): boolean {
  if (row.private_input) return false;
  if (row.origin === 'user' && !!row.routine_schedule) return true;
  if (row.kind === 'period' && row.parent_id) {
    const parent = findAssignment(ctx, row.owner_id, row.parent_id);
    return !!parent && !parent.private_input && parent.origin === 'user' && !!parent.routine_schedule;
  }
  return false;
}

export function assignmentContext(ctx: AppContext, row: Assignment, includeWorkingNotes = true): AssignmentContext {
  // User-created scheduled routines carry only the owner's own instruction; ignore any legacy
  // conversation sourceRefs stamped by older builds so overnight updates never falsely block them.
  const instructionSourceRefs = isUserRoutine(ctx, row)
    ? []
    : (JSON.parse(row.instruction_source_refs ?? '[]') as SourceRef[]);
  const instructionReadable = retentionStatus(ctx, row.owner_id, instructionSourceRefs) === 'readable';
  let workingNotes: string | undefined;
  let workingNoteRefs: SourceRef[] | undefined;
  let checkpoint: TaskCheckpoint | undefined;
  if (includeWorkingNotes && (row.working_notes || row.progress_json)) {
    const refs = JSON.parse(row.working_note_refs) as SourceRef[];
    const status = retentionStatus(ctx, row.owner_id, refs);
    if (status === 'revoked') {
      // The structured checkpoint shares the notes' lineage and is withdrawn with them.
      ctx.db.run("UPDATE personal_agent_tasks SET working_notes=NULL,progress_json=NULL,working_note_refs='[]' WHERE task_id=? AND owner_id=? AND working_note_refs=?",
        [row.task_id,row.owner_id,row.working_note_refs]);
    } else if (status === 'readable') {
      workingNotes = row.working_notes ?? undefined;
      const parsed = row.progress_json ? TaskCheckpoint.safeParse(JSON.parse(row.progress_json)) : undefined;
      checkpoint = parsed?.success ? parsed.data : undefined;
      if (workingNotes !== undefined || checkpoint) workingNoteRefs = refs;
    }
  }
  const t = getTaskRow(ctx, row.owner_id, row.task_id);
  const stored = ctx.db.get<RetainedRevisionRow>('SELECT * FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC LIMIT 1', [row.task_id]);
  const last = stored && retainedRevision(ctx,row.owner_id,stored);
  const lastBlocks = readBlocks(last?.blocks);
  const citations = last ? [...JSON.parse(last.citations) as { label: string; href: string }[], ...blockCitations(lastBlocks)] : [];
  const parent = row.origin === 'period' && row.parent_id ? findAssignment(ctx, row.owner_id, row.parent_id) : undefined;
  const ownerResearch =
    (!row.private_input && row.origin === 'user') ||
    (!row.private_input && row.origin === 'period' && !!parent && !parent.private_input && parent.origin === 'user');
  const instruction = [
    row.instruction,
    row.clarification && '主人补充：' + row.clarification,
    row.revision_instruction && '主人要求修订原成果：' + row.revision_instruction,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    id: t.id,
    workingNotes,
    workingNoteRefs,
    checkpoint,
    instructionSourceRefs,
    networkInstruction: row.owner_public_instruction ?? (!instructionSourceRefs.length && ownerResearch
      ? ownerPublicInstruction(ctx, row.owner_id, [row.instruction.split('\n\n与本次交办有关的讨论')[0], row.revision_instruction].filter(Boolean).join('\n')) : ''),
    ownerDirect: Boolean(ownerResearch && !instructionSourceRefs.length),
    title: redactSecrets(instructionReadable ? row.source_title ?? t.title : t.title),
    instruction: instructionReadable ? redactSecrets(instruction) : '委托来源当前不可用。',
    kind: row.kind,
    state: displayAssignmentState(row),
    origin: row.origin,
    priority: row.priority,
    logicalKey:
      row.origin === 'discovery' || row.origin === 'habit'
        ? row.logical_key.replace(/^(?:discovery|habit):/, '')
        : undefined,
    priorResultRefs: last && retentionStatus(ctx,row.owner_id,JSON.parse(last.source_refs))==='readable' ? JSON.parse(last.source_refs) : [],
    priorSources: citations.map(c => c.href),
    ...(last && lastBlocks && includeWorkingNotes && row.revision_instruction && {
      lastBlocks,
      priorCitations: citations,
      priorRunIds: JSON.parse(last.run_ids),
      priorEvidence: last.block_evidence ? JSON.parse(last.block_evidence) : undefined,
    }),
    // An explicit edit can target the final paragraph. Keep ordinary background reviews bounded.
    lastResult: last?.body.slice(0, row.revision_instruction ? 40000 : 2000) ?? null,
  };
}
export function listSuggestions(ctx: AppContext, ownerId: string) {
  return ctx.db.all<{ id: string; title: string }>(
    `SELECT t.id,t.title FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
    WHERE a.owner_id=? AND a.state='suggested' ORDER BY t.created_at DESC`,
    [ownerId],
  );
}
/** Only the authenticated owner's actual request can add network destinations. Keep pasted history out. */
export function ownerPublicInstruction(ctx: AppContext, owner: string, request: string): string {
  const instruction = request.split('\n\n与本次交办有关的讨论')[0]!;
  const grants = publicResearch(ctx, owner, instruction, new AbortController().signal);
  const recent = /近期|最近|最新|recent|latest|新闻|动态|进展|news|updates/i.test(instruction);
  return [
    ...grants.topics.map(topic => (recent ? '近期公开搜索「' : '公开搜索「') + topic + '」'),
    ...grants.urls.filter(url => instruction.includes(url)).map(url => '核对 ' + url),
    ...(/公开(?:来源|网页|资料|数据|信息)|预设来源|指定来源|public sources?/i.test(instruction) ? ['核对预设来源'] : []),
  ].join('\n');
}

export type AssignmentOptions = {
  key: string;
  kind: Kind;
  origin: Origin;
  parentId?: string;
  periodAt?: number;
  priority?: number;
  needsConsent?: boolean;
  ownerPublicInstruction?: string;
  sourceRefs?: SourceRef[];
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
            title: options.sourceRefs?.length ? '资料委托' : body.title,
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
      parent_id,period_at,cadence,anchor_at,next_at,instruction_source_refs,source_title,owner_public_instruction) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
        next, JSON.stringify(options.sourceRefs ?? []), options.sourceRefs?.length && !body.taskId ? body.title : null,
        options.origin === 'period' && options.parentId ? findAssignment(ctx, ownerId, options.parentId)?.owner_public_instruction ?? '' :
          options.origin === 'user' ? options.ownerPublicInstruction ?? '' : '',
      ],
    );
    if (options.sourceRefs?.length) indexSources(ctx, ownerId, 'assignment', id, options.sourceRefs);
    if (options.kind === 'suggestion')
      enqueueNotice(ctx, ownerId, id, 'suggestion:' + id, '有一项长期委托建议，等你决定。');
    if (options.needsConsent) enqueueNotice(ctx, ownerId, id, 'adopt:' + id, '待办里有一项操作等你确认。');
    else if (options.origin === 'discovery')
      enqueueNotice(ctx, ownerId, id, 'discovery:' + id, '助手发现了一件值得处理的事。');
    notifyChange(ctx, ownerId, id);
    return id;
  });
}
export function delegate(ctx: AppContext, ownerId: string, body: z.infer<typeof Delegation>, sourceRefs?: SourceRef[], ownerRequest?: string): string {
  return ctx.db.tx(() => {
    ownerState(ctx, ownerId);
    if (body.taskId && findAssignment(ctx, ownerId, body.taskId))
      throw Errors.conflict('ALREADY_DELEGATED', '这条待办已经交给助手。');
    const id = ensureAssignment(ctx, ownerId, body, {
      key: 'user:' + newId('req'),
      kind: body.cadence ? 'standing' : 'once',
      origin: 'user', sourceRefs, ownerPublicInstruction: ownerPublicInstruction(ctx, ownerId, ownerRequest ?? (sourceRefs?.length ? '' : body.instruction)),
    });
    if (body.taskId) reviewTaskText(ctx, ownerId, id);
    ctx.events.record(ownerId, 'assistant.delegated', 'task', id);
    const seq = ctx.events.latestSeq(ownerId), now = ctx.clock.now();
    ctx.db.run('UPDATE personal_agent_tasks SET dispatch_after_seq=?,private_input=0,watch_since_seq=?,watch_started_at=? WHERE task_id=?',
      [seq,seq,now,id]);
    if (body.watchEvent) {
      armWatchdog(ctx, ownerId, id, body.watchEvent, body.timeoutAt, body.timeoutAction, seq, now, true);
      ctx.db.run("UPDATE personal_agent_tasks SET state='waiting', next_at=NULL,reason='等待指定来源的变化。' WHERE task_id=?", [id]);
    }
    return id;
  });
}
const waitForOwner = '请打开委托，补充所需资料。';
const waitForSource = '等待委托所需资料。';
export function safeWaitReason(needsOwner: boolean) {
  return needsOwner ? waitForOwner : waitForSource;
}

function visibleWaitReason(ctx: AppContext, a: Assignment): string {
  const fallback = a.question === waitForOwner ? waitForOwner : a.reason;
  if (!a.private_wait_reason || (fallback !== waitForOwner && fallback !== waitForSource)) return fallback;
  const status = retentionStatus(ctx, a.owner_id, JSON.parse(a.wait_source_refs) as SourceRef[]);
  if (status === 'readable') return a.private_wait_reason;
  if (status === 'revoked')
    ctx.db.run(`UPDATE personal_agent_tasks SET private_wait_reason=NULL,wait_source_refs='[]'
      WHERE task_id=? AND owner_id=? AND wait_source_refs=? AND private_wait_reason=?`,
      [a.task_id, a.owner_id, a.wait_source_refs, a.private_wait_reason]);
  return fallback;
}

export function assignmentDetail(ctx: AppContext, ownerId: string, id: string): z.infer<typeof AssignmentView> | null {
  const t = getTaskRow(ctx, ownerId, id);
  const a = findAssignment(ctx, ownerId, id);
  if (!a) return null;
  const readable = retentionStatus(ctx, ownerId, JSON.parse(a.instruction_source_refs ?? '[]')) === 'readable';
  const waitReason = visibleWaitReason(ctx, a);
  const children = ctx.db.all<Pick<Assignment,'state'|'watch_event_seq'|'lease_id'> & { id: string; title: string; periodAt: number | null }>(
    `SELECT t.id,t.title,a.state,a.watch_event_seq,a.lease_id,a.period_at AS periodAt
    FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id WHERE a.parent_id=? AND a.owner_id=? ORDER BY a.period_at DESC`,
    [id, ownerId],
  ).map(row => ({id:row.id,title:row.title,periodAt:row.periodAt,state:displayAssignmentState(row)}));
  const revisions = ctx.db
    .all<RetainedRevisionRow & {number:number}>('SELECT * FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC', [id])
    .map(row=>retainedRevision(ctx,ownerId,row))
    .map((r) => ({
      id: r.id,
      number: r.number,
      body: r.body,
      blocks: readBlocks(r.blocks),
      citations: JSON.parse(r.citations),
      runIds: JSON.parse(r.run_ids),
      createdAt: r.created_at,
    }));
  return {
    id,
    title: readable ? a.source_title ?? t.title : t.title,
    instruction: readable ? a.instruction : '委托来源当前不可用。',
    kind: a.kind,
    state: displayAssignmentState(a),
    origin: a.origin,
    needsAttention: !!a.needs_attention,
    receivedRevisionNumber: a.received_revision_number,
    discoveryOpened: a.discovery_opened_at !== null,
    parentId: a.parent_id,
    periodAt: a.period_at,
    nextAt: a.next_at,
    reason: waitReason,
    question: a.question === waitForOwner ? waitReason : a.question,
    cadence: a.cadence ? JSON.parse(a.cadence) : null,
    children,
    actions: taskEffects(ctx, ownerId, id),
    candidate: candidateView(ctx,ownerId,id),
    revisions,
    checkedItemIds: checkedItems(ctx, id, revisions),
  };
}
export function clarifyAssignment(ctx: AppContext, ownerId: string, id: string, answer: string): void {
  ctx.db.tx(() => {
    const a = findAssignment(ctx, ownerId, id);
    if (!a) throw Errors.notFound('助手委托');
    if (a.state !== 'waiting' || !a.question) throw Errors.conflict('CLARIFICATION_STATE', '请刷新待办查看当前问题。');
    const clarification = [a.clarification, [a.question, answer].join('\n')].filter(Boolean).join('\n').slice(-6000);
    const blocked = a.private_input;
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
      state = kind === 'standing' || a.question || (a.next_at === null && !a.needs_attention) ? 'waiting' : 'queued';
      if (state === 'queued') nextAt = now;
    } else if (
      action === 'retry' &&
      (kind === 'once' || kind === 'period') &&
      ['waiting', 'done', 'skipped'].includes(a.state) &&
      !a.question &&
      !(a.state === 'waiting' && a.next_at === null && !a.needs_attention && !hasCancelledCandidate(ctx,ownerId,id))
    ) {
      state = 'queued';
      nextAt = now;
    } else throw Errors.conflict('ASSIGNMENT_STATE', '当前委托状态不支持这个操作。');
    ctx.db.run(
      `UPDATE personal_agent_tasks SET kind=?,state=?,next_at=?,lease_id=NULL,lease_until=NULL,reason='',retry_at=0,failures=0,needs_attention=? WHERE task_id=?`,
      [kind, state, nextAt, action === 'pause' ? a.needs_attention : 0, id],
    );
    notifyChange(ctx, ownerId, id);
  });
}

/** Removes a delegation and its routine periods. The original todos and every record an
 * approved action already wrote stay. Deleting the row ends any active lease, so a running
 * worker can no longer write back. */
export function deleteAssignment(ctx: AppContext, ownerId: string, id: string): void {
  ctx.db.tx(() => {
    if (!findAssignment(ctx, ownerId, id)) throw Errors.notFound('助手委托');
    const ids = [id, ...ctx.db.all<{ task_id: string }>(
      'SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND parent_id=?', [ownerId, id]).map(r => r.task_id)];
    const list = JSON.stringify(ids);
    const inIds = '(SELECT value FROM json_each(?))';
    ctx.db.run(
      `UPDATE ai_proposals SET status='cancelled',updated_at=? WHERE owner_id=? AND status='pending' AND (
        id IN (SELECT proposal_id FROM personal_agent_effects WHERE task_id IN ${inIds})
        OR id IN (SELECT proposal_id FROM personal_agent_suggestions WHERE owner_id=? AND logical_key LIKE ? ESCAPE '\\'))`,
      [ctx.clock.now(), ownerId, list, ownerId, 'period:' + id.replace(/[\\%_]/g, '\\$&') + ':%'],
    );
    ctx.db.run(
      `DELETE FROM housebot_source_uses WHERE owner_id=? AND (
        (target='assignment' AND target_id IN ${inIds})
        OR (target='revision' AND target_id IN (SELECT id FROM personal_agent_revisions WHERE task_id IN ${inIds}))
        OR (target='candidate' AND target_id IN (SELECT id FROM personal_agent_candidates WHERE task_id IN ${inIds})))`,
      [ownerId, list, list, list],
    );
    ctx.db.run(`DELETE FROM personal_agent_tasks WHERE owner_id=? AND task_id IN ${inIds}`, [ownerId, list]);
    // Delivered text was indexed with its todo. The todo keeps only its own words.
    for (const taskId of ids) {
      const t = getTaskRow(ctx, ownerId, taskId);
      ctx.search.upsert(ownerId, 'task', taskId, t.title, t.notes);
    }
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

export function amendAssignment(ctx: AppContext, ownerId: string, id: string, instruction: string): void {
  ctx.db.tx(() => {
    const a = concreteAssignment(ctx, ownerId, id);
    const parsed = Delegation.shape.instruction.safeParse(instruction);
    if (!parsed.success) throw Errors.validation('请输入 1 至 5000 字的修订要求。');
    const text = parsed.data;
    if (a.revision_instruction === text || a.revision_instruction?.endsWith('\n' + text)) return;
    recordDreamFeedback(ctx,ownerId,id,'revision',text);
    const revision = [a.revision_instruction, text].filter(Boolean).join('\n');
    const priorNetwork = a.owner_public_instruction ?? assignmentContext(ctx, a, false).networkInstruction ?? '';
    const network = [...new Set([priorNetwork, ownerPublicInstruction(ctx, ownerId, text)].filter(Boolean).join('\n').split('\n'))].join('\n');
    const blocked = a.private_input;
    const revisingDraft = cancelCandidateForAmendment(ctx, ownerId, id);
    const armed = a.watch_event !== null && !a.question && a.awaiting_effect_id === null;
    const hold = a.state === 'paused' || (!armed && waitingForOwner(a) && !revisingDraft);
    notifyChange(ctx, ownerId, id);
    if (a.watch_event && (!hold || (a.state === 'paused' && armed))) {
      // A changed owner instruction invalidates a previous wake. A pending approval stays
      // attached to exactly the preview the owner saw.
      ctx.db.run(`UPDATE personal_agent_tasks SET watch_event=NULL,watch_event_seq=NULL,timeout_at=NULL,timeout_action=NULL,
        watch_since_seq=?,watch_started_at=? WHERE owner_id=? AND task_id=?`,[ctx.events.latestSeq(ownerId),ctx.clock.now(),ownerId,id]);
    }
    ctx.db.run(
      `UPDATE personal_agent_tasks SET revision_instruction=?,owner_public_instruction=?,private_input=?,state=?,next_at=?,reason=?,dispatch_after_seq=?,
        lease_id=NULL,lease_until=NULL,retry_at=0,failures=0 WHERE owner_id=? AND task_id=?`,
      [
        revision,
        network,
        !!blocked,
        hold ? a.state : 'queued',
        hold && !(a.state === 'paused' && armed) ? a.next_at : Math.max(ctx.clock.now(), a.anchor_at ?? 0),
        hold ? a.reason : '主人已提出修订要求。',
        ctx.events.latestSeq(ownerId),
        ownerId,
        id,
      ],
    );
  });
}

export const enqueueNotice = enqueueTaskNotice;
/**
 * Writes a deliverable back as a new revision and announces it in the conversation. `unverified` lists what the review
 * could not settle; a routine period still delivers, and these fold under the message instead of holding it back.
 */
export function publish(ctx: AppContext, a: Assignment, output: Extract<ExecutionDecision, { kind: 'deliver' }>, watchApproved = false, unverified: string[] = []): void {
  const id = a.task_id;
  const blocks = output.blocks && DeliverableBlocks.parse(redactValues(output.blocks));
  const hash = createHash('sha256')
    .update(JSON.stringify([output.body, output.citations, output.runIds, ...(blocks ? [blocks] : [])]))
    .digest('hex');
  const prev = ctx.db.get<{ digest: string; number: number }>(
    'SELECT digest,number FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC LIMIT 1',
    [id],
  );
  if (prev?.digest !== hash) {
    const revision = newId('rev');
    ctx.db.run(
      `INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at,changes_next_action,source_refs,retention_conclusion,blocks,block_evidence)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
        JSON.stringify(output.sourceRefs ?? []),
        output.retentionConclusion,
        blocks ? JSON.stringify(blocks) : null,
        blocks && output.evidence?.length ? JSON.stringify(redactValues(output.evidence)) : null,
      ],
    );
    indexSources(ctx,a.owner_id,'revision',revision,output.sourceRefs ?? []);
    if (!watchApproved && (!prev || output.changesNextAction === true)) {
      enqueueNotice(
        ctx,
        a.owner_id,
        id,
        'revision:' + revision,
        prev ? '原待办的成果已修订。' : a.kind === 'period' ? '例行任务有新一期成果。' : '助手已把成果放回你的待办。',
      );
      const taskRow = getTaskRow(ctx, a.owner_id, id);
      const instRefs = JSON.parse(a.instruction_source_refs ?? '[]') as SourceRef[];
      const titleReadable = retentionStatus(ctx, a.owner_id, instRefs) === 'readable';
      const displayTitle = titleReadable ? (a.source_title ?? taskRow.title) : taskRow.title;
      emitProactiveTurn(ctx, a.owner_id, {
        origin: 'delivery',
        dedupeKey: 'delivery:' + revision,
        headline: (prev ? '修订交付 · ' : '交付 · ') + displayTitle,
        text: output.body,
        citations: output.citations,
        reviewNote: unverified.length
          ? { summary: `有 ${unverified.length} 处没核实`, items: unverified.slice(0, 12) }
          : output.citations.length
            ? { summary: `已核对 ${output.citations.length} 处来源`, items: output.citations.map(c => c.label) }
            : undefined,
        sourceRefs: output.sourceRefs,
        retentionConclusion: output.retentionConclusion,
        anchor: { taskId: id, revisionId: revision },
      });
    }
  }
  const t = getTaskRow(ctx, a.owner_id, id);
  if (watchApproved) patchTask(ctx,a.owner_id,id,{},t.version,'personal_agent');
  else if (!t.completed) patchTask(ctx, a.owner_id, id, { completed: true }, t.version, 'personal_agent');
  ctx.search.upsert(
    a.owner_id,
    'task',
    id,
    t.title,
    output.sourceRefs?.length ? t.notes : [t.notes, output.body, ...output.citations.map((c) => c.label)].join(' '),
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
      let index = parent.period_index,
        at = parent.next_at!;
      const cadence: Cadence = JSON.parse(parent.cadence!);
      const routineSchedule = parent.routine_schedule
        ? RoutineScheduleSchema.safeParse(JSON.parse(parent.routine_schedule)).data
        : undefined;
      const isCleanUserRoutine = Boolean(routineSchedule && parent.origin === 'user' && !parent.private_input);
      const refs = isCleanUserRoutine ? [] : (JSON.parse(parent.instruction_source_refs ?? '[]') as SourceRef[]);
      if (retentionStatus(ctx, ownerId, refs) !== 'readable') continue;
      const title = parent.source_title ?? getTaskRow(ctx, ownerId, parent.task_id).title;
      for (let opened = 0; at <= now && opened < 12; opened++) {
        const periodTitle = title.slice(0, 180) + ' · ' + bjParts(at).date;
        const periodOptions: AssignmentOptions = {
          key: 'period:' + parent.task_id + ':' + at,
          kind: 'period',
          origin: 'period',
          parentId: parent.task_id,
          periodAt: at,
          sourceRefs: refs,
        };
        if (routineSchedule && parent.origin === 'user') {
          const childId = ensureAssignment(
            ctx,
            ownerId,
            { title: periodTitle, instruction: parent.instruction },
            periodOptions,
          );
          if (parent.quiet_if_unchanged) {
            ctx.db.run(
              'UPDATE personal_agent_tasks SET quiet_if_unchanged=1 WHERE owner_id=? AND task_id=?',
              [ownerId, childId],
            );
          }
        } else {
          suggestAssignment(
            ctx,
            ownerId,
            { title: periodTitle, instruction: parent.instruction },
            periodOptions,
            refs,
          );
        }
        if (routineSchedule) {
          index++;
          at = computeNextRoutineAt(routineSchedule, at);
        } else {
          at = periodTime(parent.anchor_at!, cadence, ++index);
        }
      }
      ctx.events.record(ownerId, 'assistant.periods', 'task', parent.task_id);
      ctx.db.run('UPDATE personal_agent_tasks SET next_at=?,period_index=? WHERE task_id=?', [
        at,
        index,
        parent.task_id,
      ]);
      notifyChange(ctx, ownerId, parent.task_id);
    }
  });
}
