import type { AppContext } from '../../context.js';
import { toBjIso } from '../../platform/time.js';
import { sourceStatus, type SourceRef } from './source-access.js';

export type Retention = { refs: SourceRef[]; conclusion: string | null; retired?: boolean };
export function retentionStatus(ctx: AppContext, owner: string, refs: SourceRef[]) {
  let unavailable = false;
  for (const ref of refs) {
    const state = sourceStatus(ctx, owner, ref);
    if (state === 'revoked') {
      // P0 hides unknown Dream sources but cannot attest their withdrawal. Record the exact
      // invalid generation before any of the shared retention paths erase a derived record.
      const proof = JSON.stringify([ref.ownerId, ref.kind, ref.id, ref.accountId ?? '', ref.parentId ?? '', ref.generation ?? '']);
      if (refs.some(r => r.kind === 'memory' || r.kind === 'dream_source'))
        ctx.db.run("INSERT OR IGNORE INTO housebot_read_generations VALUES(?,'dream-retired',?,1)", [owner, proof]);
      if (refs.some(r => r.kind === 'assistant_history' || r.kind === 'material_file'))
        ctx.db.run("INSERT OR IGNORE INTO housebot_read_generations VALUES(?,'chat-retired',?,1)", [owner, proof]);
      return state;
    }
    if (state === 'unavailable') unavailable = true;
  }
  return unavailable ? 'unavailable' : 'readable';
}

export function datedConclusion(conclusion: string | null, answeredAt: number | null) {
  const date = answeredAt == null ? '日期未知' : toBjIso(answeredAt).slice(0, 10);
  return date + ' · ' + (conclusion || '这次答复没有可单独保留的结论。');
}

export function indexSources(
  ctx: AppContext,
  owner: string,
  target: 'skill' | 'skill_preview' | 'material' | 'snapshot' | 'turn' | 'revision' | 'candidate' | 'assignment' | 'preference' | 'memory' | 'memory_file' | 'dream_feedback' | 'dream_source',
  id: string,
  refs: SourceRef[],
) {
  for (const ref of refs)
    if (ref.ownerId === owner)
      ctx.db.run(
        `INSERT OR IGNORE INTO housebot_source_uses(owner_id,kind,source_id,account_id,parent_id,target,target_id)
      VALUES(?,?,?,?,?,?,?)`,
        [owner, ref.kind, ref.id, ref.accountId ?? '', ref.parentId ?? '', target, id],
      );
}

export interface RetainedRevisionRow {
  id: string;
  task_id: string;
  body: string;
  citations: string;
  run_ids: string;
  source_refs: string;
  created_at: number;
  retention_conclusion: string | null;
  blocks: string | null;
  block_evidence: string | null;
}
export function retainedRevision<T extends RetainedRevisionRow>(ctx: AppContext, owner: string, row: T): T {
  const refs = JSON.parse(row.source_refs) as SourceRef[];
  const state = retentionStatus(ctx, owner, refs);
  if (state === 'readable') return row;
  const body = datedConclusion(row.retention_conclusion, row.created_at);
  if (state === 'revoked') {
    ctx.db.tx(() => {
      const changed = ctx.db.run(
        "UPDATE personal_agent_revisions SET body=?,citations='[]',run_ids='[]',blocks=NULL,block_evidence=NULL WHERE id=? AND (body<>? OR blocks IS NOT NULL OR citations<>'[]' OR run_ids<>'[]')",
        [body, row.id, body],
      );
      if (changed.changes && row.blocks) ctx.events.record(owner, 'assistant.updated', 'task', row.task_id);
    });
  }
  return { ...row, body, citations: '[]', run_ids: '[]', blocks: null, block_evidence: null };
}
