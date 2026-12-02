import { afterEach, expect, it } from 'vitest';
import { toBjIso } from '../src/platform/time.js';
import { readWorkspace } from '../src/modules/personal-agent/pi-workspace.js';
import type { AgentDriver, ExecutionDecision } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { makeApp, type TestApp } from './helpers.js';

let app: TestApp;
afterEach(async () => { await app?.close(); });

const original: ExecutionDecision = { kind: 'deliver', body: '初稿已经整理完毕。', citations: [], runIds: [] };
async function assignment(instruction: string, execute: AgentDriver['execute'] = async () => original, start = true) {
  const task = await app.send('POST', '/v1/assistant/tasks', { title: '合成草稿', instruction });
  const id = task.body.taskId;
  const base = '/v1/assistant/tasks/' + id;
  const runtime = new PersonalAgentRuntime(app.ctx, {
    review: async (_, i) => ({ nextReviewAt: i.now + 86400000, actions: [] }), execute,
  });
  if (start) await runtime.tick();
  return {
    id, base, runtime, detail: async () => (await app.get(base)).body.assignment,
    decide: (p: { id: string; version: number }, action: 'cancel' | 'confirm') =>
      app.send('POST', base + '/candidates/' + p.id, { action, version: p.version }),
  };
}

function approvedReview() {
  return Response.json({ model: 'deepseek-flash', choices: [{ message: { content: JSON.stringify({ issues: [] }) } }],
    usage: { prompt_tokens: 101, completion_tokens: 7 } });
}
function chargeRows(id: string) {
  return app.ctx.db.all<{ id: string; charged_microcents: number | null }>(
    'SELECT id,charged_microcents FROM ai_model_charges WHERE candidate_id=? ORDER BY rowid', [id]);
}

it('reopens an explicitly retried identical candidate with its settled review and the same charge', async () => {
  app = await makeApp();
  app.ctx.config.ai.deepseekApiKey = 'local-synthetic-fixture';
  let requests = 0;
  app.ctx.deepseekFetch = async () => {
    requests++;
    return Response.json({model:'deepseek-flash',choices:[{finish_reason:'length',message:{content:'{'}}],
      usage:{prompt_tokens:101,completion_tokens:7}});
  };
  const task = await assignment('请独立复核这份整理');
  await task.runtime.tick();
  const original = (await task.detail()).candidate;
  expect(original.status).toBe('unreviewed');
  expect(chargeRows(original.id)[0]?.charged_microcents).toBeGreaterThan(0);
  const charges = chargeRows(original.id);
  expect((await task.decide(original, 'cancel')).status).toBe(200);
  await task.runtime.tick();
  expect((await task.detail()).candidate).toBeNull();
  expect((await app.send('POST', task.base + '/action', { action: 'retry' })).status).toBe(200);
  await task.runtime.tick();
  const reopened = (await task.detail()).candidate;
  expect(reopened).toMatchObject({ id: original.id, status: 'unreviewed', body: original.body });
  expect(reopened.version).toBeGreaterThan(original.version);
  const waiting = app.ctx.db.all('SELECT id FROM personal_agent_outbox WHERE task_id=? AND message=?', [
    task.id, '待办里有一项操作等你确认。',
  ]);
  expect(waiting).toHaveLength(2);
  expect((await task.decide(original, 'confirm')).status).toBe(409);
  expect((await task.decide(reopened, 'confirm')).status).toBe(200);
  expect((await task.detail()).revisions).toHaveLength(1);
  expect(requests).toBe(1);
  expect(chargeRows(reopened.id)).toEqual(charges);
});

it('keeps the unresolved review when a previously confirmed result is generated for a reopened task', async () => {
  app = await makeApp();
  const task = await assignment('请独立复核这份整理');
  const original = (await task.detail()).candidate;
  expect(original.status).toBe('unreviewed');
  expect((await task.decide(original, 'confirm')).status).toBe(200);
  const row = (await app.get('/v1/tasks/' + task.id)).body;
  expect((await app.send('PATCH', '/v1/tasks/' + task.id, {completed:false}, {'if-match':String(row.version)})).status).toBe(200);
  expect((await app.send('POST', task.base + '/action', {action:'retry'})).status).toBe(200);
  await task.runtime.tick();
  const reopened = await task.detail();
  expect(reopened.candidate).toMatchObject({id:original.id,status:'unreviewed',issues:original.issues});
  expect(reopened.revisions).toHaveLength(1);
  expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(false);
});

