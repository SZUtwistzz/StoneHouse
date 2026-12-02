import type { SourceRef } from '../ai/source-access.js';
import { indexSources } from '../ai/source-retention.js';
import { assertMaterialRefs, materialAccess, materialRefs, mergeMaterialRefs } from './materials-access.js';
import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import {
  canComparePrivateCommunications,
  projectMaterialPreview,
  reviewMaterialNames,
} from './materials-permission.js';
import { acceptableContents } from './materials-policy.js';
import type { Entry } from './materials-schema.js';

export const checksum = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export function assignedTask(ctx: AppContext, owner: string, task: string) {
  const assignment = ctx.db.get<{ lease_id: string | null }>(
    "SELECT lease_id FROM personal_agent_tasks WHERE task_id=? AND owner_id=? AND kind IN ('once','period') AND state IN ('queued','running','waiting','done')",
    [task, owner],
  );
  if (!assignment) throw Errors.notFound('助手委托');
  return assignment;
}

export function listAuthorizedFiles(ctx: AppContext, owner: string, query = '') {
  const term = query.trim().slice(0, 150);
  return ctx.db.all<{ id: string; name: string; folder: string; sha256: string; size: number }>(
    `WITH visible AS (
      SELECT f.id,COALESCE(n.name,'已授权文件') name,COALESCE(l.name,'文件夹') folder,f.sha256,f.size,f.changed_at
      FROM agent_material_files f JOIN agent_file_grants g ON g.id=f.grant_id
      LEFT JOIN agent_material_model_names n ON n.owner_id=g.owner_id AND n.name=f.name
      LEFT JOIN agent_material_model_names l ON l.owner_id=g.owner_id AND l.name=g.label
      WHERE g.owner_id=? AND g.revoked_at IS NULL AND f.present=1
    ) SELECT id,name,folder,sha256,size FROM visible WHERE instr(lower(name||' '||folder||' '||id),lower(?))>0
      ORDER BY changed_at DESC,id LIMIT 64`,
    [owner, term],
  );
}

export function listTaskMaterials(ctx: AppContext, owner: string, task: string | null, query = '') {
  if (task !== null) assignedTask(ctx, owner, task);
  const term = query.trim().slice(0, 150);
  return {
    files: listAuthorizedFiles(ctx, owner, term),
    snapshots: ctx.db
      .all<{ id: string; name: string; sha256: string; size: number; taskId: string; fileId: string }>(
        `WITH visible AS (
        SELECT s.id,COALESCE(n.name,'已保存材料') name,s.sha256,s.size,s.task_id,s.created_at,s.file_id
        FROM agent_material_snapshots s LEFT JOIN agent_material_model_names n ON n.owner_id=s.owner_id AND n.name=s.name
        WHERE s.owner_id=? AND s.retired=0 AND (? IS NOT NULL OR EXISTS (
          SELECT 1 FROM agent_material_files f JOIN agent_file_grants g ON g.id=f.grant_id
          WHERE g.owner_id=s.owner_id AND g.revoked_at IS NULL AND f.id=s.file_id AND f.present=1 AND f.sha256=s.sha256))
      ) SELECT id,name,sha256,size,task_id taskId,file_id fileId FROM visible WHERE instr(lower(name||' '||id),lower(?))>0
        ORDER BY (task_id=?) DESC,created_at DESC,id LIMIT 64`,
        [owner, task, term, task],
      )
      .filter((s) => materialAccess(ctx, owner, s.id, 'snapshot').state === 'readable'),
    runs: task === null ? [] : ctx.db
      .all<{ id: string; name: string; taskId: string; artifactId: string; sha256: string }>(
        `WITH visible AS (
        SELECT r.id,COALESCE(n.name,'脚本产物') name,r.task_id,r.artifact_id,r.output_sha256,r.created_at
        FROM agent_material_runs r LEFT JOIN agent_material_model_names n ON n.owner_id=r.owner_id AND n.name=r.name
        WHERE r.owner_id=? AND r.retired=0 AND r.artifact_id IS NOT NULL
      ) SELECT id,name,task_id taskId,artifact_id artifactId,output_sha256 sha256 FROM visible
        WHERE instr(lower(name||' '||id||' '||artifact_id),lower(?))>0
        ORDER BY (task_id=?) DESC,created_at DESC,id LIMIT 64`,
        [owner, term, task],
      )
      .filter((r) => materialAccess(ctx, owner, r.id, 'material').state === 'readable'),
  };
}

