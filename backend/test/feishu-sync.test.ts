import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FeishuClient, FEISHU_SCOPES } from '../src/connectors/feishu/client.js';
import { sha256 } from '../src/platform/crypto.js';
import { createFeishuAdapter, setupFeishuAccountStore } from '../src/modules/feishu/accounts.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { ingestFeishuMessage, rememberChat, setupFeishuChatStore, expireFeishuChat } from '../src/modules/feishu/sync.js';
import { startChatRetention, CHAT_RETENTION } from '../src/modules/feishu/store.js';
import { applyDelivered, sendMessage } from '../src/modules/messaging/service.js';
import { createSession } from '../src/modules/auth/routes.js';

let t: TestApp;
let fixtureFolder: string | undefined;
afterEach(async () => {
  await t?.close();
  if (fixtureFolder) {
    rmSync(fixtureFolder, { recursive: true, force: true });
    fixtureFolder = undefined;
  }
});
async function fixture(dbPath?: string, chatPath = ':memory:') {
  t = await makeApp({ credentialsKey: Buffer.alloc(32, 22) }, { dbPath });
  if (!t.ctx.db.chatStorageReady) t.ctx.db.attachChatStorage(chatPath);
  setupFeishuChatStore(t.ctx.db);
  setupFeishuAccountStore(t.ctx.db);
  const conn = DEMO_IDS.conn.feishu;
  const owner = DEMO_IDS.owner;
  t.ctx.db.run(
    "UPDATE connections SET adapter='feishu-user', config=json_object('directRead',json('true'),'groupRead',json('true')), is_demo=0 WHERE id=?",
    [conn],
  );
  const chat = { id: 'oc_example', title: '虚构研发组', kind: 'group' as const };
  const conv = rememberChat(t.ctx, owner, conn, chat);
  const now = t.ctx.clock.now();
  const source = {
    id: 'om_example',
    chatId: chat.id,
    senderId: 'ou_other',
    senderName: '测试成员',
    createdAt: now,
    updatedAt: now,
    text: '版本草案',
    threadId: null,
    rootId: null,
    parentId: null,
    deleted: false,
    messageType: 'text',
    mentions: ['ou_owner'],
  };
  return {
    owner,
    conn,
    conv,
    now,
    source,
    ingest: (m: typeof source, initialBefore = now) => t.ctx.db.tx(() => ingestFeishuMessage(t.ctx, owner, conn, 'ou_owner', m, initialBefore)),
  };
}

