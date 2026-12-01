import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import type { z } from 'zod';
import type {
  AgentDriver,
  AssignmentView,
  ExecutionDecision,
  HousebotBoard,
} from '../src/modules/personal-agent/protocol.js';
import {
  amendAssignment,
  countHousebotDecisions,
  housebotBoard,
  openDiscovery,
  prioritizeAssignment,
  receiveRevision,
} from '../src/modules/personal-agent/housebot-store.js';
import { assignmentContext, delegate, ensureAssignment, findAssignment } from '../src/modules/personal-agent/store.js';
import { requestEffect } from '../src/modules/personal-agent/effects.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { privateTask } from '../src/modules/personal-agent/pi-privacy.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { expectDelivered } from './housebot-candidate-helpers.js';
import { makeApp, type TestApp } from './helpers.js';

const start = Date.parse('2026-11-19T13:40:00+08:00');
const hour = 3_600_000;
let app: TestApp;
let owner: string;
beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
  owner = app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
});
afterEach(async () => {
  await app.close();
});

const board = async () => {
  const result = await app.get<z.infer<typeof HousebotBoard>>('/v1/assistant/housebot');
  expect(result.status).toBe(200);
  return result.body;
};
const path = (id: string) => '/v1/assistant/tasks/' + id;
const detail = async (id: string) =>
  (await app.get<{ assignment: z.infer<typeof AssignmentView> }>(path(id))).body.assignment;
const work = (title: string) => delegate(app.ctx, owner, { title, instruction: '核对公开的课程材料' });
const deliver = (body: string, changesNextAction?: boolean): ExecutionDecision => ({
  kind: 'deliver',
  body,
  changesNextAction,
  citations: [{ label: '工作台待办', href: '/tasks' }],
  runIds: [],
});
const noReview: AgentDriver['review'] = async (_, input) => ({ nextReviewAt: input.now + hour, actions: [] });

it('首版递出；小修留在原待办，行动变化重新递出；迟到回执只接过实际显示的版本', async () => {
  const first = work('周报'),
    second = work('实验');
  let output = deliver('第一版，提交截止为周三。', false);
  const worker = new PersonalAgentRuntime(app.ctx, { review: noReview, execute: async () => output });
  await worker.tick();
  await expectDelivered(app,first);
  await expectDelivered(app,second);
  const initial = (await detail(first)).revisions[0]!;
  const other = (await detail(second)).revisions[0]!;
  const acknowledge = (revisionId: string) => app.send('POST', path(first) + '/received', { revisionId });
  expect((await board()).deliveries.map((d) => d.taskId).sort()).toEqual([first, second].sort());
  expect((await detail(first)).receivedRevisionNumber).toBe(0);
  // Apple accepted a private relay delivery. Only the authenticated original task can acknowledge a revision.
  app.ctx.db.run(
    `INSERT INTO ops_assistant_deliveries(id,outbox_id,device_id,state,attempts,accepted_at)
    SELECT 'phone-test',id,'test-device','accepted',1,? FROM personal_agent_outbox WHERE task_id=?`,
    [start, first],
  );
  expect((await acknowledge(other.id)).status).toBe(404);
  expect((await acknowledge(initial.id)).body).toEqual({ recorded: true });
  expect((await acknowledge(initial.id)).body).toEqual({ recorded: false });
  expect((await board()).deliveries.map((d) => d.taskId)).toEqual([second]);
  expect(app.ctx.db.get('SELECT opened_at FROM ops_assistant_deliveries WHERE id=?', ['phone-test'])).toEqual({
    opened_at: null,
  });

  const revise = async (text: string, important?: boolean) => {
    amendAssignment(app.ctx, owner, first, text);
    output = deliver(text, important);
    await worker.tick();
    await expectDelivered(app,first);
    return (await detail(first)).revisions[0]!;
  };
  await revise('修正一个错字，提交截止为周三。', false);
  await revise('旧版 worker 补充了资料出处。');
  expect((await board()).deliveries.map((d) => d.taskId)).toEqual([second]);
  const earlier = await revise('截止提前到周二。', true);
  const latest = await revise('地点也改到 N205。', true);
  expect((await acknowledge(earlier.id)).body).toEqual({ recorded: true });
  expect((await acknowledge(initial.id)).body).toEqual({ recorded: false });
  expect((await board()).deliveries).toContainEqual({ taskId: first, title: '周报', revisionId: latest.id, number: 5 });
  expect((await acknowledge(latest.id)).body).toEqual({ recorded: true });
  expect((await acknowledge(earlier.id)).body).toEqual({ recorded: false });
  expect((await detail(first)).receivedRevisionNumber).toBe(5);
  expect((await board()).deliveries.map((d) => d.taskId)).toEqual([second]);
  expect(app.ctx.db.get('SELECT COUNT(*) AS count FROM personal_agent_outbox WHERE task_id=?', [first])).toEqual({
    count: 3,
  });
});

