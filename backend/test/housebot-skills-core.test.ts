import { beforeEach, afterEach, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { generationFor } from '../src/modules/ai/source-access.js';
import { checksum, requestTaskMaterial } from '../src/modules/personal-agent/materials-files.js';
import {
  executeMaterialScript,
  rerunMaterialScript,
  retainedMaterial,
} from '../src/modules/personal-agent/materials-runs.js';
import { delegate } from '../src/modules/personal-agent/store.js';
import {
  commitSkillPromotion,
  deleteSkill,
  indexSkillPreview,
  listOwnerSkills,
  listPersonalSkills,
  prepareSkillPromotion,
  runPersonalSkill,
  setSkillDisabled,
} from '../src/modules/personal-agent/skills.js';

const owner = 'own_demo';
let app: TestApp;
let task: string;
const paramsSchema = {
  type: 'object',
  properties: { factor: { type: 'integer', minimum: 1, maximum: 10 } },
  required: ['factor'],
  additionalProperties: false,
};
const definition = {
  slug: 'scale-count',
  name: '数量换算',
  description: '按参数换算数量',
  paramsSchema,
};
const script = 'return String(Number(inputs[0]?.text ?? 3) * params.factor);';

beforeEach(async () => {
  app = await makeApp();
  task = delegate(app.ctx, owner, {
    title: '材料换算',
    instruction: '换算合成数据',
  });
});
afterEach(async () => {
  await app.close();
});

async function example(inputIds: string[] = [], program = script) {
  return executeMaterialScript(app.ctx, owner, task, {
    name: 'result.txt',
    script: program,
    params: { factor: 2 },
    inputIds,
  });
}

async function prepare(inputIds: string[] = []) {
  const run = await example(inputIds);
  return prepareSkillPromotion(app.ctx, owner, task, {
    ...definition,
    sourceRunId: run.id,
  });
}

function snapshot() {
  const bytes = Buffer.from('7');
  const sha = checksum(bytes);
  const { db, clock } = app.ctx;
  db.run(
    "INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES('grant',?,'课程','course','opaque','one',?)",
    [owner, clock.now()],
  );
  db.run(
    "INSERT INTO agent_material_files(id,grant_id,file_key,name,size,sha256,present,changed_at) VALUES('file','grant','local','data.txt',?,?,1,?)",
    [bytes.length, sha, clock.now()],
  );
  db.run(
    "INSERT INTO agent_material_snapshots(id,owner_id,task_id,file_id,name,size,sha256,bytes,created_at) VALUES('snap',?,?,'file','data.txt',?,?,?,?)",
    [owner, task, bytes.length, sha, bytes, clock.now()],
  );
  requestTaskMaterial(app.ctx, owner, task, 'file');
  return 'snap';
}

function pending(id: string, p: ReturnType<typeof prepareSkillPromotion>) {
  const { db, clock } = app.ctx;
  db.run(
    "INSERT INTO ai_proposals(id,owner_id,tier,module,tool_name,summary,diff_json,payload_json,expires_at,created_at,updated_at) VALUES(?,?,'L2','assistant','promote_to_skill',?,'[]',?,?,?,?)",
    [id, owner, p.name, JSON.stringify(p), clock.now() + 10_000, clock.now(), clock.now()],
  );
  indexSkillPreview(app.ctx, owner, id);
}

it('only promotes current-owner, current-assignment successful, intact examples and verifies again at commit', async () => {
  const id = snapshot();
  const source = await example([id]);
  const proposed = { ...definition, sourceRunId: source.id };
  const other = delegate(app.ctx, owner, {
    title: '另一委托',
    instruction: '核对',
  });
  expect(() => prepareSkillPromotion(app.ctx, owner, other, proposed)).toThrow();
  app.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('other-owner','测试账号',?)", [
    app.ctx.clock.now(),
  ]);
  const foreign = delegate(app.ctx, 'other-owner', {
    title: '另一账号',
    instruction: '核对合成数据',
  });
  expect(() => prepareSkillPromotion(app.ctx, 'other-owner', foreign, proposed)).toThrow();
  expect(() => prepareSkillPromotion(app.ctx, 'other-owner', task, proposed)).toThrow();
  const failed = await example([], 'throw new Error();');
  expect(() =>
    prepareSkillPromotion(app.ctx, owner, task, {
      ...proposed,
      sourceRunId: failed.id,
    }),
  ).toThrow();
  const first = prepareSkillPromotion(app.ctx, owner, task, proposed);
  expect(first).toMatchObject({
    expectedVersion: 0,
    version: 1,
    script,
    verifiedOutputSha256: checksum('14'),
  });
  expect(first.verifiedInputSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(listOwnerSkills(app.ctx, owner)).toEqual([]);
  app.ctx.db.run("UPDATE agent_material_snapshots SET bytes=X'38' WHERE id=?", [id]);
  expect(() => commitSkillPromotion(app.ctx, owner, first)).toThrow();
  app.ctx.db.run("UPDATE agent_material_snapshots SET bytes=X'37' WHERE id=?", [id]);
  app.ctx.db.run("UPDATE agent_material_runs SET output_bytes=X'30' WHERE id=?", [source.id]);
  expect(() => prepareSkillPromotion(app.ctx, owner, task, proposed)).toThrow();
  expect(listOwnerSkills(app.ctx, owner)).toEqual([]);
  app.ctx.db.run("UPDATE agent_material_snapshots SET bytes=X'38' WHERE id=?", [id]);
  app.ctx.db.run("UPDATE agent_file_grants SET revoked_at=1 WHERE id='grant'");
  expect(() => prepareSkillPromotion(app.ctx, owner, task, proposed)).toThrow(/已授权材料/);
});

