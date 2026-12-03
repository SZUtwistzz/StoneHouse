import { requiresCrossSources, renewCrossSource, verifyCrossSource } from './cross-source.js';
import { previewSkill, promotionTool } from './skill-proposals.js';
import { createHash } from 'node:crypto';
import type { SourceRef } from '../ai/source-access.js';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { cancelProposal, commitProposal, insertProposal, proposalReadable, undoAction, type ProposalView } from '../ai/assistant.js';
import { dryRunWriteTool, WRITE_TOOL_META, type DiffField, type DryRunResult, type CommitResult } from '../ai/tools.js';
import { findAssignment, publish, type Assignment } from './store.js';
import { getTaskRow } from '../tasks/service.js';
import { ExecutionDecisionSchema } from './protocol.js';
import type { ExecutionDecision } from './protocol.js';

interface Effect {
  id: string;
  tool_name: string | null;
  payload_json: string | null;
  state_hash: string | null;
  summary: string;
  tier: 'L1' | 'L2';
  diff: string;
  proposal_id: string | null;
  audit_id: string | null;
  status: 'pending' | 'committed' | 'cancelled' | 'expired' | 'undone';
}
function readEffects(ctx: AppContext, ownerId: string, task: string) {
  return ctx.db.all<Effect>(
    `SELECT e.id,p.tool_name,p.payload_json,a.state_hash,
    CASE WHEN p.tool_name='promote_to_skill' THEN p.summary ELSE e.summary END AS summary,e.tier,
    CASE WHEN p.tool_name='promote_to_skill' THEN p.diff_json ELSE e.diff END AS diff,e.proposal_id,COALESCE(e.audit_id,p.action_audit_id) AS audit_id,
    CASE WHEN a.undone_at IS NOT NULL THEN 'undone' WHEN p.status='pending' AND p.expires_at<=? THEN 'expired'
    ELSE COALESCE(p.status,'committed') END AS status FROM personal_agent_effects e
    JOIN personal_agent_tasks t ON e.task_id=t.task_id LEFT JOIN ai_proposals p ON p.id=e.proposal_id
    LEFT JOIN ai_action_audit a ON a.id=COALESCE(e.audit_id,p.action_audit_id) WHERE t.owner_id=? AND t.task_id=? ORDER BY e.rowid`,
    [ctx.clock.now(), ownerId, task],
  );
}
export function taskEffects(ctx: AppContext, ownerId: string, id: string) {
  return readEffects(ctx, ownerId, id).map((e) => {
    const payload = JSON.parse(e.payload_json ?? '{}');
    const readable = proposalReadable(ctx, ownerId, payload);
    return { id: e.id, summary: readable ? e.summary : '来源当前不可用', tier: e.tier, status: e.status,
      ...(readable && e.tool_name === 'watch_result' && payload.copyableDraft === true ? { copyableDraft: true } : {}),
      auditId: e.state_hash ? e.audit_id : null, diff: readable ? JSON.parse(e.diff) as DiffField[] : [] };
  });
}

