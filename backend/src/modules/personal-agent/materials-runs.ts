import { redactSecrets } from '../ai/redact-secrets.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources } from '../ai/source-retention.js';
import { materialRefs, mergeMaterialRefs, assertMaterialRefs } from './materials-access.js';
import { createRequire } from 'node:module';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso } from '../../platform/time.js';
import { assignedTask, checksum } from './materials-files.js';
import { clearedMaterialNames, reviewMaterialNames } from './materials-permission.js';
import { acceptableContents, allowedMaterialName } from './materials-policy.js';
import { readMaterialText } from './materials-text.js';
import { isolatedMaterialOperation } from './materials-isolate.js';
import {
  OUTPUT_BYTES,
  TOTAL_INPUT_BYTES,
  ScriptSpec,
  type ScriptDiagnostic,
  type MaterialRun,
} from './materials-schema.js';

const dependencies = createRequire(import.meta.url)('../../../package.json').dependencies as Record<string, string>;
export const materialEngine =
  'quickjs-emscripten@' +
  dependencies['quickjs-emscripten'] +
  '/release-sync/materials-v1 (unpdf ' +
  dependencies.unpdf +
  ', fflate ' +
  dependencies.fflate +
  ')';
const downloadHref = (id: string) => '/v1/assistant/materials/' + id + '/download';
type Input = MaterialRun['inputs'][number];
type WorkerInput = Pick<Input, 'id' | 'name' | 'sha256'> & { text: string | null; base64: string };
type RunRow = {
  id: string;
  task_id: string;
  name: string;
  script: string;
  params: string;
  inputs: string;
  engine: string;
  rerun_of: string | null;
  artifact_id: string | null;
  output_sha256: string | null;
  output_size: number | null;
  error_code: string | null;
  diagnostic: string | null;
  created_at: number;
  skill_id: string | null;
  skill_version: number | null;
};
const columns =
  'id,task_id,name,script,params,inputs,engine,rerun_of,artifact_id,output_sha256,output_size,error_code,diagnostic,created_at,skill_id,skill_version';
function view(row: RunRow): MaterialRun {
  return {
    id: row.id,
    taskId: row.task_id,
    name: row.name,
    status: row.artifact_id ? 'succeeded' : 'failed',
    engine: row.engine,
    script: row.script,
    params: JSON.parse(row.params),
    inputs: JSON.parse(row.inputs),
    artifact: row.artifact_id
      ? {
          id: row.artifact_id,
          name: row.name,
          size: row.output_size!,
          sha256: row.output_sha256!,
          downloadHref: downloadHref(row.artifact_id),
        }
      : null,
    errorCode: row.error_code,
    diagnostic: row.diagnostic ? JSON.parse(row.diagnostic) : null,
    createdAt: toBjIso(row.created_at),
    rerunOf: row.rerun_of,
  };
}

function materialRecord(ctx: AppContext, owner: string, id: string) {
  materialRefs(ctx, owner, id, 'material');
  const row = ctx.db.get<RunRow>('SELECT ' + columns + ' FROM agent_material_runs WHERE owner_id=? AND id=?', [
    owner,
    id,
  ]);
  if (!row) throw Errors.notFound('脚本记录');
  return row;
}

export function materialRun(ctx: AppContext, owner: string, id: string) {
  return view(materialRecord(ctx, owner, id));
}

export function assertDeliveryRuns(ctx: AppContext, owner: string, task: string, ids: string[]): void {
  if (!ids.length) return;
  const count = ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) n FROM agent_material_runs WHERE owner_id=? AND task_id=?
    AND artifact_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,
    [owner, task, JSON.stringify(ids)],
  )!.n;
  if (count !== ids.length) throw Errors.conflict('MATERIAL_DELIVERY_INVALID', '交付所引用的脚本尚未在本委托成功完成');
  for (const id of ids) materialRefs(ctx, owner, id, 'material');
}