it('binds the exact original script and manifest, including eligible historical owner replays', async () => {
  const source = await example([snapshot()]);
  const input = { ...definition, sourceRunId: source.id };
  const proposal = prepareSkillPromotion(app.ctx, owner, task, input);
  app.ctx.db.run("UPDATE agent_material_runs SET script='return String(14);' WHERE id=?", [source.id]);
  expect(() => prepareSkillPromotion(app.ctx, owner, task, input)).toThrow();
  expect(() => commitSkillPromotion(app.ctx, owner, proposal)).toThrow();
  app.ctx.db.run(
    "UPDATE agent_material_runs SET script=?,inputs=json_set(inputs,'$[0].taskId','some-other-task') WHERE id=?",
    [script, source.id],
  );
  expect(() => prepareSkillPromotion(app.ctx, owner, task, input)).toThrow();
  const original = await example();
  const key = { 'idempotency-key': 'example-owner-replay' };
  const replay = await app.send('POST', '/v1/assistant/runs/' + original.id + '/rerun', undefined, key);
  const repeated = { ...definition, sourceRunId: replay.body.id };
  expect(prepareSkillPromotion(app.ctx, owner, task, repeated).verifiedOutputSha256).toBe(original.artifact!.sha256);
  app.ctx.db.run('DELETE FROM idempotency_keys WHERE key=?', [key['idempotency-key']]);
  expect(prepareSkillPromotion(app.ctx, owner, task, repeated).script).toBe(original.script);
});

it('binds the original third-party task source even when no read tool ran before the HTTP preview', async () => {
  const evidence = readPersonal(app.ctx, owner, { domain: 'email', limit: 1 });
  const ref = evidence.sourceRefs![0]!;
  const href = evidence.citations[0]!.href;
  app.ctx.db.run(
    "UPDATE tasks SET source=json_object('type','email','href',?,'connectionId',?) WHERE owner_id=? AND id=?",
    [href, ref.accountId, owner, task],
  );
  const p = await prepare();
  expect(p._sourceRefs).toContainEqual(ref);
  pending('direct-task-preview', p);
  app.ctx.db.run('UPDATE connections SET can_read=0 WHERE id=? AND owner_id=?', [ref.accountId, owner]);
  app.ctx.events.record(owner, 'connection.updated', 'connection', ref.accountId!);
  expect(app.ctx.db.get("SELECT status FROM ai_proposals WHERE id='direct-task-preview'")).toEqual({
    status: 'cancelled',
  });
  expect(() => commitSkillPromotion(app.ctx, owner, p)).toThrow();
});