it('invalidates the former candidate when an amendment is confirmed and delivers the new wording', async () => {
  app = await makeApp();
  const task = await assignment('请独立复核简报', async (_, { task }) => task.instruction.includes('补充末段')
    ? { kind: 'deliver', body: '修订稿新增末段。', citations: [], runIds: [] } : original);
  const first = (await task.detail()).candidate;
  const change = await app.send('POST', '/v1/ai/assistant/turn', { message: '补充末段', focusTaskId: task.id });
  expect(change.body.proposals).toMatchObject([{ status: 'pending' }]);
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + change.body.proposals[0].id + '/commit')).status).toBe(200);
  expect((await task.decide(first, 'confirm')).status).toBe(409);
  await task.runtime.tick();
  const next = (await task.detail()).candidate;
  expect(next.id).not.toBe(first.id);
  expect(next.body).toBe('修订稿新增末段。');
  expect((await task.decide(next, 'confirm')).status).toBe(200);
  expect((await task.detail()).revisions.map((r: { body: string }) => r.body)).toEqual([next.body]);
});

it('keeps a paid in-flight review result while a reader refreshes an expired, conflicting preview', async () => {
  app = await makeApp();
  // This fixture jumps past 04:00 and counts every provider request made by the independent Critic.
  expect((await app.send('PATCH', '/v1/assistant/day-settings', { dreamingEnabled: false })).status).toBe(200);
  app.ctx.config.ai.deepseekApiKey = 'local-synthetic-fixture';
  let signalStart!: () => void;
  const started = new Promise<void>(resolve => { signalStart = resolve; });
  let release!: (result: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  let requests = 0;
  app.ctx.deepseekFetch = async () => { requests++; signalStart(); return response; };
  const task = await assignment('请独立复核这份整理', undefined, false);
  const tick = task.runtime.tick();
  await started;
  const before = (await task.detail()).candidate;
  try {
    expect(chargeRows(before.id)).toHaveLength(1);
    app.ctx.clock.pin(app.ctx.clock.now() + 86400001);
    const taskRow = (await app.get('/v1/tasks/' + task.id)).body;
    expect((await app.send('PATCH','/v1/tasks/' + task.id, { notes: '所有者补记' }, { 'if-match': String(taskRow.version) })).status).toBe(200);
    const inflight = (await task.detail()).candidate;
    expect(inflight.status).toBe('reviewing');
    expect(inflight.version).toBeGreaterThan(before.version);
    expect((await task.decide(before, 'confirm')).status).toBe(409);
  } finally { release(approvedReview()); await tick; }
  const ready = (await task.detail()).candidate;
  expect(ready).toMatchObject({ id: before.id, status: 'needs_repair', issues:['生成后原待办已有改动，请核对这份成果。'] });
  expect((await task.detail()).revisions).toHaveLength(0);
  expect(requests).toBe(1);
  expect(chargeRows(ready.id)).toHaveLength(1);
  expect(chargeRows(ready.id)[0]?.charged_microcents).toBeGreaterThan(0);
  expect((await task.decide(ready, 'confirm')).status).toBe(200);
});

it('retains only the independent conclusion and its date after a published revision loses source access', async () => {
  app = await makeApp();
  const refs = readWorkspace(app.ctx, 'own_demo', { domain: 'email', limit: 1 }).sourceRefs!;
  const ref = refs[0]!;
  const excerpt = '合成邮件专有句，仅原件可查。';
  const conclusion = '可以继续准备。';
  const task = await assignment('整理来件', async () => ({
    kind: 'deliver', body: excerpt + conclusion, citations: [{ label: '来件', href: '/email/' + ref.id }], runIds: [],
    retentionConclusion: conclusion, sourceRefs: refs,
  }));
  expect((await task.detail()).candidate).toBeNull();
  expect((await task.detail()).revisions[0].body).toContain(excerpt);
  app.ctx.db.run('UPDATE connections SET can_read=0,mail_auth_epoch=mail_auth_epoch+1 WHERE id=?', [ref.accountId]);
  app.ctx.events.record('own_demo', 'connection.updated', 'connection', ref.accountId!);
  const revised = (await task.detail()).revisions[0];
  expect(revised).toMatchObject({ body: toBjIso(app.ctx.clock.now()).slice(0,10) + ' · ' + conclusion, citations: [], runIds: [] });
  expect(JSON.stringify(await task.detail())).not.toContain(excerpt);
});
