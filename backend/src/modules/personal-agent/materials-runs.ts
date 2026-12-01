import { createRequire } from 'node:module';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso } from '../../platform/time.js';
import { assignedTask, checksum } from './materials-files.js';
import { clearedMaterialNames, reviewMaterialNames } from './materials-permission.js';
import { readMaterialText } from './materials-text.js';
import { readContract } from './delivery-contract.js';
import { isolatedMaterialOperation } from './materials-isolate.js';
import { OUTPUT_BYTES, TOTAL_INPUT_BYTES, ScriptSpec, type MaterialRun } from './materials-schema.js';

const dependencies = createRequire(import.meta.url)('../../../package.json').dependencies as Record<string, string>;
const engine =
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
  created_at: number;
};
const columns =
  'id,task_id,name,script,params,inputs,engine,rerun_of,artifact_id,output_sha256,output_size,error_code,created_at';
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
    createdAt: toBjIso(row.created_at),
    rerunOf: row.rerun_of,
  };
}

export function materialRun(ctx: AppContext, owner: string, id: string) {
  const row = ctx.db.get<RunRow>('SELECT ' + columns + ' FROM agent_material_runs WHERE owner_id=? AND id=?', [
    owner,
    id,
  ]);
  if (!row) throw Errors.notFound('脚本记录');
  return view(row);
}

export function assertDeliveryRuns(ctx: AppContext, owner: string, task: string, ids: string[]): void {
  if (!ids.length) return;
  const count = ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) n FROM agent_material_runs WHERE owner_id=? AND task_id=?
    AND artifact_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,
    [owner, task, JSON.stringify(ids)],
  )!.n;
  if (count !== ids.length) throw Errors.conflict('MATERIAL_DELIVERY_INVALID', '交付所引用的脚本尚未在本委托成功完成');
}

function inputInfo(ctx: AppContext, owner: string, id: string): Input {
  const info = ctx.db.get<Omit<Input, 'downloadHref'>>(
    `
    SELECT id,task_id taskId,name,size,sha256 FROM agent_material_snapshots WHERE owner_id=? AND id=?
    UNION ALL SELECT artifact_id,task_id,name,output_size,output_sha256 FROM agent_material_runs WHERE owner_id=? AND artifact_id=?
  `,
    [owner, id, owner, id],
  );
  if (!info) throw Errors.notFound('材料快照');
  return { ...info, downloadHref: downloadHref(id) };
}
export function retainedMaterial(ctx: AppContext, owner: string, id: string) {
  const row = ctx.db.get<{ name: string; bytes: Uint8Array; sha256: string }>(
    `
    SELECT name,bytes,sha256 FROM agent_material_snapshots WHERE owner_id=? AND id=?
    UNION ALL SELECT name,output_bytes,output_sha256 FROM agent_material_runs WHERE owner_id=? AND artifact_id=?
  `,
    [owner, id, owner, id],
  );
  if (!row) throw Errors.notFound('材料快照');
  const bytes = Buffer.from(row.bytes);
  if (checksum(bytes) !== row.sha256) throw new AppError(409, 'MATERIAL_INTEGRITY', '存档与校验值不一致');
  return { name: row.name, bytes };
}

