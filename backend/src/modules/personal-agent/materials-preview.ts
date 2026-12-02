import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { assignedTask } from './materials-files.js';
import { clearedMaterialNames, projectMaterialPreview, protectedMaterialName } from './materials-permission.js';
import { materialRefs } from './materials-access.js';
import { retainedMaterial } from './materials-runs.js';

export async function inspectTaskMaterial(ctx: AppContext, owner: string, task: string | null, id: string) {
  if (task !== null) assignedTask(ctx, owner, task);
  materialRefs(ctx, owner, id, 'snapshot');
  // The originating Web process can check the real chat store. Its decision travels
  // with the immutable snapshot. The independent assistant never opens that volume.
  const row = ctx.db.get<{ id: string; name: string; sha256: string; size: number; preview_allowed: number }>(
    'SELECT id,name,sha256,size,preview_allowed FROM agent_material_snapshots WHERE id=? AND owner_id=?',
    [id, owner],
  );
  if (!row) throw Errors.notFound('材料原件');
  const { preview_allowed, ...item } = row;
  const metadata = { ...item, kind: 'metadata' as const, preview: null };
  if (!clearedMaterialNames(ctx, owner, [row.name]).has(row.name) || protectedMaterialName(ctx, owner, row.name))
    return { ...metadata, name: '已保存材料' };
  if (!preview_allowed) return metadata;
  const { bytes } = retainedMaterial(ctx, owner, id);
  const preview = await projectMaterialPreview(ctx, owner, row.name, bytes);
  materialRefs(ctx, owner, id, 'snapshot');
  return preview ? { ...item, ...preview } : metadata;
}
