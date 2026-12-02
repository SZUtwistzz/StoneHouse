import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { retentionStatus } from '../ai/source-retention.js';
import { checklistItemIds, readBlocks, type DeliverableBlock } from './deliverables.js';

export function checkedItems(ctx: AppContext, taskId: string, revisions: { blocks?: DeliverableBlock[] }[]) {
  const visible = new Set(revisions.flatMap(revision => checklistItemIds(revision.blocks)));
  if (!visible.size) return undefined;
  return ctx.db.all<{ item_id: string }>(
    'SELECT item_id FROM personal_agent_checklist_state WHERE task_id=? ORDER BY item_id', [taskId],
  ).map(row => row.item_id).filter(id => visible.has(id));
}

export function setChecklistItem(ctx: AppContext, owner: string, taskId: string, revisionId: string, itemId: string, checked: boolean) {
  return ctx.db.tx(() => {
    const revision = ctx.db.get<{ blocks: string | null; source_refs: string }>(
      'SELECT r.blocks,r.source_refs FROM personal_agent_revisions r JOIN personal_agent_tasks a ON a.task_id=r.task_id ' +
      'WHERE r.id=? AND r.task_id=? AND a.owner_id=?', [revisionId, taskId, owner],
    );
    if (!revision || retentionStatus(ctx, owner, JSON.parse(revision.source_refs)) !== 'readable' ||
      !checklistItemIds(readBlocks(revision.blocks)).includes(itemId)) throw Errors.notFound('核对事项');
    const result = ctx.db.run(checked
      ? 'INSERT OR IGNORE INTO personal_agent_checklist_state (task_id,item_id) VALUES (?,?)'
      : 'DELETE FROM personal_agent_checklist_state WHERE task_id=? AND item_id=?', [taskId, itemId]);
    if (result.changes) ctx.events.record(owner, 'assistant.updated', 'task', taskId);
    return { checked };
  });
}