describe('Feishu normalized chat', () => {
  it('only projects fresh incoming mentions of this account, including an observed edit that first adds it', async () => {
    const { conv, conn, source, now, ingest } = await fixture();
    t.ctx.db.run("UPDATE schema_migrations SET applied_at=? WHERE id='015_priority_inbox'", [now - 100]);
    const initialBefore = now - 200;
    const history = { ...source, createdAt: now - 150, updatedAt: now - 150 };
    ingest(history, initialBefore);
    ingest({ ...history, updatedAt: now }, initialBefore); // unrelated edit of a pre-rollout mention
    ingest({ ...source, id: 'first-history', updatedAt: now + 1 }, now);
    ingest({ ...source, id: 'mine', senderId: 'ou_owner' }, initialBefore);
    ingest({ ...source, id: 'others', text: '@我 @全体成员', mentions: ['all', 'ou_other'] }, initialBefore);
    t.ctx.db.run("UPDATE connections SET config=json_set(config,'$.inboxSince',?) WHERE id=?", [now - 30, conn]);
    ingest({ ...source, id: 'gap', createdAt: now - 40, updatedAt: now + 1 }, initialBefore);
    t.ctx.db.run("UPDATE connections SET can_read=0 WHERE id=?", [conn]);
    ingest({ ...source, id: 'disabled' }, initialBefore);
    t.ctx.db.run("UPDATE connections SET can_read=1 WHERE id=?", [conn]);
    ingest({ ...history, id: 'edited', mentions: [] }, initialBefore);
    ingest({ ...source, id: 'edited', createdAt: history.createdAt }, initialBefore);
    ingest({ ...source, id: 'edited', createdAt: history.createdAt }, initialBefore);
    const items = (await t.get('/v1/inbox')).body.items.filter((item: any) => item.source.conversationId === conv);
    expect(items).toHaveLength(1);
    const bubble = t.ctx.db.get<{ id: string }>("SELECT id FROM messages WHERE conversation_id=? AND external_id='edited'", [conv])!;
    expect(items[0].source).toMatchObject({ connectionId: conn, messageId: bubble.id, href: `/messages/${conv}?highlightMessage=${bubble.id}` });
    for (const privateText of [source.text, source.senderName, '虚构研发组']) expect(JSON.stringify(items)).not.toContain(privateText);
    const fromInbox = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: items[0].id } });
    const fromBubble = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: bubble.id } });
    expect(fromInbox.status).toBe(201);
    expect(fromBubble.body.task.id).toBe(fromInbox.body.task.id);
  });

  it('retracts pending mentions on unmention, recall and expiry, while retaining manual snoozes and completions', async () => {
    const { conv, source, now, ingest } = await fixture();
    t.ctx.db.run("UPDATE schema_migrations SET applied_at=? WHERE id='015_priority_inbox'", [now - 10]);
    for (const id of ['unmentioned', 'recalled', 'snoozed', 'done', 'expires']) ingest({ ...source, id }, now - 5);
    const rows = () => t.ctx.db.all<{ id: string; status: string; external_id: string }>(
      `SELECT i.id,i.status,m.external_id FROM inbox_items i JOIN messages m ON m.source_key=i.source_key
      WHERE m.conversation_id=? ORDER BY m.external_id`, [conv],
    );
    expect(rows()).toHaveLength(5);
    for (const item of rows().filter(row => row.external_id === 'snoozed' || row.external_id === 'done')) {
      const action = item.external_id === 'done' ? 'done' : 'snooze';
      expect((await t.send('POST', `/v1/inbox/${item.id}/${action}`, {})).status).toBe(200);
    }
    for (const id of ['unmentioned', 'snoozed']) ingest({ ...source, id, mentions: [], updatedAt: now + 5 }, now - 5);
    for (const id of ['recalled', 'done']) ingest({ ...source, id, deleted: true, updatedAt: now + 5 }, now - 5);
    expect(rows().map(row => [row.external_id, row.status])).toEqual([['done', 'done'], ['expires', 'pending'], ['snoozed', 'snoozed']]);
    const retained = rows().filter(row => row.status !== 'pending').map(row => row.id);
    t.ctx.clock.pin(now + CHAT_RETENTION);
    expireFeishuChat(t.ctx);
    expect(t.ctx.db.all<{id: string}>("SELECT id FROM inbox_items WHERE json_extract(source,'$.conversationId')=?", [conv])
      .map(row => row.id).sort()).toEqual(retained.sort());
  });

  it('historical mentions start read, stale pages cannot overwrite edits or restore recalled content', async () => {
    const { conv, source, ingest, now } = await fixture();
    ingest(source);
    const detail = () => t.get('/v1/conversations/' + conv);
    expect((await detail()).body.conversation).toMatchObject({ unreadCount: 0, mentionsMe: false, needsAttention: false });
    ingest({ ...source, text: '已经修订', updatedAt: now + 10 });
    ingest(source);
    expect((await detail()).body.messages.map((m: any) => m.text)).toEqual(['已经修订']);
    ingest({ ...source, deleted: true, updatedAt: now + 20 });
    ingest({ ...source, text: '已经修订', updatedAt: now + 30 });
    expect((await detail()).body.messages[0].text).toBe('消息已撤回');
    expect((await t.get('/v1/search?q=' + encodeURIComponent('已经修订'))).body.groups).toEqual([]);
  });

  it('coalesces a self echo received before a send receipt by platform id, preserving a newer draft', async () => {
    const { conv, source, ingest, now, owner } = await fixture();
    await t.send('PUT', '/v1/conversations/' + conv + '/draft', { text: '版本草案', baseVersion: 0 });
    const a = sendMessage(t.ctx, owner, conv, { text: source.text, draftVersion: 1, clientMessageId: 'client-test-A' });
    await t.send('PUT', '/v1/conversations/' + conv + '/draft', { text: '草稿 B', baseVersion: 1 });
    ingest({ ...source, senderId: 'ou_owner' });
    applyDelivered(t.ctx, a.message.id, source.id, now);
    ingest({ ...source, senderId: 'ou_owner' });
    const detail = (await t.get('/v1/conversations/' + conv)).body;
    expect(detail.messages.map((m: any) => [m.id, m.mine, m.status])).toEqual([[a.message.id, true, 'sent']]);
    expect(detail.draft.text).toBe('草稿 B');
    expect(detail.conversation.unreadCount).toBe(0);
  });

  it('expires history from platform creation time, including the FTS entry', async () => {
    const { source, ingest, now, owner, conv } = await fixture();
    ingest(source);
    const future = now + 31 * 86400000;
    t.ctx.clock.pin(future);
    expireFeishuChat(t.ctx);
    expect(t.ctx.db.all('SELECT id FROM messages WHERE conversation_id=?', [conv])).toEqual([]);
    expect(t.ctx.search.query(owner, source.text, ['message'], 10)).toEqual([]);
    ingest(source);
    expect(t.ctx.db.all('SELECT id FROM messages WHERE conversation_id=?', [conv])).toEqual([]);
  });

  it('heals raw ou_/cli_ author names and fallback direct chat titles without requiring a newer revision', async () => {
    const { owner, conn, now } = await fixture();
    const dmConv = rememberChat(t.ctx, owner, conn, { id: 'oc_dm_heal', title: '飞书单聊 dm_heal', kind: 'direct' });
    const rawMsg = {
      id: 'om_raw_sender',
      chatId: 'oc_dm_heal',
      senderId: 'ou_peer_1',
      senderName: 'ou_peer_1',
      createdAt: now,
      updatedAt: now,
      text: '你好',
      threadId: null,
      rootId: null,
      parentId: null,
      deleted: false,
      messageType: 'text',
      mentions: [],
    };
    t.ctx.db.tx(() => ingestFeishuMessage(t.ctx, owner, conn, 'ou_owner', rawMsg, now));
    expect(t.ctx.db.get('SELECT author_name FROM messages WHERE conversation_id=?', [dmConv])).toEqual({
      author_name: 'ou_peer_1',
    });
    // Later mget / audit arrives with the same revision but real senderName.
    t.ctx.db.tx(() => ingestFeishuMessage(t.ctx, owner, conn, 'ou_owner', { ...rawMsg, senderName: '张敏' }, now));
    expect(t.ctx.db.get('SELECT author_name FROM messages WHERE conversation_id=?', [dmConv])).toEqual({
      author_name: '张敏',
    });
    expect(t.ctx.db.get('SELECT title FROM conversations WHERE id=?', [dmConv])).toEqual({ title: '张敏' });
  });
});

function configureTransport(conn: string, request: typeof fetch) {
  const config = { appId: 'cli_fixture', appSecret: 'fixture-only', callbackUrl: 'https://stone.invalid/v1/chat/oauth/feishu/callback' };
  t.ctx.feishu = new FeishuClient(request);
  t.ctx.feishuConfig = () => config;
  t.ctx.feishuCallbackUrl = config.callbackUrl;
  const account = {
    appId: config.appId,
    tenantKey: 'tenant_test',
    openId: 'ou_owner',
    groupRead: true,
    directRead: true,
    scopes: FEISHU_SCOPES,
    readEnabled: true,
    sendEnabled: true,
  };
  const grant = { accessToken: 'fixture', refreshToken: 'fixture', expiresAt: Date.now() + 86400000, scopes: FEISHU_SCOPES };
  const sealed = t.ctx.secrets.seal(JSON.stringify(grant));
  t.ctx.db.run('UPDATE connections SET config=?,credentials_enc=? WHERE id=?', [JSON.stringify(account), sealed, conn]);
  t.ctx.db.run(
    `INSERT OR REPLACE INTO ${t.ctx.db.chatTable('feishu_grant_fences')}(owner_id,connection_id,epoch,grant_id,enabled,send_enabled)
    SELECT owner_id,id,feishu_auth_epoch,?,1,1 FROM connections WHERE id=?`,
    [sha256(sealed), conn],
  );
  t.ctx.adapters.register('feishu-user', createFeishuAdapter(t.ctx));
}
const response = (data: unknown) => Response.json({ code: 0, data });

