import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { expectDelivered } from './housebot-candidate-helpers.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import type { AgentDriver, ExecutionDecision, ReviewDecision } from '../src/modules/personal-agent/protocol.js';

let app: TestApp;
const hour = 3_600_000;
const start = Date.parse('2026-11-19T13:40:00+08:00');
const owner = () => app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
const citation = { label: '待办', href: '/tasks' };
const driver: AgentDriver = {
  review: async (_owner, input) => ({ nextReviewAt: input.now + 2 * hour, actions: [] }),
  execute: async () => ({
    kind: 'deliver',
    body: '已核对材料，整理出三项准备工作。',
    citations: [citation],
    runIds: [],
  }),
};
beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
});
afterEach(async () => {
  await app.close();
});
describe('独立助手与原待办', () => {
  it('委托立即进入原待办，交付与推送只记录一次；HTTP 重试复用原委托', async () => {
    const body = { title: '实验准备', instruction: '整理实验准备材料' };
    const headers = { 'idempotency-key': 'agent-delegate-test' };
    const first = await app.send('POST', '/v1/assistant/tasks', body, headers);
    expect(first.status).toBe(201);
    const again = await app.send('POST', '/v1/assistant/tasks', body, headers);
    expect(again.body.taskId).toBe(first.body.taskId);
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const worker = new PersonalAgentRuntime(app.ctx, driver);
    await worker.tick();
    await new PersonalAgentRuntime(app.ctx, driver).tick();
    expect((await app.get('/v1/assistant/tasks/' + first.body.taskId)).body.assignment.candidate).toBeNull();
    const task = await app.get('/v1/tasks/' + first.body.taskId);
    expect(task.body.completed).toBe(true);
    const detail = await app.get('/v1/assistant/tasks/' + first.body.taskId);
    expect(detail.body.assignment.revisions).toHaveLength(1);
    expect(detail.body.assignment.revisions[0].citations).toEqual([citation]);
    expect(app.ctx.db.all('SELECT id FROM personal_agent_outbox WHERE task_id=?', [first.body.taskId])).toHaveLength(1);
  });
  it('没有事件也按模型选择的时间回顾，重复习惯只产生一条待确认长期建议', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const seen: number[] = [];
    const review: AgentDriver['review'] = async (_id, input): Promise<ReviewDecision> => {
      seen.push(input.now);
      return {
        nextReviewAt: input.now + hour,
        actions: [
          {
            kind: 'suggest',
            key: 'reading-weekly',
            title: '每周精选',
            instruction: '整理本周收藏',
            cadence: { unit: 'week', every: 1 },
            firstAt: start + 2 * hour,
          },
        ],
      };
    };
    const worker = new PersonalAgentRuntime(app.ctx, { ...driver, review });
    await worker.tick();
    await worker.tick();
    app.ctx.clock.pin(start + hour);
    await worker.tick();
    expect(seen).toEqual([start, start + hour]);
    const pending = (await app.get('/v1/assistant/suggestions')).body.items;
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe('pending');
    expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(0);
    const fresh = await app.send('POST', '/v1/assistant/suggestions/' + pending[0].id + '/preview');
    const consent = await app.send('POST', '/v1/ai/assistant/proposals/' + fresh.body.id + '/commit');
    const id = consent.body.action.entityId;
    app.ctx.clock.pin(start + 2 * hour);
    await worker.tick();
    expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.children).toHaveLength(0);
    const period = (await app.get('/v1/assistant/suggestions')).body.items[0];
    const child = await app.send('POST', '/v1/ai/assistant/proposals/' + period.id + '/commit');
    await worker.tick();
    await expectDelivered(app, child.body.action.entityId);
    const result = (await app.get('/v1/assistant/tasks/' + id)).body.assignment;
    expect(result.kind).toBe('standing');
    expect(result.children).toHaveLength(1);
    expect(result.children[0].state).toBe('done');
  });
  it('来源更正修订同一已完成委托，两版保留，助手自己的事件不会自激', async () => {
    const critic = new ScriptedModelClient().on('housebot_critic', () => ({issues:[]}));
    app.ctx.ai = critic;
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const {
      body: { taskId },
    } = await app.send('POST', '/v1/assistant/tasks', { title: '订阅净支出', instruction: '核对十月订阅' });
    let n = 0;
    const execute = async (): Promise<ExecutionDecision> => ({
      kind: 'deliver',
      body: ++n === 1 ? '十月共 168 元。' : '补入退款后为 100 元。',
      citations: [citation],
      runIds: [],
    });
    const review: AgentDriver['review'] = async (_, input) => ({
      nextReviewAt: input.now + hour,
      actions: input.events.some((e) => e.type === 'ledger.corrected')
        ? [
            {
              kind: 'advance',
              key: 'october',
              title: '订阅净支出',
              instruction: '核对更正后的十月合计',
              priority: 85,
              taskId,
            },
          ]
        : [],
    });
    const worker = new PersonalAgentRuntime(app.ctx, { review, execute });
    await worker.tick();
    await expectDelivered(app,taskId);
    app.ctx.events.record(owner(), 'ledger.corrected', 'ledger', 'october');
    await worker.tick();
    await expectDelivered(app,taskId);
    await worker.tick();
    const detail = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment;
    expect(detail.revisions.map((r: { body: string }) => r.body)).toEqual(['补入退款后为 100 元。', '十月共 168 元。']);
    expect(n).toBe(2);
    expect(critic.calls).toHaveLength(2);
  });
});

