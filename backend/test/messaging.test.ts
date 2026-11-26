import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
let seq = 0;
const cmid = () => `cmid-test-${Date.now()}-${++seq}`;
const later = (ms: number) => Date.now() + ms;

beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

const DESIGN = 'conv_design';
const MOM = 'conv_mom';
const outbound = (convId: string) =>
  t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND direction = 'out'`, [convId])!.n;
const delivered = (connId: string) =>
  t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM mock_chat_deliveries WHERE connection_id = ?', [connId])!.n;
const faults = (connId: string, f: string[]) => t.send('PUT', `/v1/dev/mock/chat/${connId}/faults`, { faults: f });
const send = (convId: string, text: string, draftVersion: number, clientMessageId = cmid()) =>
  t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId, text, draftVersion });
const msg = async (id: string) => (await t.get(`/v1/messages/${id}`)).body;

describe('消息列表与会话（06/07）', () => {
  it('counts come from the same set as the list; channel strip matches 46', async () => {
    const r = await t.get('/v1/conversations');
    expect(r.body.items.map((c: any) => c.title)).toEqual(['产品周会群', 'Infra 值班', '设计评审', '妈妈', '飞书机器人', 'Kevin Zhang', '家庭群']);
    expect(r.body.counts).toMatchObject({ attention: 7, all: 8, mentions: 1, unread: 2 });
    expect(r.body.channels.map((c: any) => `${c.name} ${c.statusLabel}`)).toEqual(['微信 正常', 'QQ 待验证', '飞书 正常']);
    const all = await t.get('/v1/conversations?filter=all');
    expect(all.body.items).toHaveLength(8);
  });

  it('thread shows Lina on the left, draft and send permission', async () => {
    const r = await t.get(`/v1/conversations/${DESIGN}`);
    expect(r.body.messages[0]).toMatchObject({ authorName: 'Lina', mine: false, text: '@你 新版首页稿看一下' });
    expect(r.body.draft).toMatchObject({ text: '收到，我下午看完给你反馈。', version: 1 });
    expect(r.body.permission).toMatchObject({ canSendAsSelf: true, connectionName: '飞书', reason: null });
  });
});

describe('发送一致性（P0-1）', () => {
  it('happy path: sending → sent on platform receipt; draft of that version cleared', async () => {
    const r = await send(DESIGN, '收到，我下午看完给你反馈。', 1);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'sending', statusLabel: '发送中', mine: true });
    await t.ctx.jobs.drain();
    expect(await msg(r.body.id)).toMatchObject({ status: 'sent', statusLabel: '已发送', canRetry: false });
    expect((await t.get(`/v1/conversations/${DESIGN}`)).body.draft).toMatchObject({ text: '', version: 2 });
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
  });

  it('double tap and concurrent submits with one clientMessageId → one row, one delivery', async () => {
    const id = cmid();
    const [a, b, c] = await Promise.all([send(DESIGN, '好的', 1, id), send(DESIGN, '好的', 1, id), send(DESIGN, '好的', 1, id)]);
    expect([a.status, b.status, c.status].sort()).toEqual([200, 200, 201]);
    expect(new Set([a.body.id, b.body.id, c.body.id]).size).toBe(1);
    await t.ctx.jobs.drain();
    await send(DESIGN, '好的', 1, id); // late duplicate after completion
    await t.ctx.jobs.drain();
    expect(outbound(DESIGN)).toBe(1);
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
  });

  it('timeout: stays pending, blocks a second send of the same draft, retries only after a definite failure, on the same bubble', async () => {
    await faults(DEMO_IDS.conn.feishu, ['timeout']);
    const a = await send(DESIGN, '我会在下午五点前给你反馈。', 1);
    await t.ctx.jobs.drain();
    expect(await msg(a.body.id)).toMatchObject({ status: 'pending_confirmation', statusLabel: '发送结果待确认', canReconcile: true, canRetry: false });

    // Pressing send again on the same draft (new client id) must not create a second message.
    const again = await send(DESIGN, '我会在下午五点前给你反馈。', 1);
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'PREVIOUS_SEND_UNCONFIRMED', nextAction: { kind: 'reconcile' }, details: { messageId: a.body.id } });
    expect((await t.send('POST', `/v1/messages/${a.body.id}/retry`)).body.error.code).toBe('RETRY_NOT_ALLOWED');

    // The scheduled check finds nothing on the platform → definite failure.
    await t.ctx.jobs.drain({ asOf: later(5_000) });
    expect(await msg(a.body.id)).toMatchObject({ status: 'failed', canRetry: true, failure: { code: 'NOT_DELIVERED' } });
    // Draft kept for a failed send.
    expect((await t.get(`/v1/conversations/${DESIGN}`)).body.draft.text).toBe('收到，我下午看完给你反馈。');

    const retry = await t.send('POST', `/v1/messages/${a.body.id}/retry`);
    expect(retry.body).toMatchObject({ id: a.body.id, status: 'sending' });
    await t.ctx.jobs.drain();
    expect(await msg(a.body.id)).toMatchObject({ status: 'sent' });
    expect(outbound(DESIGN)).toBe(1);
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
  });

  it('receipt lost: platform got it, we did not hear back → check finds it → sent, never re-sent', async () => {
    await faults(DEMO_IDS.conn.feishu, ['receipt_lost']);
    const a = await send(DESIGN, 'A', 1);
    await t.ctx.jobs.drain();
    expect((await msg(a.body.id)).status).toBe('pending_confirmation');
    const r = await t.send('POST', `/v1/messages/${a.body.id}/reconcile`);
    expect(r.body).toMatchObject({ status: 'sent' });
    await t.ctx.jobs.drain({ asOf: later(60_000) }); // scheduled check is now a no-op
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
    expect(outbound(DESIGN)).toBe(1);
  });

  it('A times out, user drafts B, A’s late receipt keeps B', async () => {
    await faults(DEMO_IDS.conn.feishu, ['receipt_lost']);
    const a = await send(DESIGN, '收到，我下午看完给你反馈。', 1);
    await t.ctx.jobs.drain();
    const b = await t.send('PUT', `/v1/conversations/${DESIGN}/draft`, { text: 'B：另外附上两点意见', baseVersion: 1 });
    expect(b.body).toMatchObject({ version: 2 });
    await t.ctx.jobs.drain({ asOf: later(5_000) }); // late receipt via lookup
    expect((await msg(a.body.id)).status).toBe('sent');
    expect((await t.get(`/v1/conversations/${DESIGN}`)).body.draft).toMatchObject({ text: 'B：另外附上两点意见', version: 2 });
  });

  it('when the platform cannot tell, stays pending with a manual check entry (no blind retries)', async () => {
    await faults(DEMO_IDS.conn.feishu, ['timeout', 'lookup_unavailable', 'lookup_unavailable', 'lookup_unavailable', 'lookup_unavailable', 'lookup_unavailable', 'lookup_unavailable']);
    const a = await send(DESIGN, 'C', 1);
    await t.ctx.jobs.drain();
    await t.ctx.jobs.drain({ asOf: later(24 * 60 * 60_000) });
    expect(await msg(a.body.id)).toMatchObject({ status: 'pending_confirmation', canReconcile: true, canRetry: false });
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(0);
  });

  it('process restart mid-send: the new process checks before doing anything', async () => {
    const dbPath = `${mkdtempSync(`${tmpdir()}/sh-`)}/db.sqlite`;
    await t.close();
    t = await makeApp({}, { dbPath });
    const a = await send(DESIGN, 'D', 1);
    // Simulate a crash after the platform received the message but before we recorded the receipt.
    const row = t.ctx.db.get<{ client_message_id: string }>('SELECT client_message_id FROM messages WHERE id = ?', [a.body.id])!;
    t.ctx.db.run(`INSERT INTO send_attempts (id, owner_id, message_id, kind, started_at) VALUES ('att_crash', ?, ?, 'send', ?)`, [DEMO_IDS.owner, a.body.id, Date.now()]);
    t.ctx.db.run(
      `INSERT INTO mock_chat_deliveries (id, connection_id, external_conversation_id, client_message_id, text, delivered_at) VALUES ('mock_crash', ?, 'ext-conv_design', ?, 'D', ?)`,
      [DEMO_IDS.conn.feishu, row.client_message_id, Date.now()],
    );
    await t.close();

    t = await makeApp({}, { dbPath, seed: false });
    await t.ctx.jobs.drain();
    await t.ctx.jobs.drain();
    expect(await msg(a.body.id)).toMatchObject({ status: 'sent' });
    expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
  });
});

describe('来源权限（P0-2）', () => {
  it('飞书只读、微信可发: blocked with reason + 46 link, draft kept; WeChat unaffected', async () => {
    const conn = await t.get(`/v1/connections/${DEMO_IDS.conn.feishu}`);
    const ro = await t.send('PUT', `/v1/connections/${DEMO_IDS.conn.feishu}/permissions`, { canSendAsSelf: false }, { 'if-match': `"${conn.body.version}"` });
    expect(ro.body).toMatchObject({ canSendAsSelf: false, canRead: true });

    const blocked = await send(DESIGN, 'X', 1);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatchObject({ code: 'CHANNEL_READ_ONLY', nextAction: { kind: 'open_connection' } });
    const thread = await t.get(`/v1/conversations/${DESIGN}`);
    expect(thread.body.permission).toMatchObject({ canSendAsSelf: false, reason: '飞书当前为只读，不能以本人身份回复' });
    expect(thread.body.draft.text).toBe('收到，我下午看完给你反馈。');
    const list = await t.get('/v1/conversations');
    expect(list.body.channels.find((c: any) => c.name === '飞书').canSendAsSelf).toBe(false);
    expect(outbound(DESIGN)).toBe(0);

    const ok = await send(MOM, '回来吃饭', 0);
    expect(ok.status).toBe(201);
    await t.ctx.jobs.drain();
    expect((await msg(ok.body.id)).status).toBe('sent');
  });

  it('permission withdrawn after pressing send → failed without contacting the platform', async () => {
    const a = await send(MOM, '好', 0);
    await t.send('PUT', `/v1/connections/${DEMO_IDS.conn.wechat}/permissions`, { canSendAsSelf: false });
    await t.ctx.jobs.drain();
    expect(await msg(a.body.id)).toMatchObject({ status: 'failed', failure: { code: 'SEND_NOT_PERMITTED' } });
    expect(delivered(DEMO_IDS.conn.wechat)).toBe(0);
  });

  it('platform says authorisation revoked → failed, connection needs re-auth, other channels keep working', async () => {
    await faults(DEMO_IDS.conn.feishu, ['auth_revoked']);
    const a = await send(DESIGN, 'Y', 1);
    await t.ctx.jobs.drain();
    expect(await msg(a.body.id)).toMatchObject({ status: 'failed', failure: { code: 'AUTH_REVOKED', nextAction: { kind: 'reauthorize' } } });
    expect((await t.get(`/v1/connections/${DEMO_IDS.conn.feishu}`)).body.statusLabel).toBe('授权待更新');
    expect((await send(DESIGN, 'Z', 1)).body.error.code).toBe('CHANNEL_NEEDS_REAUTH');
    const ok = await send(MOM, 'ok', 0);
    await t.ctx.jobs.drain();
    expect((await msg(ok.body.id)).status).toBe('sent');
  });
});

describe('转待办与来源（P0-4）', () => {
  it('same message from 收件箱 and from the conversation → the same task', async () => {
    const inbox = await t.get('/v1/inbox');
    expect(inbox.body.counts.pending).toBe(3);
    const design = inbox.body.items.find((i: any) => i.title.startsWith('设计评审'));
    const fromInbox = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: design.id } });
    const msgId = (await t.get(`/v1/conversations/${DESIGN}`)).body.messages[0].id;
    const fromThread = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgId } });
    expect(fromInbox.status).toBe(200); // the seed already converted it once
    expect(fromThread.body.task.id).toBe(fromInbox.body.task.id);
    expect(fromThread.body.task.title).toBe('看新版首页稿');
    expect(fromThread.body.task.source).toMatchObject({ type: 'message', messageId: msgId, href: `/messages/${DESIGN}?highlightMessage=${msgId}` });
    expect((await t.get('/v1/inbox')).body.counts.pending).toBe(2);
  });

  it('two different messages in one conversation → two tasks, each pointing at its own bubble', async () => {
    const msgs = (await t.get('/v1/conversations/conv_weekly')).body.messages;
    const a = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgs[0].id } });
    const b = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgs[1].id } });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.task.id).not.toBe(b.body.task.id);
    expect(b.body.task.source.href).toBe(`/messages/conv_weekly?highlightMessage=${msgs[1].id}`);
    const again = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgs[1].id } });
    expect(again.body).toMatchObject({ created: false, task: { id: b.body.task.id } });
  });

  it('the same external message id under two accounts stays two distinct originals', async () => {
    const now = Date.now();
    t.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter, status, can_read, can_send_as_self, config, is_demo, created_at, updated_at)
       VALUES ('conn_wechat2', ?, 'wechat', 'chat', '微信（小号）', 'demo-wechat-2', 'mock-chat', 'ok', 1, 1, '{}', 1, ?, ?)`,
      [DEMO_IDS.owner, now, now],
    );
    t.ctx.db.run(
      `INSERT INTO conversations (id, owner_id, connection_id, external_id, title, chat_type, avatar_char, avatar_color, created_at, updated_at)
       VALUES ('conv_mom2', ?, 'conn_wechat2', 'ext-conv_mom', '妈妈', 'direct', '妈', '#C39191', ?, ?)`,
      [DEMO_IDS.owner, now, now],
    );
    const dup = await t.send('POST', '/v1/dev/mock/chat/conn_wechat2/incoming', { conversationId: 'conv_mom2', authorName: '妈妈', text: '到家了吗', externalId: 'ext-conv_mom-1' });
    expect(dup.body.created).toBe(true);
    const m1 = (await t.get(`/v1/conversations/${MOM}`)).body.messages[0];
    const m2 = (await t.get('/v1/conversations/conv_mom2')).body.messages[0];
    expect(m1.sourceKey).not.toBe(m2.sourceKey);
    const a = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: m1.id } });
    const b = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: m2.id } });
    expect(a.body.task.id).not.toBe(b.body.task.id);
    // Re-delivery of the same inbound message by the connector is ignored.
    const replay = await t.send('POST', '/v1/dev/mock/chat/conn_wechat2/incoming', { conversationId: 'conv_mom2', authorName: '妈妈', text: '到家了吗', externalId: 'ext-conv_mom-1' });
    expect(replay.body).toMatchObject({ created: false, messageId: m2.id });
  });

  it('mail keeps its existing email de-duplication (inbox ↔ thread)', async () => {
    const inbox = await t.get('/v1/inbox');
    const item = inbox.body.items.find((i: any) => i.source.type === 'email');
    const a = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: item.id } });
    const b = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: item.source.mailId } });
    expect(a.status).toBe(201);
    expect(b.body.task.id).toBe(a.body.task.id);
    expect((await t.get(`/v1/mail/${item.source.mailId}`)).body.taskId).toBe(a.body.task.id);
  });
});