function observeReconciliation(conn: string) {
  const reads: string[] = [];
  const sends: { path: string; body: unknown }[] = [];
  const unexpected: string[] = [];
  configureTransport(conn, async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    const request = method + ' ' + path;
    if (method === 'POST' && /^\/open-apis\/im\/v1\/messages(?:\/[^/]+\/reply)?$/.test(path)) {
      sends.push({ path, body: JSON.parse(String(init?.body)) });
      throw new Error('模拟发送后连接中断');
    }
    const allowedReads = [
      'POST /open-apis/im/v1/messages/search',
      'GET /open-apis/im/v1/chats',
      'GET /open-apis/im/v1/chats/oc_example',
      'GET /open-apis/im/v1/messages',
      'GET /open-apis/im/v1/messages/mget',
    ];
    if (allowedReads.includes(request)) reads.push(request);
    else unexpected.push(request);
    if (request === 'GET /open-apis/im/v1/chats/oc_example') return response({ chat_mode: 'group' });
    return response({ items: [], has_more: false });
  });
  return { reads, sends, unexpected };
}

it('honors a provider quota across tabs and resumes from the same durable search page', async () => {
  const { conn, now } = await fixture();
  let groupRequests = 0;
  const searchRequests: { body: any; page: string | null }[] = [];
  configureTransport(conn, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      const body = JSON.parse(String(init?.body));
      const token = url.searchParams.get('page_token');
      searchRequests.push({ body, page: token });
      if (body.filter.chat_type === 'group' && !token && !groupRequests++)
        return response({ items: [], has_more: true, page_token: 'page_two' });
      if (token === 'page_two' && groupRequests === 2) {
        groupRequests++;
        return Response.json({ code: 99991400 }, { status: 429, headers: { 'Retry-After': '120' } });
      }
      return response({ items: [], has_more: false });
    }
    return response({ items: [], has_more: false });
  });
  expect((await t.send('POST', '/v1/chat/activity', {})).body.queued).toBe(true);
  expect((await t.send('POST', '/v1/chat/activity', {})).body.queued).toBe(false);
  await t.ctx.jobs.drain();
  t.ctx.clock.pin(now + 10001);
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  expect((await t.get('/v1/conversations')).body.channels.find((c: any) => c.connectionId === conn).coverage.failed).toEqual(
    expect.arrayContaining([expect.objectContaining({ lastErrorCode: 'RATE_LIMITED' })]),
  );
  t.ctx.clock.pin(now + 50000);
  expect((await t.send('POST', '/v1/chat/activity', {})).body.queued).toBe(false);
  t.ctx.clock.pin(now + 131000);
  expect((await t.send('POST', '/v1/chat/activity', {})).body.queued).toBe(true);
  await t.ctx.jobs.drain();
  const continued = searchRequests.filter((r) => r.page === 'page_two');
  expect(continued).toHaveLength(2);
  expect(continued[1]?.body.filter.time_range).toEqual(continued[0]?.body.filter.time_range);
});

it('sends a thread reply to the exact selected original, preserves the draft target and never blindly repeats an uncertain send', async () => {
  const { conv, source, ingest, conn, now } = await fixture();
  const other = { ...source, id: 'om_second', text: '另一条原文' };
  ingest(source);
  ingest(other);
  const target = (await t.get('/v1/conversations/' + conv)).body.messages.find((m: any) => m.text === '另一条原文');
  expect(target.canReplyInThread).toBe(true);
  const platform = observeReconciliation(conn);
  const url = '/v1/conversations/' + conv;
  expect((await t.send('PUT', url + '/draft', { text: '回复原文', baseVersion: 0, replyToMessageId: target.id })).body.replyToMessageId).toBe(
    target.id,
  );
  const a = await t.send('POST', url + '/messages', {
    text: '回复原文',
    clientMessageId: 'client-topic-01',
    draftVersion: 1,
    replyToMessageId: target.id,
  });
  expect(a.status).toBe(201);
  await t.ctx.jobs.drain();
  expect((await t.get('/v1/messages/' + a.body.id)).body.status).toBe('pending_confirmation');
  t.ctx.clock.pin(now + 2 * 3600000);
  await t.ctx.jobs.drain({ asOf: Date.now() + 2 * 3600000 });
  expect((await t.send('POST', '/v1/messages/' + a.body.id + '/reconcile')).body.status).toBe('pending_confirmation');
  expect((await t.send('POST', '/v1/messages/' + a.body.id + '/retry')).status).toBe(409);
  await t.ctx.jobs.drain();
  expect(platform.sends).toEqual([
    { path: '/open-apis/im/v1/messages/om_second/reply', body: expect.objectContaining({ reply_in_thread: true }) },
  ]);
  expect(platform.reads).toContain('POST /open-apis/im/v1/messages/search');
  expect(platform.unexpected).toEqual([]);
});

it('recovers an older split transaction without a second provider send, and expiry removes private draft and author text after disconnect', async () => {
  const { conn, owner, conv, now } = await fixture();
  const platform = observeReconciliation(conn);
  const resp = await t.send('PUT', '/v1/conversations/' + conv + '/draft', { text: '消息过期样例', baseVersion: 0 });
  const a = sendMessage(t.ctx, owner, conv, { text: '消息过期样例', draftVersion: resp.body.version, clientMessageId: 'client-legacy-split' });
  t.ctx.db.run(
    `INSERT INTO chat_data.send_attempts(id,owner_id,message_id,kind,started_at,finished_at,outcome) VALUES(?,?,?,'send',?,?,'accepted')`,
    ['att_legacy', owner, a.message.id, now, now],
  );
  await t.ctx.jobs.drain();
  expect(platform.sends).toEqual([]);
  expect(platform.reads).toContain('POST /open-apis/im/v1/messages/search');
  expect(platform.unexpected).toEqual([]);
  expect((await t.get('/v1/messages/' + a.message.id)).body.status).toBe('pending_confirmation');
  expect((await t.get('/v1/conversations/' + conv)).body.conversation.platformChatUrl).toBe(
    'https://applink.feishu.cn/client/chat/open?openChatId=oc_example',
  );
  t.ctx.db.run("UPDATE connections SET status='disconnected',can_read=0,can_send_as_self=0 WHERE id=?", [conn]);
  t.ctx.clock.pin(Math.max(now, Date.now()) + 31 * 86400000);
  expireFeishuChat(t.ctx);
  const detail = (await t.get('/v1/conversations/' + conv)).body;
  expect(detail.messages).toEqual([]);
  expect(detail.conversation.title).toBe('飞书群聊');
  expect(detail.draft).toMatchObject({ text: '', version: 2, replyToMessageId: null });
  expect(t.ctx.db.get('SELECT id FROM chat_data.send_attempts WHERE message_id=?', [a.message.id])).toBeUndefined();
});

