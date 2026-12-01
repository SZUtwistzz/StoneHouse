import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { assignmentContext, findAssignment, delegate } from '../src/modules/personal-agent/store.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { generationFor } from '../src/modules/ai/source-access.js';
import { listTaskMaterials } from '../src/modules/personal-agent/materials-files.js';
import * as materials from '../src/modules/personal-agent/materials-runs.js';

const owner = 'own_demo';
const marker = '合成讲义里提到的操作结果';
let app: TestApp;
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => {
  await app.close();
});

it('revoking a source retires direct and chained artifacts, reruns, manifests and replayed receipts', async () => {
  const task = delegate(app.ctx, owner, { title: '合成讲义', instruction: '汇总编号' });
  const now = app.ctx.clock.now();
  app.ctx.db.run(
    "INSERT INTO journal_entries(id,owner_id,entry_date,status,created_at,updated_at) VALUES(?,?,?,'draft',?,?)",
    ['retention_journal', owner, '2026-11-19', now, now],
  );
  const source = { ownerId: owner, kind: 'journal' as const, id: 'retention_journal' };
  const ref = { ...source, generation: generationFor(app.ctx, source, String(now)) };
  const first = await materials.executeMaterialScript(
    app.ctx,
    owner,
    task,
    {
      name: 'first.txt',
      script: 'return params.text;',
      params: { text: marker },
      inputIds: [],
    },
    undefined,
    [ref],
  );
  const next = await materials.executeMaterialScript(app.ctx, owner, task, {
    name: 'next.txt',
    script: 'return inputs[0].text;',
    params: {},
    inputIds: [first.artifact!.id],
  });
  const rerun = '/v1/assistant/runs/' + next.id + '/rerun';
  const key = { 'idempotency-key': 'derived-rerun-receipt' };
  const again = await app.send('POST', rerun, undefined, key);
  expect(again.status).toBe(200);
  expect(
    app.ctx.db.get('SELECT response_body FROM idempotency_keys WHERE owner_id=? AND key=?', [
      owner,
      key['idempotency-key'],
    ]),
  ).toEqual({ response_body: JSON.stringify({ id: again.body.id }) });
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, next.id)).toMatchObject({
    runId: next.id,
    sha256: next.artifact!.sha256,
    excerpt: marker,
    sourceRefs: [ref],
  });
  expect(await materials.candidateMaterialProof(app.ctx, owner, 'another-task', next.id)).toBeNull();
  expect(materials.retainedMaterial(app.ctx, owner, next.artifact!.id).bytes.toString()).toBe(marker);
  app.ctx.db.run('DELETE FROM journal_entries WHERE id=? AND owner_id=?', [source.id, owner]);
  app.ctx.events.record(owner, 'journal.deleted', 'journal', source.id);
  expect(
    app.ctx.db.get(
      'SELECT COUNT(*) n FROM agent_material_runs WHERE retired=1 AND task_id=? AND output_bytes IS NULL',
      [task],
    ),
  ).toEqual({ n: 3 });
  for (const run of [first, next, again.body]) {
    expect((await app.get('/v1/assistant/runs/' + run.id)).status).toBe(404);
    expect((await app.get(run.artifact.downloadHref)).status).toBe(404);
  }
  expect((await app.send('POST', rerun, undefined, key)).status).toBe(404);
  expect(listTaskMaterials(app.ctx, owner, task).runs).toHaveLength(0);
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, next.id)).toBeNull();
  expect(materials.candidateMaterialRefs(app.ctx, owner, task, next.id)).toEqual([ref]);
  expect(app.ctx.db.all('SELECT script,params,output_bytes FROM agent_material_runs WHERE task_id=?', [task])).toEqual(
    Array(3).fill({ script: '', params: '{}', output_bytes: null }),
  );
});

it('chat storage loss hides the original and receipt while keeping bytes recoverable', async () => {
  const task = delegate(app.ctx, owner, { title: '合成材料', instruction: '汇总材料' });
  const ref = readPersonal(app.ctx, owner, { domain: 'messages', limit: 1 }).sourceRefs![0]!;
  const run = await materials.executeMaterialScript(
    app.ctx,
    owner,
    task,
    { name: 'report.txt', script: 'return params.summary;', params: { summary: marker }, inputIds: [] },
    undefined,
    [ref],
  );
  const path = '/v1/assistant/runs/' + run.id + '/rerun';
  const key = { 'idempotency-key': 'recover-material-receipt' };
  const replay = await app.send('POST', path, undefined, key);
  expect(replay.status).toBe(200);
  app.ctx.db.run('UPDATE connections SET is_demo=0 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  expect((await app.get(run.artifact!.downloadHref)).status).toBe(503);
  expect((await app.send('POST', path, undefined, key)).status).toBe(503);
  expect(listTaskMaterials(app.ctx, owner, task).runs).toEqual([]);
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, run.id)).toBeNull();
  expect(materials.candidateMaterialRefs(app.ctx, owner, task, run.id)).toEqual([ref]);
  app.ctx.db.run('UPDATE connections SET is_demo=1 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  expect((await app.send('POST', path, undefined, key)).body.id).toBe(replay.body.id);
  expect(materials.retainedMaterial(app.ctx, owner, run.artifact!.id).bytes.toString()).toBe(marker);
});