function inputInfo(ctx: AppContext, owner: string, id: string) {
  const info = ctx.db.get<Omit<Input, 'downloadHref'> & { kind: 'snapshot' | 'material' }>(
    `
    SELECT 'snapshot' kind,id,task_id taskId,name,size,sha256 FROM agent_material_snapshots WHERE owner_id=? AND id=?
    UNION ALL SELECT 'material',artifact_id,task_id,name,output_size,output_sha256 FROM agent_material_runs WHERE owner_id=? AND artifact_id=?
  `,
    [owner, id, owner, id],
  );
  if (!info) throw Errors.notFound('材料快照');
  const { kind, ...rest } = info;
  return { info: { ...rest, downloadHref: downloadHref(id) }, refs: materialRefs(ctx, owner, id, kind) };
}
export function retainedMaterial(ctx: AppContext, owner: string, id: string) {
  const { info } = inputInfo(ctx, owner, id);
  const row = ctx.db.get<{ bytes: Uint8Array }>(
    `SELECT bytes FROM agent_material_snapshots WHERE owner_id=? AND id=?
     UNION ALL SELECT output_bytes FROM agent_material_runs WHERE owner_id=? AND artifact_id=?`,
    [owner, id, owner, id],
  );
  if (!row) throw Errors.notFound('材料快照');
  const bytes = Buffer.from(row.bytes);
  if (checksum(bytes) !== info.sha256) throw new AppError(409, 'MATERIAL_INTEGRITY', '存档与校验值不一致');
  return { name: info.name, bytes };
}

type WorkerResult =
  { errorCode: string; diagnostic?: ScriptDiagnostic } | { encoding: 'utf8' | 'base64'; contents: string };
function evaluate(script: string, params: ScriptSpec['params'], inputs: WorkerInput[]) {
  return isolatedMaterialOperation<WorkerResult>(
    'materials-worker',
    { script, params, inputs, outputLimit: OUTPUT_BYTES },
    { errorCode: 'SCRIPT_LIMIT' },
  );
}

export async function previewMaterialScript(spec: ScriptSpec, previews: { id: string; name: string; sha256: string; preview: string }[]) {
  if (Buffer.byteLength(JSON.stringify(spec.params)) > 32_768)
    throw new AppError(422, 'SCRIPT_PARAMS_LIMIT', '脚本参数超出上限');
  const result = await evaluate(spec.script, spec.params, previews.map(({ preview, ...file }) => ({
    ...file, text: preview, base64: Buffer.from(preview).toString('base64'),
  })));
  if ('errorCode' in result) return result;
  if (result.encoding !== 'utf8') return { errorCode: 'SCRIPT_OUTPUT' };
  return { text: redactSecrets(result.contents).slice(0, 8_000) };
}