it('keeps one confirmed bubble visible in a new topic and the parent view where its send began', async () => {
  const { conv, owner, conn, source, now } = await fixture();
  await t.send('PUT', '/v1/conversations/' + conv + '/draft', { text: '一条话题回复', baseVersion: 0 });
  const a = sendMessage(t.ctx, owner, conv, { text: '一条话题回复', clientMessageId: 'client-topic-echo', draftVersion: 1 });
  const echo = { ...source, senderId: 'ou_owner', text: '一条话题回复', parentId: 'om_root', rootId: 'om_root', threadId: 'omt_discussion' };
  t.ctx.db.tx(() => ingestFeishuMessage(t.ctx, owner, conn, 'ou_owner', echo, now));
  const topic = (await t.get('/v1/conversations?filter=all')).body.items.find((c: any) => c.thread);
  applyDelivered(t.ctx, a.message.id, echo.id, now);
  expect((await t.get('/v1/conversations/' + topic.id)).body.messages.map((m: any) => m.id)).toEqual([a.message.id]);
  expect((await t.get('/v1/conversations/' + conv)).body.messages.map((m: any) => m.id)).toEqual([a.message.id]);
  expect((await t.get('/v1/conversations/' + topic.id + '?highlightMessage=' + a.message.id)).status).toBe(200);
  for (const id of [conv, topic.id]) expect((await t.get('/v1/conversations/' + id + '/messages/client-topic-echo')).body.id).toBe(a.message.id);
  expect((await t.get('/v1/conversations/conv_mom/messages/client-topic-echo')).status).toBe(404);
  expect(t.ctx.db.all('SELECT id FROM messages WHERE external_id=?', [echo.id])).toHaveLength(1);
});

it('refuses real drafts when the private store is unavailable and keeps the system DB clear', async () => {
  t = await makeApp();
  t.ctx.db.run("UPDATE connections SET adapter='feishu-user',is_demo=0 WHERE id=?", [DEMO_IDS.conn.feishu]);
  const write = await t.send('PUT', '/v1/conversations/conv_design/draft', { text: '禁止系统盘样例', baseVersion: 1 });
  expect(write.body.error?.code).toBe('CHAT_STORAGE_UNAVAILABLE');
  expect((await t.get('/v1/conversations')).body.channels.find((c: any) => c.connectionId === DEMO_IDS.conn.feishu).canSendAsSelf).toBe(false);
  expect(t.ctx.db.get('SELECT 1 FROM main.drafts WHERE text=?', ['禁止系统盘样例'])).toBeUndefined();
  expect(t.ctx.db.get('SELECT 1 FROM main.idempotency_keys WHERE response_body LIKE ?', ['%禁止系统盘样例%'])).toBeUndefined();
});

it('resumes a partially imported private history window after a full process restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'feishu-resume-'));
  fixtureFolder = folder;
  const main = join(folder, 'system.sqlite'),
    privateFile = join(folder, 'chat.sqlite');
  const { conn, now } = await fixture(main, privateFile);
  let resumed = false;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      const query = JSON.parse(String(init?.body));
      const isBackfill = query.filter.chat_type === 'group' && Date.parse(query.filter.time_range.start_time) < now - 15 * 86400000;
      if (isBackfill && !url.searchParams.has('page_token')) return response({ items: [], has_more: true, page_token: 'page_after_restart' });
      if (isBackfill && url.searchParams.get('page_token') === 'page_after_restart') {
        resumed = true;
        return response({ items: [{ id: 'om_cold' }], has_more: false });
      }
    }
    if (url.pathname.endsWith('/mget'))
      return response({
        items: [
          {
            message_id: 'om_cold',
            chat_id: 'oc_restarted',
            sender: { id: 'ou_other', sender_type: 'user' },
            create_time: String(now - 86400000),
            msg_type: 'text',
            body: { content: JSON.stringify({ text: '分段恢复样例' }) },
          },
        ],
      });
    if (url.pathname.includes('/im/v1/chats/')) return response({ chat_mode: 'group', name: '重启样例群' });
    return response({ items: [], has_more: false });
  };
  configureTransport(conn, request);
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  expect(t.ctx.db.get("SELECT page_token FROM chat_data.feishu_scopes WHERE kind='group' AND connection_id=?", [conn])).toMatchObject({
    page_token: 'page_after_restart',
  });
  await t.close();
  t = await makeApp({ credentialsKey: Buffer.alloc(32, 22) }, { dbPath: main, seed: false });
  t.ctx.db.attachChatStorage(privateFile);
  setupFeishuChatStore(t.ctx.db);
  setupFeishuAccountStore(t.ctx.db);
  configureTransport(conn, request);
  for (let i = 1; i <= 3 && !resumed; i++) {
    t.ctx.clock.pin(now + i * 11000);
    await t.send('POST', '/v1/chat/activity', {});
    await t.ctx.jobs.drain();
  }
  expect(resumed).toBe(true);
  const row = t.ctx.db.get<{ conversation_id: string }>("SELECT conversation_id FROM messages WHERE external_id='om_cold'")!;
  const detail = await t.get('/v1/conversations/' + row.conversation_id);
  expect(detail.body.messages.map((m: any) => m.text)).toEqual(['分段恢复样例']);
  expect(detail.body.conversation.unreadCount).toBe(0);
  expect(t.ctx.db.get("SELECT id FROM main.messages WHERE external_id='om_cold'")).toBeUndefined();
  expect(t.ctx.db.get("SELECT 1 FROM main.search_index WHERE body LIKE '%分段恢复%'")).toBeUndefined();
});

it('expires a source at the exact thirty-day boundary before a task, thread or message read', async () => {
  const { owner, conv, ingest, source, now } = await fixture();
  const at = now - 30 * 86400000 + 1;
  ingest({ ...source, createdAt: at, updatedAt: at });
  const detail = (await t.get('/v1/conversations/' + conv)).body;
  const id = detail.messages[0].id;
  t.ctx.clock.pin(now + 1);
  expect((await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id } })).status).toBe(404);
  expect((await t.get('/v1/messages/' + id)).status).toBe(404);
  expect((await t.get('/v1/conversations/' + conv)).body.messages).toEqual([]);
  expect(t.ctx.search.query(owner, source.text, ['message'], 10)).toEqual([]);
});