it('紧急发现持续到打开原待办；计数按真实待拍板事项归并，排除过期提案与其它所有者', async () => {
  const question = work('周报选文件'),
    approval = work('整理重复待办');
  const target = (await app.send('POST', '/v1/tasks', { title: '重复待办' })).body.id;
  const nextCheckAt = start + hour;
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: async () => ({
      nextReviewAt: nextCheckAt,
      actions: [
        { kind: 'advance', key: 'room', title: '14:00 的课改到 N205', instruction: '核对新教室', priority: 98 },
        {
          kind: 'suggest',
          key: 'week',
          title: '每周整理笔记',
          instruction: '整理笔记',
          firstAt: nextCheckAt,
          cadence: { unit: 'week', every: 1 },
        },
      ],
    }),
    execute: async (_, input) => {
      if (input.task.id === question)
        return { kind: 'wait', reason: '周报选哪份文件？', needsOwner: true, nextCheckAt };
      if (input.task.id === approval)
        return { kind: 'action', tool: 'delete_task', args: { taskId: target }, reason: '清理重复记录' };
      return { kind: 'wait', reason: '等待课程资料', nextCheckAt };
    },
  });
  await worker.tick();
  const pending = (await app.get('/v1/assistant/suggestions')).body.items;
  expect(pending).toHaveLength(2);
  const discoveryPreview = pending.find((p: any) => p.summary.includes('14:00'));
  const habit = pending.find((p: any) => p.summary.includes('每周'));
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + discoveryPreview.id + '/commit')).status).toBe(200);
  const first = await board();
  const discovery = first.spotlight!.taskId;
  expect(first.spotlight).toMatchObject({
    kind: 'discovery',
    title: '14:00 的课改到 N205',
    label: '14:00 的课改到 N205',
  });
  expect(first.decisions.map((d) => d.kind).sort()).toEqual(['effect', 'question']);
  expect(first.decisions).toContainEqual({
    taskId: question,
    title: '周报选文件',
    label: '周报选哪份文件？',
    kind: 'question',
  });
  expect(countHousebotDecisions(app.ctx, owner)).toBe(3);
  // An older client may leave two live proposals for one original assignment.
  const otherTarget = (await app.send('POST', '/v1/tasks', { title: '第二条重复待办' })).body.id;
  requestEffect(app.ctx, findAssignment(app.ctx, owner, approval)!, {
    kind: 'action',
    tool: 'delete_task',
    args: { taskId: otherTarget },
    reason: '清理另一条重复记录',
  });
  await detail(discovery);
  expect((await board()).spotlight).toEqual(first.spotlight);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(3);
  const opened = () => app.send('POST', path(discovery) + '/discovery-opened');
  expect((await opened()).body).toEqual({ recorded: true });
  expect((await opened()).body).toEqual({ recorded: false });
  expect((await detail(discovery)).discoveryOpened).toBe(true);
  expect((await board()).spotlight?.kind).toBe('decision');
  app.ctx.clock.pin(start + 24 * hour);
  expect((await board()).decisions.map((d) => d.kind).sort()).toEqual(['effect','question']);
  app.ctx.clock.pin(start + 7 * 24 * hour);
  expect((await board()).decisions.map((d) => d.kind).sort()).toEqual(['question']);
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + habit.id + '/cancel')).status).toBe(200);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(1);
  expect((await app.send('POST', path(question) + '/clarification', { answer: '课程目录里的周报。' })).status).toBe(
    200,
  );
  expect((await board()).spotlight).toBeNull();

  app.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [
    'other',
    '另一工作台',
    Date.now() + hour,
  ]);
  const foreign = ensureAssignment(
    app.ctx,
    'other',
    { title: '另一项建议', instruction: '核对公开材料' },
    { kind: 'once', origin: 'discovery', key: 'adopt:other', needsConsent: true },
  );
  expect(housebotBoard(app.ctx, 'other').decisions.map((d) => d.taskId)).toEqual([foreign]);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(0);
  expect((await app.send('POST', path(foreign) + '/discovery-opened')).status).toBe(404);
  expect(() => openDiscovery(app.ctx, 'other', discovery)).toThrow();
  expect(() => prioritizeAssignment(app.ctx, 'other', question)).toThrow();
  expect(() => amendAssignment(app.ctx, 'other', approval, '修改')).toThrow();
});

