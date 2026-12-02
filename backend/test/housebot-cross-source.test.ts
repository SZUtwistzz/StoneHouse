import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { bjMidnight } from '../src/platform/time.js';
import { runReadTool } from '../src/modules/ai/tools.js';
import { renewProposal } from '../src/modules/ai/assistant.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { requestEffect, refreshEffectProposal } from '../src/modules/personal-agent/effects.js';
import { findAssignment, assignmentContext } from '../src/modules/personal-agent/store.js';

const owner = 'own_demo',
  date = '2026-09-19',
  start = bjMidnight(date);
let app: TestApp;
afterEach(async () => app?.close());
function transaction(id: string, cents: number, at: number, title: string, income = false) {
  app.ctx.db.run(
    `INSERT INTO transactions(id,owner_id,type,amount_cents,category,title,occurred_at,source,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'alipay',1,1)`,
    [id, owner, income ? 'income' : 'expense', cents, income ? '工资' : '生活', title, at],
  );
}
function seed() {
  app.ctx.db.run(
    "INSERT INTO connections(id,owner_id,provider,category,display_name,external_account_id,adapter,status,can_read,can_send_as_self,created_at,updated_at) VALUES ('cal-x',?,'calends','life','订阅','x','calends-mcp','ok',1,0,1,1)",
    [owner],
  );
  app.ctx.db.run(
    `INSERT INTO subscriptions(id,owner_id,name,amount_cents,cycle,next_renewal_date,source,connection_id,external_id,created_at,updated_at) VALUES ('sub-x',?,'样本云',1800,'monthly',?,'calends','cal-x','x',1,1)`,
    [owner, date],
  );
  app.ctx.db.run(
    `INSERT INTO footprint_trips(id,owner_id,title,start_date,end_date,city_id,origin,created_at,updated_at) VALUES ('trip-x',?,'海边图书馆',?,?,'shenzhen','manual',1,1)`,
    [owner, date, date],
  );
  app.ctx.db.run("INSERT INTO health_daily(owner_id,day,source,steps,updated_at) VALUES (?,?,'apple_health',4142,1)", [
    owner,
    date,
  ]);
  transaction('tx-x', 1899, start, '样本云扣款');
}
const cases = {
  reminder: {
    message: '核对样本云的实际扣款和 Calends 订阅，若涨价，把续费提醒调到提前三天',
    name: 'update_subscription_reminder',
    args: { subscriptionId: 'sub-x', offsetDays: 3 },
    domains: ['subscriptions', 'ledger'],
  },
  journal: {
    message: '用当天足迹、Apple Health 步数和整日账单生成日记草稿',
    name: 'upsert_journal_draft',
    args: { date, body: '海边图书馆，走了 4142 步，当天支出 18.99 元。' },
    domains: ['trips', 'health', 'ledger'],
  },
};
type Case = keyof typeof cases;
async function preview(kind: Case, background: boolean) {
  const scenario = cases[kind];
  const reads = scenario.domains.map((domain) => {
    if (!background && domain === 'ledger') return { name: 'get_ledger_summary', args: { date } };
    if (!background && domain === 'subscriptions')
      return { name: 'list_subscriptions', args: { month: date.slice(0, 7) } };
    return { name: 'read_workspace', args: { domain, ...(domain === 'subscriptions' ? {} : { date }) } };
  });
  const model = new ScriptedPiModel().chat(({ user }) => {
    if (!user.includes('[工具')) return { toolCalls: reads };
    return {
      toolCalls: background
        ? [
            {
              name: 'finish_work',
              args: { decision: { kind: 'action', tool: scenario.name, args: scenario.args, reason: '请核对预览' } },
            },
          ]
        : [{ name: scenario.name, args: { ...scenario.args, clause: scenario.message } }],
    };
  });
  app = await makeApp({}, { model });
  seed();
  if (!background) {
    const turn = await app.send('POST', '/v1/ai/assistant/turn', { message: scenario.message });
    expect(turn.body.proposals).toHaveLength(1);
    const first = turn.body.proposals[0];
    expect(first.tier).toBe('L2');
    return { first, refresh: (id: string) => renewProposal(app.ctx, owner, id) };
  }
  const created = await app.send('POST', '/v1/assistant/tasks', { title: '生成预览', instruction: scenario.message });
  const task = findAssignment(app.ctx, owner, created.body.taskId)!;
  const decision = await createPiDriver(app.ctx, { provider: model.piProvider }).execute(
    owner,
    {
      now: app.ctx.clock.now(),
      task: assignmentContext(app.ctx, task),
      preferences: [],
      periodAt: null,
      reason: 'owner',
    },
    new AbortController().signal,
  );
  if (decision.kind !== 'action') throw Error('expected action');
  const effect = requestEffect(app.ctx, task, decision);
  const proposal = (id: string) =>
    app.ctx.db.get<{ id: string; tier: string }>(
      'SELECT p.id,p.tier FROM personal_agent_effects e JOIN ai_proposals p ON e.proposal_id=p.id WHERE e.id=?',
      [id],
    )!;
  const first = proposal(effect.id);
  expect(first.tier).toBe('L2');
  return {
    first,
    refresh: (id: string) => {
      const e = app.ctx.db.get<{ id: string }>('SELECT id FROM personal_agent_effects WHERE proposal_id=?', [id])!;
      return refreshEffectProposal(app.ctx, owner, task.task_id, e.id);
    },
  };
}
describe('cross-source previews', () => {
  it('uses a complete Beijing day including empty days and integer-cent income and expenses', async () => {
    app = await makeApp();
    for (let i = 0; i < 19; i++) transaction('day-' + i, 10, start + i, '点心');
    transaction('last', 1, start + 86_399_999, '工资', true);
    transaction('before', 10, start - 1, '前一天');
    transaction('after', 10, start + 86_400_000, '次日');
    const run = (ownerId: string, day: string) =>
      runReadTool(app.ctx, ownerId, 'get_ledger_summary', { date: day }).data;
    expect(run(owner, date)).toMatchObject({
      date,
      transactionCount: 20,
      expenseCents: 190,
      incomeCents: 1,
      status: 'readable',
      categories: [{ category: '生活', cents: 190 }],
      incomeCategories: [{ category: '工资', cents: 1 }],
    });
    expect(run(owner, '1990-01-01')).toMatchObject({ transactionCount: 0, status: 'readable' });
    expect(run('missing', date)).toMatchObject({ status: 'unavailable' });
  });
  for (const kind of ['journal', 'reminder'] as const)
    for (const background of [false, true]) {
      it(`revalidates all ${kind} sources (${background ? 'background' : 'chat'})`, async () => {
        const { first, refresh } = await preview(kind, background);
        const next = refresh(first.id);
        expect(next.tier).toBe('L2');
        expect(next.id).not.toBe(first.id);
        const invalidations =
          kind === 'reminder'
            ? [
                "UPDATE connections SET can_read=0 WHERE id='cal-x'",
                "UPDATE connections SET status='disconnected' WHERE id='cal-x'",
                "UPDATE subscriptions SET amount_cents=amount_cents+1 WHERE id='sub-x'",
                "UPDATE transactions SET amount_cents=amount_cents+1 WHERE id='tx-x'",
                "DELETE FROM transactions WHERE id='tx-x'",
                "DELETE FROM subscriptions WHERE id='sub-x'",
              ]
            : [
                "UPDATE footprint_trips SET hidden=1 WHERE id='trip-x'",
                "UPDATE footprint_trips SET title='不同地点' WHERE id='trip-x'",
                "DELETE FROM health_daily WHERE day='" + date + "'",
                "UPDATE health_daily SET steps=steps+1 WHERE day='" + date + "'",
                "UPDATE transactions SET amount_cents=amount_cents+1 WHERE id='tx-x'",
                "DELETE FROM transactions WHERE id='tx-x'",
              ];
        invalidations.push(
          "UPDATE ai_proposals SET payload_json=json_remove(payload_json,'$._crossSource') WHERE id='" + next.id + "'",
        );
        if (kind === 'journal')
          invalidations.push(
            "UPDATE ai_proposals SET payload_json=json_remove(payload_json,'$._sourceRefs') WHERE id='" + next.id + "'",
          );
        function rejectMutation(change: () => void) {
          app.ctx.db.run('SAVEPOINT changed');
          try {
            change();
            expect(() => refresh(next.id)).toThrow();
          } finally {
            app.ctx.db.run('ROLLBACK TO changed');
            app.ctx.db.run('RELEASE changed');
          }
        }
        for (const sql of invalidations)
          rejectMutation(() => {
            app.ctx.db.run(sql);
          });
        rejectMutation(() => transaction('extra-tx', 1, start + 1, kind === 'journal' ? '点心' : '样本云扣款'));
        expect(app.ctx.db.get("SELECT id FROM ai_proposals WHERE id=? AND status='pending'", [next.id])).toBeTruthy();
      });
    }
});

