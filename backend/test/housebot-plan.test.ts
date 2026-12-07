import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from '@earendil-works/pi-ai';
import type { Context } from '@earendil-works/pi-ai';
import { afterEach, expect, it } from 'vitest';
import type { PiProvider } from '../src/modules/personal-agent/pi-provider.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
const turn = '/v1/ai/assistant/turn';
let app: TestApp | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

type Frame = { type: string; [key: string]: any };
const frames = (body: string): Frame[] => body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
type Block = ReturnType<typeof fauxText> | ReturnType<typeof fauxToolCall>;
type Status = 'pending' | 'in_progress' | 'done';
const plan = (...items: [string, Status][]) => fauxToolCall('update_plan', { items: items.map(([title, status]) => ({ title, status })) });

/** A scripted provider that sees each round's context, so a test can read the feedback a refused plan got. */
async function scripted(script: (round: number, context: Context) => Block[]) {
  app = await makeApp();
  let round = 0;
  const create = () => createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const provider: PiProvider = { model: create().getModel(), engine: 'scripted', streamFn: (model, context, opts) => {
    const fixture = create();
    const blocks = script(round++, context);
    fixture.setResponses([async () => fauxAssistantMessage(blocks)]);
    return fixture.streamSimple(model, context, opts);
  } };
  app.ctx.piProvider = provider;
  return { rounds: () => round };
}

const feedback = (context: Context) => context.messages.flatMap(message => message.role === 'toolResult' && message.toolName === 'update_plan'
  ? [{ isError: message.isError, text: message.content.map(part => part.type === 'text' ? part.text : '').join('') }] : []);

it('lays out a plan, ticks it off step by step and keeps it with the reply', async () => {
  const run = await scripted(round => round === 0
    ? [plan(['核对本周课表', 'in_progress'], ['查看待办截止', 'pending'], ['整理本周安排', 'pending']), fauxToolCall('read_workspace', { domain: 'campus' })]
    : round === 1
      ? [plan(['核对本周课表', 'done'], ['查看待办截止', 'in_progress'], ['整理本周安排', 'pending']), fauxToolCall('read_workspace', { domain: 'tasks' })]
      : [fauxText('本周安排已经整理好。'), plan(['核对本周课表', 'done'], ['查看待办截止', 'done'], ['整理本周安排', 'done'])]);
  const response = await app!.send<string>('POST', turn + '/stream', { message: '帮我把这周的课和待办排一下' }, { 'idempotency-key': 'plan-order' });
  expect(response.status).toBe(200);
  const events = frames(response.body);

  const plans = events.filter(event => event.type === 'plan').map(event => event.items.map((item: Frame) => item.status));
  expect(plans).toEqual([
    ['in_progress', 'pending', 'pending'],
    ['done', 'in_progress', 'pending'],
    ['done', 'done', 'done'],
  ]);
  // Ids hold while the titles do, so the owner's list ticks in place rather than redrawing.
  for (const event of events.filter(event => event.type === 'plan'))
    expect(event.items.map((item: Frame) => [item.id, item.title])).toEqual([['p1', '核对本周课表'], ['p2', '查看待办截止'], ['p3', '整理本周安排']]);
  // The plan comes before the first lookup it describes, and the list is not a step of its own.
  const kinds = events.map(event => event.type);
  expect(kinds.indexOf('plan')).toBeLessThan(kinds.indexOf('tool_start'));
  expect(events.filter(event => event.type === 'tool_start').map(event => [event.stepId, event.title])).toEqual([['s1', '核对课表'], ['s2', '查看待办']]);
  expect(JSON.stringify(events.filter(event => event.type !== 'final'))).not.toContain('update_plan');

  // The closing update rides with the answer: no extra model round, and the answer text is streamed whole.
  expect(run.rounds()).toBe(3);
  expect(events.filter(event => event.type === 'delta').map(event => event.text).join('')).toBe('本周安排已经整理好。');
  const final = events.at(-1)!.response;
  expect(final.reply).toBe('本周安排已经整理好。');
  expect(final.activity.plan).toEqual([
    { id: 'p1', title: '核对本周课表', status: 'done' },
    { id: 'p2', title: '查看待办截止', status: 'done' },
    { id: 'p3', title: '整理本周安排', status: 'done' },
  ]);
  const detail = await app!.get('/v1/ai/assistant/conversations/' + final.conversationId);
  expect(detail.body.turns.at(-1).response.activity.plan).toEqual(final.activity.plan);
  const tools = app!.ctx.db.get<{ tool_names: string }>("SELECT tool_names FROM personal_agent_runs WHERE mode='chat'")!;
  expect(JSON.parse(tools.tool_names)).toContain('update_plan');
});