it('checks the bounded parameter schema, credentials, and expected version before persisting a skill', async () => {
  const source = await example();
  const base = { ...definition, sourceRunId: source.id };
  for (const schema of [
    { type: 'object', properties: { foo: { type: 'string', pattern: 'a+' } } },
    { type: 'object', properties: { factor: { type: 'string' } } },
    {
      type: 'object',
      properties: { factor: { type: 'integer', unknownOption: 1 } },
    },
    { type: 'object', properties: { factor: { $ref: 'external' } } },
  ])
    expect(() =>
      prepareSkillPromotion(app.ctx, owner, task, {
        ...base,
        paramsSchema: schema,
      }),
    ).toThrow();
  const unsafeProgram = await example([], 'return String(params.factor); // 验证码 735902');
  expect(() =>
    prepareSkillPromotion(app.ctx, owner, task, {
      ...base,
      sourceRunId: unsafeProgram.id,
    }),
  ).toThrow();
  expect(() =>
    prepareSkillPromotion(app.ctx, owner, task, {
      ...base,
      description: '验证码 735902',
    }),
  ).toThrow();
  const first = prepareSkillPromotion(app.ctx, owner, task, base);
  expect(() =>
    commitSkillPromotion(app.ctx, owner, {
      ...first,
      script: 'return "changed";',
    }),
  ).toThrow();
  const saved = commitSkillPromotion(app.ctx, owner, first);
  expect(saved).toMatchObject({
    version: 1,
    disabled: false,
    usageCount: 0,
    lastUsedAt: null,
    script,
  });
  expect(listPersonalSkills(app.ctx, owner)[0]).not.toHaveProperty('script');
  expect(() => commitSkillPromotion(app.ctx, owner, first)).toThrow();
  const upgrade = prepareSkillPromotion(app.ctx, owner, task, {
    ...base,
    description: '新版换算',
  });
  commitSkillPromotion(app.ctx, owner, upgrade);
  expect(() => setSkillDisabled(app.ctx, owner, base.slug, true, 1)).toThrow();
  expect(() => commitSkillPromotion(app.ctx, owner, upgrade)).toThrow();
});

it('executes only the saved version with authorized inputs and counts unique successful QuickJS receipts once', async () => {
  const saved = commitSkillPromotion(app.ctx, owner, await prepare());
  const id = snapshot();
  const args = { slug: saved.slug, inputIds: [id], params: { factor: 3 } };
  const other = delegate(app.ctx, owner, {
    title: '另一委托',
    instruction: '计算',
  });
  await expect(runPersonalSkill(app.ctx, owner, other, args)).rejects.toThrow();
  await expect(runPersonalSkill(app.ctx, 'another-owner', task, args)).rejects.toThrow();
  for (const params of [{ factor: '3' }, { factor: 0 }, { factor: 3, extra: true }, {}])
    await expect(runPersonalSkill(app.ctx, owner, task, { ...args, params })).rejects.toThrow();
  const [a, b] = await Promise.all([
    runPersonalSkill(app.ctx, owner, task, args),
    runPersonalSkill(app.ctx, owner, task, args),
  ]);
  const replay = await runPersonalSkill(app.ctx, owner, task, args);
  expect([b.id, replay.id]).toEqual([a.id, a.id]);
  expect(a).not.toHaveProperty('script');
  expect(retainedMaterial(app.ctx, owner, a.artifact!.id).bytes.toString()).toBe('21');
  expect(listOwnerSkills(app.ctx, owner)[0]).toMatchObject({
    usageCount: 1,
    version: 1,
  });
  requestTaskMaterial(app.ctx, owner, other, 'file');
  expect((await runPersonalSkill(app.ctx, owner, other, args)).id).not.toBe(a.id);
  await expect(
    runPersonalSkill(app.ctx, owner, other, {
      ...args,
      inputIds: [a.artifact!.id],
    }),
  ).rejects.toThrow();
  expect(listOwnerSkills(app.ctx, owner)[0]?.usageCount).toBe(2);
});