describe('今天（01）· 需要回复与待办', () => {
  it('lists 设计评审 and 妈妈 to reply, today’s open tasks and demoted completed ones', async () => {
    const r = await t.get('/v1/today');
    expect(r.body.replies.map((c: any) => c.title)).toEqual(['设计评审', '妈妈']);
    expect(r.body.replies[0]).toMatchObject({ waitingText: '@你 新版首页稿看一下', canSendAsSelf: true });
    expect(r.body.tasks.open.map((x: any) => `${x.title} ${x.due.label}`)).toEqual(['看新版首页稿 今天 17:00', '整理课堂笔记 今天 21:00']);
    expect(r.body.tasks.completed.map((x: any) => x.title)).toEqual(['复查实验数据']);
  });
});

describe('收件箱 / 邮箱 / 搜索', () => {
  it('snooze moves an item out of 待分拣 until it is due', async () => {
    const item = (await t.get('/v1/inbox')).body.items[0];
    await t.send('POST', `/v1/inbox/${item.id}/snooze`, { until: '2026-11-19T16:00:00+08:00' });
    expect((await t.get('/v1/inbox')).body.counts).toMatchObject({ pending: 2, snoozed: 1 });
    t.ctx.clock.pin(Date.parse('2026-11-19T16:01:00+08:00'));
    expect((await t.get('/v1/inbox')).body.counts.pending).toBe(3);
  });

  it('mail list across three accounts', async () => {
    const r = await t.get('/v1/mail');
    expect(r.body.items.map((m: any) => `${m.account.name} ${m.subject}`)).toEqual([
      'Gmail 实验提交说明', 'Gmail 课程资料已更新', 'QQ 邮箱 本周阅读清单', '网易邮箱 月度账单与续费提醒',
    ]);
    expect(r.body.accounts.find((a: any) => a.name === 'Gmail').unread).toBe(2);
  });

  it('search finds mail, messages and tasks with live values', async () => {
    const r = await t.get(`/v1/search?q=${encodeURIComponent('首页稿')}`);
    expect(r.body.groups.map((g: any) => g.type)).toEqual(['message', 'task']);
    const mail = await t.get(`/v1/search?q=${encodeURIComponent('实验提交')}&types=email`);
    expect(mail.body.groups[0].items[0]).toMatchObject({ title: '实验提交说明', subtitle: '课程助教 · Gmail' });
  });
});