it.each([
  { name: 'update_subscription_reminder', args: cases.reminder.args, message: '把样本云的扣款提醒调成提前三天' },
  {
    name: 'correct_subscription',
    args: { subscriptionId: 'sub-x', amountCents: 1899 },
    message: '将样本云本地订阅价格校正为 18.99 元',
  },
  {
    name: 'upsert_journal_draft',
    args: { date, body: '在海边图书馆读书。' },
    message: '把今天在海边图书馆读书这件事写入日记草稿',
  },
])('preserves ordinary $name previews in chat and background', async ({ name, args, message }) => {
  const model = new ScriptedPiModel().chat(() => ({ toolCalls: [{ name, args: { ...args, clause: message } }] }));
  app = await makeApp({}, { model });
  seed();
  const response = await app.send('POST', '/v1/ai/assistant/turn', { message });
  expect(response.body.proposals[0].tier).toBe('L1');
  expect(renewProposal(app.ctx, owner, response.body.proposals[0].id).tier).toBe('L1');
  const created = await app.send('POST', '/v1/assistant/tasks', { title: '准备预览', instruction: message });
  const task = findAssignment(app.ctx, owner, created.body.taskId)!;
  const effect = requestEffect(app.ctx, task, { kind: 'action', tool: name, args, reason: '待确认' });
  expect(refreshEffectProposal(app.ctx, owner, task.task_id, effect.id).tier).toBe('L1');
});

