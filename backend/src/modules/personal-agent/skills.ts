import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources, retentionStatus } from '../ai/source-retention.js';
import { assertMaterialRefs, mergeMaterialRefs } from './materials-access.js';
import { checksum } from './materials-files.js';
import { executeSkillMaterial, materialEngine } from './materials-runs.js';
import type { MaterialRun } from './materials-schema.js';
import {
  assertSkillManifest,
  skillInputRefs,
  skillManifestInputIds,
  skillScope,
  verifiedSkillExample,
} from './skills-evidence.js';
import { cancelSkillPreviews, purgeSkillSource, removeSkill } from './skills-retention.js';
import {
  assertSkillTextSafe,
  PersonalSkill,
  SkillPromotionInput,
  SkillRunInput,
  validateSkillParams,
} from './skills-schema.js';
export { PersonalSkill, SkillPromotionInput, SkillRunInput } from './skills-schema.js';
export { indexSkillPreview } from './skills-retention.js';

type SkillRow = {
  id: string;
  owner_id: string;
  slug: string;
  name: string;
  description: string;
  script: string;
  params_schema: string;
  engine: string;
  version: number;
  source_run_id: string;
  output_name: string;
  verified_input_sha256: string;
  verified_output_sha256: string;
  source_refs: string;
  usage_count: number;
  last_used_at: number | null;
  disabled: number;
  created_at: number;
  updated_at: number;
};

const skillBySlug = (ctx: AppContext, owner: string, slug: string) =>
  ctx.db.get<SkillRow>('SELECT * FROM personal_agent_skills WHERE owner_id=? AND slug=?', [owner, slug]);

function ownerView(row: SkillRow): PersonalSkill {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    script: row.script,
    paramsSchema: JSON.parse(row.params_schema),
    engine: row.engine,
    version: row.version,
    sourceRunId: row.source_run_id,
    verifiedInputSha256: row.verified_input_sha256,
    verifiedOutputSha256: row.verified_output_sha256,
    usageCount: row.usage_count,
    lastUsedAt: toBjIsoOrNull(row.last_used_at),
    disabled: !!row.disabled,
    createdAt: toBjIso(row.created_at),
    updatedAt: toBjIso(row.updated_at),
  };
}

function readable(ctx: AppContext, row: SkillRow, refs: SourceRef[]) {
  const state = retentionStatus(ctx, row.owner_id, refs);
  if (state === 'revoked') ctx.db.tx(() => purgeSkillSource(ctx, row.owner_id, row.id, 'skill'));
  return state === 'readable';
}

function available(ctx: AppContext, owner: string, slug: string) {
  const row = skillBySlug(ctx, owner, slug);
  if (!row) throw Errors.notFound('个人技能');
  const refs = JSON.parse(row.source_refs) as SourceRef[];
  if (!readable(ctx, row, refs)) assertMaterialRefs(ctx, owner, refs);
  return row;
}

function listRows(ctx: AppContext, owner: string, enabledOnly: boolean) {
  return ctx.db
    .all<SkillRow>(
      'SELECT * FROM personal_agent_skills WHERE owner_id=?' +
        (enabledOnly ? ' AND disabled=0' : '') +
        ' ORDER BY updated_at DESC,slug',
      [owner],
    )
    .filter((row) => readable(ctx, row, JSON.parse(row.source_refs)));
}

export function listOwnerSkills(ctx: AppContext, owner: string) {
  return listRows(ctx, owner, false).map(ownerView);
}

export function listPersonalSkills(ctx: AppContext, owner: string, observe?: (refs: SourceRef[]) => void) {
  return listRows(ctx, owner, true).map((row) => {
    observe?.(JSON.parse(row.source_refs));
    return {
      slug: row.slug,
      name: row.name,
      description: row.description,
      paramsSchema: JSON.parse(row.params_schema) as Record<string, unknown>,
      version: row.version,
    };
  });
}

function rememberVersion(ctx: AppContext, owner: string, slug: string, version: number) {
  ctx.db.run(
    `INSERT INTO personal_agent_skill_versions(owner_id,slug_hash,version) VALUES(?,?,?)
    ON CONFLICT(owner_id,slug_hash) DO UPDATE SET version=excluded.version`,
    [owner, checksum(slug), version],
  );
}