it('fresh Critic proof rejects unreadable binaries and digest mismatches, and redacts text evidence', async () => {
  const task = delegate(app.ctx, owner, { title: '合成材料', instruction: '计算样例' });
  const text = await materials.executeMaterialScript(app.ctx, owner, task, {
    name: 'summary.csv',
    script: 'return params.value;',
    params: { value: '实收 38 元。验证码 713690' },
    inputIds: [],
  });
  expect((await materials.candidateMaterialProof(app.ctx, owner, task, text.id))?.excerpt).toBe(
    '实收 38 元。[REDACTED]',
  );
  app.ctx.db.run("UPDATE agent_material_runs SET output_bytes=X'31' WHERE owner_id=? AND id=?", [owner, text.id]);
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, text.id)).toBeNull();
  const binary = await materials.executeMaterialScript(app.ctx, owner, task, {
    name: 'output.pdf',
    script: "return {base64:'AAEC'};",
    params: {},
    inputIds: [],
  });
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, binary.id)).toBeNull();
});

it('Pi passes actually observed receipts to QuickJS without accepting a model-provided ref', async () => {
  const task = delegate(app.ctx, owner, { title: '整理资料', instruction: '查看第一封邮件并计算合成小计' });
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const now = app.ctx.clock.now();
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'email', limit: 1 })),
    fauxAssistantMessage(
      fauxToolCall('run_script', { name: 'total.txt', script: 'return "38";', params: {}, inputIds: [] }),
    ),
    fauxAssistantMessage(
      fauxToolCall('finish_work', { decision: { kind: 'wait', reason: '等待下一份资料', nextCheckAt: now + 3600000 } }),
    ),
  ]);
  const result = await createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple }).execute(
    owner,
    {
      now,
      task: assignmentContext(app.ctx, findAssignment(app.ctx, owner, task)!),
      preferences: [],
      periodAt: null,
      reason: '合成委托',
    },
    new AbortController().signal,
  );
  const row = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_material_runs WHERE task_id=?', [task])!;
  expect(result.sourceRefs).toHaveLength(1);
  expect(result.sourceRefs![0]!.kind).toBe('email');
  expect(await materials.candidateMaterialProof(app.ctx, owner, task, row.id)).toMatchObject({
    excerpt: '38',
    sourceRefs: result.sourceRefs,
  });
});

it('long review excerpts include both the first header and final total and disclose the omitted middle', async () => {
  const task = delegate(app.ctx, owner, { title: '月度统计', instruction: '独立核对表格' });
  const run = await materials.executeMaterialScript(app.ctx, owner, task, {
    name: 'monthly.csv',
    script: "return '收入,支出\\n'+'记录,3\\n'.repeat(1600)+'月末合计,4800';",
    params: {},
    inputIds: [],
  });
  const proof = await materials.candidateMaterialProof(app.ctx, owner, task, run.id);
  expect(proof?.excerpt).toContain('收入,支出');
  expect(proof?.excerpt).toContain('月末合计,4800');
  expect(proof!.coverage.kind).toBe('head_tail');
  expect(proof!.coverage.omittedCharacters).toBeGreaterThan(1000);
  expect(proof!.excerpt.length).toBeLessThanOrEqual(1400);
});

it('supports plain source and rejects malformed document packages and unknown extensions', async () => {
  const task = delegate(app.ctx, owner, { title: '调度配置', instruction: '独立核对' });
  const run = await materials.executeMaterialScript(app.ctx, owner, task, {
    name: 'settings.yaml',
    script: "return 'cost: 38';",
    params: {},
    inputIds: [],
  });
  expect((await materials.candidateMaterialProof(app.ctx, owner, task, run.id))?.excerpt).toBe('cost: 38');
  for (const name of ['wrong.docx', 'broken.json', 'mystery.bin']) {
    app.ctx.db.run('UPDATE agent_material_runs SET name=? WHERE id=?', [name, run.id]);
    expect(await materials.candidateMaterialProof(app.ctx, owner, task, run.id)).toBeNull();
  }
});