it('purges an almost-expired imported page at its first deadline without an HTTP request or a minute tick', async () => {
  const { source, now, ingest } = await fixture();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  t.ctx.clock.unpin();
  const stop = startChatRetention(t.ctx);
  try {
    const createdAt = now - CHAT_RETENTION + 1300;
    ingest({ ...source, createdAt, updatedAt: createdAt });
    const exists = () => Boolean(t.ctx.db.get('SELECT id FROM messages WHERE external_id=?', [source.id]));
    await vi.advanceTimersByTimeAsync(1299);
    expect(exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(exists()).toBe(false);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('discovers a direct chat through the typed list when search and group grants are absent', async () => {
  const { conn } = await fixture();
  let requested: string | null = null;
  configureTransport(conn, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/open-apis/im/v1/chats') {
      requested = url.searchParams.get('types');
      return response({ items: [{ chat_id: 'oc_direct_only', chat_mode: 'p2p', name: '单聊联系人' }], has_more: false });
    }
    return response({ items: [], has_more: false });
  });
  const grant = FEISHU_SCOPES.filter((x) => x !== 'search:message' && !x.includes('group_msg'));
  t.ctx.db.run("UPDATE connections SET config=json_set(config,'$.scopes',json(?),'$.groupRead',json('false')) WHERE id=?", [
    JSON.stringify(grant),
    conn,
  ]);
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  expect(requested).toBe('p2p');
  expect((await t.get('/v1/conversations?filter=direct')).body.items).toEqual(
    expect.arrayContaining([expect.objectContaining({ title: '单聊联系人', chatType: 'direct' })]),
  );
});

it('advances recent discovery beyond a missing hydrated ID and retries it independently', async () => {
  const { conn, now } = await fixture();
  let recover = false;
  const current = now + 20000;
  const queried: string[] = [];
  configureTransport(conn, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      const filter = JSON.parse(String(init?.body)).filter;
      if (filter.chat_type === 'p2p' && Date.parse(filter.time_range.start_time) > now - 86400000) {
        const latest = Date.parse(filter.time_range.end_time) >= current;
        return response({ items: [{ id: 'om_gap' }, ...(latest ? [{ id: 'om_new_chat' }] : [])], has_more: false });
      }
    }
    if (url.pathname.endsWith('/mget')) {
      const ids = url.searchParams.getAll('message_ids');
      queried.push(ids.join(','));
      return response({
        items: ids
          .filter((id) => id === 'om_new_chat' || recover)
          .map((id) => ({
            message_id: id,
            chat_id: id === 'om_gap' ? 'oc_delayed' : 'oc_next',
            msg_type: 'text',
            create_time: String(now),
            sender: { id: 'ou_sender', sender_type: 'user', name: id === 'om_gap' ? '稍后可读' : '新增会话' },
            body: { content: JSON.stringify({ text: id }) },
          })),
      });
    }
    return response({ items: [], has_more: false });
  });
  async function tick(ms: number) {
    t.ctx.clock.pin(ms);
    await t.send('POST', '/v1/chat/activity', {});
    await t.ctx.jobs.drain();
  }
  await tick(now);
  await tick(current);
  expect(t.ctx.db.get("SELECT external_id FROM messages WHERE external_id='om_new_chat'")).toBeTruthy();
  expect((await t.get('/v1/conversations')).body.channels.find((c: any) => c.connectionId === conn).coverage.failed).toEqual(
    expect.arrayContaining([expect.objectContaining({ lastErrorCode: 'PARTIAL_RESULTS' })]),
  );
  recover = true;
  for (let i = 1; i < 5; i++) await tick(current + i * 65000);
  expect(t.ctx.db.get("SELECT external_id FROM messages WHERE external_id='om_gap'")).toBeTruthy();
  expect(queried).toContain('om_new_chat');
});

it.each([true, false])('keeps the root in both group and topic when membership arrives late=%s', async (late) => {
  const { conn, owner, conv, source, now, ingest } = await fixture();
  if (late) ingest(source);
  t.ctx.db.tx(() => ingestFeishuMessage(t.ctx, owner, conn, 'ou_owner', { ...source, threadId: 'omt_attached' }, now));
  const list = (await t.get('/v1/conversations?filter=all')).body.items;
  const topic = list.find((c: any) => c.thread);
  expect(topic).toBeTruthy();
  const groupMsg = (await t.get('/v1/conversations/' + conv)).body.messages[0];
  const topicMsg = (await t.get('/v1/conversations/' + topic.id)).body.messages[0];
  expect(groupMsg).toBeTruthy();
  expect(topicMsg.id).toBe(groupMsg.id);
  expect(t.ctx.db.all('SELECT id FROM messages WHERE external_id=?', [source.id])).toHaveLength(1);
});

it('rejects changed content, missing target and a second client id after the same exact draft was confirmed', async () => {
  const { conv, source, ingest, now } = await fixture();
  ingest(source);
  const url = '/v1/conversations/' + conv;
  const target = (await t.get(url)).body.messages[0].id;
  await t.send('PUT', url + '/draft', { text: ' 回复 ', baseVersion: 0, replyToMessageId: target });
  const input = { clientMessageId: 'exact-draft-abc', text: '回复', draftVersion: 1, replyToMessageId: target };
  expect((await t.send('POST', url + '/messages', { ...input, text: '另一个版本' })).status).toBe(412);
  expect((await t.send('POST', url + '/messages', { ...input, replyToMessageId: null })).status).toBe(412);
  const first = await t.send('POST', url + '/messages', input);
  expect(first.status).toBe(201);
  applyDelivered(t.ctx, first.body.id, 'om_confirmed', now);
  expect((await t.send('POST', url + '/messages', { ...input, clientMessageId: 'exact-draft-second' })).status).toBe(412);
  expect((await t.send('POST', url + '/messages', input)).body.id).toBe(first.body.id);
});

