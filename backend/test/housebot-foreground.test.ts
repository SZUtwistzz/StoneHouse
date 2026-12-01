import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, type TestApp } from './helpers.js';
import { chatConfig, chatFixture, changes } from './pi-chat-fixture.js';
import { AppError } from '../src/platform/errors.js';
import { runPiChat } from '../src/modules/ai/pi-chat.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';

const turn = '/v1/ai/assistant/turn';
let app: TestApp | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { open, ready };
}

it('answers on the original HTTP request with Pi while background slots are full and when discovery is paused', async () => {
  const model = chatFixture(({ messages }) => {
    const result = messages.findLast(m => m.role === 'tool');
    if (!result) return { name: 'get_course_timetable', args: { date: '2026-11-19' } };
    const day = JSON.parse(String(result.content));
    const afternoon = day.entries.find((entry: { startTime: string }) => entry.startTime === '14:00');
    return [afternoon.startTime, afternoon.name, afternoon.room].join(' · ');
  });
  app = await makeApp(chatConfig, model);
  app.ctx.clock.pin(Date.parse('2026-11-18T13:40:00+08:00'));
  expect((await app.send('POST', '/v1/assistant/tasks', { title: '合成后台委托', instruction: '整理测试材料' })).status).toBe(201);
  const occupied = gate(), release = gate();
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: async (_owner, input) => ({ nextReviewAt: input.now + 3600000, actions: [] }),
    execute: async () => { occupied.open(); await release.ready; return { kind: 'deliver', body: '合成结果', citations: [], runIds: [] }; },
  }, { concurrency: 1 });
  const tick = worker.tick();
  try {
    await occupied.ready;
    const legacy = await app.send('POST', turn, { message: '明天下午有啥课？', history: [] });
    expect(legacy.body.reply).toBe('14:00 · 计算机网络 · N203');
    expect(legacy.body.citations).toContainEqual(expect.objectContaining({ href: '/courses/crs_cn' }));
    expect(legacy.headers['server-timing']).toMatch(/housebot_queue;dur=\d+, housebot_service;dur=\d+/);
    expect(model.calls).toHaveLength(2);
    expect(model.calls[1]!.messages.some(m => m.role === 'tool' && m.tool_call_id)).toBe(true);
    expect(app.ctx.db.all('SELECT 1 FROM personal_agent_tasks')).toHaveLength(1);
    expect((await app.send('PATCH', '/v1/assistant/status', { enabled: false })).status).toBe(200);
    const again = await app.send('POST', turn, { message: '再查一下明天下午的课', conversationId: legacy.body.conversationId });
    expect(again.body.reply).toBe(legacy.body.reply);
    expect(model.calls).toHaveLength(4);
    expect(app.ctx.db.all('SELECT task,input_tokens,output_tokens FROM ai_model_charges')).toEqual(
      Array(4).fill({ task: 'pi.fixture.chat', input_tokens: 90, output_tokens: 12 }));
  } finally {
    release.open();
    await tick;
  }
});

it('rechecks access after preparing the stream and before sending any record to the model', async () => {
  const model = chatFixture(() => '不应发送');
  app = await makeApp(chatConfig, model);
  const owner = app.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
  let checks = 0;
  const answer = runPiChat(app.ctx, owner, {
    message: '看看这项记录', references: { history: [], related: [], page: { title: '合成资料' } },
    related: () => [], referencesStillReadable: () => true,
    assertCurrent: () => {
      if (++checks === 2) throw new AppError(409, 'RECORD_CONTEXT_CHANGED', '记录已更新');
    },
  });
  await expect(answer).rejects.toMatchObject({ code: 'RECORD_CONTEXT_CHANGED' });
  expect(model.calls).toHaveLength(0);
});

