import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { materialFileRef, type SourceRef } from '../ai/source-access.js';
import { assertMaterialRefs, materialRefs, mergeMaterialRefs } from './materials-access.js';
import { taskOriginal } from './dream-task-source.js';
import { assignedTask, checksum } from './materials-files.js';
import {
  activeSkillChat,
  canonicalMaterialParams,
  materialEngine,
  materialFingerprint,
  materialRun,
  retainedMaterial,
} from './materials-runs.js';
import { RunInput, ScriptSpec, TOTAL_INPUT_BYTES, type MaterialRun } from './materials-schema.js';
import { assertSkillTextSafe } from './skills-schema.js';

export function skillScope(ctx: AppContext, owner: string, task: string, allowChat: boolean) {
  if (allowChat && activeSkillChat(ctx, owner, task)) return { chat: true, refs: [] as SourceRef[] };
  assignedTask(ctx, owner, task);
  const row = ctx.db.get<{
    instruction_source_refs: string;
    working_note_refs: string;
  }>('SELECT instruction_source_refs,working_note_refs FROM personal_agent_tasks WHERE owner_id=? AND task_id=?', [
    owner,
    task,
  ])!;
  const original = taskOriginal(ctx, owner, task);
  if (original === null) throw Errors.notFound('原委托来源');
  const refs = mergeMaterialRefs([
    ...JSON.parse(row.instruction_source_refs),
    ...JSON.parse(row.working_note_refs),
    ...(original?.sourceRefs ?? []),
  ]);
  assertMaterialRefs(ctx, owner, refs);
  return { chat: false, refs };
}

/** Historical material receipts may predate live file refs. Follow their actual input edges to the grants. */
export function skillInputRefs(
  ctx: AppContext,
  owner: string,
  inputIds: string[],
  task: string,
  chat: boolean,
  evidence = false,
) {
  const direct = new Set(inputIds);
  const lineage = new Set(inputIds);
  const refs: SourceRef[] = [];
  for (const id of lineage) {
    if (lineage.size > 1024) throw new AppError(422, 'SKILL_INPUT_LIMIT', '材料来源数量超出运行上限');
    const snapshot = ctx.db.get<{ file_id: string; sha256: string }>(
      'SELECT file_id,sha256 FROM agent_material_snapshots WHERE id=? AND owner_id=? AND retired=0',
      [id, owner],
    );
    if (snapshot) {
      const live = materialFileRef(ctx, owner, snapshot.file_id);
      if (!live?.generation?.startsWith(snapshot.sha256 + ':')) throw Errors.notFound('已授权材料');
      const selection = ctx.db.get<{ source_refs: string }>(
        "SELECT source_refs FROM agent_file_requests WHERE task_id=? AND file_id=? AND snapshot_id=? AND sha256=? AND state='ready'",
        [task, snapshot.file_id, id, snapshot.sha256],
      );
      if (direct.has(id) && !evidence && !chat && !selection) throw Errors.notFound('本委托已授权材料');
      refs.push(live, ...materialRefs(ctx, owner, id, 'snapshot'), ...JSON.parse(selection?.source_refs ?? '[]'));
      continue;
    }
    const produced = ctx.db.get<{ id: string; task_id: string }>(
      'SELECT id,task_id FROM agent_material_runs WHERE owner_id=? AND artifact_id=? AND retired=0 AND error_code IS NULL',
      [owner, id],
    );
    if (!produced || (direct.has(id) && !evidence && produced.task_id !== task))
      throw Errors.notFound('本次计算的材料');
    refs.push(...materialRefs(ctx, owner, produced.id, 'material'));
    for (const input of ctx.db.all<{ input_id: string }>('SELECT input_id FROM agent_run_inputs WHERE run_id=?', [
      produced.id,
    ]))
      lineage.add(input.input_id);
  }
  const merged = mergeMaterialRefs(refs);
  assertMaterialRefs(ctx, owner, merged);
  return merged;
}

type Manifest = {
  fingerprint: string;
  params: string;
  source_refs: string;
  skill_id: string | null;
  skill_version: number | null;
};
const invalidReceipt = () => Errors.conflict('SKILL_RUN_INVALID', '原运行尚未成功或与已验证材料不一致');