it.each([
  { kind: 'journal', omit: 'health' },
  { kind: 'journal', omit: 'ledger' },
  { kind: 'journal', omit: 'trips' },
  { kind: 'reminder', omit: 'subscriptions' },
  { kind: 'reminder', omit: 'ledger' },
  { kind: 'journal', omit: 'wrong-total' },
  { kind: 'reminder', omit: 'wrong-date' },
] as const)('blocks a first preview with missing or inconsistent $kind evidence ($omit)', async ({ kind, omit }) => {
  const scenario = cases[kind];
  const model = new ScriptedPiModel().chat(({ user }) => {
    if (!user.includes('[工具'))
      return {
        toolCalls: scenario.domains
          .filter((d) => d !== omit)
          .map((domain) => ({
            name: 'read_workspace',
            args: { domain, ...(domain === 'subscriptions' ? {} : { date }) },
          })),
      };
    const args =
      omit === 'wrong-total'
        ? { date, body: '海边图书馆，4142 步，全日支出 19.00 元，其中早餐 18.99 元。' }
        : scenario.args;
    return { toolCalls: [{ name: scenario.name, args: { ...args, clause: scenario.message } }] };
  });
  app = await makeApp({}, { model });
  seed();
  if (omit === 'wrong-date') app.ctx.db.run("UPDATE subscriptions SET next_renewal_date='2026-09-18' WHERE id='sub-x'");
  const result = await app.send('POST', '/v1/ai/assistant/turn', { message: scenario.message });
  expect(result.status).toBe(200);
  expect(result.body.proposals).toEqual([]);
  expect(app.ctx.db.all('SELECT id FROM ai_proposals')).toEqual([]);
});