// The shared proposal can also be resolved from the assistant panel or expire while
// the worker is offline. Only the most recent deferred action can wake this task.
export function reconcileEffects(ctx: AppContext, ownerId: string): void {
  const now = ctx.clock.now();
  const settled = ctx.db.all<{ task_id: string; effect_id: string; status: string; tool_name: string }>(
    `SELECT t.task_id,e.id AS effect_id,p.tool_name,
    CASE WHEN a.undone_at IS NOT NULL THEN 'undone' WHEN p.status='pending' THEN 'expired' ELSE p.status END AS status
    FROM personal_agent_tasks t JOIN personal_agent_effects e ON e.id=t.awaiting_effect_id AND e.task_id=t.task_id
    JOIN ai_proposals p ON p.id=e.proposal_id LEFT JOIN ai_action_audit a ON a.id=p.action_audit_id
    WHERE t.owner_id=? AND t.state='waiting' AND t.next_at IS NULL AND t.question IS NULL AND (p.status!='pending' OR p.expires_at<=?)`,
    [ownerId, now],
  );
  for (const row of settled)
    ctx.db.tx(() => {
      if (row.tool_name === 'watch_result') {
        if (row.status === 'expired') return; // Refresh keeps the same original task and preview.
        ctx.db.run(`UPDATE personal_agent_tasks SET state=?,reason=?,awaiting_effect_id=NULL WHERE owner_id=? AND task_id=? AND awaiting_effect_id=?`,
          [row.status === 'committed' ? 'done' : 'skipped',row.status === 'committed' ? '已将确认的结果保存到原待办。' : '已取消这次跟进。',
            ownerId,row.task_id,row.effect_id]);
        ctx.events.record(ownerId,'assistant.updated','task',row.task_id);
        return;
      }
      const reason =
        row.status === 'committed'
          ? '操作已确认并执行'
          : row.status === 'expired'
            ? '上次确认请求已过期，请根据现状继续'
            : '主人已取消或撤销该操作，请遵守这个决定';
      if (
        ctx.db.run(
          `UPDATE personal_agent_tasks SET state='queued',next_at=?,retry_at=0,reason=?,awaiting_effect_id=NULL
      WHERE owner_id=? AND task_id=? AND state='waiting' AND next_at IS NULL AND awaiting_effect_id=?`,
          [now, reason, ownerId, row.task_id, row.effect_id],
        ).changes
      ) {
        ctx.events.record(ownerId, 'assistant.updated', 'task', row.task_id);
      }
    });
}
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, ordered(v)]),
    );
  return value;
}
// A skill proposal contains the verified program. Its source-aware proposal is the only copy a task needs.
function effectDisplay(proposal: ProposalView): [string, string] {
  return proposal.toolName === promotionTool ? ['个人技能预览', '[]'] : [proposal.summary, JSON.stringify(proposal.diff)];
}
function replacePreview(ctx: AppContext, owner: string, task: string, previous: string, next: ProposalView) {
  const id = newId('eff');
  ctx.db.run('UPDATE personal_agent_effects SET id=?,summary=?,diff=?,tier=?,proposal_id=? WHERE id=? AND task_id=?',
    [id, ...effectDisplay(next), next.tier, next.id, previous, task]);
  ctx.db.run('UPDATE personal_agent_tasks SET awaiting_effect_id=? WHERE owner_id=? AND task_id=? AND awaiting_effect_id=?',
    [id, owner, task, previous]);
}

export function requestEffect(
  ctx: AppContext,
  a: Assignment,
  decision: Extract<ExecutionDecision, { kind: 'action' }>,
) {
  if (decision.tool === promotionTool) {
    return ensureEffect(ctx, a, decision, () => previewSkill(ctx, a.owner_id, a.task_id, decision.args, decision.sourceRefs));
  }
  if (!Object.hasOwn(WRITE_TOOL_META, decision.tool)) throw Errors.validation('此操作不在助手授权范围。');
  return ensureEffect(ctx,a,decision,()=>{
    const dry=dryRunWriteTool(ctx,a.owner_id,decision.tool,decision.args);
    return decision.crossSource || requiresCrossSources(decision.tool,a.instruction)
      ? verifyCrossSource(ctx,a.owner_id,dry,decision.crossSource,decision.sourceRefs??[]) : dry;
  });
}

type Delivery = Extract<ExecutionDecision,{kind:'deliver'}>;

function watchPreview(ctx: AppContext, owner: string, task: string, seq: number, result: Delivery, copyableDraft: boolean): DryRunResult {
  const current = getTaskRow(ctx, owner, task);
  const label = copyableDraft ? '跟进草稿' : '下一步安排';
  return {tier:'L2',module:'tasks',toolName:'watch_result',summary:'保存原待办的'+label,
    diff:[{label,before:null,after:result.body}], payload:{taskId:task,eventSeq:seq,result,...(copyableDraft ? {copyableDraft:true} : {})},
    baseVersions:{[task]:current.version},itemCount:1,entityHref:'/tasks/'+task+'/edit'};
}

