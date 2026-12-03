import { afterEach, expect, it } from 'vitest';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';

const tableClause = '把对比表第三列删掉，保留勾选',
  coffeeClause = '记一笔咖啡 18 元';
const message = tableClause + '，并' + coffeeClause;
const table = {
  type: 'table',
  title: '对比',
  columns: [{ label: '材料' }, { label: '价格' }, { label: '备注' }],
  rows: [['样本', '12', '已核查']],
};
const shortened = { ...table, columns: table.columns.slice(0, 2), rows: [['样本', '12']] };
const checklist = { type: 'checklist', title: '提交', items: [{ itemId: 'checked', text: '核对原件' }] };
let app: TestApp;
afterEach(async () => app?.close());

it.each([
  { batch: true, reverse: false, confirm: ['table'] },
  { batch: true, reverse: true, confirm: ['coffee'] },
  { batch: false, reverse: false, confirm: ['table', 'coffee'] },
  { batch: false, reverse: true, confirm: ['coffee', 'table'] },
])('keeps chat previews independent for $batch / $reverse / $confirm', async ({ batch, reverse, confirm }) => {
  let rounds = 0;
  const model = new ScriptedPiModel().on('housebot_critic', () => ({ issues: [] }));
  model.chat(({ message: request, user }) => {
    if (request === message) {
      rounds++;
      const amend = { name: 'amend_assignment', args: { clause: message } };
      const coffee = {
        name: 'create_transaction',
        args: { clause: coffeeClause, title: '咖啡', type: 'expense', amountYuan: 18 },
      };
      const [first, second] = reverse ? [coffee, amend] : [amend, coffee];
      return { toolCalls: batch ? [first!, first!, second!, second!] : rounds === 1 ? [first!] : [first!, second!] };
    }
    const input = JSON.parse(user.split('\n')[0]!);
    if (!input.task)
      return {
        toolCalls: [{ name: 'finish_review', args: { decision: { nextReviewAt: input.now + 86400000, actions: [] } } }],
      };
    if (!user.includes('工具 read_workspace 返回'))
      return { toolCalls: [{ name: 'read_workspace', args: { domain: 'campus' } }] };
    const revise = input.task.instruction.includes('第三列删掉');
    return {
      toolCalls: [
        {
          name: 'finish_work',
          args: {
            decision: {
              kind: 'deliver',
              body: '已核实。',
              runIds: [],
              citations: [{ label: '校园作业', href: '/assignments' }],
              blocks: [revise ? shortened : table, checklist],
            },
          },
        },
      ],
    };
  });
  app = await makeApp({}, { model });
  const id = (await app.send('POST', '/v1/assistant/tasks', { title: '对比表', instruction: '核实校园资料并制表' }))
    .body.taskId;
  const path = '/v1/assistant/tasks/' + id;
  const worker = new PersonalAgentRuntime(app.ctx, createPiDriver(app.ctx));
  await worker.tick();
  const detail = async () => (await app.get(path)).body.assignment;
  const first = (await detail()).revisions[0];
  expect(first.blocks[0]).toEqual(table);
  expect((await app.send('PUT', path + '/checklist/checked', { revisionId: first.id, checked: true })).status).toBe(
    200,
  );
  const coffeeRows = () =>
    app.ctx.db.all<{ amount_cents: number }>(
      "SELECT amount_cents FROM transactions WHERE owner_id='own_demo' AND title='咖啡'",
    );
  const beforeCoffee = coffeeRows();
  const proposals = (await app.send('POST', '/v1/ai/assistant/turn', { message, focusTaskId: id })).body.proposals;
  expect(proposals.map((p: { toolName: string }) => p.toolName).sort()).toEqual([
    'assignment_commands',
    'create_transaction',
  ]);
  expect(new Set(proposals.map((p: { id: string }) => p.id)).size).toBe(2);
  expect(rounds).toBe(batch ? 1 : 2);
  expect(coffeeRows()).toEqual(beforeCoffee);
  expect((await detail()).revisions).toEqual([first]);
  const amendment = proposals.find((p: { toolName: string }) => p.toolName === 'assignment_commands');
  expect(amendment.diff[0].after).not.toContain('咖啡');
  expect(amendment.diff[0].after).toContain('保留勾选');
  for (const choice of confirm) {
    const preview =
      choice === 'table' ? amendment : proposals.find((p: { toolName: string }) => p.toolName === 'create_transaction');
    const url = '/v1/ai/assistant/proposals/' + preview.id + '/commit';
    const committed = await app.send('POST', url);
    expect(committed.status).toBe(200);
    expect((await app.send('POST', url)).body.action.id).toBe(committed.body.action.id);
    await worker.tick();
  }
  const final = await detail();
  expect(final.revisions[0].blocks).toEqual([confirm.includes('table') ? shortened : table, checklist]);
  expect(final.checkedItemIds).toEqual(['checked']);
  expect(coffeeRows()).toEqual([...beforeCoffee, ...(confirm.includes('coffee') ? [{ amount_cents: 1800 }] : [])]);
});