describe('跨进程恢复与授权', () => {
  it('积压的外部事件按 Pi 输入上限分页，包括自有事件填满首页的情况', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const { reviewEventLimit } = await import('../src/modules/personal-agent/protocol.js');
    const pages: number[][] = [];
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      review: async (_, input) => {
        pages.push(input.events.map((event) => event.seq));
        return { nextReviewAt: input.now + hour, actions: [] };
      },
    });
    await worker.tick();
    pages.length = 0;
    for (let index = 0; index < reviewEventLimit + 1; index++)
      app.ctx.events.record(owner(), 'assistant.updated', 'task', 'synthetic');
    const expected: number[] = [];
    for (let index = 0; index < reviewEventLimit + 10; index++) {
      app.ctx.events.record(owner(), 'course.updated', 'course', 'test_course_' + index);
      expected.push(app.ctx.events.latestSeq(owner()));
    }
    await worker.tick();
    expect(pages.flat()).toEqual(expected);
    expect(Math.max(...pages.map((page) => page.length))).toBeLessThanOrEqual(reviewEventLimit);
  });
  it('较旧的已交付任务引用了本次改期来源时重新进入 Pi 的回顾范围', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const { delegate, ensureAssignment } = await import('../src/modules/personal-agent/store.js');
    const id = delegate(app.ctx, owner(), { title: '早先的实验准备', instruction: '核对作业日期' });
    const sourceId = 'asg_synthetic_date';
    const seen: string[] = [];
    const worker = new PersonalAgentRuntime(app.ctx, {
      review: async (_, input) => {
        if (input.events.some((e) => e.entityId === sourceId)) seen.push(...input.tasks.map((t) => t.id));
        return { nextReviewAt: input.now + hour, actions: [] };
      },
      execute: async () => ({
        kind: 'deliver',
        body: '课程材料已整理。',
        citations: [{ label: '作业', href: '/campus/assignments/' + sourceId }],
        runIds: [],
      }),
    });
    await worker.tick();
    await expectDelivered(app,id);
    app.ctx.clock.pin(start + 1);
    for (let i = 0; i < 42; i++) {
      const other = ensureAssignment(
        app.ctx,
        owner(),
        { title: '其他委托 ' + i, instruction: '整理公开材料' },
        { key: 'done-' + i, kind: 'once', origin: 'user' },
      );
      app.ctx.db.run("UPDATE personal_agent_tasks SET state='done',next_at=NULL WHERE task_id=?", [other]);
    }
    app.ctx.events.record(owner(), 'assignment.updated', 'assignment', sourceId);
    await worker.tick();
    expect(seen).toContain(id);
  });
  it('主动发现当轮就通知手机，后台等待材料或重复发现同一件事都不重复通知', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const worker = new PersonalAgentRuntime(app.ctx, {
      review: async (_, input) => ({
        nextReviewAt: input.now + hour,
        actions: [
          {
            kind: 'advance',
            key: 'changed-experiment',
            title: '实验材料已更新',
            instruction: '核对更新之处',
            priority: 80,
          },
        ],
      }),
      execute: async (_, input) => ({ kind: 'wait', reason: '等待原件', nextCheckAt: input.now + hour }),
    });
    await worker.tick();
    app.ctx.clock.pin(start + hour);
    await worker.tick();
    expect(app.ctx.db.all('SELECT message FROM personal_agent_outbox')).toEqual([]);
    expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(0);
    const pending = (await app.get('/v1/assistant/suggestions')).body.items;
    expect(pending).toHaveLength(1);
    const fresh = await app.send('POST', '/v1/assistant/suggestions/' + pending[0].id + '/preview');
    expect((await app.send('POST', '/v1/ai/assistant/proposals/' + fresh.body.id + '/commit')).status).toBe(200);
    expect(app.ctx.db.all('SELECT message FROM personal_agent_outbox')).toEqual([{ message: '助手发现了一件值得处理的事。' }]);
  });
  it('主人指定开始时间的委托即使被 Pi 提高优先级也会等到到期', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const id = (
      await app.send('POST', '/v1/assistant/tasks', {
        title: '开课前核对',
        instruction: '核对课室',
        firstAt: start + hour,
      })
    ).body.taskId;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      review: async (_, input) => ({
        nextReviewAt: input.now + hour,
        actions: [
          { kind: 'advance', key: 'campus', title: '开课前核对', instruction: '核对课室', priority: 99, taskId: id },
        ],
      }),
    });
    await worker.tick();
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
    app.ctx.clock.pin(start + hour);
    await worker.tick();
    await expectDelivered(app,id);
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(true);
  });
  it('仅需主人补充时停止轮询，一次推送，答案恢复原待办', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const id = (await app.send('POST', '/v1/assistant/tasks', { title: '整理选课资料', instruction: '生成一份清单' }))
      .body.taskId;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (o, input, s) =>
        input.task.instruction.includes('周三')
          ? driver.execute(o, input, s)
          : { kind: 'wait', reason: '你想整理哪一天的课程？', nextCheckAt: start + hour, needsOwner: true },
    });
    await worker.tick();
    app.ctx.clock.pin(start + 2 * hour);
    await worker.tick();
    const original = '/v1/assistant/tasks/' + id;
    expect((await app.get(original)).body.assignment.question).toContain('哪一天');
    expect((await app.send('POST', original + '/action', { action: 'retry' })).status).toBe(409);
    for (const action of ['pause', 'resume']) await app.send('POST', original + '/action', { action });
    expect((await app.get(original)).body.assignment.state).toBe('waiting');
    expect(app.ctx.db.all('SELECT id FROM personal_agent_outbox WHERE task_id=?', [id])).toHaveLength(1);
    const headers = { 'idempotency-key': 'answer-once' };
    for (let i = 0; i < 2; i++)
      expect((await app.send('POST', original + '/clarification', { answer: '周三' }, headers)).status).toBe(200);
    await worker.tick();
    await expectDelivered(app,id);
    expect((await app.get(original)).body.assignment).toMatchObject({ state: 'done', question: null });
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(true);
  });
  it('通用 AI 面板提交同一提案后恢复该委托', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const { commitProposal } = await import('../src/modules/ai/assistant.js');
    const target = (await app.send('POST', '/v1/tasks', { title: '重复记录' })).body.id;
    const id = (
      await app.send('POST', '/v1/assistant/tasks', { title: '合并记录', instruction: '清理已核对的重复记录' })
    ).body.taskId;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (o, input, s) =>
        input.reason.includes('已确认')
          ? driver.execute(o, input, s)
          : { kind: 'action', tool: 'delete_task', args: { taskId: target }, reason: '移除重复记录' },
    });
    await worker.tick();
    const receipt = app.ctx.db.get<{ proposal_id: string }>(
      'SELECT proposal_id FROM personal_agent_effects WHERE task_id=?',
      [id],
    )!;
    commitProposal(app.ctx, owner(), receipt.proposal_id);
    await worker.tick();
    await expectDelivered(app,id);
    expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.state).toBe('done');
  });
  it('上传早于 wait 写入时仍即时交接同一任务', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const id = (await app.send('POST', '/v1/assistant/tasks', { title: '整理文件', instruction: '等待设备交回快照' }))
      .body.taskId;
    let passes = 0;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (o, input, s) => {
        if (++passes > 1) return driver.execute(o, input, s);
        app.ctx.events.record(o, 'assistant.material.ready', 'task', id);
        return { kind: 'wait', reason: '等待设备完成上传', nextCheckAt: start + hour };
      },
    });
    await worker.tick();
    expect(passes).toBe(2);
    await expectDelivered(app,id);
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(true);
  });
  it('偏好仅采用当前所有者两次真实操作，遗忘后不会在下轮自动恢复', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    app.ctx.events.record(owner(), 'workbench.viewed', 'area', 'calendar');
    const seq = app.ctx.events.latestSeq(owner());
    app.ctx.events.record(owner(), 'workbench.viewed', 'area', 'tasks');
    const good = app.ctx.events.latestSeq(owner());
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      review: async (_, input) => ({
        nextReviewAt: input.now + hour,
        actions: [
          { kind: 'preference', key: 'brief', value: '先看接下来的截止', evidence: [seq, good] },
          { kind: 'preference', key: 'unsupported', value: '没有依据的偏好', evidence: [seq, 99999999] },
        ],
      }),
    });
    await worker.tick();
    const prefs = (await app.get('/v1/assistant/suggestions')).body.items;
    expect(prefs).toHaveLength(1);
    expect((await app.get('/v1/assistant/status')).body.preferences).toHaveLength(0);
    expect((await app.send('POST', '/v1/ai/assistant/proposals/' + prefs[0].id + '/commit')).status).toBe(200);
    expect((await app.get('/v1/assistant/status')).body.preferences).toEqual([
      { key: 'brief', value: '先看接下来的截止' },
    ]);
    await app.send('DELETE', '/v1/assistant/preferences/brief');
    app.ctx.clock.pin(start + hour);
    await worker.tick();
    expect((await app.get('/v1/assistant/status')).body.preferences).toEqual([]);
  });
  it('后启动的进程接管过期租约，迟到的旧结果不能覆盖已经交付的新版', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const {
      body: { taskId },
    } = await app.send('POST', '/v1/assistant/tasks', { title: '租约接力', instruction: '汇总已授权资料' });
    let started!: () => void, finish!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let wall = Date.now();
    const first = new PersonalAgentRuntime(
      app.ctx,
      {
        ...driver,
        execute: async () => {
          started();
          await hold;
          return { kind: 'deliver', body: '迟到结果', citations: [citation], runIds: [] };
        },
      },
      { wallNow: () => wall },
    );
    const initial = first.tick();
    await running;
    wall += 120000;
    await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
    finish();
    await initial;
    expect(app.ctx.db.get("SELECT COUNT(*) n FROM personal_agent_candidates WHERE task_id=?", [taskId])).toEqual({ n:1 });
    expect(app.ctx.db.all("SELECT status FROM personal_agent_runs WHERE task_id=? ORDER BY rowid", [taskId]))
      .toEqual([{ status:'interrupted' }, { status:'succeeded' }]);
    await expectDelivered(app,taskId);
    const detail = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment;
    expect(detail.revisions.map((r: { body: string }) => r.body)).toEqual(['已核对材料，整理出三项准备工作。']);
  });
  it('一项长计算等待时，同一所有者的另一项委托仍能提前交付', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const slow = (await app.send('POST', '/v1/assistant/tasks', { title: '慢任务', instruction: '整理附件' })).body
      .taskId;
    const fast = (await app.send('POST', '/v1/assistant/tasks', { title: '急任务', instruction: '核对截止' })).body
      .taskId;
    let release!: () => void, completed!: () => void;
    const hold = new Promise<void>((r) => {
      release = r;
    });
    const ahead = new Promise<void>((r) => {
      completed = r;
    });
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (ownerId, input, signal) => {
        if (input.task.id === slow) await hold;
        else completed();
        return driver.execute(ownerId, input, signal);
      },
    });
    const jobs = worker.tick();
    await ahead;
    await new Promise((r) => setImmediate(r));
    await expectDelivered(app,fast);
    expect((await app.get('/v1/tasks/' + fast)).body.completed).toBe(true);
    expect((await app.get('/v1/tasks/' + slow)).body.completed).toBe(false);
    release();
    await jobs;
  });
  it('月末委托按北京时间固定起点分期，补做或跳过的依据归回该期', async () => {
    const { periodTime } = await import('../src/modules/personal-agent/store.js');
    const jan = Date.parse('2027-01-31T23:59:00+08:00');
    expect(periodTime(jan, { unit: 'month', every: 1 }, 1)).toBe(Date.parse('2027-02-28T23:59:00+08:00'));
    expect(periodTime(jan, { unit: 'month', every: 1 }, 2)).toBe(Date.parse('2027-03-31T23:59:00+08:00'));
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const parent = (
      await app.send('POST', '/v1/assistant/tasks', {
        title: '课前简报',
        instruction: '梳理今天的材料',
        cadence: { unit: 'day', every: 1 },
        firstAt: start - 24 * hour,
      })
    ).body.taskId;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (o, input, s) =>
        input.periodAt !== null && input.periodAt < start
          ? { kind: 'skip', reason: '课已结束' }
          : driver.execute(o, input, s),
    });
    await worker.tick();
    const periods = (await app.get('/v1/assistant/suggestions')).body.items;
    expect(periods).toHaveLength(2);
    expect((await app.get('/v1/assistant/tasks/' + parent)).body.assignment.children).toHaveLength(0);
    const ids: string[] = [];
    for (const proposal of periods) {
      const consent = await app.send('POST', '/v1/ai/assistant/proposals/' + proposal.id + '/commit');
      ids.push(consent.body.action.entityId);
    }
    await worker.tick();
    const skips = [];
    for (const id of ids) {
      const draft = (await app.get('/v1/assistant/tasks/'+id)).body.assignment.candidate;
      if (draft) skips.push({id,draft});
    }
    expect(skips.map(row => row.draft.kind)).toEqual(['skip']);
    const {id,draft} = skips[0]!;
    expect((await app.send('POST','/v1/assistant/tasks/'+id+'/candidates/'+draft.id,{action:'confirm',version:draft.version})).status).toBe(200);
    const children = (await app.get('/v1/assistant/tasks/' + parent)).body.assignment.children;
    expect(children.map((c: { state: string }) => c.state)).toEqual(['done', 'skipped']);
    expect((await app.get('/v1/assistant/tasks/' + children[1].id)).body.assignment.reason).toBe('课已结束');
  });
  it('模型提出 L2 删除时必须由本人在原待办确认，确认后才恢复交付', async () => {
    const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
    const target = (await app.send('POST', '/v1/tasks', { title: '旧任务' })).body.id;
    const id = (await app.send('POST', '/v1/assistant/tasks', { title: '整理旧任务', instruction: '移除重复待办' }))
      .body.taskId;
    const worker = new PersonalAgentRuntime(app.ctx, {
      ...driver,
      execute: async (o, input, s) =>
        input.reason.includes('已确认')
          ? driver.execute(o, input, s)
          : { kind: 'action', tool: 'delete_task', args: { taskId: target }, reason: '移除指定待办' },
    });
    await worker.tick();
    const before = (await app.get('/v1/assistant/tasks/' + id)).body.assignment;
    expect(before.state).toBe('waiting');
    expect(before.actions[0]).toMatchObject({ tier: 'L2', status: 'pending' });
    expect((await app.get('/v1/tasks/' + target)).status).toBe(200);
    expect(
      (await app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + before.actions[0].id, { action: 'confirm' }))
        .status,
    ).toBe(200);
    await worker.tick();
    expect((await app.get('/v1/tasks/' + target)).status).toBe(404);
    await expectDelivered(app,id);
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(true);
  });
});