type FileRow = { id: string; name: string; sha256: string; size: number; file_key: string; present: number };
type GrantIdentity = { id: string; owner_id: string; revision: number };
type Pending = { id: string; task_id: string; file_id: string; sha256: string };

export function retireRequests(ctx: AppContext, owner: string, fileId: string) {
  const rows = ctx.db.all<Pending>(
    "UPDATE agent_file_requests SET state='unavailable' WHERE file_id=? AND state='requested' RETURNING id,task_id,file_id,sha256",
    [fileId],
  );
  for (const row of rows) ctx.events.record(owner, 'assistant.material.unavailable', 'task', row.task_id, { fileId });
}

export function updateCatalog(ctx: AppContext, grant: GrantIdentity, baseRevision: number, entries: Entry[]) {
  return ctx.db.tx(() => {
    const live = ctx.db.get<{ revision: number; label: string }>(
      'SELECT revision,label FROM agent_file_grants WHERE id=? AND owner_id=? AND revoked_at IS NULL',
      [grant.id, grant.owner_id],
    );
    if (!live) throw Errors.unauthenticated();
    if (baseRevision !== live.revision) throw Errors.conflict('CATALOG_CHANGED', '请重新获取目录版本');
    reviewMaterialNames(ctx, grant.owner_id, [live.label, ...entries.map((entry) => entry.name)]);
    const previous = new Map(
      ctx.db
        .all<FileRow>('SELECT id,name,sha256,size,file_key,present FROM agent_material_files WHERE grant_id=?', [
          grant.id,
        ])
        .map((f) => [f.file_key, f]),
    );
    const now = ctx.clock.now();
    const changedFiles: string[] = [];
    for (const entry of entries) {
      const old = previous.get(entry.key);
      previous.delete(entry.key);
      if (old?.present && old.name === entry.name && old.sha256 === entry.sha256 && old.size === entry.size) continue;
      const id = old?.id ?? newId('af');
      if (old) retireRequests(ctx, grant.owner_id, id);
      ctx.db.run(
        `INSERT INTO agent_material_files(id,grant_id,file_key,name,sha256,size,present,changed_at) VALUES(?,?,?,?,?,?,1,?)
        ON CONFLICT(grant_id,file_key) DO UPDATE SET name=excluded.name,sha256=excluded.sha256,size=excluded.size,present=1,changed_at=excluded.changed_at`,
        [id, grant.id, entry.key, entry.name, entry.sha256, entry.size, now],
      );
      changedFiles.push(id);
    }
    for (const old of previous.values()) {
      if (!old.present) continue;
      retireRequests(ctx, grant.owner_id, old.id);
      ctx.db.run('UPDATE agent_material_files SET present=0,changed_at=? WHERE id=?', [now, old.id]);
      changedFiles.push(old.id);
    }
    const revision = live.revision + (changedFiles.length ? 1 : 0);
    ctx.db.run('UPDATE agent_file_grants SET revision=?,seen_at=? WHERE id=?', [revision, now, grant.id]);
    if (changedFiles.length) {
      ctx.events.record(grant.owner_id, 'assistant.material.changed', 'material_grant', grant.id, {
        revision,
        count: changedFiles.length,
      });
      // Durable references route corrections to every affected prior task, including
      // newer calculations that reused the earlier snapshot or one of its descendants.
      const tasks = ctx.db.all<{ task_id: string }>(
        `
        WITH RECURSIVE affected(id) AS (
          SELECT id FROM agent_material_snapshots WHERE owner_id=? AND file_id IN (SELECT value FROM json_each(?))
          UNION SELECT r.artifact_id FROM affected a JOIN agent_run_inputs i ON i.input_id=a.id
              JOIN agent_material_runs r ON r.id=i.run_id AND r.owner_id=? AND r.artifact_id IS NOT NULL
        )
        SELECT task_id FROM agent_file_requests WHERE state='ready' AND snapshot_id IN (SELECT id FROM affected)
        UNION SELECT r.task_id FROM agent_material_runs r WHERE r.owner_id=? AND r.artifact_id IN (SELECT id FROM affected)
      `,
        [grant.owner_id, JSON.stringify(changedFiles), grant.owner_id, grant.owner_id],
      );
      for (const hit of tasks)
        ctx.events.record(grant.owner_id, 'assistant.material.changed', 'task', hit.task_id, {
          grantId: grant.id,
          revision,
        });
    }
    return { revision };
  });
}

