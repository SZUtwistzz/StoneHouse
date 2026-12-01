import { afterEach, expect, it } from 'vitest';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { makeApp, type TestApp } from './helpers.js';

let app: TestApp;
afterEach(async () => app?.close());
const quote = '合成花园有一扇铜色的小门';
const conclusion = '现场安排值得保留。';
const turns = '/v1/ai/assistant/turn';
it('撤回已引用的邮件后，旧对话、跨设备续聊和 HTTP 重放只返回结论和日期', async () => {
  let href = '';
  const model = new ScriptedModelClient().on('assistant_turn', ({ user }) =>
    user.includes('工具 read_record 返回')
      ? { mode: 'answer', reply: conclusion + ' 原文：' + quote, retentionConclusion: conclusion, toolCalls: [] }
      : { mode: 'read_tools', reply: '', toolCalls: [{ name: 'read_record', args: { href } }] },
  );
  app = await makeApp({}, { model });
  const m = app.ctx.db.get<{ id: string; connection_id: string }>(
    'SELECT id,connection_id FROM mail_messages WHERE owner_id=? LIMIT 1',
    ['own_demo'],
  )!;
  app.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [quote, m.id]);
  href = '/email/' + m.id;
  const body = { message: '请阅读这封邮件，判断是否要保留安排', route: href };
  const headers = { 'idempotency-key': 'housebot-source-retention' };
  const original = await app.send('POST', turns, body, headers);
  expect(original.status).toBe(200);
  expect(original.body.reply).toContain(quote);
  app.ctx.db.run('UPDATE connections SET can_read=0,mail_auth_epoch=mail_auth_epoch+1 WHERE id=?', [m.connection_id]);
  const detail = await app.get('/v1/ai/assistant/conversations/' + original.body.conversationId);
  const saved = detail.body.turns.at(-1);
  expect(saved.text).toContain(conclusion);
  expect(saved.text).toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(JSON.stringify(detail.body)).not.toContain(quote);
  const replay = await app.send('POST', turns, body, headers);
  expect(replay.body.reply).toBe(saved.text);
  expect(replay.body.citations).toEqual([]);
  model.on('assistant_turn', () => ({ mode: 'answer', reply: '知道了', toolCalls: [] }));
  await app.send('POST', turns, { message: '上次有什么结论？', conversationId: original.body.conversationId });
  expect(model.calls.at(-1)?.user).toContain(conclusion);
  expect(model.calls.at(-1)?.user).not.toContain(quote);
});