it.each([
  { message: '从账单和 Calends 找出本期金额不符的订阅，把其续费提醒提前三天', readCharge: true, expected: ['L2'] },
  { message: '从账单和 Calends 找出本期金额不符的订阅，把其续费提醒提前三天', readCharge: false, expected: [] },
  { message: '把样本云续费提醒提前三天', readCharge: true, expected: ['L2'] },
])(
  'binds matching real sources regardless of request phrasing $readCharge $message',
  async ({ message, readCharge, expected }) => {
    const model = new ScriptedPiModel().chat(({ user }) => {
      if (!user.includes('[工具'))
        return {
          toolCalls: [
            { name: 'list_subscriptions', args: {} },
            ...(readCharge ? [{ name: 'get_ledger_summary', args: { date } }] : []),
          ],
        };
      return { toolCalls: [{ name: cases.reminder.name, args: { ...cases.reminder.args, clause: message } }] };
    });
    app = await makeApp({}, { model });
    seed();
    const out = await app.send('POST', '/v1/ai/assistant/turn', { message });
    expect(out.body.proposals.map((p: { tier: string }) => p.tier)).toEqual(expected);
  },
);

it.each([date, '2026-09-20'])(
  'checks journal sources from get_life_recent against the owner date %s',
  async (requestedDate) => {
    const message = '用 ' + requestedDate + ' 的足迹、Apple Health 步数和整日账单生成日记草稿';
    const model = new ScriptedPiModel().chat(({ user }) =>
      user.includes('[工具')
        ? { toolCalls: [{ name: cases.journal.name, args: { ...cases.journal.args, clause: message } }] }
        : {
            toolCalls: [
              { name: 'get_life_recent', args: {} },
              { name: 'get_ledger_summary', args: { date } },
            ],
          },
    );
    app = await makeApp({}, { model });
    seed();
    app.ctx.db.run('DELETE FROM health_daily WHERE owner_id=? AND day<>?', [owner, date]);
    app.ctx.db.run("DELETE FROM footprint_trips WHERE owner_id=? AND id<>'trip-x'", [owner]);
    const out = await app.send('POST', '/v1/ai/assistant/turn', { message });
    expect(out.body.proposals.map((p: { tier: string }) => p.tier)).toEqual(requestedDate === date ? ['L2'] : []);
  },
);

it.each([
  {
    message: '告诉我账单总额。把云盘订阅提醒改成提前三天。',
    clause: '把云盘订阅提醒改成提前三天',
    name: cases.reminder.name,
    args: cases.reminder.args,
  },
  {
    message: '在 2026-12-02 的日记记下考试定于 2026-12-10',
    name: cases.journal.name,
    args: { date: '2026-12-02', body: '考试定于 2026-12-10。' },
  },
  { message: '写入今天的日记：考试在 2026-12-10', name: cases.journal.name, args: { body: '考试在 2026-12-10。' } },
])(
  'keeps independent read requests and journal content dates at L1 ($message)',
  async ({ message, clause, name, args }) => {
    const model = new ScriptedPiModel().chat(() => ({
      toolCalls: [{ name, args: { ...args, clause: clause ?? message } }],
    }));
    app = await makeApp({}, { model });
    seed();
    const out = await app.send('POST', '/v1/ai/assistant/turn', { message });
    expect(out.body.proposals.map((p: { tier: string }) => p.tier)).toEqual(['L1']);
  },
);