it.each([
  { name: 'create_task', args: { title: '无关的待办', clause: coffeeClause } },
  { name: 'create_footprint', args: { place: '无关地点', clause: '并' } },
  { name: 'create_transaction', args: { type: 'income', title: '咖啡', amountYuan: 18, clause: coffeeClause } },
  { name: 'create_transaction', args: { type: 'expense', title: '键盘', amountYuan: 18, clause: coffeeClause } },
  { name: 'create_transaction', args: { type: 'expense', title: '咖啡', amountYuan: 180, clause: coffeeClause } },
])('rejects a tool or target outside the compound instruction ($name $args)', async (call) => {
  const model = new ScriptedPiModel().chat(() => ({ toolCalls: [call] }));
  app = await makeApp({}, { model });
  const response = await app.send('POST', '/v1/ai/assistant/turn', { message });
  expect(response.body.proposals).toEqual([]);
});
it('assigns only one preview to the authorized coffee even if optional fields change', async () => {
  const original = { type: 'expense', title: '咖啡', amountYuan: 18, clause: coffeeClause };
  const calls = [{}, { category: '餐饮' }, { title: '键盘' }, { type: 'income' }].map((change) => ({
    name: 'create_transaction',
    args: { ...original, ...change },
  }));
  const model = new ScriptedPiModel().chat(({ user }) =>
    user.includes('[工具') ? { reply: '已准备。' } : { toolCalls: calls },
  );
  app = await makeApp({}, { model });
  const response = await app.send('POST', '/v1/ai/assistant/turn', { message });
  expect(response.body.proposals.map((p: { toolName: string }) => p.toolName)).toEqual(['create_transaction']);
});

it.each(['update_task', 'delete_task'])('collects a later create_task after %s across rounds', async (firstTool) => {
  const title = '待办样例A',
    next = '待办样例B';
  const firstClause = firstTool === 'update_task' ? '把已有的待办样例A标为完成' : '删除已有的待办样例A';
  const secondClause = '创建待办样例B';
  let rounds = 0;
  const model = new ScriptedPiModel().chat(() => {
    rounds++;
    return {
      toolCalls:
        rounds === 1
          ? [
              {
                name: firstTool,
                args: {
                  clause: firstClause,
                  titleQuery: title,
                  ...(firstTool === 'update_task' ? { completed: true } : {}),
                },
              },
            ]
          : [{ name: 'create_task', args: { clause: secondClause, title: next } }],
    };
  });
  app = await makeApp({}, { model });
  const created = await app.send('POST', '/v1/tasks', { title });
  expect(created.status).toBe(201);
  const response = await app.send('POST', '/v1/ai/assistant/turn', { message: firstClause + '，再' + secondClause });
  expect(response.body.proposals.map((p: { toolName: string }) => p.toolName)).toEqual([firstTool, 'create_task']);
  expect(rounds).toBe(2);
  expect(app.ctx.db.get('SELECT completed FROM tasks WHERE title=?', [title])).toEqual({ completed: 0 });
  expect(app.ctx.db.get('SELECT id FROM tasks WHERE title=?', [next])).toBeUndefined();
});
it.each([
  { target: '音乐会员', days: 0, count: 0 },
  { target: '音乐会员', days: 7, count: 0 },
  { target: '云存储', days: 0, count: 0 },
  { target: '云存储', days: 7, count: 1 },
])(
  'rechecks the resolved subscription $target and offset $days against the independent owner clause',
  async ({ target, days, count }) => {
    const clause = '将云存储的订阅续费提醒改成提前七天';
    let calls: { name: string; args: Record<string, unknown> }[] = [];
    const model = new ScriptedPiModel().chat(({ user }) =>
      user.includes('[工具') ? { reply: '已准备。' } : { toolCalls: calls },
    );
    app = await makeApp({}, { model });
    const first = app.ctx.db.get<{ id: string }>('SELECT id FROM subscriptions ORDER BY id LIMIT 1')!;
    app.ctx.db.run('UPDATE subscriptions SET name=? WHERE id=?', [target, first.id]);
    calls = [{ name: 'update_subscription_reminder', args: { clause, subscriptionId: first.id, offsetDays: days } }];
    const result = await app.send('POST', '/v1/ai/assistant/turn', { message: '创建待办复习笔记，并' + clause });
    expect(result.body.proposals).toHaveLength(count);
  },
);