export function requestTaskMaterial(
  ctx: AppContext,
  owner: string,
  task: string,
  fileId: string,
  observedRefs: SourceRef[] = [],
) {
  return ctx.db.tx(() => {
    assignedTask(ctx, owner, task);
    const file = ctx.db.get<{ sha256: string }>(
      `SELECT f.sha256 FROM agent_material_files f JOIN agent_file_grants g ON g.id=f.grant_id
      WHERE f.id=? AND f.present=1 AND g.owner_id=? AND g.revoked_at IS NULL`,
      [fileId, owner],
    );
    if (!file) throw Errors.notFound('已授权材料');
    const snapshot = ctx.db.get<{ id: string }>(
      'SELECT id FROM agent_material_snapshots WHERE file_id=? AND sha256=? AND owner_id=?',
      [fileId, file.sha256, owner],
    );
    if (snapshot) materialRefs(ctx, owner, snapshot.id, 'snapshot');
    const earlier = ctx.db.get<{ source_refs: string }>(
      'SELECT source_refs FROM agent_file_requests WHERE task_id=? AND file_id=? AND sha256=?',
      [task, fileId, file.sha256],
    );
    const refs = mergeMaterialRefs([
      ...observedRefs,
      ...(earlier ? (JSON.parse(earlier.source_refs) as SourceRef[]) : []),
    ]);
    assertMaterialRefs(ctx, owner, refs);
    const state = snapshot ? ('ready' as const) : ('requested' as const);
    ctx.db.run(
      `INSERT INTO agent_file_requests(id,task_id,file_id,sha256,state,snapshot_id,created_at,source_refs) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(task_id,file_id,sha256) DO UPDATE SET state=excluded.state,snapshot_id=excluded.snapshot_id,source_refs=excluded.source_refs`,
      [newId('fr'), task, fileId, file.sha256, state, snapshot?.id, ctx.clock.now(), JSON.stringify(refs)],
    );
    return { state, snapshotId: snapshot?.id ?? null };
  });
}

export function pollGrant(ctx: AppContext, grant: GrantIdentity) {
  const requests = ctx.db.all<{ id: string; key: string; sha256: string }>(
    `
    SELECT q.id,f.file_key key,q.sha256 FROM agent_file_requests q JOIN agent_material_files f ON f.id=q.file_id
    JOIN personal_agent_tasks t ON t.task_id=q.task_id AND t.owner_id=? AND t.state IN ('queued','running','waiting')
    WHERE f.grant_id=? AND f.present=1 AND f.sha256=q.sha256 AND q.state='requested' ORDER BY q.created_at,q.id LIMIT 24`,
    [grant.owner_id, grant.id],
  );
  ctx.db.run('UPDATE agent_file_grants SET seen_at=? WHERE id=?', [ctx.clock.now(), grant.id]);
  return { grantId: grant.id, revision: grant.revision, requests };
}