function attestedRun(ctx: AppContext, owner: string, run: MaterialRun, seen = new Set<string>()): boolean {
  if (seen.has(run.id) || seen.size > 64) return false;
  seen.add(run.id);
  const stored = ctx.db.get<Manifest>(
    'SELECT fingerprint,params,source_refs,skill_id,skill_version FROM agent_material_runs WHERE owner_id=? AND id=? AND retired=0',
    [owner, run.id],
  )!;
  const params = canonicalMaterialParams(run.params);
  if (params !== stored.params) return false;
  const matches = (attempt: string) =>
    materialFingerprint(
      owner,
      run.taskId,
      run.engine,
      run.script,
      run.name,
      params,
      run.inputs,
      run.rerunOf,
      attempt,
      JSON.parse(stored.source_refs),
      stored.skill_id ? { id: stored.skill_id, version: stored.skill_version! } : undefined,
    ) === stored.fingerprint;
  if (matches('')) return true;
  if (!run.rerunOf) return false;
  const key = ctx.db.get<{ key: string }>(
    `SELECT key FROM idempotency_keys WHERE owner_id=? AND route='/v1/assistant/runs/:id/rerun'
    AND status_code=200 AND json_valid(response_body) AND response_body->>'$.id'=?`,
    [owner, run.id],
  );
  if (key) return matches(key.key);
  // After the HTTP key expires, a successful deterministic replay still has its immutable parent.
  // Match its complete calculation and actual output to that independently attested run.
  const prior = materialRun(ctx, owner, run.rerunOf);
  const parentRefs = materialRefs(ctx, owner, prior.id, 'material');
  const parent = ctx.db.get<Pick<Manifest, 'skill_id' | 'skill_version'>>(
    'SELECT skill_id,skill_version FROM agent_material_runs WHERE owner_id=? AND id=?',
    [owner, prior.id],
  );
  return (
    !!parent &&
    parent.skill_id === stored.skill_id &&
    parent.skill_version === stored.skill_version &&
    prior.taskId === run.taskId &&
    JSON.stringify(mergeMaterialRefs(parentRefs)) ===
      JSON.stringify(mergeMaterialRefs(JSON.parse(stored.source_refs))) &&
    prior.status === run.status &&
    prior.errorCode === run.errorCode &&
    prior.engine === run.engine &&
    prior.name === run.name &&
    prior.script === run.script &&
    canonicalMaterialParams(prior.params) === params &&
    JSON.stringify(prior.inputs) === JSON.stringify(run.inputs) &&
    prior.artifact?.sha256 === run.artifact?.sha256 &&
    attestedRun(ctx, owner, prior, seen)
  );
}

export function verifiedSkillExample(ctx: AppContext, owner: string, task: string, runId: string) {
  const scope = skillScope(ctx, owner, task, false);
  const run = materialRun(ctx, owner, runId);
  if (run.taskId !== task) throw Errors.notFound('本委托的运行记录');
  if (run.status !== 'succeeded' || run.errorCode || !run.artifact || run.engine !== materialEngine)
    throw invalidReceipt();
  const ids = skillManifestInputIds(run);
  const refs = mergeMaterialRefs([
    ...scope.refs,
    ...materialRefs(ctx, owner, runId, 'material'),
    ...skillInputRefs(ctx, owner, ids, task, false, true),
  ]);
  const spec = assertSkillManifest(ctx, owner, run, ids);
  const { bytes } = retainedMaterial(ctx, owner, run.artifact.id);
  if (bytes.length !== run.artifact.size || checksum(bytes) !== run.artifact.sha256) throw invalidReceipt();
  // Explicitly include params and the ordered sequence of input byte hashes (including repeats and zero inputs).
  const inputHash = checksum(JSON.stringify([canonicalMaterialParams(spec.params), run.inputs.map((i) => i.sha256)]));
  return { run, spec, inputHash, outputHash: run.artifact.sha256, refs };
}

export function skillManifestInputIds(run: MaterialRun) {
  if (!RunInput.array().max(16).safeParse(run.inputs).success) throw invalidReceipt();
  return run.inputs.map((i) => i.id);
}

/** Verify the immutable inputs only after their current authorization has been checked. */
export function assertSkillManifest(ctx: AppContext, owner: string, run: MaterialRun, ids: string[]) {
  const spec = ScriptSpec.safeParse({
    name: run.name,
    script: run.script,
    params: run.params,
    inputIds: ids,
  });
  if (!spec.success || !attestedRun(ctx, owner, run)) throw invalidReceipt();
  assertSkillTextSafe(run.script);
  assertSkillTextSafe(run.name);
  if (run.inputs.reduce((n, i) => n + i.size, 0) > TOTAL_INPUT_BYTES) throw invalidReceipt();
  const observed = ctx.db.all<{ input_id: string }>(
    'SELECT input_id FROM agent_run_inputs WHERE run_id=? ORDER BY input_id',
    [run.id],
  );
  if (JSON.stringify(observed.map((i) => i.input_id)) !== JSON.stringify([...new Set(ids)].sort()))
    throw invalidReceipt();
  for (const input of run.inputs) {
    const { name, bytes } = retainedMaterial(ctx, owner, input.id);
    if (name !== input.name || bytes.length !== input.size || checksum(bytes) !== input.sha256) throw invalidReceipt();
  }
  return spec.data;
}
