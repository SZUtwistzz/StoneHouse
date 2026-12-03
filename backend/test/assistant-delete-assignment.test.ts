import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import type { AgentDriver, ExecutionDecision } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { createRoutine } from '../src/modules/personal-agent/routines.js';
import { ensureAssignment, openPeriods } from '../src/modules/personal-agent/store.js';
import { createTask } from '../src/modules/tasks/service.js';

let app: TestApp;
const start = Date.parse('2026-11-19T13:40:00+08:00');
const owner = () => app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
const remove = (id: string) => app.send('DELETE', '/v1/assistant/assignments/' + id);
const assignmentRows = (ids: string[]) =>
  app.ctx.db.all('SELECT task_id FROM personal_agent_tasks WHERE task_id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]);
const todo = async (id: string) => (await app.get('/v1/tasks/' + id)).status;
const lastAssistantEvent = (id: string) =>
  app.ctx.db.get<{ seq: number }>(`SELECT seq FROM domain_events WHERE type='assistant.updated' AND entity_id=? ORDER BY seq DESC LIMIT 1`, [id])?.seq ?? 0;

function proposal(id: string, status: 'pending' | 'committed') {
  const now = app.ctx.clock.now();
  app.ctx.db.run(`INSERT INTO ai_proposals(id,owner_id,tier,module,tool_name,summary,diff_json,payload_json,status,expires_at,created_at,updated_at)
    VALUES(?,?,'L1','tasks','create_task','新增待办','[]','{}',?,?,?,?)`, [id, owner(), status, now + 3_600_000, now, now]);
}
function effect(taskId: string, proposalId: string) {
  app.ctx.db.run(`INSERT INTO personal_agent_effects(id,task_id,signature,summary,diff,tier,proposal_id) VALUES(?,?,?,?,'[]','L1',?)`,
    ['eff_' + proposalId, taskId, proposalId, '新增待办', proposalId]);
}
const proposalStatus = (id: string) => app.ctx.db.get<{ status: string }>('SELECT status FROM ai_proposals WHERE id=?', [id])?.status;

beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
});
afterEach(async () => {
  await app.close();
});

it('删除已暂停的委托后原待办保留，重复删除返回 404，并通知各端刷新', async () => {
  const created = await app.send('POST', '/v1/assistant/tasks', { title: '实验准备', instruction: '整理实验准备材料' });
  const id = created.body.taskId as string;
  expect((await app.send('POST', '/v1/assistant/tasks/' + id + '/action', { action: 'pause' })).status).toBe(200);
  const before = lastAssistantEvent(id);

  const deleted = await remove(id);
  expect(deleted.status).toBe(200);
  expect(deleted.body).toEqual({ ok: true });
  expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment).toBeNull();
  expect(await todo(id)).toBe(200);
  expect(lastAssistantEvent(id)).toBeGreaterThan(before);

  const again = await remove(id);
  expect(again.status).toBe(404);
});

it('删除运行中的委托后，后台这轮结果不再写回', async () => {
  const created = await app.send('POST', '/v1/assistant/tasks', { title: '周报整理', instruction: '整理本周周报' });
  const id = created.body.taskId as string;
  let started!: () => void;
  let release!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const driver: AgentDriver = {
    review: async (_owner, input) => ({ nextReviewAt: input.now + 3_600_000, actions: [] }),
    execute: async (): Promise<ExecutionDecision> => {
      started();
      await gate;
      return { kind: 'deliver', body: '本周周报已整理。', citations: [{ label: '待办', href: '/tasks' }], runIds: [] };
    },
  };
  const worker = new PersonalAgentRuntime(app.ctx, driver);
  const tick = worker.tick();
  await running;
  expect(app.ctx.db.get('SELECT state FROM personal_agent_tasks WHERE task_id=?', [id])).toEqual({ state: 'running' });

  expect((await remove(id)).status).toBe(200);
  release();
  await tick;

  expect(assignmentRows([id])).toEqual([]);
  expect(app.ctx.db.all('SELECT id FROM personal_agent_revisions WHERE task_id=?', [id])).toEqual([]);
  expect(app.ctx.db.all('SELECT id FROM personal_agent_candidates WHERE task_id=?', [id])).toEqual([]);
  const task = await app.get('/v1/tasks/' + id);
  expect(task.status).toBe(200);
  expect(task.body.completed).toBe(false);
});

it('删除例行任务会清理各期委托与未确认的改动，已保存的成果和独立记录不受影响', async () => {
  const routine = createRoutine(app.ctx, owner(), {
    title: '每日新闻追踪', instruction: '追踪公开新闻', schedule: { freq: 'daily', timeHHmm: '09:00' }, startNow: true,
  });
  const parent = routine.taskId;
  openPeriods(app.ctx, owner(), start);
  const periods = app.ctx.db.all<{ task_id: string }>('SELECT task_id FROM personal_agent_tasks WHERE parent_id=?', [parent]).map(r => r.task_id);
  expect(periods.length).toBeGreaterThan(0);

  const saved = createTask(app.ctx, owner(), { title: '已保存的成果', notes: '', dueAt: null, reminderOffsetMinutes: null });
  const unrelated = createTask(app.ctx, owner(), { title: '买牛奶', notes: '', dueAt: null, reminderOffsetMinutes: null });
  proposal('prop_saved', 'committed');
  proposal('prop_pending', 'pending');
  proposal('prop_unrelated', 'pending');
  effect(parent, 'prop_saved');
  effect(periods[0]!, 'prop_pending');

  expect((await remove(parent)).status).toBe(200);

  expect(assignmentRows([parent, ...periods])).toEqual([]);
  expect(proposalStatus('prop_pending')).toBe('cancelled');
  expect(proposalStatus('prop_saved')).toBe('committed');
  expect(proposalStatus('prop_unrelated')).toBe('pending');
  for (const id of [parent, ...periods, saved.id, unrelated.id]) expect(await todo(id)).toBe(200);
});

it('不能删除其他工作台的委托', async () => {
  app.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', ['other', '另一工作台', Date.now() + 3_600_000]);
  const foreign = ensureAssignment(app.ctx, 'other', { title: '另一项委托', instruction: '核对公开材料' },
    { kind: 'once', origin: 'user', key: 'user:other' });

  expect((await remove(foreign)).status).toBe(404);
  expect(assignmentRows([foreign])).toEqual([{ task_id: foreign }]);
});
