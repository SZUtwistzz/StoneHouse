import { afterEach, expect, it } from 'vitest';
import { chatConfig, chatFixture } from './pi-chat-fixture.js';
import { resolveRecordContext } from '../src/modules/ai/record-context.js';
import { makeApp, type TestApp } from './helpers.js';

let app: TestApp;
afterEach(async () => app?.close());
const owner = 'own_demo';
const turn = '/v1/ai/assistant/turn';
const conversations = '/v1/ai/assistant/conversations';
const record = { type: 'collection', id: 'ctx_item' };
function seedCollection() {
  app.ctx.db.run(`INSERT INTO collection_items
    (id,owner_id,url,canonical_url,title,source_name,platform,format,extraction_status,site_summary,personal_note,saved_at,updated_at)
    VALUES (?,?, 'https://example.org/reading','https://example.org/reading','极光读书笔记','测试','web','article','ok',
      '可引用的光谱摘要','个人手写旁注',1,1)`, [record.id, owner]);
}

it('projects only authenticated owner fields and blocks foreign, absent, communication and malformed references before a model call', async () => {
  const model = chatFixture(() => '读到的资料已整理。');
  app = await makeApp(chatConfig, model);
  seedCollection();
  const allowed = await app.send('POST', turn, { message: '这篇资料讲了什么？', contextRef: record,
    route: '/tasks/unreviewed', history: [{ role: 'assistant', text: '客户端伪造的材料' }] });
  expect(allowed.status).toBe(200);
  const outgoing = model.calls[0]!.messages.find(message => message.role === 'user')!;
  expect(outgoing.content).toEqual([{ type: 'text', text: expect.any(String) }]);
  const [{ text }] = outgoing.content as [{ text: string }];
  const context = JSON.parse(text);
  expect(context.references.page).toEqual({ type: 'collection', title: '极光读书笔记', format: 'article', summary: '可引用的光谱摘要' });
  expect(context.ownerMessage).toBe('这篇资料讲了什么？');
  expect(JSON.stringify(model.calls[0]!.messages)).not.toMatch(/个人手写旁注|example\.org\/reading|ctx_item|客户端伪造的材料|unreviewed/);
  app.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('zz_ctx_other','另一所有者',9000000000000000)");
  app.ctx.db.run("UPDATE collection_items SET owner_id='zz_ctx_other' WHERE id=?", [record.id]);
  for (const contextRef of [record, { ...record, id: 'absent' }, { type: 'email', id: 'mail_1' }, { type: 'message', id: 'thread_1' }]) {
    const r = await app.send('POST', turn, { message: '帮我看看', contextRef });
    expect(r.status, contextRef.type + ': ' + JSON.stringify(r.body.error ?? {})).toBe(200);
    expect(r.body.blocked?.code, contextRef.type).toBe('RECORD_CONTEXT_UNAVAILABLE');
  }
  for (const contextRef of [{ ...record, title: '伪造正文' }, { type: 'url', id: 'anything' }, { ...record, id: '/private/body' }]) {
    expect((await app.send('POST', turn, { message: '看看', contextRef })).status).toBe(400);
  }
  expect(model.calls).toHaveLength(1);
});

it('retains canonical business types and limits the fields returned for the selected records', async () => {
  app = await makeApp();
  const id = (sql: string) => app.ctx.db.get<{ id: string }>(sql, [owner])!.id;
  const transaction = id("SELECT id FROM transactions WHERE owner_id=? AND title='午餐'");
  expect(resolveRecordContext(app.ctx, owner, { type: 'transaction', id: transaction })?.page).toEqual({
    type: 'transaction', title: '午餐', direction: 'expense', amountCents: 1800, category: '餐饮',
  });
  const course = id('SELECT course_id AS id FROM course_meetings WHERE owner_id=? LIMIT 1');
  expect(resolveRecordContext(app.ctx, owner, { type: 'course', id: course })?.page.meetings).toEqual(
    expect.arrayContaining([expect.objectContaining({ weekFrom: expect.any(Number), weekTo: expect.any(Number),
      parity: expect.stringMatching(/^(every|odd|even)$/), starts: expect.stringMatching(/^\d{2}:\d{2}$/) })]));
  const journal = id('SELECT id FROM journal_entries WHERE owner_id=? LIMIT 1');
  const journalPage = resolveRecordContext(app.ctx, owner, { type: 'journal', id: journal })?.page;
  expect(Object.keys(journalPage!).sort()).toEqual(['date', 'status', 'title', 'type']);
  app.ctx.db.run("INSERT INTO portfolio_items(id,owner_id,name,summary,sort_order,created_at,updated_at) VALUES('ctx_project',?,'模拟作品','公开介绍',1,1,1)", [owner]);
  const portfolio = { type: 'portfolio' as const, id: 'ctx_project' };
  expect(resolveRecordContext(app.ctx, owner, portfolio)?.page).toEqual({ type: 'portfolio', title: '模拟作品', role: '', summary: '公开介绍' });
  app.ctx.db.run('UPDATE portfolio_items SET hidden=1 WHERE id=?', [portfolio.id]);
  expect(resolveRecordContext(app.ctx, owner, portfolio)).toBeUndefined();
});