it('serializes two devices on one conversation, replays one request, and serves another conversation independently', async () => {
  const entered = gate(), release = gate();
  const model = chatFixture(async ({ messages }) => {
    const prompt = JSON.stringify(messages.findLast(m => m.role === 'user')?.content);
    if (prompt.includes('设备甲的提问') && !prompt.includes('设备乙的提问')) {
      entered.open();
      await release.ready;
      return '甲的合成回执';
    }
    return prompt.includes('设备乙的提问') ? '乙的合成回执' : '独立回执';
  });
  app = await makeApp(chatConfig, model);
  const id = (await app.send('POST', turn, { message: '开一段对话' })).body.conversationId;
  const a = { conversationId: id, message: '设备甲的提问' };
  const headers = { 'idempotency-key': 'foreground-device-A' };
  const first = app.send('POST', turn, a, headers);
  try {
    await entered.ready;
    expect((await app.send('POST', turn, a, headers)).body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    const next = app.send('POST', turn, { conversationId: id, message: '设备乙的提问' });
    expect((await app.send('POST', turn, { message: '另一段对话' })).body.reply).toBe('独立回执');
    release.open();
    const [left, right] = await Promise.all([first, next]);
    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    expect(right.body.reply).toBe('乙的合成回执');
    expect(JSON.stringify(model.calls.at(-1)!.messages)).toContain('甲的合成回执');
    const replay = await app.send('POST', turn, a, headers);
    expect(replay.body).toEqual(left.body);
    expect(model.calls).toHaveLength(4);
    const history = (await app.get('/v1/ai/assistant/conversations/' + id)).body.turns.map((t: { text: string }) => t.text);
    expect(history.slice(-4)).toEqual(['设备甲的提问', '甲的合成回执', '设备乙的提问', '乙的合成回执']);
  } finally { release.open(); await first; }
});

it('checks the stored conversation head before applying a write when a second HTTP instance committed first', async () => {
  const entered = gate(), release = gate();
  const model = chatFixture(async ({ messages }) => {
    if (!JSON.stringify(messages).includes('增加一条待办')) return '初始回执';
    entered.open();
    await release.ready;
    return changes('create_task', { title: '陈旧变更' });
  });
  const dir = await mkdtemp(join(tmpdir(), 'housebot-turn-'));
  const dbPath = join(dir, 'shared.db');
  const first = await makeApp(chatConfig, { ...model, dbPath });
  const other = await makeApp(chatConfig, { ...chatFixture(() => '另一设备已提交'), dbPath, seed: false });
  try {
    await first.send('PUT', '/v1/ai/assistant/prefs', { autoExecuteModules: ['tasks'] });
    const id = (await first.send('POST', turn, { message: '开一段对话' })).body.conversationId;
    const request = first.send('POST', turn, { conversationId: id, message: '增加一条待办' });
    await entered.ready;
    const second = await other.send('POST', turn, { conversationId: id, message: '另一设备的问题' });
    expect(second.body.reply).toBe('另一设备已提交');
    release.open();
    expect((await request).body.error.code).toBe('CONVERSATION_CHANGED');
    expect(first.ctx.db.get("SELECT 1 FROM tasks WHERE title='陈旧变更'")).toBeUndefined();
    expect(first.ctx.db.get('SELECT 1 FROM ai_proposals')).toBeUndefined();
  } finally {
    release.open();
    await other.close();
    await first.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps a request for a short checklist in the conversation and accepts an explicit handoff once', async () => {
  const model = chatFixture(() => '先接线，再校零。');
  app = await makeApp(chatConfig, model);
  const answer = await app.send('POST', turn, { message: '写一份电桥实验清单' });
  expect(answer.body.reply).toBe('先接线，再校零。');
  expect(app.ctx.db.all('SELECT 1 FROM personal_agent_tasks')).toEqual([]);
  const handoff = { message: '交办：整理电桥实验记录', conversationId: answer.body.conversationId };
  const key = { 'idempotency-key': 'foreground-explicit-handoff' };
  const original = await app.send('POST', turn, handoff, key);
  expect(original.body.tierUsed).toBe('L1');
  expect((await app.send('POST', turn, handoff, key)).body).toEqual(original.body);
  const id = original.body.citations[0].href.split('/')[2];
  await app.send('POST', '/v1/assistant/tasks/' + id + '/action', { action: 'pause' });
  const continued = await app.send('POST', turn, { message: '后台继续跟进这项委托，附上校零步骤', conversationId: answer.body.conversationId });
  expect(continued.body.citations[0].href).toBe(original.body.citations[0].href);
  expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.state).toBe('queued');
  expect(app.ctx.db.all('SELECT 1 FROM personal_agent_tasks')).toHaveLength(1);
  expect(model.calls).toHaveLength(1);
});

it('shares the owner budget with the worker, and excludes page identifiers and prompt text from diagnostics', async () => {
  const model = chatFixture(() => '本轮已回答。');
  app = await makeApp(chatConfig, model);
  await app.send('PUT', '/v1/ai/assistant/prefs', { monthlyBudgetCents: 1 });
  app.ctx.db.run(`INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,created_at)
    VALUES('background-hold','own_demo','pi.review','deepseek-flash',1000000,?)`, [app.ctx.clock.now()]);
  expect((await app.send('POST', turn, { message: '继续讨论' })).body.blocked.code).toBe('MONTHLY_BUDGET_EXCEEDED');
  expect(model.calls).toHaveLength(0);
  await app.send('PUT', '/v1/ai/assistant/prefs', { monthlyBudgetCents: 100 });
  const body = { message: '普通问题的合成标记', route: '/email/SYNTHETIC_PRIVATE_PAGE_ID' };
  const result = await app.send('POST', turn, body);
  expect(result.body.reply).toBe('本轮已回答。');
  expect(JSON.stringify(model.calls)).not.toContain('SYNTHETIC_PRIVATE_PAGE_ID');
  expect(app.ctx.db.all('SELECT result FROM ai_runs WHERE task=?', ['assistant_turn'])).toEqual([{ result: null }, { result: null }]);
  expect(JSON.stringify(app.ctx.db.all('SELECT * FROM ai_model_charges'))).not.toContain(body.message);
  expect(String(result.headers['server-timing'])).not.toContain(body.message);
});