it('共享的执行位先用于模型挑中的紧急事项', async () => {
  const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
  const a = (await app.send('POST', '/v1/assistant/tasks', { title: '慢慢看', instruction: '回顾一篇收藏' })).body
    .taskId;
  const b = (await app.send('POST', '/v1/assistant/tasks', { title: '截止提前', instruction: '查清今天截止' })).body
    .taskId;
  const ran: string[] = [];
  const worker = new PersonalAgentRuntime(
    app.ctx,
    {
      ...driver,
      review: async (_, input) => ({
        nextReviewAt: input.now + hour,
        actions: [
          {
            kind: 'advance',
            key: 'deadline',
            taskId: b,
            title: '截止提前',
            instruction: '先处理临时变更',
            priority: 99,
          },
        ],
      }),
      execute: async (o, input, s) => {
        ran.push(input.task.id);
        return driver.execute(o, input, s);
      },
    },
    { concurrency: 1 },
  );
  await worker.tick();
  expect(ran).toEqual([b, a]);
});
it('L1 未授权时把接手已有待办的建议留在原处，拒绝保留原来的个人状态', async () => {
  const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
  const existing = (await app.send('POST', '/v1/tasks', { title: '我的原待办' })).body.id;
  const worker = new PersonalAgentRuntime(app.ctx, {
    ...driver,
    review: async (_, input) => ({
      nextReviewAt: input.now + hour,
      actions: [
        {
          kind: 'advance',
          taskId: existing,
          key: 'original',
          title: '我的原待办',
          instruction: '整理补充要求',
          priority: 80,
        },
      ],
    }),
  });
  await worker.tick();
  expect((await app.get('/v1/assistant/tasks/' + existing)).body.assignment).toBeNull();
  const pending = (await app.get('/v1/assistant/suggestions')).body.items;
  expect(pending).toHaveLength(1);
  expect(pending[0].entityHref).toContain(existing);
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + pending[0].id + '/cancel')).status).toBe(200);
  expect((await app.get('/v1/tasks/' + existing)).body.completed).toBe(false);
});