it('finishes pagination on a truncated search window before narrowing the time range', async () => {
  const { conn, now } = await fixture();
  const requests: { window: string; token: string | null }[] = [];
  configureTransport(conn, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      const f = JSON.parse(String(init?.body)).filter;
      if (f.chat_type === 'p2p' && Date.parse(f.time_range.start_time) > now - 86400000) {
        const token = url.searchParams.get('page_token');
        requests.push({ window: JSON.stringify(f.time_range), token });
        if (requests.length === 1) return response({ notice: 'truncated', items: [], has_more: true, page_token: 'partial-page-2' });
        if (token === 'partial-page-2') return response({ items: [{ id: 'om_partial_second' }], has_more: false });
      }
    }
    if (url.pathname.endsWith('/mget'))
      return response({
        items: [
          {
            message_id: 'om_partial_second',
            chat_id: 'oc_partial',
            msg_type: 'text',
            create_time: String(now),
            sender: { id: 'ou_sender', sender_type: 'user' },
            body: { content: JSON.stringify({ text: '第二页回填' }) },
          },
        ],
      });
    return response({ items: [], has_more: false });
  });
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  t.ctx.clock.pin(now + 11000);
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  expect(requests[1]).toEqual({ window: requests[0]!.window, token: 'partial-page-2' });
  expect(t.ctx.db.get("SELECT id FROM messages WHERE external_id='om_partial_second'")).toBeTruthy();
  expect(
    t.ctx.db.get<{ error: string; page_token: string | null }>(
      "SELECT error,page_token FROM chat_data.feishu_scopes WHERE connection_id=? AND kind='p2p_recent'",
      [conn],
    ),
  ).toMatchObject({ error: 'PARTIAL_RESULTS', page_token: null });
});

it('ignores a legacy group mislabeled by a p2p-only query when the platform omits chat_mode', async () => {
  const { conn } = await fixture();
  configureTransport(conn, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/open-apis/im/v1/chats')
      return response({ items: [{ chat_id: 'oc_legacy_group', name: '未验证类型' }], has_more: false });
    if (url.pathname.endsWith('/oc_legacy_group')) return response({ chat_mode: 'group', name: '仅群聊可见' });
    return response({ items: [], has_more: false });
  });
  const scopes = FEISHU_SCOPES.filter((s) => s !== 'search:message' && !s.includes('group_msg'));
  t.ctx.db.run("UPDATE connections SET config=json_set(config,'$.scopes',json(?),'$.groupRead',json('false')) WHERE id=?", [
    JSON.stringify(scopes),
    conn,
  ]);
  await t.send('POST', '/v1/chat/activity', {});
  await t.ctx.jobs.drain();
  expect(t.ctx.db.get("SELECT id FROM conversations WHERE external_id='oc_legacy_group'")).toBeUndefined();
  expect((await t.get('/v1/conversations?filter=direct')).body.items.some((c: any) => c.title === '未验证类型')).toBe(false);
});

it('refreshes the active head and finishes stable discovery when groups move between active pages', async () => {
  const { conn, now } = await fixture();
  let moved = false;
  const seen: { sort: string | null; token: string | null }[] = [];
  configureTransport(conn, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/open-apis/im/v1/chats') {
      const token = url.searchParams.get('page_token'),
        sort = url.searchParams.get('sort_type');
      seen.push({ sort, token });
      const chats = sort === 'ByCreateTimeAsc' ? (token ? ['oc_c', 'oc_quiet'] : ['oc_a', 'oc_b']) : moved ? ['oc_c', 'oc_a'] : ['oc_a', 'oc_b'];
      return response({
        items: chats.map((id) => ({ chat_id: id, chat_mode: 'group', name: id })),
        has_more: !token,
        page_token: token ? null : 'next-groups',
      });
    }
    return response({ items: [], has_more: false });
  });
  const scopes = FEISHU_SCOPES.filter((s) => s !== 'search:message');
  t.ctx.db.run("UPDATE connections SET config=json_set(config,'$.scopes',json(?)) WHERE id=?", [JSON.stringify(scopes), conn]);
  for (let i = 0; i < 5; i++) {
    t.ctx.clock.pin(now + i * 11000);
    await t.send('POST', '/v1/chat/activity', {});
    await t.ctx.jobs.drain();
    moved = true;
  }
  expect(seen).toContainEqual({ sort: 'ByCreateTimeAsc', token: 'next-groups' });
  expect(seen.filter((r) => r.sort === 'ByActiveTimeDesc').every((r) => r.token === null)).toBe(true);
  expect(seen.filter((r) => r.sort === 'ByActiveTimeDesc')).toHaveLength(5);
  expect(t.ctx.db.get("SELECT id FROM conversations WHERE external_id='oc_quiet'")).toBeTruthy();
});