export function canonicalMaterialParams(params: Record<string, unknown>) {
  return JSON.stringify(params, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
}

export function materialFingerprint(
  owner: string, task: string, engine: string, script: string, name: string, params: string,
  inputs: Input[], rerunOf: string | null, attempt: string, refs: SourceRef[], skill?: { id: string; version: number },
) {
  return checksum(JSON.stringify([
    owner, task, engine, script, name, params, inputs, rerunOf, attempt,
    ...(refs.length ? [refs] : []), ...(skill ? [['skill', skill.id, skill.version]] : []),
  ]));
}

export function activeSkillChat(ctx: AppContext, owner: string, scope: string) {
  return !!ctx.db.get(`SELECT 1 FROM personal_agent_runs WHERE owner_id=? AND mode='chat' AND status='running'
    AND finished_at IS NULL AND (skill_scope=? OR id=?)`, [owner, scope, scope]);
}

const inFlight = new WeakMap<AppContext, Map<string, Promise<MaterialRun>>>();
async function run(
  ctx: AppContext,
  owner: string,
  task: string,
  input: unknown,
  rerunOf: string | null,
  attempt: string,
  assertActive?: () => void,
  observedRefs: SourceRef[] = [],
  skill?: { id: string; version: number; checkAuthorization: () => void },
) {
  const scope = () => skill && activeSkillChat(ctx, owner, task) ? { lease_id: null } : assignedTask(ctx, owner, task);
  const assignment = scope();
  // An explicit owner replay has an idempotency key. Automatic tools are bound
  // to the worker lease that actually started this calculation.
  const lease = attempt ? null : assignment.lease_id;
  function checkLease() {
    assertActive?.();
    skill?.checkAuthorization();
    if (
      lease &&
      !ctx.db.get(
        `SELECT 1 FROM personal_agent_tasks WHERE owner_id=? AND task_id=?
      AND (state='running' OR (state='waiting' AND watch_event_seq IS NOT NULL))
      AND lease_id=? AND lease_until>?`,
        [owner, task, lease, assertActive ? 0 : Date.now()],
      )
    ) {
      throw Errors.conflict('SCRIPT_LEASE_ENDED', '本轮委托已结束');
    }
  }
  checkLease();
  const spec = ScriptSpec.parse(input);
  const params = canonicalMaterialParams(spec.params);
  if (Buffer.byteLength(params) > 32_768) throw new AppError(422, 'SCRIPT_PARAMS_LIMIT', '脚本参数超出上限');
  const records = spec.inputIds.map((id) => inputInfo(ctx, owner, id));
  const refs = mergeMaterialRefs([...observedRefs, ...records.flatMap((row) => row.refs)]);
  const inputs = records.map((row) => row.info);
  assertMaterialRefs(ctx, owner, refs);
  if (inputs.reduce((sum, item) => sum + item.size, 0) > TOTAL_INPUT_BYTES)
    throw new AppError(422, 'SCRIPT_INPUT_LIMIT', '所选输入超过运行上限');
  const fingerprint = materialFingerprint(owner, task, materialEngine, spec.script, spec.name, params, inputs, rerunOf, attempt, refs, skill);
  const existing = () =>
    ctx.db.get<RunRow>(
      'SELECT ' + columns + ' FROM agent_material_runs WHERE owner_id=? AND task_id=? AND fingerprint=?',
      [owner, task, fingerprint],
    );
  const cached = existing();
  if (cached) return materialRun(ctx, owner, cached.id);
  let running = inFlight.get(ctx);
  if (!running) {
    running = new Map();
    inFlight.set(ctx, running);
  }
  const executionKey = fingerprint + '/' + (lease ?? '');
  const pending = running.get(executionKey);
  if (pending) return materialRun(ctx, owner, (await pending).id);

  async function execute(): Promise<MaterialRun> {
    const values: WorkerInput[] = [];
    for (const { id, name, sha256 } of inputs) {
      checkLease();
      const { bytes } = retainedMaterial(ctx, owner, id);
      values.push({ id, name, sha256, text: await readMaterialText(name, bytes), base64: bytes.toString('base64') });
    }
    checkLease();
    assertMaterialRefs(ctx, owner, refs);
    const result = await evaluate(spec.script, JSON.parse(params) as ScriptSpec['params'], values);
    let output: Buffer | null = null;
    let error = 'errorCode' in result ? result.errorCode : null;
    if ('contents' in result) {
      const data = Buffer.from(result.contents, result.encoding);
      if (
        data.byteLength > OUTPUT_BYTES ||
        (result.encoding === 'base64' && data.toString('base64') !== result.contents)
      )
        error = 'SCRIPT_OUTPUT';
      else output = data;
    }
    return ctx.db.tx(() => {
      checkLease();
      assertMaterialRefs(ctx, owner, refs);
      scope();
      const other = existing();
      if (other) return materialRun(ctx, owner, other.id);
      const id = newId('run');
      if (!refs.length) reviewMaterialNames(ctx, owner, [spec.name]);
      ctx.db.run(
        `INSERT INTO agent_material_runs(id,owner_id,task_id,fingerprint,name,script,params,inputs,engine,rerun_of,
        artifact_id,output_sha256,output_size,output_bytes,error_code,diagnostic,source_refs,created_at,skill_id,skill_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          owner,
          task,
          fingerprint,
          spec.name,
          spec.script,
          params,
          JSON.stringify(inputs),
          materialEngine,
          rerunOf,
          output ? newId('art') : null,
          output && checksum(output),
          output?.length,
          output,
          error,
          'diagnostic' in result && result.diagnostic ? JSON.stringify(result.diagnostic) : null,
          JSON.stringify(refs),
          ctx.clock.now(),
          skill?.id,
          skill?.version,
        ],
      );
      if (skill && output) {
        const counted = ctx.db.run(
          `UPDATE personal_agent_skills SET usage_count=usage_count+1,last_used_at=?
           WHERE owner_id=? AND id=? AND version=? AND disabled=0`, [ctx.clock.now(), owner, skill.id, skill.version],
        );
        if (!counted.changes) throw Errors.versionConflict({});
      }
      indexSources(ctx, owner, 'material', id, refs);
      for (const ref of new Set(spec.inputIds))
        ctx.db.run('INSERT INTO agent_run_inputs(run_id,input_id) VALUES(?,?)', [id, ref]);
      return materialRun(ctx, owner, id);
    });
  }
  const execution = execute();
  running.set(executionKey, execution);
  try {
    return await execution;
  } finally {
    running.delete(executionKey);
  }
}

function modelRun(ctx: AppContext, owner: string, result: MaterialRun): MaterialRun {
  materialRefs(ctx, owner, result.id, 'material');
  const cleared = clearedMaterialNames(ctx, owner, [result.name, ...result.inputs.map((input) => input.name)]);
  const name = cleared.has(result.name) ? result.name : '脚本产物';
  return {
    ...result,
    name,
    artifact: result.artifact && { ...result.artifact, name },
    inputs: result.inputs.map((input) => ({ ...input, name: cleared.has(input.name) ? input.name : '已保存材料' })),
  };
}

export async function executeMaterialScript(
  ctx: AppContext,
  owner: string,
  task: string,
  spec: unknown,
  assertActive?: () => void,
  observedRefs: SourceRef[] = [],
) {
  return modelRun(ctx, owner, await run(ctx, owner, task, spec, null, '', assertActive, observedRefs));
}

/** Only the stored-skill caller may bind an active chat audit as its receipt scope. */
export async function executeSkillMaterial(
  ctx: AppContext, owner: string, scope: string, input: { params: Record<string, unknown>; inputIds: string[] },
  skill: { id: string; version: number }, checkAuthorization: () => void, refs: SourceRef[], assertActive?: () => void,
  replay?: { priorId: string; attempt: string },
) {
  const saved = ctx.db.get<{name: string; script: string}>(
    'SELECT output_name AS name,script FROM personal_agent_skills WHERE owner_id=? AND id=? AND version=? AND disabled=0',
    [owner, skill.id, skill.version],
  );
  if (!saved) throw Errors.versionConflict({});
  const spec = { ...saved, params: input.params, inputIds: input.inputIds };
  const result = await run(ctx, owner, scope, spec, replay?.priorId ?? null, replay?.attempt ?? '', assertActive, refs, { ...skill, checkAuthorization });
  assertActive?.();
  checkAuthorization();
  return replay?.attempt ? result : modelRun(ctx, owner, result);
}

export async function rerunMaterialScript(
  ctx: AppContext,
  owner: string,
  targetTask: string,
  priorId: string,
  attempt = '',
  assertActive?: () => void,
  observedRefs: SourceRef[] = [],
) {
  const stored = materialRecord(ctx, owner, priorId);
  const prior = view(stored);
  if (prior.engine !== materialEngine) throw Errors.conflict('SCRIPT_ENGINE_CHANGED', '复跑需要原记录所用的引擎');
  const refs = mergeMaterialRefs([...observedRefs, ...materialRefs(ctx, owner, priorId, 'material')]);
  if (stored.skill_id !== null || stored.skill_version !== null) {
    if (!stored.skill_id || !stored.skill_version) throw Errors.conflict('SKILL_RUN_INVALID', '技能运行记录不完整');
    const { rerunPersonalSkill } = await import('./skills.js');
    return rerunPersonalSkill(ctx, owner, targetTask, prior, stored.skill_id, stored.skill_version, attempt, assertActive, refs);
  }
  const result = await run(
    ctx,
    owner,
    targetTask,
    { script: prior.script, name: prior.name, params: prior.params, inputIds: prior.inputs.map((i) => i.id) },
    priorId,
    attempt,
    assertActive,
    refs,
  );
  // Manual owner replays use the authenticated HTTP idempotency key. Automatic
  // replays can reference an original manifest by ID without exposing its raw names.
  return attempt ? result : modelRun(ctx, owner, result);
}

export function candidateMaterialRefs(ctx: AppContext, owner: string, task: string, runId: string): SourceRef[] {
  const row = ctx.db.get<{ source_refs: string }>(
    'SELECT source_refs FROM agent_material_runs WHERE owner_id=? AND task_id=? AND id=?',
    [owner, task, runId],
  );
  return row ? (JSON.parse(row.source_refs) as SourceRef[]) : [];
}

export async function candidateMaterialProof(ctx: AppContext, owner: string, task: string, runId: string) {
  const row = ctx.db.get<{ artifact_id: string; output_sha256: string; output_size: number; name: string }>(
    'SELECT artifact_id,output_sha256,output_size,name FROM agent_material_runs WHERE owner_id=? AND task_id=? AND id=?',
    [owner, task, runId],
  );
  if (!row?.artifact_id || !allowedMaterialName(row.name)) return null;
  const format = row.name.split('.').at(-1)!.toLowerCase();
  if (['png', 'jpg', 'jpeg', 'webp'].includes(format)) return null;
  try {
    materialRefs(ctx, owner, runId, 'material');
    const { bytes } = retainedMaterial(ctx, owner, row.artifact_id);
    if (!bytes.length || bytes.length !== row.output_size) return null;
    const document = ['pdf', 'docx', 'pptx', 'xlsx'].includes(format);
    if (document && !acceptableContents(row.name, bytes)) return null;
    const content = document
      ? await readMaterialText(row.name, bytes, true)
      : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!content || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) return null;
    if (format === 'json' || format === 'ipynb') {
      try {
        JSON.parse(content);
      } catch {
        return null;
      }
    }
    const cleaned = redactSecrets(content).trim();
    if (!cleaned) return null;
    const textCharacters = Array.from(cleaned).length;
    const truncated = cleaned.length > 1400;
    const head = truncated ? cleaned.slice(0, 650).replace(/[\uD800-\uDBFF]$/, '') : cleaned;
    const tail = truncated ? cleaned.slice(-650).replace(/^[\uDC00-\uDFFF]/, '') : '';
    const coverage = {
      kind: truncated ? ('head_tail' as const) : ('full_text' as const),
      textCharacters,
      omittedCharacters: truncated ? textCharacters - Array.from(head + tail).length : 0,
      basis:
        format === 'xlsx'
          ? '可见工作表的行与单元格存储值，包括已有的公式缓存值。'
          : document
            ? '提取的正文文字，不含图片、版式或嵌入对象。'
            : '解码并脱敏后的 UTF-8 原文。',
    };
    const excerpt = truncated ? head + '\n［中间省略 ' + coverage.omittedCharacters + ' 字］\n' + tail : cleaned;
    const sourceRefs = materialRefs(ctx, owner, runId, 'material');
    return { runId, name: row.name, sha256: row.output_sha256, size: bytes.length, format, excerpt, coverage, sourceRefs };
  } catch (err) {
    if (err instanceof AppError || err instanceof TypeError) return null;
    throw err;
  }
}