it('旧格式写入的委托和版本可领取；版本编号不能跨所有者或任务领取', async () => {
  const id = work('旧版工作进程的成果'),
    another = work('另一条待办');
  for (const number of [1, 2]) {
    app.ctx.db.run(
      `INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at)
      VALUES(?,?,?,?,'[]','[]',?,?)`,
      ['legacy-' + number, id, number, '旧成果 ' + number, 'legacy-' + number, start],
    );
  }
  expect((await board()).deliveries).toEqual([
    { taskId: id, title: '旧版工作进程的成果', revisionId: 'legacy-2', number: 2 },
  ]);
  expect(() => receiveRevision(app.ctx, 'foreign', id, 'legacy-2')).toThrow();
  expect((await app.send('POST', path(another) + '/received', { revisionId: 'legacy-2' })).status).toBe(404);
  expect((await app.send('POST', path(id) + '/received', { revisionId: 'legacy-1' })).body).toEqual({ recorded: true });
  expect((await board()).deliveries).toEqual([]);
});

it('主人的优先级进入实际 worker 排程，暂停、约定开始时间与待回答问题继续生效', async () => {
  const first = work('账单'),
    important = work('实验');
  const startLater = delegate(app.ctx, owner, { title: '下次开课', instruction: '整理课程', firstAt: start + hour });
  expect((await app.send('POST', path(important) + '/action', { action: 'prioritize' })).status).toBe(200);
  prioritizeAssignment(app.ctx, owner, startLater);
  expect((await app.send('POST', path(startLater) + '/action', { action: 'pause' })).status).toBe(200);
  amendAssignment(app.ctx, owner, startLater, '补上第一段');
  const order: string[] = [],
    instructions: string[] = [];
  const worker = new PersonalAgentRuntime(
    app.ctx,
    {
      review: async (_, input) => ({
        nextReviewAt: input.now + hour,
        actions: [
          {
            kind: 'advance' as const,
            key: 'bill',
            taskId: first,
            title: '账单',
            instruction: '核对账单',
            priority: 100,
          },
          {
            kind: 'advance' as const,
            key: 'lab',
            taskId: important,
            title: '实验',
            instruction: '整理实验',
            priority: 5,
          },
        ].filter((action) => input.tasks.find((t) => t.id === action.taskId)?.state === 'queued'),
      }),
      execute: async (_, input) => {
        order.push(input.task.id);
        if (input.task.id === startLater) {
          instructions.push(input.task.instruction);
          if (!input.task.instruction.includes('选甲'))
            return { kind: 'wait', reason: '选甲还是乙？', needsOwner: true, nextCheckAt: input.now + hour };
        }
        return deliver('已完成。');
      },
    },
    { concurrency: 1 },
  );
  await worker.tick();
  expect(order).toEqual([important, first]);
  expect((await detail(startLater)).state).toBe('paused');
  expect((await app.send('POST', path(startLater) + '/action', { action: 'resume' })).status).toBe(200);
  await worker.tick();
  expect(instructions).toEqual([]);
  app.ctx.clock.pin(start + hour);
  await worker.tick();
  expect(instructions).toHaveLength(1);
  amendAssignment(app.ctx, owner, startLater, '再加第二段');
  prioritizeAssignment(app.ctx, owner, startLater);
  await worker.tick();
  expect(await detail(startLater)).toMatchObject({ state: 'waiting', question: '选甲还是乙？' });
  expect(instructions).toHaveLength(1);
  await app.send('POST', path(startLater) + '/clarification', { answer: '选甲' });
  await worker.tick();
  expect(instructions[1]).toContain('补上第一段\n再加第二段');
  await expectDelivered(app,startLater);
  expect((await detail(startLater)).state).toBe('done');
});

