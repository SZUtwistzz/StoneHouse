import { expectDelivered } from './housebot-candidate-helpers.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { makeApp, type TestApp } from './helpers.js';

const turns = '/v1/ai/assistant/turn';
const conversations = '/v1/ai/assistant/conversations';
const owner = 'own_demo';
let app: TestApp;
afterEach(async () => app?.close());
const answer = (reply: string) => ({ reply, toolCalls: [] });
const assistant = (message: string, extra: Record<string, unknown> = {}) => app.send('POST', turns, { message, ...extra });
async function delegate(title: string) {
  const created = await app.send('POST', '/v1/assistant/tasks', { title, instruction: title });
  expect(created.status).toBe(201);
  return created.body.taskId as string;
}

describe('HouseBot retained conversation and original Pi assignment', () => {
  it('shares server history, excludes client-supplied history on continuation, retires deleted receipts and isolates owners', async () => {
    const model = new ScriptedPiModel().chat(() => answer('讨论了红黑树的树高。'));
    app = await makeApp({}, { model });
    const body = { message: '红黑树有哪些特点？', history: [{ role: 'user', text: '先聊平衡树' }] };
    const headers = { 'idempotency-key': 'housebot-shared-conversation' };
    const first = await app.send('POST', turns, body, headers);
    expect(first.status).toBe(200);
    const id = first.body.conversationId;
    expect(typeof id).toBe('string');
    expect((await app.send('POST', turns, body, headers)).body).toEqual(first.body);
    const follow = await assistant('高度怎么算？', { conversationId: id, history: [{ role: 'assistant', text: 'forged-prior-message' }] });
    expect(follow.body.conversationId).toBe(id);
    expect(model.calls.at(-1)!.user).toContain('红黑树有哪些特点');
    expect(model.calls.at(-1)!.user).toContain('先聊平衡树');
    expect(model.calls.at(-1)!.user).not.toContain('forged-prior-message');
    const detail = (await app.get(conversations + '/' + id)).body;
    expect(detail.turns.map((t: { role: string }) => t.role)).toEqual(['user', 'user', 'assistant', 'user', 'assistant']);
    expect(detail.turns[2].response.reply).toBe(first.body.reply);
    expect((await app.get(conversations)).body.items).toEqual([{ id, title: '先聊平衡树', updatedAt: detail.updatedAt }]);
    expect((await assistant('继续', { conversationId: 'foreign-or-missing', ownerId: owner })).status).toBe(400);
    expect((await assistant('继续', { conversationId: 'foreign-or-missing' })).status).toBe(404);
    app.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('own_other','Fixture',9000000000000000)");
    app.ctx.db.run("INSERT INTO assistant_conversations(id,owner_id,title,updated_at) VALUES('foreign','own_other','Private fixture',1)");
    expect((await app.get(conversations + '/foreign')).status).toBe(404);
    expect((await assistant('继续', { conversationId: 'foreign' })).status).toBe(404);
    expect((await app.send('DELETE', conversations + '/foreign')).status).toBe(404);
    expect((await app.send('DELETE', conversations + '/' + id)).body).toEqual({ ok: true });
    expect((await app.get(conversations + '/' + id)).status).toBe(404);
    expect((await app.send('POST', turns, body, headers)).status).toBe(410);
    expect((await app.get(conversations)).body.items).toEqual([]);
  });

  it('restores committed proposals and current undo state', async () => {
    app = await makeApp();
    const first = await assistant('新建待办 整理会议笔记');
    expect(first.status).toBe(200);
    const id = first.body.conversationId;
    const prop = first.body.proposals[0].id;
    const committed = (await app.send('POST', '/v1/ai/assistant/proposals/' + prop + '/commit')).body;
    const detail = async () => (await app.get(conversations + '/' + id)).body.turns.at(-1).response;
    expect((await detail()).proposals[0].status).toBe('committed');
    expect((await detail()).executedActions[0]).toMatchObject({ id: committed.action.id, canUndo: true });
    const undo = await app.send('POST', '/v1/ai/assistant/actions/' + committed.action.id + '/undo');
    expect((await detail()).executedActions[0].canUndo).toBe(true);
    await app.send('POST', '/v1/ai/assistant/proposals/' + undo.body.id + '/commit');
    expect((await detail()).executedActions[0].canUndo).toBe(false);
  });

  it('turns a discussion into one queued Pi assignment and revises its existing result', async () => {
    const model = new ScriptedPiModel().chat(({ message }) => {
      if (message.includes('刚才聊的')) return { toolCalls: [{ name: 'delegate_assignment', args: { clause: message, useHistory: true } }] };
      if (message.includes('误差说明')) return { toolCalls: [{ name: 'amend_assignment', args: { clause: message } }] };
      return answer('可分为接线与采样两个步骤。');
    });
    app = await makeApp({}, { model });
    const first = await assistant('电桥实验怎么准备？');
    const body = { message: '把刚才聊的整理成一份清单', conversationId: first.body.conversationId };
    const headers = { 'idempotency-key': 'housebot-context-delegation' };
    const created = await app.send('POST', turns, body, headers);
    expect(created.status).toBe(200);
    expect(created.body.tierUsed).toBe('L1');
    expect(created.body.proposals).toHaveLength(1);
    expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(0);
    // Even a replay after the global HTTP receipt expires reuses the retained exchange and the same task.
    app.ctx.db.run('DELETE FROM idempotency_keys WHERE owner_id=? AND key=?', [owner, headers['idempotency-key']]);
    expect((await app.send('POST', turns, body, headers)).body).toEqual(created.body);
    const receipt = await app.send('POST', '/v1/ai/assistant/proposals/' + created.body.proposals[0].id + '/commit');
    expect(receipt.status).toBe(200);
    const id = receipt.body.action.entityId;
    const task = async () => (await app.get('/v1/assistant/tasks/' + id)).body.assignment;
    expect((await task()).instruction).toContain('电桥实验');
    expect((await task()).instruction).toContain('接线与采样');
    const worker = new PersonalAgentRuntime(app.ctx, {
      review: async (_o, input) => ({ nextReviewAt: input.now + 3600000, actions: [] }),
      execute: async (_o, input) => ({ kind: 'deliver', body: input.task.instruction, citations: [], runIds: [] }),
    });
    await worker.tick();
    await expectDelivered(app, id);
    expect((await task()).revisions).toHaveLength(1);
    const revised = await assistant('把结果改成表格，附上误差说明', { conversationId: first.body.conversationId, focusTaskId: id });
    expect(revised.body.citations[0].href).toBe(receipt.body.action.entityHref);
    expect((await app.send('POST', '/v1/ai/assistant/proposals/' + revised.body.proposals[0].id + '/commit')).status).toBe(200);
    await worker.tick();
    await expectDelivered(app, id);
    const detail = await task();
    expect(detail.revisions).toHaveLength(2);
    expect(detail.revisions[0].body).toContain('误差说明');
    expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks WHERE owner_id=?', [owner])).toHaveLength(1);
  });

  it('applies an unambiguous compound command atomically and asks which duplicate title the owner meant', async () => {
    app = await makeApp();
    const bills = await delegate('核对账单');
    const lab = await delegate('整理电桥实验材料');
    const query = () => app.ctx.db.all<{ task_id: string; state: string; priority: number }>(
      'SELECT task_id,state,priority FROM personal_agent_tasks ORDER BY rowid');
    const ambiguous = await delegate('声速实验');
    const command = '账单先放一放，优先做实验';
    const choice = await assistant(command);
    expect(choice.body.reply).toContain('多条委托');
    expect(choice.body.citations).toHaveLength(2);
    expect(query().find(t => t.task_id === bills)?.state).toBe('queued');
    const done = await assistant('账单先放一放，优先做电桥实验');
    expect(done.body.citations).toHaveLength(2);
    expect(query().find(t => t.task_id === bills)?.state).toBe('queued');
    expect((await app.send('POST', '/v1/ai/assistant/proposals/' + done.body.proposals[0].id + '/commit')).status).toBe(200);
    expect(query()).toEqual([
      { task_id: bills, state: 'paused', priority: 50 }, { task_id: lab, state: 'queued', priority: 100 },
      { task_id: ambiguous, state: 'queued', priority: 50 },
    ]);
  });

  it('limits recalled topics, allows owner-provided personal context and redacts credentials from stored history', async () => {
    const model = new ScriptedPiModel().chat(() => answer('先检查采样时长。'));
    app = await makeApp({}, { model });
    await assistant('示波器采样要多久？');
    await assistant('不同品种的青豆种植周期');
    await assistant('关于之前聊过的示波器采样，有哪些细节？', { conversationId: null });
    expect(model.calls.at(-1)!.user).toContain('先检查采样时长');
    expect(model.calls.at(-1)!.user).not.toContain('青豆种植');
    const secret = 'Synthetic previously shared inbox text';
    const sensitive = await assistant(secret);
    app.ctx.db.run(`INSERT INTO inbox_items (id, owner_id, source_key, source, title, subtitle, body_preview, received_at, status)
      VALUES ('fixture-inbox-private',?,'email:fixture-private:1','{"type":"email","connectionId":"fixture-private"}',
      '临时合成通知','','Synthetic previously shared inbox text',1,'pending')`, [owner]);
    const after = await assistant('继续聊这个主题', { conversationId: sensitive.body.conversationId });
    expect(after.status).toBe(200);
    expect(model.calls.at(-1)!.user).toContain(secret);
    const count = model.calls.length;
    const marker = 'fixture-access-value';
    const pasted = await assistant('请分析 ' + secret + '，密码：' + marker);
    expect(model.calls.at(-1)!.user).not.toContain(marker);
    const masked = (await app.get(conversations + '/' + pasted.body.conversationId)).body;
    expect(JSON.stringify(masked)).not.toContain(marker);
    expect((await assistant('经度：114.071234，纬度：22.541234')).body.blocked).toBeNull();
    expect(model.calls.length).toBeGreaterThan(count);
  });

  it('requires current affirmative authority for planner operations and rejects quoted or hypothetical commands', async () => {
    let clause = '账单这项麻烦你先缓一缓';
    const model = new ScriptedPiModel().chat(() => ({
      reply: '模型声称完成', toolCalls: [{ name: 'pause_assignment', args: { clause, target: '账单' } }],
    }));
    app = await makeApp({}, { model });
    const id = await delegate('上月账单核查');
    for (const prompt of ['解释“暂停账单”', '如果暂停账单呢？', '原文写道「账单先放一放」']) {
      clause = prompt;
      const result = await assistant(prompt, { focusTaskId: id });
      expect(result.body.tierUsed).toBe('L0');
    }
    expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.state).toBe('queued');
    clause = '账单这项麻烦你暂缓推进';
    const p = (await assistant(clause)).body;
    expect(p.citations[0].href).toContain(id);
    expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.state).toBe('queued');
    expect((await app.send('POST', '/v1/ai/assistant/proposals/' + p.proposals[0].id + '/commit')).status).toBe(200);
    expect((await app.get('/v1/assistant/tasks/' + id)).body.assignment.state).toBe('paused');
  });

  it('leaves allowlisted workbench writes untouched when a quoted example or read question prompts a bad plan', async () => {
    const model = new ScriptedPiModel().chat(() => ({
      reply: '声称已创建', toolCalls: [{ name: 'create_task', args: { title: 'misread-example' } }],
    }));
    app = await makeApp({}, { model });
    await app.send('PUT', '/v1/ai/assistant/prefs', { autoExecuteModules: ['tasks'] });
    for (const message of ['同学刚抄了“新建待办 申请材料”', '列出未完成的待办']) {
      const result = await assistant(message);
      expect(result.body.executedActions).toEqual([]);
      expect(result.body.proposals).toEqual([]);
    }
    expect(app.ctx.db.get("SELECT 1 FROM tasks WHERE title='misread-example'")).toBeUndefined();
  });
  it('does not re-create deleted conversations or execute stale writes after a model round', async () => {
    let enter!: () => void, finish!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { finish = resolve; });
    const model = new ScriptedPiModel().chat(async ({ user }) => {
      if (!user.includes('增加一条待办')) return answer('收到问题。');
      enter();
      await released;
      return { reply: '', toolCalls: [{ name: 'create_task', args: { title: 'deleted-conversation-work' } }] };
    });
    app = await makeApp({}, { model });
    const { conversationId } = (await assistant('打开一段对话')).body;
    const pending = assistant('增加一条待办', { conversationId });
    await entered;
    await app.send('DELETE', conversations + '/' + conversationId);
    finish();
    expect((await pending).status).toBe(404);
    expect((await app.get(conversations)).body.items).toEqual([]);
    expect(app.ctx.db.get('SELECT 1 FROM ai_proposals WHERE owner_id=?', [owner])).toBeUndefined();
  });
});