describe('SSE', () => {
  it('pushes a message status change to a listening device and replays with Last-Event-ID', async (context) => {
    try {
      await t.app.listen({ port: 0, host: '127.0.0.1' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip('当前运行环境禁止监听本机 TCP 端口');
      throw error;
    }
    const addr = t.app.server.address() as { port: number };
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/stream`, { signal: ac.signal });
    const reader = res.body!.getReader();
    const a = await send(MOM, 'hi', 0);
    let text = '';
    while (!text.includes('event: message.status')) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain(a.body.id);
    ac.abort();

    const seqMatch = /id: (\d+)\nevent: message.status/.exec(text)!;
    await t.ctx.jobs.drain();
    const ac2 = new AbortController();
    const res2 = await fetch(`http://127.0.0.1:${addr.port}/v1/stream`, { signal: ac2.signal, headers: { 'last-event-id': seqMatch[1]! } });
    const r2 = res2.body!.getReader();
    let replay = '';
    while (!replay.includes('"status":"sent"')) replay += new TextDecoder().decode((await r2.read()).value);
    ac2.abort();
  });
});

it('automatically looks up the same message again when the first delivery check is unavailable', async () => {
  await faults(DEMO_IDS.conn.feishu, ['receipt_lost', 'lookup_unavailable']);
  const a = await send(DESIGN, '核对两次', 1);
  await t.ctx.jobs.drain();
  await t.ctx.jobs.drain({ asOf: later(5_000) });
  expect((await msg(a.body.id)).status).toBe('pending_confirmation');
  await t.ctx.jobs.drain({ asOf: later(60_000) });
  expect((await msg(a.body.id)).status).toBe('sent');
  expect(t.ctx.db.all(`SELECT outcome FROM send_attempts WHERE message_id = ? AND kind = 'lookup' ORDER BY rowid`, [a.body.id]))
    .toEqual([{ outcome: 'unknown' }, { outcome: 'delivered' }]);
  expect(delivered(DEMO_IDS.conn.feishu)).toBe(1);
});

it('resumes over a full replay page and receives the following live event exactly once', async () => {
  const { events, db } = t.ctx;
  const owner = DEMO_IDS.owner;
  const cursor = events.latestSeq(owner);
  db.tx(() => {
    for (let i = 1; i <= 501; i++) events.record(owner, 'task.created', 'task', `missed-${i}`);
  });
  const response = await t.app.inject({
    method: 'GET', url: '/v1/stream', headers: { 'last-event-id': String(cursor) }, payloadAsStream: true,
  });
  expect(response.statusCode).toBe(200);
  events.record(owner, 'task.created', 'task', 'live-502');
  let payload = '';
  try {
    for await (const chunk of response.stream()) {
      payload += chunk.toString();
      if (payload.includes('live-502')) break;
    }
    const ids = [...payload.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1]));
    expect(ids).toEqual(Array.from({ length: 502 }, (_, i) => cursor + i + 1));
  } finally {
    response.raw.res.end();
  }
});

