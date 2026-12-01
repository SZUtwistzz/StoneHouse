import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import type { SourceRef } from '../ai/source-access.js';
import { retentionStatus } from '../ai/source-retention.js';

export function mergeMaterialRefs(refs: SourceRef[]): SourceRef[] {
  const keyed = new Map(
    refs.map((ref) => [
      JSON.stringify([ref.ownerId, ref.kind, ref.id, ref.accountId, ref.parentId, ref.generation]),
      ref,
    ]),
  );
  return [...keyed.keys()].sort().map((key) => keyed.get(key)!);
}

export function assertMaterialRefs(ctx: AppContext, owner: string, refs: SourceRef[]) {
  const state = retentionStatus(ctx, owner, refs);
  if (state === 'unavailable')
    throw new AppError(503, 'MATERIAL_SOURCE_UNAVAILABLE', '来源暂不可用', { retryable: true });
  if (state === 'revoked') throw Errors.notFound('材料原件');
}

export type MaterialKind = 'material' | 'snapshot';
export function materialAccess(ctx: AppContext, owner: string, id: string, kind: MaterialKind) {
  const table = kind === 'material' ? 'agent_material_runs' : 'agent_material_snapshots';
  const row = ctx.db.get<{ source_refs: string; retired: number }>(
    'SELECT source_refs,retired FROM ' +
      table +
      ' WHERE owner_id=? AND ' +
      (kind === 'material' ? '(id=? OR artifact_id=?)' : 'id=?'),
    kind === 'material' ? [owner, id, id] : [owner, id],
  );
  if (!row || row.retired) return { state: 'revoked' as const, refs: [] };
  const refs = JSON.parse(row.source_refs) as SourceRef[];
  const state = retentionStatus(ctx, owner, refs);
  if (state === 'revoked') {
    if (kind === 'material')
      ctx.db.run(
        `UPDATE agent_material_runs SET retired=1,name='已撤回材料',script='',params='{}',inputs='[]',
      output_bytes=NULL,output_size=NULL,output_sha256=NULL,diagnostic=NULL,error_code='SOURCE_REVOKED'
      WHERE owner_id=? AND (id=? OR artifact_id=?)`,
        [owner, id, id],
      );
    else
      ctx.db.run(
        "UPDATE agent_material_snapshots SET retired=1,name='已撤回材料',bytes=X'',preview_allowed=0 WHERE owner_id=? AND id=?",
        [owner, id],
      );
  }
  return { state, refs };
}

export function materialRefs(ctx: AppContext, owner: string, id: string, kind: MaterialKind): SourceRef[] {
  const { state, refs } = materialAccess(ctx, owner, id, kind);
  if (state === 'unavailable')
    throw new AppError(503, 'MATERIAL_SOURCE_UNAVAILABLE', '来源暂不可用', { retryable: true });
  if (state === 'revoked') throw Errors.notFound('材料原件');
  return refs;
}