export function prepareSkillPromotion(
  ctx: AppContext,
  owner: string,
  taskId: string,
  raw: unknown,
  observedRefs: SourceRef[] = [],
) {
  const args = SkillPromotionInput.parse(raw);
  for (const field of [args.name, args.description, args.slug]) assertSkillTextSafe(field);
  const example = verifiedSkillExample(ctx, owner, taskId, args.sourceRunId);
  validateSkillParams(args.paramsSchema, example.spec.params);
  const prior = skillBySlug(ctx, owner, args.slug);
  if (prior?.disabled) throw Errors.versionConflict({ version: prior.version });
  if (prior) assertMaterialRefs(ctx, owner, JSON.parse(prior.source_refs));
  const refs = mergeMaterialRefs([...example.refs, ...observedRefs]);
  assertMaterialRefs(ctx, owner, refs);
  const last = ctx.db.get<{ version: number }>(
    'SELECT version FROM personal_agent_skill_versions WHERE owner_id=? AND slug_hash=?',
    [owner, checksum(args.slug)],
  );
  return {
    ...args,
    taskId,
    script: example.spec.script,
    engine: example.run.engine,
    outputName: example.spec.name,
    expectedSkillId: prior?.id ?? null,
    expectedVersion: prior?.version ?? 0,
    version: (last?.version ?? 0) + 1,
    verifiedInputSha256: example.inputHash,
    verifiedOutputSha256: example.outputHash,
    _sourceRefs: refs,
  };
}

export function commitSkillPromotion(ctx: AppContext, owner: string, payload: Record<string, unknown>): PersonalSkill {
  return ctx.db.tx(() => {
    const { sourceRunId, slug, name, description, paramsSchema } = payload;
    if (typeof payload.taskId !== 'string') throw Errors.validation('技能预览缺少原委托');
    const fresh = prepareSkillPromotion(
      ctx,
      owner,
      payload.taskId,
      { sourceRunId, slug, name, description, paramsSchema },
      (payload._sourceRefs ?? []) as SourceRef[],
    );
    for (const field of [
      'expectedSkillId',
      'expectedVersion',
      'version',
      'script',
      'engine',
      'outputName',
      'verifiedInputSha256',
      'verifiedOutputSha256',
    ] as const)
      if (payload[field] !== fresh[field]) throw Errors.versionConflict({ version: fresh.expectedVersion });
    if (
      JSON.stringify(mergeMaterialRefs((payload._sourceRefs ?? []) as SourceRef[])) !==
      JSON.stringify(fresh._sourceRefs)
    )
      throw Errors.versionConflict({ version: fresh.expectedVersion });
    const id = fresh.expectedSkillId ?? newId('skill');
    const now = ctx.clock.now();
    ctx.db.run(
      `INSERT INTO personal_agent_skills(
      id,owner_id,slug,name,description,script,params_schema,engine,version,source_run_id,output_name,
      verified_input_sha256,verified_output_sha256,source_refs,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner_id,slug) DO UPDATE SET name=excluded.name,description=excluded.description,script=excluded.script,
        params_schema=excluded.params_schema,engine=excluded.engine,version=excluded.version,source_run_id=excluded.source_run_id,
        output_name=excluded.output_name,verified_input_sha256=excluded.verified_input_sha256,
        verified_output_sha256=excluded.verified_output_sha256,source_refs=excluded.source_refs,updated_at=excluded.updated_at`,
      [
        id,
        owner,
        fresh.slug,
        fresh.name,
        fresh.description,
        fresh.script,
        JSON.stringify(fresh.paramsSchema),
        fresh.engine,
        fresh.version,
        fresh.sourceRunId,
        fresh.outputName,
        fresh.verifiedInputSha256,
        fresh.verifiedOutputSha256,
        JSON.stringify(fresh._sourceRefs),
        now,
        now,
      ],
    );
    rememberVersion(ctx, owner, fresh.slug, fresh.version);
    ctx.db.run("DELETE FROM housebot_source_uses WHERE owner_id=? AND target='skill' AND target_id=?", [owner, id]);
    indexSources(ctx, owner, 'skill', id, fresh._sourceRefs);
    ctx.events.record(owner, 'assistant.updated', 'personal_skill', id);
    return ownerView(skillBySlug(ctx, owner, fresh.slug)!);
  });
}

export function setSkillDisabled(
  ctx: AppContext,
  owner: string,
  slug: string,
  disabled: boolean,
  expectedVersion: number,
) {
  return ctx.db.tx(() => {
    const current = available(ctx, owner, slug);
    if (current.version !== expectedVersion) throw Errors.versionConflict({ version: current.version });
    if (disabled) cancelSkillPreviews(ctx, owner, slug);
    if (!!current.disabled !== disabled) {
      ctx.db.run(
        'UPDATE personal_agent_skills SET disabled=?,version=version+1,updated_at=? WHERE owner_id=? AND id=?',
        [disabled, ctx.clock.now(), owner, current.id],
      );
      rememberVersion(ctx, owner, slug, current.version + 1);
      ctx.events.record(owner, 'assistant.updated', 'personal_skill', current.id);
    }
    return ownerView(skillBySlug(ctx, owner, slug)!);
  });
}

