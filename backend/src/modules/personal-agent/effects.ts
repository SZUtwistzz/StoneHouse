import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { cancelProposal, commitProposal, executeOrPropose, undoAction } from '../ai/assistant.js';
import { loadAiPrefsRow } from '../ai/model-resolver.js';
import { dryRunWriteTool, WRITE_TOOL_META, type DiffField } from '../ai/tools.js';
import type { Assignment } from './store.js';
import type { ExecutionDecision } from './protocol.js';

interface Effect {
  id: string;
  summary: string;
  tier: 'L1' | 'L2';
  diff: string;
  proposal_id: string | null;
  audit_id: string | null;
  status: 'pending' | 'committed' | 'cancelled' | 'expired' | 'undone';
}
function readEffects(ctx: AppContext, ownerId: string, task: string) {
  return ctx.db.all<Effect>(
    `SELECT e.id,e.summary,e.tier,e.diff,e.proposal_id,COALESCE(e.audit_id,p.action_audit_id) AS audit_id,
    CASE WHEN a.undone_at IS NOT NULL THEN 'undone' WHEN p.status='pending' AND p.expires_at<=? THEN 'expired'
    ELSE COALESCE(p.status,'committed') END AS status FROM personal_agent_effects e
    JOIN personal_agent_tasks t ON e.task_id=t.task_id LEFT JOIN ai_proposals p ON p.id=e.proposal_id
    LEFT JOIN ai_action_audit a ON a.id=COALESCE(e.audit_id,p.action_audit_id) WHERE t.owner_id=? AND t.task_id=? ORDER BY e.rowid`,
    [ctx.clock.now(), ownerId, task],
  );
}
export function taskEffects(ctx: AppContext, ownerId: string, id: string) {
  return readEffects(ctx, ownerId, id).map((e) => ({
    id: e.id,
    summary: e.summary,
    tier: e.tier,
    status: e.status,
    auditId: e.audit_id,
    diff: JSON.parse(e.diff) as DiffField[],
  }));
}

// The shared proposal can also be resolved from the assistant panel or expire while
// the worker is offline. Only the most recent deferred action can wake this task.
export function reconcileEffects(ctx: AppContext, ownerId: string): void {
  const now = ctx.clock.now();
  const settled = ctx.db.all<{ task_id: string; status: string }>(
    `SELECT t.task_id,
    CASE WHEN a.undone_at IS NOT NULL THEN 'undone' WHEN p.status='pending' THEN 'expired' ELSE p.status END AS status
    FROM personal_agent_tasks t JOIN personal_agent_effects e ON e.rowid=
      (SELECT MAX(last.rowid) FROM personal_agent_effects last WHERE last.task_id=t.task_id)
    JOIN ai_proposals p ON p.id=e.proposal_id LEFT JOIN ai_action_audit a ON a.id=p.action_audit_id
    WHERE t.owner_id=? AND t.state='waiting' AND t.next_at IS NULL AND t.question IS NULL AND (p.status!='pending' OR p.expires_at<=?)`,
    [ownerId, now],
  );
  for (const row of settled)
    ctx.db.tx(() => {
      const reason =
        row.status === 'committed'
          ? '操作已确认并执行'
          : row.status === 'expired'
            ? '上次确认请求已过期，请根据现状继续'
            : '主人已取消或撤销该操作，请遵守这个决定';
      if (
        ctx.db.run(
          `UPDATE personal_agent_tasks SET state='queued',next_at=?,retry_at=0,reason=?
      WHERE owner_id=? AND task_id=? AND state='waiting' AND next_at IS NULL`,
          [now, reason, ownerId, row.task_id],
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
export function requestEffect(
  ctx: AppContext,
  a: Assignment,
  decision: Extract<ExecutionDecision, { kind: 'action' }>,
) {
  if (!Object.hasOwn(WRITE_TOOL_META, decision.tool)) throw Errors.validation('此操作不在助手授权范围。');
  const signature = createHash('sha256')
    .update(JSON.stringify([decision.tool, ordered(decision.args)]))
    .digest('hex');
  const prior = ctx.db.get<{ id: string }>('SELECT id FROM personal_agent_effects WHERE task_id=? AND signature=?', [
    a.task_id,
    signature,
  ]);
  if (!prior) {
    const dry = dryRunWriteTool(ctx, a.owner_id, decision.tool, decision.args);
    const modules = JSON.parse(loadAiPrefsRow(ctx, a.owner_id).auto_execute_modules);
    const effect = executeOrPropose(ctx, a.owner_id, dry, Array.isArray(modules) ? modules : []);
    ctx.db.run(
      'INSERT INTO personal_agent_effects(id,task_id,signature,summary,diff,tier,proposal_id,audit_id) VALUES(?,?,?,?,?,?,?,?)',
      [
        newId('eff'),
        a.task_id,
        signature,
        dry.summary,
        JSON.stringify(dry.diff),
        dry.tier,
        effect.proposal?.id,
        effect.executed?.id,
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
    pending: saved.status === 'pending',
    alreadySeen: !!prior,
    reason: '工作台操作 ' + decision.tool + ' · ' + saved.status,
  };
}
export function resolveEffect(
  ctx: AppContext,
  ownerId: string,
  task: string,
  id: string,
  action: 'confirm' | 'cancel' | 'undo',
): void {
  ctx.db.tx(() => {
    const effect = readEffects(ctx, ownerId, task).find((e) => e.id === id);
    if (!effect) throw Errors.notFound('委托操作');
    if (action === 'undo' && effect.audit_id) undoAction(ctx, ownerId, effect.audit_id);
    else if (action === 'confirm' && effect.proposal_id && effect.status === 'pending')
      commitProposal(ctx, ownerId, effect.proposal_id);
    else if (action === 'cancel' && effect.proposal_id && effect.status === 'pending')
      cancelProposal(ctx, ownerId, effect.proposal_id);
    else throw Errors.conflict('EFFECT_STATE', '操作状态已变化，请刷新。');
    const state =
      action === 'confirm'
        ? '已确认并执行'
        : action === 'cancel'
          ? '用户已取消，请遵守这个决定'
          : '用户已撤销，请遵守这个决定';
    ctx.db.run(
      `UPDATE personal_agent_tasks SET state='queued',reason=?,next_at=?,retry_at=0,failures=0,lease_id=NULL,lease_until=NULL WHERE task_id=? AND state NOT IN ('paused','dismissed')`,
      [state, ctx.clock.now(), task],
    );
    ctx.events.record(ownerId, 'assistant.updated', 'task', task);
  });
}