it('withdraws all pending updates on disable and delete, including during work and after recreation', async () => {
  const first = await prepare();
  const saved = commitSkillPromotion(app.ctx, owner, first);
  const upgrade = await prepare();
  pending('pending-a', upgrade);
  pending('pending-b', upgrade);
  const args = { slug: saved.slug, params: { factor: 3 }, inputIds: [] };
  const running = runPersonalSkill(app.ctx, owner, task, args);
  const disabled = setSkillDisabled(app.ctx, owner, saved.slug, true, saved.version);
  await expect(running).rejects.toThrow();
  expect(listPersonalSkills(app.ctx, owner)).toEqual([]);
  pending('late-preview', upgrade);
  expect(app.ctx.db.get("SELECT status FROM ai_proposals WHERE id='late-preview'")).toEqual({ status: 'cancelled' });
  await expect(runPersonalSkill(app.ctx, owner, task, args)).rejects.toThrow();
  expect(app.ctx.db.all("SELECT status FROM ai_proposals WHERE id IN ('pending-a','pending-b') ORDER BY id")).toEqual([
    { status: 'cancelled' },
    { status: 'cancelled' },
  ]);
  expect(listOwnerSkills(app.ctx, owner)[0]?.usageCount).toBe(0);
  const enabled = setSkillDisabled(app.ctx, owner, saved.slug, false, disabled.version);
  expect(() => commitSkillPromotion(app.ctx, owner, upgrade)).toThrow();
  const newer = await prepare();
  pending('pending-c', newer);
  deleteSkill(app.ctx, owner, saved.slug, enabled.version);
  expect(app.ctx.db.get("SELECT status FROM ai_proposals WHERE id='pending-c'")).toEqual({ status: 'cancelled' });
  expect(listOwnerSkills(app.ctx, owner)).toEqual([]);
  commitSkillPromotion(app.ctx, owner, await prepare());
  expect(() => commitSkillPromotion(app.ctx, owner, newer)).toThrow();
});

it('indexes the actual file grant and assignment refs and erases stored skills and previews after revocation', async () => {
  const now = app.ctx.clock.now();
  const source = {
    kind: 'journal' as const,
    ownerId: owner,
    id: 'skill-journal',
  };
  app.ctx.db.run(
    "INSERT INTO journal_entries(id,owner_id,entry_date,status,created_at,updated_at) VALUES(?,?,'2026-11-19','draft',?,?)",
    [source.id, owner, now, now],
  );
  const ref = {
    ...source,
    generation: generationFor(app.ctx, source, String(now)),
  };
  task = delegate(app.ctx, owner, { title: '核对笔记', instruction: '换算' }, [ref]);
  const p = await prepare([snapshot()]);
  expect(p._sourceRefs.map((r) => r.kind).sort()).toEqual(['journal', 'material_file']);
  commitSkillPromotion(app.ctx, owner, p);
  pending('withdrawn', await prepare());
  app.ctx.db.run("UPDATE agent_file_grants SET revoked_at=? WHERE id='grant'", [now]);
  app.ctx.events.record(owner, 'assistant.material.changed', 'material_grant', 'grant');
  expect(app.ctx.db.get('SELECT count(*) n FROM personal_agent_skills WHERE owner_id=?', [owner])).toEqual({ n: 0 });
  const record = app.ctx.db.get<{ status: string; payload_json: string }>(
    "SELECT status,payload_json FROM ai_proposals WHERE id='withdrawn'",
  )!;
  expect(record.status).toBe('cancelled');
  expect(record.payload_json).not.toContain(script);
  pending('late-withdrawn', p);
  expect(app.ctx.db.get("SELECT status FROM ai_proposals WHERE id='late-withdrawn'")).toEqual({ status: 'cancelled' });
  expect(() => commitSkillPromotion(app.ctx, owner, p)).toThrow();
});