export function requestWatchResult(ctx: AppContext,a: Assignment,result: Delivery) {
  if (result.blocks) throw Errors.validation('守候的确认预览只使用正文。');
  const eventSeq = a.watch_event_seq!;
  const decision = {kind:'action' as const,tool:'watch_result',reason:'等待本人确认。',args:{eventSeq},sourceRefs:result.sourceRefs};
  const copyableDraft = eventSeq < 0 && a.timeout_action === 'draft_followup';
  return ensureEffect(ctx,a,decision,()=>watchPreview(ctx,a.owner_id,a.task_id,eventSeq,result,copyableDraft));
}

export function commitWatchResult(ctx: AppContext, owner: string, payload: Record<string, unknown>,
  versions: Record<string,number>): CommitResult {
  const id = String(payload.taskId), a = findAssignment(ctx,owner,id);
  const result = ExecutionDecisionSchema.parse(payload.result);
  if (!a || a.watch_event_seq !== payload.eventSeq || result.kind !== 'deliver') throw Errors.conflict('WATCH_CHANGED','本次等待已更新。');
  const task = getTaskRow(ctx,owner,id);
  if (versions[id] !== task.version) throw Errors.versionConflict({version:task.version});
  publish(ctx,a,{...result,sourceRefs:(payload._sourceRefs??[]) as SourceRef[]},true);
  return {summary:'已保存到原待办',entityType:'task',entityId:id,entityHref:'/tasks/'+id+'/edit',
    before:{version:task.version},after:{version:task.version+1}};
}

function ensureEffect(ctx: AppContext,a: Assignment,decision: Extract<ExecutionDecision,{kind:'action'}>, prepare: ()=>DryRunResult) {
  const signature = createHash('sha256')
    .update(JSON.stringify([decision.tool, ordered(decision.args)]))
    .digest('hex');
  const prior = ctx.db.get<{ id: string; proposal_id: string; status: string; payload_json: string }>(
    `SELECT e.id,e.proposal_id,p.status,p.payload_json FROM personal_agent_effects e LEFT JOIN ai_proposals p ON p.id=e.proposal_id
     WHERE e.task_id=? AND e.signature=?`, [a.task_id, signature]);
  if (prior?.status === 'pending' && (decision.sourceRefs?.length || decision.crossSource)) {
    const oldPayload = JSON.parse(prior.payload_json);
    const oldRefs = (oldPayload._sourceRefs ?? []) as SourceRef[];
    const keys = new Set(oldRefs.map(ref => JSON.stringify(ref)));
    const added = (decision.sourceRefs ?? []).filter(ref => !keys.has(JSON.stringify(ref)));
    const updatedEvidence = decision.crossSource && JSON.stringify(decision.crossSource) !== JSON.stringify(oldPayload._crossSource);
    if (added.length || updatedEvidence) ctx.db.tx(() => {
      const combined = [...oldRefs, ...added];
      let dry = prepare();
      if (!decision.crossSource && oldPayload._crossSource) {
        dry = verifyCrossSource(ctx, a.owner_id, dry, oldPayload._crossSource, combined);
      }
      const next = insertProposal(ctx, a.owner_id, dry, combined, 'background');
      cancelProposal(ctx, a.owner_id, prior.proposal_id);
      replacePreview(ctx, a.owner_id, a.task_id, prior.id, next);
    });
  }
  if (!prior) {
    const dry = prepare();
    const proposal = insertProposal(ctx, a.owner_id, dry, decision.sourceRefs, 'background');
    ctx.db.run(
      'INSERT INTO personal_agent_effects(id,task_id,signature,summary,diff,tier,proposal_id,audit_id) VALUES(?,?,?,?,?,?,?,?)',
      [
        newId('eff'),
        a.task_id,
        signature,
        ...effectDisplay(proposal),
        proposal.tier,
        proposal.id,
        null,
      ],
    );
  }
  const result = ctx.db.get<{ id: string }>('SELECT id FROM personal_agent_effects WHERE task_id=? AND signature=?', [
    a.task_id,
    signature,
  ])!;
  const saved = readEffects(ctx, a.owner_id, a.task_id).find((e) => e.id === result.id)!;
  return {
    id: saved.id,
    proposalId: saved.proposal_id ?? undefined,
    summary: saved.summary,
    pending: saved.status === 'pending',
    alreadySeen: !!prior,
    reason: decision.tool === promotionTool ? '请核对个人技能预览。' : '工作台操作 ' + decision.tool + ' · ' + saved.status,
  };
}
export function refreshEffectProposal(ctx: AppContext, ownerId: string, task: string, id: string): ProposalView {
  return ctx.db.tx(() => {
    const effect = readEffects(ctx, ownerId, task).find((e) => e.id === id);
    if (!effect?.proposal_id || !['pending', 'expired'].includes(effect.status))
      throw Errors.conflict('EFFECT_STATE', '操作已更新，请重新查看。');
    const row = ctx.db.get<{ tool_name: string; payload_json: string }>(
      'SELECT tool_name,payload_json FROM ai_proposals WHERE owner_id=? AND id=?',
      [ownerId, effect.proposal_id],
    )!;
    const args = JSON.parse(row.payload_json);
    if (!proposalReadable(ctx, ownerId, args)) throw Errors.conflict('SOURCE_UNAVAILABLE', '原件当前不可用。');
    let next: ProposalView;
    if (row.tool_name === promotionTool) {
      next = insertProposal(ctx, ownerId, previewSkill(ctx, ownerId, task, args._requestedArgs, args._sourceRefs), args._sourceRefs, 'background');
    } else if (row.tool_name === 'watch_result') {
      const result = ExecutionDecisionSchema.parse(args.result);
      if (result.kind !== 'deliver') throw Errors.conflict('WATCH_CHANGED','本次等待已更新。');
      next = insertProposal(ctx,ownerId,watchPreview(ctx,ownerId,task,args.eventSeq,result,args.copyableDraft === true),args._sourceRefs,'background');
    } else if (row.tool_name === 'undo_action') next = undoAction(ctx, ownerId, args.auditId, 'background');
    else {
      if (!args._requestedArgs) throw Errors.conflict('PREVIEW_EXPIRED', '请重新提交这项要求。');
      next = insertProposal(
        ctx,
        ownerId,
        renewCrossSource(ctx,ownerId,dryRunWriteTool(ctx,ownerId,row.tool_name,args._requestedArgs),args,effect.tier,effect.diff),
        args._sourceRefs,
        'background',
      );
    }
    if (next.id !== effect.proposal_id) {
      cancelProposal(ctx, ownerId, effect.proposal_id);
      replacePreview(ctx, ownerId, task, id, next);
      ctx.events.record(ownerId, 'assistant.updated', 'task', task);
    }
    return next;
  });
}