it('isolates a forbidden group while keeping readable direct and group chats synced in read-only mode', async () => {
  const { conn, now } = await fixture();
  const readOnlyScopes = FEISHU_SCOPES.filter((s) => s !== 'im:message.send_as_user');
  const wire = (id: string, chatId: string, text: string, createdAt: number) => ({
    message_id: id,
    chat_id: chatId,
    msg_type: 'text',
    create_time: String(createdAt),
    sender: { id: 'ou_peer', sender_type: 'user', sender_name: '测试同事' },
    body: { content: JSON.stringify({ text }) },
  });
  configureTransport(conn, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/open-apis/im/v1/chats') {
      return response({
        items: [
          { chat_id: 'oc_forbidden_group', chat_mode: 'group', name: '受限研发群' },
          { chat_id: 'oc_readable_group', chat_mode: 'group', name: '可读项目群' },
          { chat_id: 'oc_readable_p2p', chat_mode: 'p2p', name: '测试同事' },
        ],
        has_more: false,
      });
    }
    if (url.pathname === '/open-apis/im/v1/messages/mget') {
      const ids = url.searchParams.getAll('message_ids');
      const readable = [
        wire('om_grp_ok', 'oc_readable_group', '群聊可读消息', now + 5000),
        wire('om_p2p_ok', 'oc_readable_p2p', '单聊可读消息', now + 5000),
      ];
      return response({ items: readable.filter((m) => ids.includes(m.message_id)) });
    }
    if (url.pathname === '/open-apis/im/v1/messages') {
      const chatId = url.searchParams.get('container_id');
      if (chatId === 'oc_forbidden_group') {
        return Response.json({ code: 230002, msg: 'no permission for this chat' }, { status: 403 });
      }
      if (chatId === 'oc_readable_group') {
        return response({ items: [wire('om_grp_ok', 'oc_readable_group', '群聊可读消息', now + 5000)], has_more: false });
      }
      if (chatId === 'oc_readable_p2p') {
        return response({ items: [wire('om_p2p_ok', 'oc_readable_p2p', '单聊可读消息', now + 5000)], has_more: false });
      }
    }
    if (url.pathname.startsWith('/open-apis/im/v1/chats/')) {
      const id = url.pathname.split('/').pop()!;
      if (id === 'oc_forbidden_group') return Response.json({ code: 230002 }, { status: 403 });
      return response({
        chat_mode: id === 'oc_readable_p2p' ? 'p2p' : 'group',
        name: id === 'oc_readable_p2p' ? '测试同事' : '可读项目群',
      });
    }
    return response({ items: [], has_more: false });
  });
  t.ctx.db.run(
    "UPDATE connections SET can_send_as_self=0,config=json_set(config,'$.scopes',json(?),'$.sendAsSelf',json('false'),'$.sendEnabled',json('false')) WHERE id=?",
    [JSON.stringify(readOnlyScopes), conn],
  );
  for (let i = 0; i < 6; i++) {
    t.ctx.clock.pin(now + 10000 + i * 11000);
    await t.send('POST', '/v1/chat/activity', {});
    await t.ctx.jobs.drain();
  }
  const convList = (await t.get('/v1/conversations?filter=all')).body;
  const channel = convList.channels.find((c: any) => c.connectionId === conn);
  expect(channel.canSendAsSelf).toBe(false);
  expect(channel.coverage.failed).toEqual(
    expect.arrayContaining([expect.objectContaining({ label: '受限研发群', lastErrorCode: 'PERMISSION_DENIED' })]),
  );
  expect(channel.coverage.failed.some((s: any) => s.label === '可读项目群' || s.label === '测试同事')).toBe(false);
  const forbidden = convList.items.find((c: any) => c.title === '受限研发群');
  const readableGroup = convList.items.find((c: any) => c.title === '可读项目群');
  const readableDirect = convList.items.find((c: any) => c.title === '测试同事');
  expect(forbidden).toBeTruthy();
  expect(readableGroup).toBeTruthy();
  expect(readableDirect).toBeTruthy();

  const forbiddenDetail = (await t.get('/v1/conversations/' + forbidden.id)).body;
  expect(forbiddenDetail.permission).toMatchObject({
    canRead: false,
    canSendAsSelf: false,
    reason: '飞书未授予此会话的访问权限',
  });
  expect((await t.get('/v1/conversations/' + readableGroup.id)).body).toMatchObject({
    messages: [expect.objectContaining({ text: '群聊可读消息' })],
    permission: { canRead: true, canSendAsSelf: false },
  });
  expect((await t.get('/v1/conversations/' + readableDirect.id)).body).toMatchObject({
    messages: [expect.objectContaining({ text: '单聊可读消息' })],
    permission: { canRead: true, canSendAsSelf: false },
  });
  expect(t.ctx.db.get("SELECT id FROM main.messages WHERE external_id IN ('om_grp_ok','om_p2p_ok')")).toBeUndefined();
  const {readWorkspace,readEvidenceRecord}=await import('../src/modules/personal-agent/pi-workspace.js');
  const {sourceStatus}=await import('../src/modules/ai/source-access.js');
  const list=readWorkspace(t.ctx,'own_demo',{domain:'conversations',accountId:conn});
  expect(list.sourceRefs?.map(r=>r.id)).toContain(readableGroup.id);
  expect(list.sourceRefs?.map(r=>r.id)).not.toContain(forbidden.id);
  const ref=readWorkspace(t.ctx,'own_demo',{domain:'messages',accountId:conn,conversationId:readableDirect.id}).sourceRefs![0]!;
  expect(sourceStatus(t.ctx,'own_demo',ref)).toBe('readable');
  t.ctx.db.run("UPDATE connections SET config=json_set(config,'$.directRead',json('false')) WHERE id=?",[conn]);
  expect(sourceStatus(t.ctx,'own_demo',ref)).toBe('revoked');
  expect(()=>readEvidenceRecord(t.ctx,'own_demo','/messages/'+readableDirect.id+'?highlightMessage='+ref.id)).toThrow();
  expect(readWorkspace(t.ctx,'own_demo',{domain:'messages',accountId:conn,conversationId:readableGroup.id}).sourceRefs?.length).toBeGreaterThan(0);

});

it('keeps repeated overlapping sync cycles idempotent with zero duplicate messages or double-counted unreads', async () => {
  const { conn, now } = await fixture();
  const arrivedAt = now + 4000;
  const msgs = [
    {
      message_id: 'om_dup_p2p',
      chat_id: 'oc_dup_p2p',
      msg_type: 'text',
      create_time: String(arrivedAt),
      sender: { id: 'ou_peer', sender_type: 'user', sender_name: '单聊联系人' },
      body: { content: JSON.stringify({ text: '重复同步单聊样例' }) },
    },
    {
      message_id: 'om_dup_grp',
      chat_id: 'oc_dup_grp',
      msg_type: 'text',
      create_time: String(arrivedAt),
      sender: { id: 'ou_peer', sender_type: 'user', sender_name: '群聊成员' },
      body: { content: JSON.stringify({ text: '重复同步群聊样例' }) },
    },
  ];
  let searchCalls = 0;
  configureTransport(conn, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      searchCalls++;
      const filter = JSON.parse(String(init?.body)).filter;
      const inRange = Date.parse(filter.time_range.start_time) <= arrivedAt && Date.parse(filter.time_range.end_time) >= arrivedAt;
      if (!inRange) return response({ items: [], has_more: false });
      return response({ items: [{ id: filter.chat_type === 'p2p' ? 'om_dup_p2p' : 'om_dup_grp' }], has_more: false });
    }
    if (url.pathname.endsWith('/mget')) {
      const ids = url.searchParams.getAll('message_ids');
      return response({ items: msgs.filter((m) => ids.includes(m.message_id)) });
    }
    if (url.pathname === '/open-apis/im/v1/messages') {
      const chatId = url.searchParams.get('container_id');
      return response({ items: msgs.filter((m) => m.chat_id === chatId), has_more: false });
    }
    if (url.pathname === '/open-apis/im/v1/chats') {
      return response({
        items: [
          { chat_id: 'oc_dup_p2p', chat_mode: 'p2p', name: '单聊联系人' },
          { chat_id: 'oc_dup_grp', chat_mode: 'group', name: '测试同步群' },
        ],
        has_more: false,
      });
    }
    if (url.pathname.startsWith('/open-apis/im/v1/chats/')) {
      const id = url.pathname.split('/').pop()!;
      return response({ chat_mode: id === 'oc_dup_p2p' ? 'p2p' : 'group', name: id === 'oc_dup_p2p' ? '单聊联系人' : '测试同步群' });
    }
    return response({ items: [], has_more: false });
  });
  // Establish initial_before at `now`, then run repeated overlapping syncs after messages arrive.
  await t.send('POST', '/v1/connections/' + conn + '/sync', {});
  await t.ctx.jobs.drain();
  for (let i = 0; i < 4; i++) {
    t.ctx.clock.pin(now + 10000 + i * 15000);
    const res = i % 2 === 0
      ? await t.send('POST', '/v1/connections/' + conn + '/sync', {})
      : await t.send('POST', '/v1/chat/activity', {});
    expect(res.status).toBeLessThan(300);
    await t.ctx.jobs.drain();
  }
  expect(searchCalls).toBeGreaterThanOrEqual(4);
  expect(t.ctx.db.all("SELECT id FROM messages WHERE external_id='om_dup_p2p'")).toHaveLength(1);
  expect(t.ctx.db.all("SELECT id FROM messages WHERE external_id='om_dup_grp'")).toHaveLength(1);
  expect(t.ctx.db.all("SELECT id FROM conversations WHERE external_id='oc_dup_p2p'")).toHaveLength(1);
  expect(t.ctx.db.all("SELECT id FROM conversations WHERE external_id='oc_dup_grp'")).toHaveLength(1);
  const p2pConv = t.ctx.db.get<{ id: string }>("SELECT id FROM conversations WHERE external_id='oc_dup_p2p'")!;
  const grpConv = t.ctx.db.get<{ id: string }>("SELECT id FROM conversations WHERE external_id='oc_dup_grp'")!;
  expect((await t.get('/v1/conversations/' + p2pConv.id)).body.conversation.unreadCount).toBe(1);
  expect((await t.get('/v1/conversations/' + grpConv.id)).body.conversation.unreadCount).toBe(1);
});