it('allows only a live owner chat receipt scope on the skill path', async () => {
  const saved = commitSkillPromotion(app.ctx, owner, await prepare());
  app.ctx.db.run(
    "INSERT INTO personal_agent_runs(id,owner_id,mode,trigger_reason,status,created_at,started_at) VALUES('chat-fixture',?,'chat','chat','running',1,1)",
    [owner],
  );
  const args = { slug: saved.slug, params: { factor: 3 }, inputIds: [] };
  expect(await runPersonalSkill(app.ctx, owner, 'chat-fixture', args)).toMatchObject({
    taskId: 'chat-fixture',
    status: 'succeeded',
  });
  await expect(
    executeMaterialScript(app.ctx, owner, 'chat-fixture', {
      name: 'e.txt',
      script,
      params: { factor: 2 },
      inputIds: [],
    }),
  ).rejects.toThrow();
  app.ctx.db.run("UPDATE personal_agent_runs SET status='succeeded' WHERE id='chat-fixture'");
  await expect(runPersonalSkill(app.ctx, owner, 'chat-fixture', args)).rejects.toThrow();
});

it('rechecks a grant and a concurrent replacement at the write boundary and never counts a failed run', async () => {
  const source = await example([], 'if (params.factor === 8) throw new Error(); return String(params.factor);');
  const p = prepareSkillPromotion(app.ctx, owner, task, {
    ...definition,
    sourceRunId: source.id,
  });
  const saved = commitSkillPromotion(app.ctx, owner, p);
  const args = {
    slug: saved.slug,
    params: { factor: 3 },
    inputIds: [snapshot()],
  };
  const failed = await runPersonalSkill(app.ctx, owner, task, {
    ...args,
    params: { factor: 8 },
  });
  expect(failed.status).toBe('failed');
  const current = runPersonalSkill(app.ctx, owner, task, args);
  app.ctx.db.run("UPDATE agent_file_grants SET revoked_at=1 WHERE id='grant'");
  await expect(current).rejects.toThrow();
  const upgrade = prepareSkillPromotion(app.ctx, owner, task, {
    ...definition,
    sourceRunId: source.id,
  });
  const replaced = runPersonalSkill(app.ctx, owner, task, {
    ...args,
    inputIds: [],
  });
  commitSkillPromotion(app.ctx, owner, upgrade);
  await expect(replaced).rejects.toThrow();
  expect(listOwnerSkills(app.ctx, owner)[0]).toMatchObject({
    version: 2,
    usageCount: 0,
    lastUsedAt: null,
  });
  expect(
    app.ctx.db.get('SELECT count(*) AS n FROM agent_material_runs WHERE skill_id=? AND artifact_id IS NOT NULL', [
      saved.id,
    ]),
  ).toEqual({ n: 0 });
});

it('physically retracts an uncommitted preview when its only supporting memory is forgotten', async () => {
  const now = app.ctx.clock.now();
  const source = {
    ownerId: owner,
    kind: 'memory' as const,
    id: 'skill-memory',
    generation: 'example',
  };
  app.ctx.db.run(
    `INSERT INTO personal_agent_memory(id,owner_id,kind,summary,confidence,evidence,topic_hash,evidence_hash,generation,updated_at)
    VALUES(?,?,'lesson','示例记录',1,'[]','example-topic','example-evidence',?,?)`,
    [source.id, owner, source.generation, now],
  );
  const run = await example();
  const preview = prepareSkillPromotion(app.ctx, owner, task, { ...definition, sourceRunId: run.id }, [source]);
  pending('memory-preview', preview);
  const forgotten = await app.send('DELETE', '/v1/assistant/memory/' + source.id);
  expect(forgotten.status).toBe(200);
  const row = app.ctx.db.get<{ status: string; payload_json: string }>(
    "SELECT status,payload_json FROM ai_proposals WHERE id='memory-preview'",
  )!;
  expect(row.status).toBe('cancelled');
  expect(row.payload_json).not.toContain(preview.script);
});