it('同一份成品被再次修订时，旧执行的迟到结果无法盖过新要求', async () => {
  const id = work('实验清单');
  await new PersonalAgentRuntime(app.ctx, { review: noReview, execute: async () => deliver('原始成果') }).tick();
  await expectDelivered(app,id);
  amendAssignment(app.ctx, owner, id, '加准备清单');
  let started!: () => void, release!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow = new PersonalAgentRuntime(app.ctx, {
    review: noReview,
    execute: async () => {
      started();
      await hold;
      return deliver('过时的结果', true);
    },
  });
  const initial = slow.tick();
  await running;
  try {
    amendAssignment(app.ctx, owner, id, '补上交件地点');
    await new PersonalAgentRuntime(app.ctx, {
      review: noReview,
      execute: async (_, input) => {
        expect(input.task.id).toBe(id);
        expect(input.task.instruction).toContain('加准备清单\n补上交件地点');
        expect(input.task.lastResult).toBe('原始成果');
        return deliver('新清单与地点', true);
      },
    }).tick();
  } finally {
    release();
    await initial;
  }
  await expectDelivered(app,id);
  const result = await detail(id);
  expect(result.revisions.map((r) => r.body)).toEqual(['新清单与地点', '原始成果']);
  expect((await board()).tasks.map((t) => t.taskId)).toEqual([id]);
  amendAssignment(app.ctx, owner, id, '使用测试凭据 API_KEY: fixture-only-value');
  const a = findAssignment(app.ctx, owner, id)!;
  const context=assignmentContext(app.ctx,a);
  expect(context.instruction).toContain('[REDACTED]');
  expect(context.instruction).not.toContain('fixture-only-value');
  expect(privateTask(app.ctx,owner,context)).toBe(false);
});

it('Pi 修订时读到已授权原稿的结尾，并可用现有交付工具注明是否需要重新递出', async () => {
  const id = work('课程长稿');
  const body = '课程公开资料。'.repeat(1400) + '最后一段写的是 N203。';
  await new PersonalAgentRuntime(app.ctx, { review: noReview, execute: async () => deliver(body) }).tick();
  await expectDelivered(app,id);
  const original = (await detail(id)).revisions[0]!;
  receiveRevision(app.ctx, owner, id, original.id);
  amendAssignment(app.ctx, owner, id, '把末段的教室改为 N205。');
  const provider = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  provider.setResponses([
    fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' })),
    (context) => {
      const transcript = JSON.stringify(context.messages);
      expect(transcript).toContain('最后一段写的是 N203。');
      expect(transcript).toContain('把末段的教室改为 N205。');
      const finish = getCurrentTools(context.messages).find((tool) => tool.name === 'finish_work');
      expect(JSON.stringify(finish?.parameters)).toContain('changesNextAction');
      return fauxAssistantMessage(
        fauxToolCall('finish_work', {
          decision: {
            kind: 'deliver',
            body: '末段教室为 N205。',
            citations: [{ label: '校园作业', href: '/assignments' }],
            runIds: [],
            changesNextAction: true,
          },
        }),
      );
    },
  ]);
  const pi = createPiDriver(app.ctx, { model: provider.getModel(), streamFn: provider.streamSimple });
  await new PersonalAgentRuntime(app.ctx, { review: noReview, execute: pi.execute }).tick();
  await expectDelivered(app,id);
  expect((await board()).deliveries).toMatchObject([{ taskId: id, number: 2 }]);
  expect((await detail(id)).revisions.map((r) => r.body)).toEqual(['末段教室为 N205。', body]);
});