it('caches allowlisted Feishu chat avatars and serves sanitized WebP inline previews for approved group images', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQt3+PFTEMLQkAU6hTQYhU49cAAAAASUVORK5CYII=', 'base64');
  const { owner, conn, now } = await fixture();
  const session = { cookie: 'sh_session=' + createSession(t.ctx, owner, 'cookie', '测试').token };
  const imgMsg = {
    message_id: 'om_img_preview',
    chat_id: 'oc_grp_img',
    msg_type: 'image',
    create_time: String(now - 2000),
    sender: { id: 'ou_peer', sender_type: 'user', sender_name: '飞书成员' },
    body: { content: JSON.stringify({ image_key: 'img_v3_demo' }) },
  };
  let resourceDownloads = 0;
  configureTransport(conn, async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 's1-imfile.feishucdn.com') {
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname.endsWith('/tenant_access_token/internal')) {
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 't_bot' }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname === '/open-apis/im/v1/messages/om_img_preview/resources/img_v3_demo') {
      resourceDownloads++;
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname === '/open-apis/im/v1/chats') {
      return response({
        items: [{ chat_id: 'oc_grp_img', chat_mode: 'group', name: '图片测试群', avatar: 'https://s1-imfile.feishucdn.com/static-resource/v1/avatar.png' }],
        has_more: false,
      });
    }
    if (url.pathname === '/open-apis/im/v1/chats/oc_grp_img') {
      return response({ chat_mode: 'group', name: '图片测试群', avatar: 'https://s1-imfile.feishucdn.com/static-resource/v1/avatar.png' });
    }
    if (url.pathname === '/open-apis/im/v1/messages') {
      const chatId = url.searchParams.get('container_id');
      return response({ items: chatId === 'oc_grp_img' ? [imgMsg] : [], has_more: false });
    }
    if (url.pathname.endsWith('/mget')) {
      return response({ items: [imgMsg] });
    }
    return response({ items: [], has_more: false });
  });
  const baseCfg = t.ctx.feishuConfig()!;
  t.ctx.feishuConfig = () => ({ ...baseCfg, resourceChatIds: ['oc_grp_img'] });

  await t.send('POST', '/v1/connections/' + conn + '/sync', {});
  await t.ctx.jobs.drain();
  t.ctx.clock.pin(now + 15000);
  await t.send('POST', '/v1/connections/' + conn + '/sync', {});
  await t.ctx.jobs.drain();

  const convRow = t.ctx.db.get<{ id: string }>("SELECT id FROM conversations WHERE external_id='oc_grp_img'")!;
  const detail = (await t.get('/v1/conversations/' + convRow.id, session)).body;
  expect(detail.conversation.avatarUrl).toMatch(/^\/v1\/chat\/media\/avatar_.+\?size=thumb$/);
  const avatarRes = await t.app.inject({ url: detail.conversation.avatarUrl, headers: session });
  expect(avatarRes.statusCode).toBe(200);
  expect(avatarRes.headers['content-type']).toBe('image/webp');

  const msg = detail.messages.find((m: { feishuAttachments?: unknown[] }) => m.feishuAttachments?.length);
  expect(msg.parts).toHaveLength(1);
  expect(msg.parts[0]).toMatchObject({ type: 'image', index: 0, status: 'ready' });
  expect(msg.parts[0].thumbnailUrl).toMatch(/\/feishu-attachments\/0\/preview\?size=thumb$/);

  const previewRes = await t.app.inject({ url: msg.parts[0].thumbnailUrl, headers: session });
  expect(previewRes.statusCode).toBe(200);
  expect(previewRes.headers['content-type']).toBe('image/webp');
  expect(previewRes.rawPayload.toString('ascii', 8, 12)).toBe('WEBP');
  expect(resourceDownloads).toBe(1);

  // Second conversation load uses the cached /v1/chat/media/:id URL with stored dimensions.
  const cachedDetail = (await t.get('/v1/conversations/' + convRow.id, session)).body;
  const cachedMsg = cachedDetail.messages.find((m: { id: string }) => m.id === msg.id);
  expect(cachedMsg.parts[0].url).toMatch(/^\/v1\/chat\/media\/cimg_/);
  expect(cachedMsg.parts[0].width).toBe(8);
  expect((await t.app.inject({ url: cachedMsg.parts[0].thumbnailUrl, headers: session })).statusCode).toBe(200);
  expect(resourceDownloads).toBe(1);
});
