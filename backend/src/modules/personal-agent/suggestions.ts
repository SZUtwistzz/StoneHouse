import { toBjIso } from '../../platform/time.js';
import { indexSources, retentionStatus } from '../ai/source-retention.js';
import type { SourceRef } from '../ai/source-access.js';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { getTaskRow } from '../tasks/service.js';
import { insertProposal, proposalReadable, type ProposalView } from '../ai/assistant.js';
import type { CommitResult, DryRunResult } from '../ai/tools.js';
import { Delegation, type ReviewDecision } from './protocol.js';
import { ensureAssignment, findAssignment, type AssignmentOptions } from './store.js';
import { enqueueBoardNotice } from './quiet.js';

type Instruction =
  | { kind: 'assignment'; body: ReturnType<typeof Delegation.parse>; options: AssignmentOptions }
  | { kind: 'preference'; key: string; value: string; evidence: number[] };

function preview(ctx: AppContext, owner: string, input: Instruction): DryRunResult {
  const common = { tier: 'L1' as const, module: 'tasks' as const, toolName: 'background_suggestion', itemCount: 1 };
  if (input.kind === 'preference') {
    const old = ctx.db.get<{ value: string; updated_at: number; dismissed: number; source_refs: string }>(
      'SELECT value,updated_at,dismissed,source_refs FROM personal_agent_preferences WHERE owner_id=? AND key=?', [owner, input.key]);
    if (old?.dismissed) throw Errors.conflict('DISMISSED', '此偏好已关闭。');
    const oldRefs: SourceRef[] = JSON.parse(old?.source_refs ?? '[]');
    const readable = retentionStatus(ctx, owner, oldRefs) === 'readable';
    return { ...common, summary: '记住这项偏好', diff: [{ label: input.key, before: readable ? old?.value ?? null : null, after: input.value }],
      payload: { input, ...(readable && oldRefs.length ? { _sourceRefs: oldRefs } : {}) }, baseVersions: { preference: old?.updated_at ?? 0 } };
  }
  const { body, options } = input;
  const target = body.taskId ? getTaskRow(ctx, owner, body.taskId) : null;
  const parent = options.parentId ? findAssignment(ctx, owner, options.parentId) : undefined;
  if (options.parentId && (!parent || parent.state !== 'waiting')) throw Errors.versionConflict({});
  const title = target?.title ?? body.title;
  return { ...common, summary: (target ? '接手「' : '创建委托「') + title + '」',
    diff: [{ label: title, before: target ? '普通待办' : null, after: body.cadence ? '长期委托' : '交给助手' },
      { label: '要求', before: null, after: body.instruction },
      ...(options.priority === undefined ? [] : [{ label: '优先级', before: null, after: String(options.priority) }]),
      ...(body.firstAt === undefined ? [] : [{ label: '首次执行', before: null, after: toBjIso(body.firstAt) }]),
      ...(body.cadence ? [{ label: '周期', before: null, after: '每 ' + body.cadence.every + ({ day: ' 天', week: ' 周', month: ' 个月' }[body.cadence.unit]) }] : [])],
    payload: { input }, baseVersions: target ? { [target.id]: target.version } : {},
    entityHref: target ? '/tasks/' + target.id + '/edit' : undefined };
}

function offer(ctx: AppContext, owner: string, key: string, input: Instruction, refs?: SourceRef[]) {
  if (ctx.db.get('SELECT 1 FROM personal_agent_suggestions WHERE owner_id=? AND logical_key=?', [owner, key])) return;
  if (ctx.db.get('SELECT 1 FROM personal_agent_tasks WHERE owner_id=? AND logical_key=?', [owner, key])) return;
  const proposal = insertProposal(ctx, owner, preview(ctx, owner, input), refs, 'background');
  ctx.db.run('INSERT INTO personal_agent_suggestions(owner_id,logical_key,proposal_id) VALUES(?,?,?)', [owner, key, proposal.id]);
  ctx.events.record(owner, 'assistant.updated', 'proposal', proposal.id);
  return proposal.id;
}

