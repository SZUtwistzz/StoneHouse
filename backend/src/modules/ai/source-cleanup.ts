import type { AppContext } from '../../context.js';
import type { DomainEvent } from '../../platform/events.js';
import { purgeSkillSource } from '../personal-agent/skills-retention.js';
import { purgeDreamSource } from '../personal-agent/memory.js';
import { purgeMemoryFileSource } from '../personal-agent/memory-files.js';
import { materialAccess } from '../personal-agent/materials-access.js';
import { purgeCandidate } from '../personal-agent/candidates.js';
import { purgeRetainedTurn } from './conversations.js';
import { retentionStatus, retainedRevision, type RetainedRevisionRow } from './source-retention.js';

// Source events carry local identifiers. Only derived objects linked to that record or account need checking.
export function cleanSourceDerivatives(ctx: AppContext, event: DomainEvent) {
  if (
    !/^(mail|connection|chat|message|conversation|feishu|qq|wechat|collection|saved|journal|footprint|health|portfolio|github|course|campus|assignment|ledger|assistant\.conversation|assistant\.material|assistant\.memory)[.]/.test(
      event.type,
    )
  )
    return;
  const items = ctx.db.all<{ target: string; target_id: string }>(
    `SELECT DISTINCT target,target_id FROM housebot_source_uses
    WHERE owner_id=? AND (source_id=? OR account_id=? OR parent_id=?)`,
    [event.ownerId, event.entityId, event.entityId, event.entityId],
  );
  if (!items.length) return;
  ctx.db.tx(() => {
    for (const item of items) {
      if (item.target === 'skill' || item.target === 'skill_preview') purgeSkillSource(ctx, event.ownerId, item.target_id, item.target);
      if (item.target === 'memory' || item.target === 'dream_feedback' || item.target === 'dream_source')
        purgeDreamSource(ctx, event.ownerId, item.target_id, item.target);
      if (item.target === 'memory_file') purgeMemoryFileSource(ctx, event.ownerId, item.target_id);
      if (item.target === 'preference') {
        const p = ctx.db.get<{ source_refs: string }>(
          'SELECT source_refs FROM personal_agent_preferences WHERE owner_id=? AND key=?',
          [event.ownerId, item.target_id],
        );
        if (p && retentionStatus(ctx, event.ownerId, JSON.parse(p.source_refs)) === 'revoked')
          ctx.db.run('DELETE FROM personal_agent_preferences WHERE owner_id=? AND key=?', [
            event.ownerId,
            item.target_id,
          ]);
      }
      if (item.target === 'assignment') {
        const a = ctx.db.get<{ instruction_source_refs: string }>(
          'SELECT instruction_source_refs FROM personal_agent_tasks WHERE owner_id=? AND task_id=?',
          [event.ownerId, item.target_id],
        );
        if (a && retentionStatus(ctx, event.ownerId, JSON.parse(a.instruction_source_refs)) === 'revoked')
          ctx.db.run(
            "UPDATE personal_agent_tasks SET instruction='委托来源当前不可用。',source_title=NULL,revision_instruction=NULL WHERE owner_id=? AND task_id=?",
            [event.ownerId, item.target_id],
          );
      }
      if (item.target === 'material' || item.target === 'snapshot')
        materialAccess(ctx, event.ownerId, item.target_id, item.target);
      if (item.target === 'turn') purgeRetainedTurn(ctx, event.ownerId, item.target_id);
      if (item.target === 'candidate') purgeCandidate(ctx, event.ownerId, item.target_id);
      if (item.target === 'revision') {
        const row = ctx.db.get<RetainedRevisionRow>(
          `SELECT r.* FROM personal_agent_revisions r JOIN personal_agent_tasks a ON a.task_id=r.task_id
          WHERE r.id=? AND a.owner_id=?`,
          [item.target_id, event.ownerId],
        );
        if (row) retainedRevision(ctx, event.ownerId, row);
      }
    }
  });
}