it('hides skill code during transient chat storage loss and restores the same version when readable', async () => {
  const ref = readPersonal(app.ctx, owner, { domain: 'messages', limit: 1 }).sourceRefs![0]!;
  const run = await example();
  const p = prepareSkillPromotion(app.ctx, owner, task, { ...definition, sourceRunId: run.id }, [ref]);
  commitSkillPromotion(app.ctx, owner, p);
  app.ctx.db.run('UPDATE connections SET is_demo=0 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  app.ctx.events.record(owner, 'connection.updated', 'connection', ref.accountId!);
  expect(listOwnerSkills(app.ctx, owner)).toEqual([]);
  expect(listPersonalSkills(app.ctx, owner)).toEqual([]);
  await expect(
    runPersonalSkill(app.ctx, owner, task, {
      slug: p.slug,
      params: { factor: 2 },
      inputIds: [],
    }),
  ).rejects.toMatchObject({ status: 503 });
  app.ctx.db.run('UPDATE connections SET is_demo=1 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  expect(listOwnerSkills(app.ctx, owner)[0]).toMatchObject({
    version: 1,
    script,
    usageCount: 0,
  });
});

it('keeps both skill replay entry points bound to one version, authorized task inputs and one count per receipt', async () => {
  const saved = commitSkillPromotion(app.ctx, owner, await prepare());
  const args = {
    slug: saved.slug,
    params: { factor: 3 },
    inputIds: [snapshot()],
  };
  const original = await runPersonalSkill(app.ctx, owner, task, args);
  const other = delegate(app.ctx, owner, {
    title: '独立委托',
    instruction: '按本次授权的材料复跑',
  });
  await expect(rerunMaterialScript(app.ctx, owner, other, original.id)).rejects.toThrow();
  requestTaskMaterial(app.ctx, owner, other, 'file');
  const [a, same] = await Promise.all([
    rerunMaterialScript(app.ctx, owner, other, original.id),
    rerunMaterialScript(app.ctx, owner, other, original.id),
  ]);
  expect(a.id).not.toBe(original.id);
  expect(same.id).toBe(a.id);
  expect(a).toMatchObject({
    taskId: other,
    rerunOf: original.id,
    status: 'succeeded',
    artifact: { sha256: checksum('21') },
  });
  expect(listOwnerSkills(app.ctx, owner)[0]?.usageCount).toBe(2);

  const url = '/v1/assistant/runs/' + original.id + '/rerun';
  const key = { 'idempotency-key': 'owner-skill-replay' };
  const manual = await app.send('POST', url, undefined, key);
  const duplicate = await app.send('POST', url, undefined, key);
  expect(manual.status).toBe(200);
  expect(duplicate.body.id).toBe(manual.body.id);
  expect(manual.body).toMatchObject({
    taskId: task,
    rerunOf: original.id,
    name: 'result.txt',
    artifact: { sha256: checksum('21') },
  });
  expect(listOwnerSkills(app.ctx, owner)[0]?.usageCount).toBe(3);
  expect(
    app.ctx.db.all('SELECT skill_id,skill_version FROM agent_material_runs WHERE id IN (?,?)', [a.id, manual.body.id]),
  ).toEqual(Array(2).fill({ skill_id: saved.id, skill_version: saved.version }));
  app.ctx.db.run('DELETE FROM idempotency_keys WHERE key=?', [key['idempotency-key']]);
  const p = prepareSkillPromotion(app.ctx, owner, task, {
    ...definition,
    sourceRunId: manual.body.id,
  });
  expect(p.verifiedOutputSha256).toBe(checksum('21'));
  const disabled = setSkillDisabled(app.ctx, owner, saved.slug, true, saved.version);
  expect((await app.send('POST', url)).status).toBeGreaterThanOrEqual(400);
  await expect(rerunMaterialScript(app.ctx, owner, other, a.id)).rejects.toThrow();
  setSkillDisabled(app.ctx, owner, saved.slug, false, disabled.version);
  expect((await app.send('POST', '/v1/assistant/runs/' + manual.body.id + '/rerun')).status).toBeGreaterThanOrEqual(
    400,
  );
  expect(listOwnerSkills(app.ctx, owner)[0]?.usageCount).toBe(3);
});