export function deleteSkill(ctx: AppContext, owner: string, slug: string, expectedVersion: number) {
  ctx.db.tx(() => {
    const row = skillBySlug(ctx, owner, slug);
    if (!row) throw Errors.notFound('个人技能');
    if (row.version !== expectedVersion) throw Errors.versionConflict({ version: row.version });
    removeSkill(ctx, owner, row.id, slug);
  });
}

export async function runPersonalSkill(
  ctx: AppContext,
  owner: string,
  task: string,
  raw: unknown,
  assertActive?: () => void,
  observedRefs: SourceRef[] = [],
) {
  const args = SkillRunInput.parse(raw);
  const row = available(ctx, owner, args.slug);
  const result = await executeStoredSkill(ctx, owner, task, row, args, assertActive, observedRefs);
  return {
    id: result.id,
    taskId: result.taskId,
    status: result.status,
    artifact: result.artifact,
    errorCode: result.errorCode,
    diagnostic: result.diagnostic,
  };
}

export function rerunPersonalSkill(
  ctx: AppContext,
  owner: string,
  task: string,
  prior: MaterialRun,
  id: string,
  version: number,
  attempt: string,
  assertActive: (() => void) | undefined,
  observedRefs: SourceRef[],
) {
  const row = ctx.db.get<SkillRow>('SELECT * FROM personal_agent_skills WHERE owner_id=? AND id=? AND version=?', [
    owner,
    id,
    version,
  ]);
  if (!row) throw Errors.versionConflict({});
  if (row.script !== prior.script || row.output_name !== prior.name || row.engine !== prior.engine)
    throw Errors.conflict('SKILL_RUN_INVALID', '原记录与该版本的个人技能不一致');
  const args = SkillRunInput.parse({
    slug: row.slug,
    params: prior.params,
    inputIds: skillManifestInputIds(prior),
  });
  return executeStoredSkill(ctx, owner, task, row, args, assertActive, observedRefs, { prior, attempt });
}

async function executeStoredSkill(
  ctx: AppContext,
  owner: string,
  task: string,
  row: SkillRow,
  args: { params: Record<string, unknown>; inputIds: string[] },
  assertActive: (() => void) | undefined,
  observedRefs: SourceRef[],
  replay?: { prior: MaterialRun; attempt: string },
) {
  if (row.disabled) throw Errors.conflict('SKILL_DISABLED', '个人技能已停用');
  if (row.engine !== materialEngine) throw Errors.conflict('SCRIPT_ENGINE_CHANGED', '运行需要此版本技能验收时的引擎');
  validateSkillParams(JSON.parse(row.params_schema), args.params);
  const scope = skillScope(ctx, owner, task, true);
  const binding = { id: row.id, version: row.version };
  const inputRefs = skillInputRefs(ctx, owner, args.inputIds, task, scope.chat);
  const authorizations = JSON.stringify(mergeMaterialRefs([...scope.refs, ...inputRefs]));
  const refs = mergeMaterialRefs([...observedRefs, ...scope.refs, ...JSON.parse(row.source_refs), ...inputRefs]);
  function checkAuthorization() {
    const current = ctx.db.get(
      'SELECT 1 FROM personal_agent_skills WHERE owner_id=? AND id=? AND version=? AND disabled=0',
      [owner, binding.id, binding.version],
    );
    if (!current) throw Errors.versionConflict({});
    const live = skillScope(ctx, owner, task, true);
    if (live.chat !== scope.chat) throw Errors.notFound('本轮计算');
    const currentInputs = skillInputRefs(ctx, owner, args.inputIds, task, live.chat);
    if (JSON.stringify(mergeMaterialRefs([...live.refs, ...currentInputs])) !== authorizations)
      throw Errors.conflict('SKILL_INPUT_CHANGED', '本轮计算的材料授权已变化');
    assertMaterialRefs(ctx, owner, refs);
  }
  if (replay) {
    checkAuthorization();
    assertSkillManifest(ctx, owner, replay.prior, args.inputIds);
  }
  return executeSkillMaterial(
    ctx,
    owner,
    task,
    args,
    binding,
    checkAuthorization,
    refs,
    assertActive,
    replay && { priorId: replay.prior.id, attempt: replay.attempt },
  );
}