export async function saveRequestedSnapshot(ctx: AppContext, grant: GrantIdentity, requestId: string, data: string) {
  function request() {
    if (
      !ctx.db.get('SELECT 1 FROM agent_file_grants WHERE id=? AND owner_id=? AND revoked_at IS NULL', [
        grant.id,
        grant.owner_id,
      ])
    )
      throw Errors.unauthenticated();
    const row = ctx.db.get<
      Pending & {
        size: number;
        name: string;
        state: string;
        snapshot_id: string | null;
        active: number;
        source_refs: string;
      }
    >(
      `
      SELECT q.*,f.size,f.name,(f.present=1 AND f.sha256=q.sha256 AND t.state IN ('queued','running','waiting')) active
      FROM agent_file_requests q JOIN agent_material_files f ON f.id=q.file_id
      JOIN personal_agent_tasks t ON t.task_id=q.task_id AND t.owner_id=? WHERE q.id=? AND f.grant_id=?`,
      [grant.owner_id, requestId, grant.id],
    );
    if (!row) throw Errors.notFound('文件请求');
    assertMaterialRefs(ctx, grant.owner_id, JSON.parse(row.source_refs));
    if (row.snapshot_id) materialRefs(ctx, grant.owner_id, row.snapshot_id, 'snapshot');
    if (row.state !== 'ready' && (!row.active || row.state !== 'requested'))
      throw Errors.conflict('MATERIAL_MOVED', '材料或委托已变更');
    return row;
  }
  const first = request();
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data || checksum(bytes) !== first.sha256)
    throw Errors.conflict('MATERIAL_VERSION', '内容与请求的版本不一致');
  if (first.state === 'ready' && first.snapshot_id) return { snapshotId: first.snapshot_id };
  if (bytes.length !== first.size || !acceptableContents(first.name, bytes))
    throw new AppError(422, 'MATERIAL_PROTECTED', '该文件不属于可交接的普通材料');
  const previewAllowed =
    canComparePrivateCommunications(ctx, grant.owner_id) &&
    !!(await projectMaterialPreview(ctx, grant.owner_id, first.name, bytes))?.preview;
  return ctx.db.tx(() => {
    // Parsing may have yielded. Recheck the device, selected source version and task
    // before committing the bytes, especially if a grant was revoked in the meantime.
    const row = request();
    if (row.state === 'ready' && row.snapshot_id) return { snapshotId: row.snapshot_id };
    if (first.name !== row.name || first.sha256 !== row.sha256 || first.size !== row.size)
      throw Errors.conflict('MATERIAL_MOVED', '材料或委托已变更');
    const refs = JSON.parse(row.source_refs) as SourceRef[];
    if (!refs.length) reviewMaterialNames(ctx, grant.owner_id, [row.name]);
    const existing = ctx.db.get<{ id: string }>(
      'SELECT id FROM agent_material_snapshots WHERE file_id=? AND sha256=?',
      [row.file_id, row.sha256],
    );
    const id = existing?.id ?? newId('snap');
    if (existing) materialRefs(ctx, grant.owner_id, id, 'snapshot');
    else {
      ctx.db.run(
        `INSERT INTO agent_material_snapshots(id,owner_id,task_id,file_id,name,size,sha256,bytes,created_at,preview_allowed,source_refs)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          grant.owner_id,
          row.task_id,
          row.file_id,
          row.name,
          row.size,
          row.sha256,
          bytes,
          ctx.clock.now(),
          previewAllowed && canComparePrivateCommunications(ctx, grant.owner_id),
          JSON.stringify(refs),
        ],
      );
      indexSources(ctx, grant.owner_id, 'snapshot', id, refs);
    }
    const ready = ctx.db.all<{ task_id: string }>(
      `UPDATE agent_file_requests SET state='ready',snapshot_id=?
      WHERE file_id=? AND sha256=? AND state='requested' RETURNING task_id`,
      [id, row.file_id, row.sha256],
    );
    for (const hit of ready)
      ctx.events.record(grant.owner_id, 'assistant.material.ready', 'task', hit.task_id, { fileId: row.file_id });
    return { snapshotId: id };
  });
}