it('refuses stale or deleted skill replays during work and after recreating the slug', async () => {
  const saved = commitSkillPromotion(app.ctx, owner, await prepare());
  const original = await runPersonalSkill(app.ctx, owner, task, {
    slug: saved.slug,
    params: { factor: 3 },
    inputIds: [],
  });
  const upgrade = await prepare();
  const inFlight = rerunMaterialScript(app.ctx, owner, task, original.id);
  const current = commitSkillPromotion(app.ctx, owner, upgrade);
  await expect(inFlight).rejects.toThrow();
  await expect(rerunMaterialScript(app.ctx, owner, task, original.id)).rejects.toThrow();
  const next = await runPersonalSkill(app.ctx, owner, task, {
    slug: saved.slug,
    params: { factor: 3 },
    inputIds: [],
  });
  deleteSkill(app.ctx, owner, current.slug, current.version);
  await expect(rerunMaterialScript(app.ctx, owner, task, next.id)).rejects.toThrow();
  const replacement = commitSkillPromotion(app.ctx, owner, await prepare());
  expect(replacement.id).not.toBe(saved.id);
  await expect(rerunMaterialScript(app.ctx, owner, task, next.id)).rejects.toThrow();
  expect(
    app.ctx.db.get('SELECT count(*) n FROM agent_material_runs WHERE rerun_of IN (?,?)', [original.id, next.id]),
  ).toEqual({ n: 0 });
});

it('returns a fixed safe diagnostic to Pi when a stored skill fails and a verified receipt on correction', async () => {
  const { createFauxCore, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { createPiDriver } = await import('../src/modules/personal-agent/pi.js');
  const privateId = 'syntheticPrivateInput';
  const source = await example([], 'if (params.factor === 8) return ' + privateId + '; return String(params.factor);');
  commitSkillPromotion(
    app.ctx,
    owner,
    prepareSkillPromotion(app.ctx, owner, task, { ...definition, sourceRunId: source.id }),
  );
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const receipts: string[] = [];
  const invoke = (factor: number) =>
    fauxAssistantMessage(fauxToolCall('run_skill', { slug: definition.slug, inputIds: [], params: { factor } }));
  const take = (ctx: import('@earendil-works/pi-ai').TranscriptContext) => {
    const last = ctx.messages.findLast((m) => m.role === 'toolResult');
    if (last?.role !== 'toolResult' || last.content[0]?.type !== 'text') throw Error('缺少技能回执');
    receipts.push(last.content[0].text);
    return JSON.parse(last.content[0].text);
  };
  faux.setResponses([
    invoke(8),
    (ctx) => {
      take(ctx);
      return invoke(3);
    },
    (ctx) => {
      const r = take(ctx);
      return fauxAssistantMessage(
        fauxToolCall('finish_work', {
          decision: { kind: 'deliver', body: '技能计算得到 3。', citations: [], runIds: [r.runId] },
        }),
      );
    },
  ]);
  const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
  const result = await driver.execute(
    owner,
    {
      now: app.ctx.clock.now(),
      preferences: [],
      reason: 'owner',
      periodAt: null,
      task: {
        id: task,
        title: '复核',
        instruction: '按已保存技能计算',
        priority: 50,
        state: 'running',
        kind: 'once',
        origin: 'user',
        lastResult: null,
      },
    },
    new AbortController().signal,
  );
  const [failure, success] = receipts.map((value) => JSON.parse(value));
  expect(failure).toMatchObject({ id: failure.runId, status: 'failed', diagnostic: { type: 'ReferenceError' } });
  expect(failure).not.toHaveProperty('delivery');
  expect(receipts.join('')).not.toContain(privateId);
  expect(success).toMatchObject({
    id: success.runId,
    status: 'succeeded',
    sha256: checksum('3'),
    delivery: expect.stringContaining('runIds'),
  });
  expect(result).toMatchObject({ kind: 'deliver', runIds: [success.id] });
});
