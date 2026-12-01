import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { nextCandidateReview } from '../src/modules/personal-agent/candidates.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { reserveModelUsage, settleModelUsage } from '../src/modules/ai/model-budget.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import type { ExecutionDecision } from '../src/modules/personal-agent/protocol.js';
import { makeApp, type TestApp } from './helpers.js';

let app: TestApp;
afterEach(async () => {
  await app?.close();
});
const initial: ExecutionDecision = {
  kind: 'deliver',
  body: '初稿使用两项依据。',
  citations: [{ label: '待办清单', href: '/tasks' }],
  runIds: [],
};
const decision = (taskId: string, candidateId: string) =>
  '/v1/assistant/tasks/' + taskId + '/candidates/' + candidateId;
async function run(instruction: string, model?: ScriptedModelClient, execute = (): ExecutionDecision => initial) {
  app = await makeApp({}, { model });
  const id = (await app.send('POST', '/v1/assistant/tasks', { title: '样例交付', instruction })).body.taskId;
  const runtime = new PersonalAgentRuntime(app.ctx, {
    review: async (_, input) => ({ nextReviewAt: input.now + 86400000, actions: [] }),
    execute: async () => execute(),
  });
  await runtime.tick();
  return { id, runtime, detail: async () => (await app.get('/v1/assistant/tasks/' + id)).body.assignment };
}
describe('候选成果、独立复核与明确确认', () => {
  it('原待办保留未完成状态，确认预览后交付一次', async () => {
    const { id, detail } = await run('简要整理');
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
    const draft = (await detail()).candidate;
    expect(draft).toMatchObject({ body: initial.body, status: 'ready' });
    expect((await detail()).revisions).toEqual([]);
    expect((await app.get('/v1/assistant/housebot')).body.deliveries).toEqual([]);
    const input = { action: 'confirm', version: draft.version };
    expect((await app.send('POST', decision(id, draft.id), input)).status).toBe(200);
    expect((await app.send('POST', decision(id, draft.id), input)).status).toBe(200);
    expect((await detail()).revisions).toHaveLength(1);
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(true);
  });
  it('指定复核且无可用模型时展示草稿和核对项，重启也不会发布', async () => {
    const { id, runtime, detail } = await run('请独立复核，再交给我');
    await runtime.tick();
    expect((await detail()).candidate).toMatchObject({ status: 'unreviewed', body: initial.body });
    expect((await detail()).candidate.issues.length).toBeGreaterThan(0);
    expect((await detail()).revisions).toEqual([]);
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  });
  it('每份 1 元预扣跨月、未知回执与并发重放均受同一候选约束', async () => {
    const { id, detail } = await run('简要整理');
    const draft = (await detail()).candidate;
    const owner = 'own_demo',
      now = app.ctx.clock.now(),
      model = 'deepseek-flash';
    app.ctx.db.run("UPDATE personal_agent_candidates SET status='repairing' WHERE id=?", [draft.id]);
    app.ctx.db.run(
      `INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,created_at,candidate_id,review_stage)
      VALUES('initial-hold',?,'housebot_critic',?,80000000,?,?,'review')`,
      [owner, model, now - 35 * 86400000, draft.id],
    );
    const reserve = (tokens: number) =>
      reserveModelUsage(app.ctx, owner, 'housebot_repair', model, tokens, 0, false, {
        candidateId: draft.id,
        stage: 'repair',
      });
    expect(() => reserve(140000)).toThrow('复核与返修余额不足');
    expect(app.ctx.db.all('SELECT id FROM ai_model_charges WHERE candidate_id=?', [draft.id])).toHaveLength(1);
    const hold = reserve(45000);
    settleModelUsage(app.ctx, hold, model, null, null);
    expect(() => reserve(100)).toThrow('阶段已有请求');
    expect(
      app.ctx.db.get<{ charged_microcents: number | null }>(
        'SELECT charged_microcents FROM ai_model_charges WHERE id=?',
        [hold.id],
      )?.charged_microcents,
    ).toBeNull();
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  });
  it('月余额不足时在发送模型请求前停止，原稿有可见待核对项', async () => {
    const { id, runtime, detail } = await run('简要整理');
    const draft = (await detail()).candidate;
    await app.send('PUT', '/v1/ai/assistant/prefs', { monthlyBudgetCents: 1 });
    app.ctx.config.ai.deepseekApiKey = 'local-synthetic-fixture';
    let transmitted = 0;
    app.ctx.deepseekFetch = async () => {
      transmitted++;
      throw Error('unexpected transport');
    };
    app.ctx.db.run(
      `INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,created_at)
      VALUES('monthly-synthetic','own_demo','unrelated','deepseek-flash',1000000,?)`,
      [app.ctx.clock.now()],
    );
    app.ctx.db.run("UPDATE personal_agent_candidates SET status='pending_review',review_required=1 WHERE id=?", [
      draft.id,
    ]);
    await runtime.tick();
    expect(transmitted).toBe(0);
    expect((await detail()).candidate).toMatchObject({ status: 'unreviewed', body: initial.body });
    expect((await detail()).candidate.issues.join(' ')).toContain('余额不足');
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  });
  it('过期的草稿需重看差异，取消保留旧业务状态', async () => {
    const { id, detail } = await run('简要整理');
    const draft = (await detail()).candidate;
    app.ctx.clock.pin(app.ctx.clock.now() + 86400001);
    expect((await app.send('POST', decision(id, draft.id), { action: 'confirm', version: draft.version })).status).toBe(
      409,
    );
    const fresh = (await detail()).candidate;
    expect(fresh.version).toBeGreaterThan(draft.version);
    expect((await app.send('POST', decision(id, fresh.id), { action: 'cancel', version: fresh.version })).status).toBe(
      200,
    );
    expect((await detail()).candidate).toBeNull();
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  });
  it('临时断开聊天卷时不发审稿请求，恢复后同一候选可以继续', async () => {
    const model = new ScriptedModelClient().on('housebot_critic', () => ({ issues: [] }));
    const { id, detail } = await run('简要整理', model);
    const draft = (await detail()).candidate;
    const ref = readPersonal(app.ctx, 'own_demo', { domain: 'messages', limit: 1 }).sourceRefs![0]!;
    app.ctx.db.run("UPDATE personal_agent_candidates SET source_refs=?,status='pending_review' WHERE id=?", [
      JSON.stringify([ref]),
      draft.id,
    ]);
    app.ctx.db.run('UPDATE connections SET is_demo=0 WHERE owner_id=? AND id=?', ['own_demo', ref.accountId]);
    await nextCandidateReview(app.ctx, 'own_demo', Date.now());
    expect(model.calls).toHaveLength(0);
    expect((await detail()).candidate.status).toBe('unreviewed');
    app.ctx.db.run('UPDATE connections SET is_demo=1 WHERE owner_id=? AND id=?', ['own_demo', ref.accountId]);
    await nextCandidateReview(app.ctx, 'own_demo', Date.now() + 31_000);
    expect(model.calls.map((c) => c.task)).toEqual(['housebot_critic']);
    expect((await detail()).candidate).toMatchObject({ id: draft.id, status: 'ready' });
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  });
  it('把账本两条原记录的分值交给独立复核，并只返修一次错误的总额', async () => {
    type Evidence = { sources: { excerpt: string }[]; body: string; issues?: string[] };
    function total(input: string) {
      const data = JSON.parse(input) as Evidence;
      return data.sources.reduce((sum, source) => sum + Number(JSON.parse(source.excerpt).amountCents), 0);
    }
    const model = new ScriptedModelClient()
      .on('housebot_critic', ({ user }) => ({ issues: ['两条账本来源合计为 ' + total(user) + ' 分，请更正。'] }))
      .on('housebot_repair', ({ user }) => ({ body: '两笔合计 ' + total(user) + ' 分。', unresolved: [] }));
    let expected = 0;
    const { runtime, detail } = await run('核对支出总额', model, () => {
      const rows = app.ctx.db.all<{ id: string; amount_cents: number }>(
        "SELECT id,amount_cents FROM transactions WHERE owner_id='own_demo' AND type='expense' ORDER BY id LIMIT 2",
      );
      expect(rows).toHaveLength(2);
      expected = rows.reduce((sum, t) => sum + t.amount_cents, 0);
      return {
        kind: 'deliver',
        body: '两笔合计 ' + (expected + 1) + ' 分。',
        runIds: [],
        citations: rows.map((t, i) => ({ label: '原记录 ' + (i + 1), href: '/ledger/' + t.id })),
      };
    });
    await runtime.tick();
    await runtime.tick();
    expect(model.calls.map((c) => c.task)).toEqual(['housebot_critic', 'housebot_repair']);
    expect((await detail()).candidate).toMatchObject({ status: 'ready', body: '两笔合计 ' + expected + ' 分。' });
    expect((await detail()).revisions).toHaveLength(0);
  });
  it('干净上下文独立核对一次并返修一次，要求和问题可追溯', async () => {
    const model = new ScriptedModelClient()
      .on('housebot_critic', () => ({ issues: ['数字没有注明统计范围。'] }))
      .on('housebot_repair', () => ({ body: '已注明统计范围。', unresolved: [] }));
    const { runtime, detail } = await run('请独立复核，再交给我', model);
    await runtime.tick();
    expect(model.calls.map((c) => c.task)).toEqual(['housebot_critic', 'housebot_repair']);
    expect(model.calls[0]!.user).toContain('请独立复核');
    expect((await detail()).candidate).toMatchObject({ status: 'ready', body: '已注明统计范围。' });
    expect((await detail()).revisions).toEqual([]);
  });
});