type WorkerResult = { errorCode: string } | { encoding: 'utf8' | 'base64'; contents: string };
function evaluate(script: string, params: ScriptSpec['params'], inputs: WorkerInput[]) {
  return isolatedMaterialOperation<WorkerResult>(
    'materials-worker',
    { script, params, inputs, outputLimit: OUTPUT_BYTES },
    { errorCode: 'SCRIPT_LIMIT' },
  );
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
) {
  const assignment = assignedTask(ctx, owner, task);
  // An explicit owner replay has an idempotency key. Automatic tools are bound
  // to the worker lease that actually started this calculation.
  const lease = attempt ? null : assignment.lease_id;
  const contract = readContract(ctx, owner, task);
  function checkLease() {
    assertActive?.();
    const current = readContract(ctx, owner, task);
    if (current.version !== contract.version || current.taskVersion !== contract.taskVersion)
      throw Errors.conflict('SCRIPT_LEASE_ENDED', '原委托要求已更新，请重新运行');
    if (
      lease &&
      !ctx.db.get(
        `SELECT 1 FROM personal_agent_tasks WHERE owner_id=? AND task_id=? AND state='running'
      AND lease_id=? AND lease_until>?`,
        [owner, task, lease, assertActive ? 0 : Date.now()],
      )
    ) {
      throw Errors.conflict('SCRIPT_LEASE_ENDED', '本轮委托已结束');
    }
  }
  checkLease();
  const spec = ScriptSpec.parse(input);
  const params = JSON.stringify(spec.params, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
  if (Buffer.byteLength(params) > 32_768) throw new AppError(422, 'SCRIPT_PARAMS_LIMIT', '脚本参数超出上限');
  const inputs = spec.inputIds.map((id) => inputInfo(ctx, owner, id));
  if (inputs.reduce((sum, item) => sum + item.size, 0) > TOTAL_INPUT_BYTES)
    throw new AppError(422, 'SCRIPT_INPUT_LIMIT', '所选输入超过运行上限');
  const contentKey = [owner, task, engine, spec.script, spec.name, params, inputs, rerunOf, attempt];
  const legacy = checksum(JSON.stringify(contentKey));
  const fingerprint = checksum(JSON.stringify([...contentKey, contract.version, contract.taskVersion]));
  // A pre-migration artifact can retain its original idempotent receipt at the version reviewed by the migration.
  const existing = () =>
    ctx.db.get<RunRow>(
      'SELECT ' +
        columns +
        ' FROM agent_material_runs WHERE owner_id=? AND task_id=? AND delivery_version=? AND task_version=? AND fingerprint IN (?,?)',
      [owner, task, contract.version, contract.taskVersion, fingerprint, legacy],
    );
  const cached = existing();
  if (cached) return view(cached);
  let running = inFlight.get(ctx);
  if (!running) {
    running = new Map();
    inFlight.set(ctx, running);
  }
  const executionKey = fingerprint + '/' + (lease ?? '');
  const pending = running.get(executionKey);
  if (pending) return pending;

  async function execute(): Promise<MaterialRun> {
    const values: WorkerInput[] = [];
    for (const { id, name, sha256 } of inputs) {
      checkLease();
      const { bytes } = retainedMaterial(ctx, owner, id);
      values.push({ id, name, sha256, text: await readMaterialText(name, bytes), base64: bytes.toString('base64') });
    }
    checkLease();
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
      assignedTask(ctx, owner, task);
      const other = existing();
      if (other) return view(other);
      const id = newId('run');
      reviewMaterialNames(ctx, owner, [spec.name]);
      ctx.db.run(
        `INSERT INTO agent_material_runs(id,owner_id,task_id,fingerprint,name,script,params,inputs,engine,rerun_of,
        artifact_id,output_sha256,output_size,output_bytes,error_code,created_at,delivery_version,task_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          owner,
          task,
          fingerprint,
          spec.name,
          spec.script,
          params,
          JSON.stringify(inputs),
          engine,
          rerunOf,
          output ? newId('art') : null,
          output && checksum(output),
          output?.length,
          output,
          error,
          ctx.clock.now(),
          contract.version,
          contract.taskVersion,
        ],
      );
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
) {
  return modelRun(ctx, owner, await run(ctx, owner, task, spec, null, '', assertActive));
}

export async function rerunMaterialScript(
  ctx: AppContext,
  owner: string,
  targetTask: string,
  priorId: string,
  attempt = '',
  assertActive?: () => void,
) {
  const prior = materialRun(ctx, owner, priorId);
  if (prior.engine !== engine) throw Errors.conflict('SCRIPT_ENGINE_CHANGED', '复跑需要原记录所用的引擎');
  const result = await run(
    ctx,
    owner,
    targetTask,
    { script: prior.script, name: prior.name, params: prior.params, inputIds: prior.inputs.map((i) => i.id) },
    priorId,
    attempt,
    assertActive,
  );
  // Manual owner replays use the authenticated HTTP idempotency key. Automatic
  // replays can reference an original manifest by ID without exposing its raw names.
  return attempt ? result : modelRun(ctx, owner, result);
}
