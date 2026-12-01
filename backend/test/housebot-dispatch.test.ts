import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { delegate, findAssignment, ownerState } from '../src/modules/personal-agent/store.js';
import type { AgentDriver, ExecutionDecision, ReviewDecision } from '../src/modules/personal-agent/protocol.js';

let app: TestApp;
let owner: string;
const result: ExecutionDecision = {
  kind: 'deliver',
  body: '已按当前资料核对。',
  citations: [{ label: '待办', href: '/tasks' }],
  runIds: [],
};
const later = () => app.ctx.clock.now() + 3_600_000;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  app = await makeApp();
  owner = app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
});
afterEach(() => app.close());

it.each([true, false])('第 16 秒的旧排序不会打断或复活原单，另一个发现正常入库（先完成 %s）', async (finishEarly) => {
  const taskId = delegate(app.ctx, owner, { title: '核对档案', instruction: '核对本周归档' });
  let wall = 1_000;
  const review = deferred<ReviewDecision>();
  const held = deferred<ExecutionDecision>();
  const starts: string[] = [];
  const driver: AgentDriver = {
    review: (_owner, input) =>
      input.events.some((e) => e.type === 'assistant.delegated')
        ? review.promise
        : Promise.resolve({ nextReviewAt: later(), actions: [] }),
    execute: async (_owner, input) => {
      starts.push(input.task.id);
      return input.task.id === taskId && !finishEarly ? held.promise : result;
    },
  };
  const first = new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall });
  const inFlight = first.tick();
  const another = new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall });
  wall += 14_000;
  app.ctx.events.record(owner, 'portfolio.updated', 'portfolio', 'other');
  await another.tick();
  expect(starts).toEqual([]);
  wall += 2_000;
  const fallback = another.tick();
  await new Promise((r) => setImmediate(r));
  const stateAtTimeout = findAssignment(app.ctx, owner, taskId)?.state;
  const cursorAtTimeout = ownerState(app.ctx, owner).event_seq;
  review.resolve({
    nextReviewAt: later(),
    actions: [
      { kind: 'advance', taskId, key: 'stale', title: '核对档案', instruction: '迟到的重派', priority: 95 },
      { kind: 'advance', key: 'independent', title: '单独的新发现', instruction: '检查新条目', priority: 70 },
    ],
  });
  await new Promise((r) => setImmediate(r));
  held.resolve(result);
  await Promise.all([inFlight, fallback]);
  expect(stateAtTimeout).toBe(finishEarly ? 'done' : 'running');
  expect(cursorAtTimeout).toBe(0);
  expect(starts.filter((id) => id === taskId)).toHaveLength(1);
  expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(2);
  expect(app.ctx.db.all('SELECT id FROM personal_agent_revisions WHERE task_id=?', [taskId])).toHaveLength(1);
});

it('回顾失败立即按原优先级派工，重启后遵守退避且保留游标', async () => {
  const id = delegate(app.ctx, owner, { title: '原单', instruction: '整理' });
  let calls = 0;
  let wall = 1000;
  const driver: AgentDriver = {
    review: async () => {
      calls++;
      throw Error('temporary');
    },
    execute: async () => result,
  };
  const run = () => new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
  await run();
  expect(findAssignment(app.ctx, owner, id)?.state).toBe('done');
  expect(ownerState(app.ctx, owner)).toMatchObject({ event_seq: 0, retry_at: 6000 });
  for (let i = 0; i < 6; i++) {
    wall += 750;
    await run();
  }
  expect(calls).toBe(1);
  wall = 6000;
  await run();
  expect(ownerState(app.ctx, owner).retry_at).toBe(16000);
});

it('来自同一原单的文件和其他来源沿用原单，不为变更创建第二份委托', async () => {
  const id = delegate(app.ctx, owner, { title: '归档清单', instruction: '整理课程文件' });
  app.ctx.events.record(owner, 'assistant.material.changed', 'task', id);
  const review: AgentDriver['review'] = async (_, input) => ({
    nextReviewAt: later(),
    actions: input.events.some((e) => e.type === 'assistant.material.changed')
      ? [
          {
            kind: 'advance',
            key: 'brand-new-title',
            title: '资料变更',
            instruction: '重新核资料',
            priority: 80,
            evidence: input.events.filter((e) => e.type === 'assistant.material.changed').map((e) => e.seq),
          },
        ]
      : [],
  });
  await new PersonalAgentRuntime(app.ctx, { review, execute: async () => result }).tick();
  expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toEqual([{ task_id: id }]);
});

it('超过整轮五分钟的回顾失去提交权，替代进程先记退避，忽略中止也不能写回', async () => {
  const d = deferred<ReviewDecision>();
  let wall = 1000;
  const review: AgentDriver['review'] = () => d.promise;
  const driver: AgentDriver = { review, execute: async () => result };
  const run = () => new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
  const pending = run();
  wall += 300_000;
  await run();
  d.resolve({
    nextReviewAt: later(),
    actions: [{ kind: 'advance', key: 'bad', title: '旧发现', instruction: '过期决定', priority: 99 }],
  });
  await pending;
  expect(ownerState(app.ctx, owner)).toMatchObject({ failures: 1, retry_at: wall + 5000, lease_id: null });
  expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(0);
});

it('交付前刚到的原单材料先核对，随后重新排的任务只发布一次', async () => {
  const taskId = delegate(app.ctx, owner, { title: '核对数量', instruction: '所用资料变化时复核' });
  let attempts = 0;
  const engine = new PersonalAgentRuntime(app.ctx, {
    review: async () => ({ nextReviewAt: later(), actions: [] }),
    execute: async () => {
      if (++attempts === 1) {
        app.ctx.events.record(owner, 'assistant.material.changed', 'task', taskId);
        return { ...result, body: '过期数据' };
      }
      return { ...result, body: '复核后的数据' };
    },
  });
  await engine.tick();
  expect(attempts).toBe(2);
  expect(app.ctx.db.all('SELECT body FROM personal_agent_revisions')).toEqual([{ body: '复核后的数据' }]);
});

it('同一张待办中，材料改变后只把新证据生成的草稿交给主人决定', async () => {
  const taskId = delegate(app.ctx, owner, {
    title: '核对场地',
    instruction: '核实本周可用场地后由我选择。',
    requirements: { artifacts: [], decisions: ['请选择要预留的场地。'] },
  });
  let attempts = 0;
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: async () => ({ nextReviewAt: later(), actions: [] }),
    execute: async () => {
      attempts++;
      if (attempts === 1) app.ctx.events.record(owner, 'assistant.material.changed', 'task', taskId);
      return { ...result, body: attempts === 1 ? '旧草稿' : '新草稿' };
    },
  });
  await worker.tick();
  const { assignment } = (await app.get('/v1/assistant/tasks/' + taskId)).body;
  expect(attempts).toBe(2);
  expect(assignment).toMatchObject({ state: 'waiting', draft: { body: '新草稿' }, revisions: [] });
  expect(app.ctx.db.all('SELECT question FROM personal_agent_delivery_questions WHERE task_id=?', [taskId]))
    .toEqual([{ question: '请选择要预留的场地。' }]);
});