export function resolveEffect(
  ctx: AppContext,
  ownerId: string,
  task: string,
  id: string,
  action: 'confirm' | 'cancel' | 'undo' | 'refresh',
): void {
  ctx.db.tx(() => {
    if (action === 'refresh') { refreshEffectProposal(ctx, ownerId, task, id); return; }
    const effect = readEffects(ctx, ownerId, task).find((e) => e.id === id);
    if (!effect) throw Errors.notFound('委托操作');
    if (action === 'undo' && effect.audit_id && effect.status === 'committed') {
      const next = undoAction(ctx, ownerId, effect.audit_id, 'background');
      ctx.db.run('INSERT OR IGNORE INTO personal_agent_effects(id,task_id,signature,summary,diff,tier,proposal_id) VALUES(?,?,?,?,?,?,?)',
        [newId('eff'), task, 'undo:' + next.id, next.summary, JSON.stringify(next.diff), next.tier, next.id]);
      ctx.events.record(ownerId, 'assistant.updated', 'task', task);
      return;
    }
    else if (action === 'confirm' && effect.proposal_id && effect.status === 'pending')
      commitProposal(ctx, ownerId, effect.proposal_id);
    else if (action === 'cancel' && effect.proposal_id && effect.status === 'pending')
      cancelProposal(ctx, ownerId, effect.proposal_id, true);
    else throw Errors.conflict('EFFECT_STATE', '操作状态已变化，请刷新。');
    reconcileEffects(ctx, ownerId);
    ctx.events.record(ownerId, 'assistant.updated', 'task', task);
  });
}