export function suggestAssignment(ctx: AppContext, owner: string, body: ReturnType<typeof Delegation.parse>, options: AssignmentOptions, refs?: SourceRef[]) {
  ctx.db.tx(() => {
    const proposal = offer(ctx, owner, options.key, { kind: 'assignment', body, options }, refs);
    if (proposal && (options.origin === 'habit' || options.origin === 'period'))
      enqueueBoardNotice(ctx,owner,proposal,'suggestion',options.key);
  });
}

export function suggestPreference(ctx: AppContext, owner: string, action: Extract<ReviewDecision['actions'][number], { kind: 'preference' }>, refs?: SourceRef[]) {
  const old = ctx.db.get<{value: string; dismissed: number}>('SELECT value,dismissed FROM personal_agent_preferences WHERE owner_id=? AND key=?', [owner, action.key]);
  if (old?.dismissed || old?.value === action.value) return;
  offer(ctx, owner, 'preference:' + action.key + ':' + action.value, action, refs);
}

export function commitSuggestion(ctx: AppContext, owner: string, payload: Record<string, unknown>, versions: Record<string, number>): CommitResult {
  const input = payload.input as Instruction;
  const current = preview(ctx, owner, input);
  if (JSON.stringify(current.baseVersions) !== JSON.stringify(versions)) throw Errors.versionConflict({});
  if (input.kind === 'preference') {
    ctx.db.run(`INSERT INTO personal_agent_preferences(owner_id,key,value,evidence,updated_at,source_refs) VALUES(?,?,?,?,?,?)
      ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value,evidence=excluded.evidence,updated_at=excluded.updated_at,source_refs=excluded.source_refs`,
      [owner, input.key, input.value, JSON.stringify(input.evidence), ctx.clock.now(), JSON.stringify(payload._sourceRefs ?? [])]);
    indexSources(ctx, owner, 'preference', input.key, (payload._sourceRefs ?? []) as SourceRef[]);
    return { summary: '已保存偏好', entityType: 'preference', entityId: input.key, entityHref: '/settings#ai', before: null, after: input.value };
  }
  const { body, options } = input;
  if (body.taskId && findAssignment(ctx, owner, body.taskId)) throw Errors.versionConflict({});
  const id = ensureAssignment(ctx, owner, body, { ...options, kind: options.kind === 'suggestion' ? 'standing' : options.kind, needsConsent: false, sourceRefs: payload._sourceRefs as SourceRef[] | undefined });
  const parent = options.parentId && findAssignment(ctx, owner, options.parentId);
  ctx.db.run('UPDATE personal_agent_tasks SET dispatch_after_seq=?,private_input=? WHERE task_id=?',
    [ctx.events.latestSeq(owner), parent ? parent.private_input : 0, id]);
  return { summary: '已确认「' + body.title + '」', entityType: 'assignment', entityId: id,
    entityHref: '/tasks/' + id + '/edit', before: null, after: body.title };
}

export function refreshSuggestion(ctx: AppContext, owner: string, proposalId: string): ProposalView {
  return ctx.db.tx(() => {
    const prior = ctx.db.get<{ logical_key: string; payload_json: string; status: string }>(
      `SELECT s.logical_key,p.payload_json,p.status FROM personal_agent_suggestions s JOIN ai_proposals p ON p.id=s.proposal_id
       WHERE s.owner_id=? AND p.owner_id=? AND p.id=?`, [owner, owner, proposalId]);
    if (!prior || !['pending','expired'].includes(prior.status)) throw Errors.conflict('PROPOSAL_CHANGED', '这项建议已处理。');
    const payload = JSON.parse(prior.payload_json);
    if (!proposalReadable(ctx, owner, payload)) throw Errors.conflict('SOURCE_UNAVAILABLE', '原件当前不可用。');
    const next = insertProposal(ctx, owner, preview(ctx, owner, payload.input), payload._sourceRefs, 'background');
    ctx.db.run("UPDATE ai_proposals SET status='cancelled' WHERE id=?", [proposalId]);
    ctx.db.run('UPDATE personal_agent_suggestions SET proposal_id=? WHERE owner_id=? AND logical_key=?', [next.id, owner, prior.logical_key]);
    return next;
  });
}