it('streams shared database writes in order when dev and preview are both running', async () => {
  const dir = mkdtempSync(`${tmpdir()}/stone-sse-shared-`);
  const dbPath = `${dir}/workbench.db`;
  const dev = await makeApp({}, { dbPath });
  const preview = await makeApp({}, { dbPath, seed: false });
  const start = preview.ctx.events.latestSeq(DEMO_IDS.owner);
  const stream = await preview.app.inject({ method: 'GET', url: '/v1/stream', payloadAsStream: true });
  let body = '';
  stream.stream().on('data', (chunk: Buffer) => { body += chunk.toString(); });
  const ids = () => [...body.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1]));
  try {
    expect((await dev.send('PATCH', '/v1/settings', { appearance: 'dark' })).status).toBe(200);
    expect((await preview.send('PATCH', '/v1/settings', { readerFontSize: 20 })).status).toBe(200);
    await expect.poll(ids, { timeout: 4500 }).toEqual([start + 1, start + 2]);
    // The next write happens only in dev; no local signal will wake the preview stream.
    expect((await dev.send('PATCH', '/v1/settings', { appearance: 'light' })).status).toBe(200);
    await expect.poll(ids, { timeout: 4500 }).toEqual([start + 1, start + 2, start + 3]);
  } finally {
    stream.raw.res.end();
    await preview.close();
    await dev.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('filters conversations by channel while keeping cross-channel counts consistent', async () => {
  const all = (await t.get('/v1/conversations?filter=all')).body;
  expect(all.channel).toBeUndefined();
  expect(all.channelCounts.all.all).toBe(all.counts.all);
  expect(all.channelCounts.feishu.all + all.channelCounts.wechat.all + all.channelCounts.qq.all).toBe(all.counts.all);

  const feishu = (await t.get('/v1/conversations?filter=all&channel=feishu')).body;
  expect(feishu.channel).toBe('feishu');
  expect(feishu.items.length).toBeGreaterThan(0);
  expect(feishu.items.every((c: { channel: string }) => c.channel === 'feishu')).toBe(true);
  expect(feishu.counts.all).toBe(feishu.channelCounts.feishu.all);
  expect(feishu.channelCounts).toEqual(all.channelCounts);

  const wechat = (await t.get('/v1/conversations?filter=all&channel=wechat')).body;
  expect(wechat.channel).toBe('wechat');
  expect(wechat.items.length).toBeGreaterThan(0);
  expect(wechat.items.every((c: { channel: string }) => c.channel === 'wechat')).toBe(true);
  expect(wechat.counts.all).toBe(wechat.channelCounts.wechat.all);

  const qq = (await t.get('/v1/conversations?filter=all&channel=qq')).body;
  expect(qq.channel).toBe('qq');
  expect(qq.items.every((c: { channel: string }) => c.channel === 'qq')).toBe(true);
  expect(qq.counts.all).toBe(qq.channelCounts.qq.all);
});