it('refuses plan steps that carry tool names, links, quotes or credentials, and shows only the rewritten plan', async () => {
  const quote = '合成花园有一扇铜色的小门';
  let href = '';
  const seen: { isError?: boolean; text: string }[][] = [];
  const leaks = [
    plan(['调用 read_workspace', 'in_progress'], ['查看待办', 'pending'], ['整理答复', 'pending']),
    plan(['打开 https://example.com/a', 'in_progress'], ['查看待办', 'pending'], ['整理答复', 'pending']),
    plan(['核对' + quote, 'in_progress'], ['查看待办', 'pending'], ['整理答复', 'pending']),
    plan(['记下 sk-live-canary99', 'in_progress'], ['查看待办', 'pending'], ['整理答复', 'pending']),
    plan(['核对“原句”', 'in_progress'], ['查看待办', 'pending'], ['整理答复', 'pending']),
  ];
  await scripted((round, context) => {
    seen.push(feedback(context));
    if (round === 0) return [fauxToolCall('read_record', { href })];
    if (round <= leaks.length) return [leaks[round - 1]!];
    if (round === leaks.length + 1) return [plan(['核对邮件安排', 'in_progress'], ['查看相关待办', 'pending'], ['整理答复', 'pending'])];
    return [fauxText('已核对。')];
  });
  const mail = app!.ctx.db.get<{ id: string }>('SELECT id FROM mail_messages WHERE owner_id=? LIMIT 1', [owner])!;
  app!.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [quote, mail.id]);
  href = '/email/' + mail.id;
  const response = await app!.send<string>('POST', turn + '/stream', { message: '请阅读这封邮件并安排后续', route: href });
  expect(response.status).toBe(200);

  const refusals = seen.slice(2, 2 + leaks.length).map(results => results.at(-1)!);
  expect(refusals.every(result => result.isError)).toBe(true);
  expect(refusals[0]!.text).toContain('不写工具名');
  expect(refusals[2]!.text).toContain('不要复述资料原文');
  // The loop masks the credential before the plan sees it; the marker it leaves is refused too.
  expect(refusals[3]!.text).toContain('不写工具名');

  const events = frames(response.body);
  expect(events.filter(event => event.type === 'plan').map(event => event.items.map((item: Frame) => item.title)))
    .toEqual([['核对邮件安排', '查看相关待办', '整理答复']]);
  const stored = JSON.stringify(app!.ctx.db.all('SELECT response_json FROM assistant_conversation_turns'));
  for (const leak of ['read_workspace', 'example.com', quote, 'canary', '原句']) {
    expect(JSON.stringify(events.filter(event => event.type === 'plan'))).not.toContain(leak);
    expect(stored).not.toContain(leak);
  }
  // The model never closed this plan, so it is kept as it was left rather than marked done for it.
  expect(events.at(-1)!.response.activity.plan.map((item: Frame) => item.status)).toEqual(['in_progress', 'pending', 'pending']);
});

it('keeps simple questions free of a plan', async () => {
  const seen: { isError?: boolean; text: string }[][] = [];
  await scripted((round, context) => {
    seen.push(feedback(context));
    return round === 0 ? [plan(['查看今天日程', 'in_progress'], ['答复', 'pending'])] : [fauxText('今天下午有两节课。')];
  });
  const response = await app!.send<string>('POST', turn + '/stream', { message: '今天有什么课？' });
  expect(seen[1]![0]).toMatchObject({ isError: true });
  expect(seen[1]![0]!.text).toContain('不需要列计划');
  const events = frames(response.body);
  expect(events.some(event => event.type === 'plan')).toBe(false);
  expect(events.at(-1)!.response.activity).not.toHaveProperty('plan');

  await app!.close();
  await scripted(() => [fauxText('好的。')]);
  const plain = await app!.send('POST', turn, { message: '你好' });
  expect(plain.body.activity).not.toHaveProperty('plan');
});

it('allows only one step under way at a time', async () => {
  const seen: { isError?: boolean; text: string }[][] = [];
  await scripted((round, context) => {
    seen.push(feedback(context));
    return round === 0 ? [plan(['核对课表', 'in_progress'], ['查看待办', 'in_progress'], ['整理答复', 'pending'])] : [fauxText('好的。')];
  });
  await app!.send('POST', turn, { message: '帮我排一下这周' });
  expect(seen[1]![0]).toMatchObject({ isError: true, text: '同一时间只能有一个步骤在进行中。' });
});