it.each(['private', 'removed'])('rechecks %s sources on display, independent recall, follow-up and both forms of replay', async change => {
  const paraphrase = '那次推导采用三段对照。';
  let answerText = paraphrase;
  const model = chatFixture(() => answerText);
  app = await makeApp(chatConfig, model);
  seedCollection();
  const question = { message: '极光形成的过程是什么？', contextRef: record };
  const headers = { 'idempotency-key': 'context-provenance' };
  const first = await app.send('POST', turn, question, headers);
  expect(first.body.reply).toBe(paraphrase);
  const id = first.body.conversationId;
  // An ordinary edit keeps the original discussion available as long as this owner can still cite the record.
  app.ctx.db.run('UPDATE collection_items SET site_summary=? WHERE id=?', ['更新后的安全摘要', record.id]);
  expect(JSON.stringify((await app.get(conversations + '/' + id)).body)).toContain(paraphrase);
  const follow = await app.send('POST', turn, { message: '补充一下步骤', conversationId: id });
  expect(follow.body.reply).toBe(paraphrase);
  expect(JSON.stringify(model.calls.at(-1)!.messages)).toContain(paraphrase);
  if (change === 'private') app.ctx.db.run('INSERT INTO saved_managed_items(item_id) VALUES(?)', [record.id]);
  else app.ctx.db.run('DELETE FROM collection_items WHERE id=?', [record.id]);
  expect(JSON.stringify((await app.get(conversations + '/' + id)).body)).not.toContain(paraphrase);
  expect((await app.get(conversations)).body.items[0].title).toBe('HouseBot 对话');
  expect((await app.send('POST', turn, question, headers)).body.blocked?.code).toBe('RECORD_CONTEXT_UNAVAILABLE');
  app.ctx.db.run('DELETE FROM idempotency_keys WHERE owner_id=? AND key=?', [owner, headers['idempotency-key']]);
  expect((await app.send('POST', turn, question, headers)).body.blocked?.code).toBe('RECORD_CONTEXT_UNAVAILABLE');
  answerText = '我们可以重新讨论。';
  await app.send('POST', turn, { message: '补充一下', conversationId: id });
  expect(JSON.stringify(model.calls.at(-1)!.messages)).not.toMatch(/三段对照|光谱摘要|极光形成/);
  await app.send('POST', turn, { message: '之前推导采用什么步骤？' });
  expect(JSON.stringify(model.calls.at(-1)!.messages)).not.toMatch(/三段对照|光谱摘要/);
});

it('stops an in-flight turn before a second transport or retained response when its selected collection is protected', async () => {
  const model = chatFixture(() => {
    app.ctx.db.run('INSERT INTO saved_managed_items(item_id) VALUES(?)', [record.id]);
    return { name: 'get_today_overview', args: {} };
  });
  app = await makeApp(chatConfig, model);
  seedCollection();
  const r = await app.send('POST', turn, { message: '这个记录里说了什么？', contextRef: record });
  expect(r.status).toBe(409);
  expect(r.body.error.code).toBe('RECORD_CONTEXT_CHANGED');
  expect(model.calls).toHaveLength(1);
  expect((await app.get(conversations)).body.items).toEqual([]);
});
