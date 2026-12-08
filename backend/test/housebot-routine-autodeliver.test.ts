import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentDriver, ExecutionDecision } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { createRoutine } from '../src/modules/personal-agent/routines.js';
import { makeApp, type TestApp } from './helpers.js';

let app: TestApp;
const start = Date.parse('2026-12-08T10:30:00+08:00');
const day = 86_400_000;
const owner = () => app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
const report: ExecutionDecision = { kind: 'deliver', body: '今日推荐三篇文章。', citations: [], runIds: [] };
const table: ExecutionDecision = {
  kind: 'deliver', body: '本周费用如下。', citations: [], runIds: [],
  blocks: [{ type: 'table', title: '费用', columns: [{ label: '项目' }, { label: '金额' }], rows: [['实验用品', '38.00']] }],
};

beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
});
afterEach(async () => { await app.close(); });

/** 「请独立复核」 asks for a review; with no model key the review cannot run, so every draft lands unreviewed. */
function runtime(execute: AgentDriver['execute']) {
  return new PersonalAgentRuntime(app.ctx, { review: async (_, i) => ({ nextReviewAt: i.now + day, actions: [] }), execute });
}
async function ticks(worker: PersonalAgentRuntime, n = 4) {
  for (let i = 0; i < n; i++) await worker.tick();
}
function routine() {
  return createRoutine(app.ctx, owner(), {
    title: '每日文章推荐', instruction: '请独立复核后推荐三篇文章', schedule: { freq: 'daily', timeHHmm: '10:30' }, startNow: true,
  }).taskId;
}
const periods = (parent: string) => app.ctx.db.all<{ task_id: string; state: string; reason: string }>(
  'SELECT task_id,state,reason FROM personal_agent_tasks WHERE parent_id=? ORDER BY period_at', [parent]);
const candidate = async (id: string) => (await app.get('/v1/assistant/tasks/' + id)).body.assignment.candidate;
const deliveries = async () => ((await app.get('/v1/ai/assistant/stream')).body.turns as Array<{ origin: string; reviewNote?: { summary: string; items: string[] } }>)
  .filter(turn => turn.origin === 'delivery');

it('delivers a routine period into the conversation with what the review could not settle folded under it, and keeps it off 待办', async () => {
  const parent = routine();
  await ticks(runtime(async () => report));
  const [period] = periods(parent);
  expect(period).toMatchObject({ state: 'done' });
  expect(await candidate(period!.task_id)).toBeNull();
  const [delivery] = await deliveries();
  expect(delivery?.reviewNote?.summary).toMatch(/^有 \d+ 处没核实$/);
  expect(delivery?.reviewNote?.items.length).toBeGreaterThan(0);
  // Neither the routine nor its period is a 待办 of the owner's, but both records still open by id.
  const own = (await app.send('POST', '/v1/tasks', { title: '买牛奶' })).body.id;
  const lists = (await app.get('/v1/tasks')).body as Record<string, Array<{ id: string }>>;
  const listed = Object.values(lists).flat().map(task => task.id);
  expect(listed).toContain(own);
  expect(listed).not.toContain(parent);
  expect(listed).not.toContain(period!.task_id);
  for (const id of [parent, period!.task_id]) expect((await app.get('/v1/tasks/' + id)).status).toBe(200);
  expect(app.ctx.db.all("SELECT 1 FROM personal_agent_outbox WHERE message='待办里有一项操作等你确认。'")).toEqual([]);
});

it('still asks the owner about a one-off delegation, and about unreviewed tables in a routine period', async () => {
  const once = (await app.send('POST', '/v1/assistant/tasks', { title: '整理材料', instruction: '请独立复核这份整理' })).body.taskId;
  const parent = routine();
  await ticks(runtime(async (_, input) => input.periodAt === null ? report : table));
  expect(await candidate(once)).toMatchObject({ status: 'unreviewed' });
  const [period] = periods(parent);
  expect(period).toMatchObject({ state: 'waiting' });
  expect(await candidate(period!.task_id)).toMatchObject({ status: 'unreviewed' });
  expect(await deliveries()).toEqual([]);
});

it('closes older stuck periods once a newer one exists and lets the latest stuck one through', async () => {
  const parent = routine();
  const worker = runtime(async () => table);
  await ticks(worker);
  app.ctx.clock.pin(start + day);
  await ticks(worker);
  const [older, newer] = periods(parent);
  expect(older).toMatchObject({ state: 'skipped', reason: '已有更新的一期，这期不再单独送。' });
  expect((await app.get('/v1/tasks/' + older!.task_id)).body.completed).toBe(true);
  // A period stuck before this release: reviewed, issues found, already announced as waiting for the owner.
  app.ctx.db.run(`UPDATE personal_agent_candidates SET status='needs_repair',issues=?,outcome_handled=1 WHERE task_id=? AND status='unreviewed'`,
    [JSON.stringify(['缺原文链接']), newer!.task_id]);
  await ticks(worker, 2);
  expect(periods(parent)[1]).toMatchObject({ state: 'done' });
  const [delivery] = await deliveries();
  expect(delivery?.reviewNote).toEqual({ summary: '有 1 处没核实', items: ['缺原文链接'] });
});

it('keeps an own 待办 in the list when the owner hands it to HouseBot as a standing delegation', async () => {
  const own = (await app.send('POST', '/v1/tasks', { title: '每周整理笔记' })).body.id;
  expect((await app.send('POST', '/v1/assistant/tasks', {
    taskId: own, title: '每周整理笔记', instruction: '每周整理笔记要点', cadence: { unit: 'week', every: 1 }, firstAt: start + day,
  })).status).toBe(201);
  const lists = (await app.get('/v1/tasks')).body as Record<string, Array<{ id: string }>>;
  expect(Object.values(lists).flat().map(task => task.id)).toContain(own);
});
