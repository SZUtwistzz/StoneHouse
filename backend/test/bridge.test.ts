import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupFeishuAccountStore } from '../src/modules/feishu/accounts.js';
import { setupFeishuChatStore } from '../src/modules/feishu/sync.js';
import { approveSecondaryQqPrivateReplies, edgeTiming, summarizeQqObservation, sweepEdges } from '../src/modules/bridge/service.js';
import { setupEdgeChatStore } from '../src/modules/bridge/store.js';
import type { ConnectionRow } from '../src/modules/connections/repo.js';
import { saveHeader } from '../src/modules/mail/store.js';
import { makeApp, type TestApp } from './helpers.js';

/**
 * 国内边缘节点（广州）↔ 工作台。The fake edge below plays both the Guangzhou agent and the
 * chat platform behind it, and records every message the platform actually received, so each
 * case can assert local rows and real deliveries together.
 */

let t: TestApp;
let folder: string;
let seq = 0;
const cmid = () => `cmid-edge-${Date.now()}-${++seq}`;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const timing = { ...edgeTiming };

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'sh-edge-'));
  t = await makeApp({}, { dbPath: join(folder, 'system.db') });
  // Same order as the cloud entry point: private chat volume first, then each store on it.
  t.ctx.db.attachChatStorage(join(folder, 'chat.db'));
  setupFeishuChatStore(t.ctx.db);
  setupFeishuAccountStore(t.ctx.db);
  setupEdgeChatStore(t.ctx.db);
  Object.assign(edgeTiming, { pickupMs: 300, sendWaitMs: 600, lookupWaitMs: 400 });
});
afterEach(async () => {
  Object.assign(edgeTiming, timing);
  await t.close();
  rmSync(folder, { recursive: true, force: true });
});

interface Command {
  id: string;
  kind: 'send' | 'lookup';
  channel: 'qq' | 'wechat';
  payload: { conversationExternalId: string; clientMessageId: string; text: string; sentAfter?: string };
}

function fakeEdge(token: string) {
  const auth = { authorization: `Bearer ${token}` };
  const deliveries: { channel: string; conversation: string; text: string; id: string }[] = [];
  const edge = {
    deliveries,
    async poll(waitMs = 0): Promise<Command[]> {
      const r = await t.get(`/v1/bridge/commands?waitMs=${waitMs}`, auth);
      if (r.status !== 200) throw new Error(`poll ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.commands;
    },
    async next(kind: Command['kind']): Promise<Command> {
      for (let i = 0; i < 50; i++) {
        const found = (await edge.poll(50)).find((c) => c.kind === kind);
        if (found) return found;
      }
      throw new Error(`no ${kind} command`);
    },
    /** The platform receives the message and answers with its id. */
    deliver(cmd: Command) {
      const id = `plat-${deliveries.length + 1}`;
      deliveries.push({ channel: cmd.channel, conversation: cmd.payload.conversationExternalId, text: cmd.payload.text, id });
      return id;
    },
    result: (id: string, body: unknown) => t.send('POST', `/v1/bridge/commands/${id}/result`, body, auth),
    inbound: (items: unknown[]) => t.send('POST', '/v1/bridge/inbound', { items }, auth),
    status: (channels: unknown[]) => t.send('POST', '/v1/bridge/status', { channels }, auth),
  };
  return edge;
}

async function setupEdge(observationDays = 0) {
  const created = await t.send('POST', '/v1/bridge/edges', { name: '广州节点', channels: ['qq', 'wechat'], observationDays });
  expect(created.status).toBe(201);
  const edgeId = created.body.id as string;
  const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
  expect(issued.status).toBe(201);
  const edge = fakeEdge(issued.body.token);
  await edge.poll(0);
  await edge.status([
    { channel: 'qq', state: 'online', accountLabel: '杨斯宇的 QQ' },
    { channel: 'wechat', state: 'online' },
  ]);
  const conns = Object.fromEntries(
    (created.body.connections as { channel: string; id: string }[]).map((c) => [c.channel, c.id]),
  ) as Record<'qq' | 'wechat', string>;
  return { edgeId, edge, conns };
}

const inMsg = (over: Record<string, unknown> = {}) => ({
  channel: 'qq',
  conversation: { externalId: '10001', title: '罗晨浩', chatType: 'direct' },
  externalId: 'q-1',
  direction: 'in',
  authorName: '罗晨浩',
  text: '实验报告今晚交吗？',
  sentAt: iso(),
  ...over,
});

const convByExternal = (connId: string, ext: string) =>
  t.ctx.db.get<{ id: string; needs_attention: number; unread_count: number }>(
    'SELECT id, needs_attention, unread_count FROM conversations WHERE connection_id = ? AND external_id = ?',
    [connId, ext],
  )!;
const outRows = (convId: string) =>
  t.ctx.db.all<{ id: string; status: string; client_message_id: string | null; external_id: string | null }>(
    `SELECT id, status, client_message_id, external_id FROM messages WHERE conversation_id = ? AND direction = 'out' ORDER BY created_at`,
    [convId],
  );
const enableSend = (connId: string) => t.send('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: true });
const send = (convId: string, text: string, draftVersion = 0) =>
  t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: cmid(), text, draftVersion });

async function conversationReady(conns: Record<'qq' | 'wechat', string>, edge: ReturnType<typeof fakeEdge>) {
  await edge.inbound([inMsg()]);
  await enableSend(conns.qq);
  return convByExternal(conns.qq, '10001').id;
}

describe('国内节点接入与令牌', () => {
  it('creates read-only QQ and 微信 connections and shows the token exactly once', async () => {
    const created = await t.send('POST', '/v1/bridge/edges', { channels: ['qq', 'wechat'] });
    expect(created.status).toBe(201);
    expect(created.body.connections.map((c: any) => [c.channel, c.status, c.canRead, c.canSendAsSelf])).toEqual([
      ['qq', 'unverified', true, false],
      ['wechat', 'unverified', true, false],
    ]);
    const key = { 'idempotency-key': 'edge-token-issue-0001' };
    const first = await t.send('POST', `/v1/bridge/edges/${created.body.id}/token`, undefined, key);
    expect(first.status).toBe(201);
    expect(first.body.token).toMatch(/^she_/);
    const replay = await t.send('POST', `/v1/bridge/edges/${created.body.id}/token`, undefined, key);
    expect(replay.status).toBe(200);
    expect(replay.body.token).toBeNull();
    const stored = t.ctx.db.all<{ response_body: string }>('SELECT response_body FROM idempotency_keys');
    expect(stored.some((r) => r.response_body.includes(first.body.token))).toBe(false);

    expect((await t.get('/v1/bridge/commands?waitMs=0', { authorization: 'Bearer she_wrong' })).status).toBe(401);
    expect((await t.get('/v1/bridge/commands?waitMs=0', { authorization: `Bearer ${first.body.token}` })).status).toBe(200);
    const again = await t.send('POST', '/v1/bridge/edges', { channels: ['qq'] });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('EDGE_CHANNEL_EXISTS');
  });

  it('keeps sending off during the observation period, then allows it once online', async () => {
    const { conns } = await setupEdge(7);
    const early = await enableSend(conns.qq);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('EDGE_OBSERVATION_PERIOD');
    const { conns: open } = await (async () => {
      await t.send('POST', `/v1/bridge/edges/${(await t.get('/v1/bridge/edges')).body.items[0].id}/revoke`);
      return setupEdge(0);
    })();
    expect((await enableSend(open.qq)).body.canSendAsSelf).toBe(true);
    expect((await enableSend(open.wechat)).body.canSendAsSelf).toBe(true);
  });
});

describe('QQ 大号独立只读', () => {
  const role = { qqAccountRole: 'main_read_only' };
  const createMain = () => t.send('POST', '/v1/bridge/edges', { channels: ['qq'], ...role });

  it('keeps the existing QQ channel, requires the matching receiver and isolates bindings and cursors', async () => {
    const secondary = await setupEdge();
    const main = await createMain();
    expect(main.status).toBe(201);
    expect(main.body.connections[0]).toMatchObject({
      ...role, canRead: true, canSendAsSelf: false,
      readScope: '私聊、各群直接 @ 大号、指定群全部消息', replyScope: '仅接收消息',
    });
    expect((await createMain()).status).toBe(409);
    expect((await t.send('POST', '/v1/bridge/edges', { channels: ['qq'] })).status).toBe(409);
    const credentials = async (id: string) => ({
      authorization: 'Bearer ' + (await t.send('POST', '/v1/bridge/edges/' + id + '/token')).body.token,
    });
    const secondaryAuth = await credentials(secondary.edgeId);
    const mainAuth = await credentials(main.body.id);
    const root = '/v1/bridge/';
    const handshake = (auth: typeof mainAuth, accountId: string, fields = {}) =>
      t.send('POST', root + 'qq/recovery', { accountId, gap: 'restart', ...fields }, auth);
    const inbound = (auth: typeof mainAuth, fields = {}) =>
      t.send('POST', root + 'inbound', { items: [inMsg({ sentAt: iso(Date.now() + 1000) })], ...fields }, auth);
    expect((await handshake(secondaryAuth, '100001', role)).status).toBe(409);
    expect((await handshake(secondaryAuth, '100002')).status).toBe(200);
    expect((await handshake(mainAuth, '100001')).status).toBe(409);
    expect((await inbound(mainAuth, role)).status).toBe(409);
    expect((await handshake(mainAuth, '100002', role)).status).toBe(409);
    expect((await handshake(mainAuth, '100001', role)).body).toMatchObject({ ...role, scopes: [] });
    expect((await inbound(mainAuth, { qqAccountId: '100001' })).status).toBe(409);
    expect((await inbound(mainAuth, { ...role, qqAccountId: '100001' })).body.accepted).toBe(1);
    expect((await handshake(secondaryAuth, '100002')).body.scopes).toEqual([]);
    expect((await inbound(secondaryAuth, { qqAccountId: '100002' })).body.accepted).toBe(1);
    const smallThread = convByExternal(secondary.conns.qq, '10001').id;
    const mainThread = convByExternal(main.body.connections[0].id, '10001').id;
    expect(smallThread).not.toBe(mainThread);
    const conversations = (await t.get('/v1/conversations?filter=all')).body.items;
    expect(conversations.find((c: { id: string }) => c.id === smallThread)).toMatchObject({ connectionLabel: 'QQ' });
    expect(conversations.find((c: { id: string }) => c.id === mainThread)).toMatchObject({ connectionLabel: 'QQ 大号' });
    const perm = await enableSend(main.body.connections[0].id);
    expect(perm.status).toBe(403);
    expect(perm.body.error.code).toBe('CHANNEL_READ_ONLY');
    expect((await enableSend(secondary.conns.qq)).body.canSendAsSelf).toBe(true);
  });

  it('allows the original secondary role to be created after the main role, and only QQ in the main role', async () => {
    expect((await t.send('POST', '/v1/bridge/edges', { channels: ['qq', 'wechat'], ...role })).status).toBe(400);
    expect((await createMain()).status).toBe(201);
    expect((await t.send('POST', '/v1/bridge/edges', { channels: ['qq'] })).status).toBe(201);
  });
});

describe('收消息', () => {
  it.each(['qq', 'wechat'] as const)('keeps 100 ordinary %s group messages in chat and admits one explicit self mention once', async (channel) => {
    const { edgeId, conns } = await setupEdge();
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };
    const account = channel === 'qq' ? { qqAccountId: '99999' } : {};
    if (channel === 'qq') {
      expect((await t.send('POST', '/v1/bridge/qq/recovery', { accountId: '99999', gap: 'restart' }, auth)).status).toBe(200);
    }
    const push = (items: unknown[]) => t.send('POST', '/v1/bridge/inbound', { ...account, items }, auth);
    const totalPending = async () => (await t.get('/v1/inbox?status=pending')).body.counts.pending;
    const initialCount = await totalPending();
    const pending = async () => (await t.get('/v1/inbox?status=pending')).body.items.filter(
      (item: any) => item.source.connectionId === conns[channel]);
    const room = channel === 'qq' ? '20002' : '20002@chatroom';
    const group = { externalId: room, chatType: 'group', title: '合成群' };
    const message = (id: string, extra = {}) => inMsg({ channel, externalId: id, conversation: group,
      text: '合成文字 @我', sentAt: iso(Date.now() + 2000), ...extra });
    const rollout = Date.now() + 1000;
    t.ctx.db.run("UPDATE schema_migrations SET applied_at=? WHERE id='015_priority_inbox'", [rollout]);
    expect((await push([message('pre-rollout', { directMention: true, sentAt: iso(rollout - 1),
      conversation: { externalId: '10002', chatType: 'direct', title: '历史私聊' } })])).body.accepted).toBe(1);
    expect(await totalPending()).toBe(initialCount);
    const ordinary = Array.from({ length: 100 }, (_, i) => message(String(i), i === 0 ? { mentionsMe: true } : {}));
    expect((await push(ordinary)).body).toMatchObject({ accepted: 100, duplicates: 0, rejected: [] });
    const conversation = convByExternal(conns[channel], room);
    expect(conversation.unread_count).toBe(100);
    expect(t.ctx.db.get('SELECT COUNT(*) AS count FROM messages WHERE conversation_id=?', [conversation.id])).toEqual({ count: 100 });
    expect(await pending()).toHaveLength(0);
    expect(await totalPending()).toBe(initialCount);

    const mail = t.ctx.db.get<ConnectionRow>("SELECT * FROM connections WHERE provider='gmail'")!;
    const header = { externalId: 'synthetic-new-mail', fromName: '合成发件人', fromEmail: 'test@example.invalid',
      subject: '新的合成邮件', preview: '合成摘要', receivedAt: Math.max(t.ctx.clock.now(), mail.created_at + 1),
      unread: true, attachments: [] };
    t.ctx.db.tx(() => { saveHeader(t.ctx, mail, header); saveHeader(t.ctx, mail, header); });
    const direct = message('explicit', { directMention: true, mentionsMe: true });
    expect((await push([direct, direct])).body).toMatchObject({ accepted: 1, duplicates: 1, rejected: [] });
    const original = t.ctx.db.get<{ id: string }>('SELECT id FROM messages WHERE conversation_id=? AND external_id=?', [conversation.id, 'explicit'])!;
    expect(await pending()).toMatchObject([{ bodyPreview: '打开原会话查看。', source: { messageId: original.id, conversationId: conversation.id } }]);
    expect(await totalPending()).toBe(initialCount + 2);
    expect(convByExternal(conns[channel], room).unread_count).toBe(101);

    const events = [message('dm', { conversation: { externalId: '10001', chatType: 'direct', title: '合成私聊' } }),
      message('own', { direction: 'out', directMention: true })];
    if (channel === 'qq') events.push(message('backfill', { directMention: true, historyBackfill: true }));
    expect((await push(events)).body.accepted).toBe(events.length);
    expect(await pending()).toHaveLength(1);
    const recall = message('recall', { recallOf: 'explicit' });
    expect((await push([recall, recall])).body).toMatchObject({ accepted: 1, duplicates: 1 });
    expect(await pending()).toHaveLength(0);
    expect(await totalPending()).toBe(initialCount + 1);
  });

  it('creates the conversation, deduplicates replays, and keeps two accounts apart', async () => {
    const { edge, conns } = await setupEdge();
    const first = await edge.inbound([inMsg(), inMsg({ externalId: 'q-2', text: '@杨斯宇 记得带U盘', mentionsMe: true })]);
    expect(first.body).toMatchObject({ accepted: 2, duplicates: 0 });
    const replay = await edge.inbound([inMsg()]);
    expect(replay.body).toMatchObject({ accepted: 0, duplicates: 1 });
    // Same conversation and message ids on the other channel are different messages.
    const other = await edge.inbound([inMsg({ channel: 'wechat' })]);
    expect(other.body.accepted).toBe(1);

    const list = await t.get('/v1/conversations?filter=all');
    const qq = list.body.items.find((c: any) => c.channel === 'qq' && c.title === '罗晨浩');
    expect(qq).not.toHaveProperty('connectionLabel');
    expect(qq).toMatchObject({ unreadCount: 2, mentionsMe: true, needsAttention: true, canSendAsSelf: false });
    expect(list.body.items.filter((c: any) => c.title === '罗晨浩')).toHaveLength(2);
    expect(list.body.channels.find((c: any) => c.connectionId === conns.qq)).toMatchObject({ status: 'ok', accountLabel: '杨斯宇的 QQ' });
  });

  it.each(['direct','group'])('opens the %s chat on the latest 30 and reads 80 live messages through a stable receipt', async (chatType) => {
    const { conns, edge } = await setupEdge();
    const time = iso();
    const item = (index: number, extra = {}) => inMsg({ externalId: String(index), text: String(index), sentAt: time,
      conversation: { externalId: '10001', chatType, title: '未读定位' }, ...extra });
    expect((await edge.inbound([item(0, { direction: 'out' }), ...Array.from({ length: 80 }, (_, i) => item(i+1)),
      item(20), item(90, { historyBackfill: true })])).body).toMatchObject({accepted:82,duplicates:1});
    const { id } = convByExternal(conns.qq,'10001');
    const url = `/v1/conversations/${id}`;
    const opened = (await t.get(url + '?limit=30')).body;
    expect(opened.conversation.unreadCount).toBe(80);
    expect(opened.messages.map((m: {text:string}) => m.text)).toEqual([...Array.from({length:29},(_,i)=>String(i+52)),'90']);
    expect(opened.olderCursor).toBe(opened.messages[0].id);
    expect(opened.newerCursor).toBeNull();
    const { firstMessageId, throughMessageId } = opened.unreadBoundary;
    const from = url + '?limit=30&fromMessageId=' + firstMessageId + '&unreadThroughMessageId=' + throughMessageId;
    // Same platform timestamp, later local arrival. The first receipt must preserve its mention.
    expect((await edge.inbound([item(81,{mentionsMe:true})])).body.accepted).toBe(1);
    expect((await t.send('POST',url+'/read',{throughMessageId})).body).toEqual({unreadCount:1});
    expect((await t.send('POST',url+'/read',{throughMessageId})).body).toEqual({unreadCount:1});
    const marked = (await t.get(url)).body;
    expect(marked.conversation.mentionsMe).toBe(true);
    expect(marked.unreadBoundary.firstMessageId).toBe(marked.messages.at(-1).id);
    const jumped = (await t.get(from)).body;
    expect(jumped.resolvedUnreadMessageId).toBe(firstMessageId);
    expect(jumped.messages.map((m:{text:string})=>m.text)).toEqual(Array.from({length:30},(_,i)=>String(i+1)));
    const next = (await t.get(url+'?limit=30&afterMessageId='+jumped.newerCursor)).body;
    expect(next.messages.map((m:{text:string})=>m.text)).toEqual(Array.from({length:30},(_,i)=>String(i+31)));
    const tail = (await t.get(url+'?limit=30&afterMessageId='+next.newerCursor)).body;
    expect(tail.newerCursor).toBeNull();
    expect(tail.messages.at(-1).text).toBe('81');
    expect((await t.get(url+'?limit=3&beforeMessageId='+next.olderCursor)).body.messages.map((m:{text:string})=>m.text)).toEqual(['28','29','30']);
    expect((await t.get(url+'?limit=3&highlightMessage='+jumped.messages[2].id)).body.messages.at(-1).text).toBe('3');
    await edge.inbound([item(91,{recallOf:'1'})]);
    const fallback = (await t.get(from)).body;
    expect(fallback.resolvedUnreadMessageId).toBe(jumped.messages[1].id);
    expect(fallback.messages[0].text).toBe('2');
    await edge.inbound(Array.from({length:79}, (_,i)=>item(i+100,{recallOf:String(i+2)})));
    expect((await t.get(from)).body).toMatchObject({messages:[],resolvedUnreadMessageId:null,olderCursor:null,newerCursor:null});
    expect((await t.send('POST',url+'/read')).body).toEqual({unreadCount:0});
    expect((await t.get(url)).body.unreadBoundary).toBeNull();
  });

  it('resolves an out-of-order first unread within the captured insertion range and enforces a revoked QQ read grant', async () => {
    const { conns, edge } = await setupEdge();
    const start = Date.now();
    const item = (id: number, offset: number, fields = {}) =>
      inMsg({ externalId: String(id), sentAt: iso(start + offset), text: String(id), ...fields });
    await edge.inbound([item(10,10),item(5,5)]);
    const { id } = convByExternal(conns.qq,'10001');
    const url = '/v1/conversations/'+id;
    const opened = (await t.get(url)).body;
    const { firstMessageId, firstArrivalMessageId, throughMessageId } = opened.unreadBoundary;
    expect(firstMessageId).toBe(opened.messages[0].id);
    expect(firstArrivalMessageId).toBe(opened.messages[1].id);
    await edge.inbound([item(11,6)]);
    expect((await t.send('POST',url+'/read',{throughMessageId})).body).toEqual({unreadCount:1});
    await edge.inbound([item(99,20,{recallOf:'5'})]);
    const jump = url+'?fromMessageId='+firstMessageId+'&unreadThroughMessageId='+throughMessageId+
      '&unreadFirstArrivalMessageId='+firstArrivalMessageId;
    expect((await t.get(jump)).body.resolvedUnreadMessageId).toBe(firstArrivalMessageId);
    t.ctx.db.run('UPDATE connections SET can_read=0 WHERE id=?',[conns.qq]);
    expect((await t.get(url)).status).toBe(404);
    expect((await t.get(jump)).status).toBe(404);
    expect((await t.get('/v1/messages/'+firstMessageId)).status).toBe(404);
    expect((await t.send('POST',url+'/read',{throughMessageId})).status).toBe(404);
    expect((await t.get('/v1/conversations?filter=all')).body.items.map((c:{id:string})=>c.id)).not.toContain(id);
  });

  it('acknowledges an old count without guessing its origin, verifies chat ownership and preserves a concurrent arrival', async () => {
    const { conns, edge } = await setupEdge();
    await edge.inbound([inMsg()]);
    const { id } = convByExternal(conns.qq,'10001');
    const url = '/v1/conversations/'+id;
    // A database created by the previous version has no per-message unread facts.
    t.ctx.db.run('DELETE FROM chat_data.qq_message_reads WHERE conversation_id=?', [id]);
    const opened = (await t.get(url)).body;
    expect(opened).toMatchObject({ unreadBoundary:null, readThroughMessageId:opened.messages[0].id });
    expect(opened.conversation.unreadCount).toBe(1);
    await edge.inbound([inMsg({externalId:'later',mentionsMe:true})]);
    expect((await t.get(url)).body.unreadBoundary).toBeNull();
    const wrongChat = (await t.get('/v1/conversations/conv_mom')).body.messages[0].id;
    expect((await t.get(url+'?fromMessageId='+wrongChat)).status).toBe(404);
    expect((await t.send('POST',url+'/read',{throughMessageId:wrongChat})).status).toBe(404);
    expect((await t.send('POST',url+'/read',{throughMessageId:opened.readThroughMessageId})).body).toEqual({unreadCount:1});
    const remaining = (await t.get(url)).body;
    expect(remaining.unreadBoundary.firstMessageId).toBe(remaining.messages[1].id);
    expect(remaining.conversation.mentionsMe).toBe(true);
    await edge.inbound([inMsg({externalId:'recall-later',recallOf:'later'})]);
    expect((await t.get(url)).body).toMatchObject({conversation:{unreadCount:0,mentionsMe:false},unreadBoundary:null});
  });

  it('a reply written on the phone clears 待回复 without unread noise', async () => {
    const { edge, conns } = await setupEdge();
    await edge.inbound([inMsg()]);
    await edge.inbound([inMsg({ externalId: 'q-9', direction: 'out', authorName: '我', text: '今晚交' })]);
    const conv = convByExternal(conns.qq, '10001');
    expect(conv).toMatchObject({ needs_attention: 0, unread_count: 0 });
    expect(outRows(conv.id)).toMatchObject([{ status: 'sent', client_message_id: null, external_id: 'q-9' }]);
  });

  it('keeps private text off the system disk', async () => {
    const { edge, conns } = await setupEdge();
    const marker = 'synthetic-edge-private-7731';
    await edge.inbound([inMsg({ text: marker })]);
    const convId = await conversationReady(conns, edge);
    await send(convId, `${marker}-reply`);
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await sending;
    expect(edge.deliveries.map((d) => d.text)).toEqual([`${marker}-reply`]);
    t.ctx.db.raw.exec('PRAGMA main.wal_checkpoint(TRUNCATE)');
    for (const f of ['system.db', 'system.db-wal']) {
      const path = join(folder, f);
      if (existsSync(path)) expect(readFileSync(path).includes(Buffer.from(marker))).toBe(false);
    }
  });
});

describe('本人发送', () => {
  it('one logical send reaches the platform once, clears the draft and records the receipt', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    await t.send('PUT', `/v1/conversations/${convId}/draft`, { text: '今晚 10 点前交', baseVersion: 0 }, { 'if-match': '0' });
    const id = cmid();
    const accepted = await t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: id, text: '今晚 10 点前交', draftVersion: 1 });
    expect(accepted.status).toBe(201);
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    expect(cmd).toMatchObject({ channel: 'qq', payload: { conversationExternalId: '10001', chatType: 'direct', clientMessageId: id, text: '今晚 10 点前交' } });
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await sending;
    // The platform echoes our own message back; it must merge, not duplicate.
    const echo = await edge.inbound([inMsg({ externalId: 'plat-1', direction: 'out', authorName: '我', text: '今晚 10 点前交' })]);
    expect(echo.body).toMatchObject({ accepted: 0, duplicates: 1 });
    // Double tap with the same clientMessageId.
    const again = await t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: id, text: '今晚 10 点前交', draftVersion: 1 });
    expect(again.status).toBe(200);
    await t.ctx.jobs.drain();
    expect(edge.deliveries).toHaveLength(1);
    expect(outRows(convId)).toMatchObject([{ status: 'sent', external_id: 'plat-1' }]);
    expect((await t.get(`/v1/conversations/${convId}`)).body.draft.text).toBe('');
  });

  it('edge offline: fails before anything leaves, with its own reason', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?', [Date.now() - 10 * 60_000]);
    const r = await send(convId, '在吗');
    await t.ctx.jobs.drain();
    const m = (await t.get(`/v1/messages/${r.body.id}`)).body;
    expect(m).toMatchObject({ status: 'failed', canRetry: true, failure: { code: 'BRIDGE_OFFLINE' } });
    expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.edge_commands WHERE kind='send'")!.n).toBe(0);
    expect(edge.deliveries).toHaveLength(0);
  });

  it('edge alive but never takes the command: cancelled, definitely not sent', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    const r = await send(convId, '收到');
    await t.ctx.jobs.drain(); // nobody polls
    expect((await t.get(`/v1/messages/${r.body.id}`)).body).toMatchObject({ status: 'failed', failure: { code: 'BRIDGE_OFFLINE' } });
    expect(await edge.poll(0)).toEqual([]); // the cancelled command is never handed out later
    expect(edge.deliveries).toHaveLength(0);
  });

  it('receipt lost after delivery: pending, then the late receipt confirms it without a resend', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    const r = await send(convId, '好的');
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    const platformId = edge.deliver(cmd); // delivered, but the answer is late
    await sending;
    const pending = (await t.get(`/v1/messages/${r.body.id}`)).body;
    expect(pending).toMatchObject({ status: 'pending_confirmation', canReconcile: true, canRetry: false });
    expect((await t.send('POST', `/v1/messages/${r.body.id}/retry`)).status).toBe(409);
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: platformId, at: iso() });
    expect((await t.get(`/v1/messages/${r.body.id}`)).body.status).toBe('sent');
    await t.ctx.jobs.drain({ asOf: Date.now() + 60_000 });
    expect(edge.deliveries).toHaveLength(1);
    expect(outRows(convId)).toHaveLength(1);
  });

  it('outcome unknown: the lookup asks the edge to check the original conversation', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    const r = await send(convId, '我到了');
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send'); // edge crashes before delivering
    await sending;
    expect((await t.get(`/v1/messages/${r.body.id}`)).body.status).toBe('pending_confirmation');
    const reconciling = t.ctx.jobs.drain({ asOf: Date.now() + 5_000 });
    const lookup = await edge.next('lookup');
    expect(lookup.payload).toMatchObject({ conversationExternalId: '10001', text: '我到了' });
    await edge.result(lookup.id, { outcome: 'not_delivered' });
    await reconciling;
    const failed = (await t.get(`/v1/messages/${r.body.id}`)).body;
    expect(failed).toMatchObject({ status: 'failed', canRetry: true, failure: { code: 'NOT_DELIVERED' } });
    // The edge's late answer for the abandoned command is recorded but changes nothing.
    expect((await edge.result(cmd.id, { outcome: 'rejected', code: 'X' })).status).toBe(200);
    expect((await t.get(`/v1/messages/${r.body.id}`)).body.status).toBe('failed');
    expect(edge.deliveries).toHaveLength(0);
  });

  it('an echo arriving before the receipt confirms the pending bubble', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    const r = await send(convId, '一会见');
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    const platformId = edge.deliver(cmd);
    const echo = await edge.inbound([inMsg({ externalId: platformId, direction: 'out', authorName: '我', text: '一会见' })]);
    expect(echo.body.matchedSends).toBe(1);
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: platformId, at: iso() });
    await sending;
    expect(outRows(convId)).toMatchObject([{ id: r.body.id, status: 'sent', external_id: platformId }]);
  });

  it('the same words typed on the phone are not taken as the receipt of an untaken send', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    const r = await send(convId, '好');
    const phone = await edge.inbound([inMsg({ externalId: 'phone-1', direction: 'out', authorName: '我', text: '好' })]);
    expect(phone.body).toMatchObject({ accepted: 1, matchedSends: 0 });
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await sending;
    expect(outRows(convId)).toHaveLength(2);
    expect(outRows(convId).find((m) => m.id === r.body.id)).toMatchObject({ status: 'sent', external_id: 'plat-1' });
    expect(edge.deliveries).toHaveLength(1);
  });

  it('a risk signal stops sending on that channel only', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    await edge.inbound([inMsg({ channel: 'wechat' })]);
    await enableSend(conns.wechat);
    const r = await send(convId, '测试');
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'rejected', code: 'RISK_CONTROL', message: '账号存在异常，请在手机上验证', retryable: false, riskSignal: true });
    await sending;
    expect((await t.get(`/v1/messages/${r.body.id}`)).body).toMatchObject({ status: 'failed', canRetry: false, failure: { code: 'RISK_SIGNAL' } });
    const qq = (await t.get(`/v1/connections/${conns.qq}`)).body;
    expect(qq).toMatchObject({ status: 'error', lastErrorCode: 'RISK_SIGNAL', canSendAsSelf: false });
    expect((await t.get(`/v1/connections/${conns.wechat}`)).body.canSendAsSelf).toBe(true);
    // Coming back online does not silently re-enable sending.
    await edge.status([{ channel: 'qq', state: 'online' }]);
    expect((await t.get(`/v1/connections/${conns.qq}`)).body).toMatchObject({ status: 'ok', canSendAsSelf: false });
  });

  it('sending too fast is held locally', async () => {
    const { edge, conns } = await setupEdge();
    const convId = await conversationReady(conns, edge);
    await send(convId, '第一条', 0);
    const second = await send(convId, '第二条', 1);
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await sending;
    expect((await t.get(`/v1/messages/${second.body.id}`)).body).toMatchObject({ status: 'failed', failure: { code: 'RATE_LIMITED' } });
    expect(edge.deliveries.map((d) => d.text)).toEqual(['第一条']);
  });
});

describe('离线与停用', () => {
  it('a silent edge is shown offline and recovers on the next poll', async () => {
    const { edge, conns } = await setupEdge();
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?', [Date.now() - 5 * 60_000]);
    expect(sweepEdges(t.ctx)).toBe(2);
    expect((await t.get(`/v1/connections/${conns.qq}`)).body).toMatchObject({ status: 'error', lastErrorCode: 'EDGE_OFFLINE' });
    expect((await t.get('/v1/bridge/edges')).body.items[0]).toMatchObject({ online: false });
    await edge.poll(0);
    expect((await t.get(`/v1/connections/${conns.qq}`)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
  });

  it('revoke: token stops working, pending commands are void, both channels disconnect', async () => {
    const { edgeId, edge, conns } = await setupEdge();
    const revoked = await t.send('POST', `/v1/bridge/edges/${edgeId}/revoke`);
    expect(revoked.body).toMatchObject({ revoked: true, online: false });
    expect(revoked.body.connections.map((c: any) => [c.status, c.canSendAsSelf])).toEqual([
      ['disconnected', false],
      ['disconnected', false],
    ]);
    await expect(edge.poll(0)).rejects.toThrow('401');
    expect((await enableSend(conns.qq)).status).toBe(409);
  });
});

describe('QQ 只读中断恢复', () => {
  it('restarts after tunnel loss and replays only newer rows for the bound account and known chats', async () => {
    const { edgeId, conns } = await setupEdge();
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const { createAgent } = await import(new URL('../../deploy/edge/agent.mjs', import.meta.url).href);
    let tunnel = true;
    let login = 99999;
    const now = Math.ceil(Date.now() / 1000) + 1;
    const event = (id: number, time: number, user = 10001) => ({
      post_type: 'message', self_id: 99999, user_id: user, target_id: user === 99999 ? 10001 : 99999,
      message_type: 'private', message_id: id, time, sender: { nickname: '测试' }, message: '合成消息 ' + id,
    });
    const history = [event(1, now - 600), event(2, now), event(3, now + 1), event(4, now + 2, 99999)];
    const actions: string[] = [];
    const onebot = { connected: true, async call(action: string, params: {user_id?: number}) {
      actions.push(action);
      if (action === 'get_login_info') return { status: 'ok', data: { user_id: login } };
      if (action === 'get_status') return { status: 'ok', data: { online: true } };
      expect(action).toBe('get_friend_msg_history');
      expect(params.user_id).toBe(10001);
      return { status: 'ok', data: { messages: [...history].reverse() } };
    } };
    const make = () => createAgent({ server: 'http://localhost', token: issued.body.token, accountId: '99999', onebot,
      fetchImpl: async (url: string, opts: {body: string; headers: Record<string,string>}) => {
        if (!tunnel) throw Error('synthetic tunnel down');
        const r = await t.send('POST', new URL(url).pathname, JSON.parse(opts.body), opts.headers);
        return Response.json(r.body, { status: r.status });
      },
    });
    let agent = make();
    await agent.checkLogin();
    agent.onEvent(history[1]);
    await agent.flushOnce();
    tunnel = false;
    agent.onEvent(history[2]);
    await expect(agent.flushOnce()).rejects.toThrow();
    expect(agent.queue).toHaveLength(1);
    agent = make(); // empty RAM, existing Singapore DB + QQ history
    await agent.checkLogin();
    tunnel = true;
    await agent.checkLogin();
    await agent.flushOnce();
    agent.onEvent(history[3]);
    await agent.flushOnce();
    const rows = () => t.ctx.db.all<{external_id:string;direction:string}>(
      'SELECT external_id,direction FROM chat_data.messages WHERE connection_id=? ORDER BY rowid', [conns.qq]);
    expect(rows()).toEqual([{ external_id: '2', direction: 'in' }, { external_id: '3', direction: 'in' }, { external_id: '4', direction: 'out' }]);
    expect(convByExternal(conns.qq, '10001').needs_attention).toBe(0);
    expect(actions.filter(a => a.includes('history'))).toHaveLength(1);
    const remote = () => t.get(`/v1/connections/${conns.qq}`);
    expect((await remote()).body.note).toMatch(/首次.*手机 QQ/);
    history.splice(0, history.length, event(7, now + 7)); // endpoint no longer contains the stored anchor
    agent = make();
    await agent.checkLogin();
    await agent.flushOnce();
    expect((await remote()).body.note).toMatch(/历史窗口/);
    login = 88888;
    agent = make();
    await agent.checkLogin();
    agent.onEvent({ ...event(8, now + 8), self_id: login });
    await agent.flushOnce();
    expect(rows().map(r => r.external_id)).toEqual(['2','3','4','7']);
    expect(actions.some(a => a.startsWith('send') || a.includes('_list'))).toBe(false);
  });
});


it('recovers a tunnel-queued QQ message after SIGKILL and a clean Node process', async () => {
  const { edgeId, conns } = await setupEdge();
  const { body } = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
  const server = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const init = { action: 'init', server, token: body.token, time: Math.ceil(Date.now()/1000) };
  const worker = () => fork(fileURLToPath(new URL('./fixtures/qq-recovery-process.mjs', import.meta.url)),
    [], { execArgv: [], stdio: ['ignore','ignore','ignore','ipc'] });
  const call = async (proc: ChildProcess, message: object) => {
    const answer = once(proc, 'message', { signal: AbortSignal.timeout(4000) });
    proc.send(message);
    return (await answer)[0];
  };
  let child = worker();
  try {
    expect(await call(child, init)).toMatchObject({ok: true, queued: 0});
    await call(child, {action: 'event', id: 1});
    expect(await call(child, {action: 'flush'})).toMatchObject({ok: true, queued: 0});
    await call(child, {action: 'disconnect'});
    await call(child, {action: 'event', id: 2});
    expect(await call(child, {action: 'flush'})).toEqual({ok: false, queued: 1});
    const exit = once(child, 'exit');
    child.kill('SIGKILL');
    await exit;
    child = worker();
    expect(await call(child, init)).toEqual({ok: true, queued: 0});
    expect(await call(child, {action: 'flush'})).toEqual({ok: true, queued: 0});
    await call(child, {action: 'event', id: 2});
    expect(await call(child, {action: 'flush'})).toEqual({ok: true, queued: 0});
    expect(t.ctx.db.all('SELECT external_id, COUNT(*) AS copies FROM messages WHERE connection_id=? GROUP BY external_id ORDER BY external_id',
      [conns.qq])).toEqual([{external_id: '1', copies: 1}, {external_id: '2', copies: 1}]);
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
});

it('isolates QQ history cursors by edge and pinned identity, bounds scope, and preserves concrete gaps across reconnects', async () => {
  const { edgeId, conns } = await setupEdge();
  const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
  const auth = {authorization: 'Bearer ' + issued.body.token};
  const recovery = (accountId = '99999', gap = 'restart') =>
    t.send('POST','/v1/bridge/qq/recovery', {accountId, gap}, auth);
  const push = (items: unknown[], qqAccountId?: string) => t.send('POST','/v1/bridge/inbound',{items, qqAccountId},auth);
  const verify = (accountId = '99999') => t.send('POST','/v1/bridge/qq/recovery/verify', {accountId}, auth);
  expect((await verify()).status).toBe(409);
  await push([inMsg({ externalId: 'legacy' })]);
  expect((await recovery()).body.scopes).toEqual([]); // old cache has no proven account binding
  expect((await verify()).body).toEqual({ verified: true });
  expect((await verify('88888')).status).toBe(409);
  expect((await recovery('88888')).status).toBe(409);
  const unsigned = await push([inMsg()]);
  expect(unsigned.status).toBe(409);
  expect(unsigned.body.error.code).toBe('QQ_ACCOUNT_MISMATCH');
  expect((await push([inMsg()], '88888')).body.rejected[0].code).toBe('QQ_ACCOUNT_MISMATCH');
  expect((await push([inMsg({ sentAt: iso(0) })], '99999')).body.rejected[0].code).toBe('BEFORE_CONNECTION');
  for (let i = 1; i <= 33; i++) {
    const msg = inMsg({conversation: {externalId: String(10000+i),title: '合成',chatType: 'direct'}});
    expect((await push([msg], '99999')).body.accepted).toBe(1);
  }
  const capped = await recovery();
  expect(capped.body.scopes).toHaveLength(32);
  expect(capped.body.truncated).toBe(true);
  await recovery('99999','window');
  await recovery();
  const conn = await t.get(`/v1/connections/${conns.qq}`);
  expect(conn.body.note).toMatch(/补读上限/);
  expect(conn.body.note).toMatch(/历史窗口/);
  expect(conn.body.canSendAsSelf).toBe(false);
  const messages = await t.get('/v1/conversations');
  expect(messages.body.channels.find((ch: {connectionId: string}) => ch.connectionId === conns.qq).historyNote).toBe(conn.body.note);
  await t.send('POST',`/v1/bridge/edges/${edgeId}/revoke`);
  expect((await recovery()).status).toBe(401);
  const second = await setupEdge();
  const issued2 = await t.send('POST', `/v1/bridge/edges/${second.edgeId}/token`);
  expect((await t.send('POST','/v1/bridge/qq/recovery',{accountId:'88888',gap:'restart'},
    {authorization:'Bearer '+issued2.body.token})).body.scopes).toEqual([]);
  expect(t.ctx.db.get("SELECT 1 FROM main.sqlite_master WHERE name='qq_recovery_cursors'")).toBeUndefined();
});

describe('个人微信脱敏只读桥接与 QQ 并存隔离', () => {
  const wxMsg = (over: Record<string, unknown> = {}) => ({
    channel: 'wechat',
    conversation: { externalId: 'wxid_synth_peer_01', title: '测试联系人甲', chatType: 'direct' },
    externalId: 'wx-msg-1001',
    direction: 'in',
    authorName: '测试联系人甲',
    text: '脱敏微信私聊样例：请确认明天会议时间',
    sentAt: iso(),
    ...over,
  });

  it('deduplicates replays, keeps different WeChat conversations and accounts apart, and handles group @我 & phone self-replies', async () => {
    const { edgeId, edge, conns } = await setupEdge(7);

    // 1. Direct + group (@我) + media placeholder inbound, plus replay deduplication.
    const directItem = wxMsg();
    const groupItem = wxMsg({
      conversation: { externalId: '90001@chatroom', title: '脱敏项目群', chatType: 'group' },
      externalId: 'wx-msg-1001', // same message id in a DIFFERENT conversation must not dedupe
      authorName: '群成员乙',
      text: '@我 [图片] 请核对方案草稿',
      mentionsMe: true,
    });
    const first = await edge.inbound([directItem, groupItem]);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ accepted: 2, duplicates: 0, matchedSends: 0, rejected: [] });

    const replay = await edge.inbound([directItem, groupItem]);
    expect(replay.body).toEqual({ accepted: 0, duplicates: 2, matchedSends: 0, rejected: [] });

    const directConv = convByExternal(conns.wechat, 'wxid_synth_peer_01');
    const groupConv = convByExternal(conns.wechat, '90001@chatroom');
    expect(directConv.id).not.toBe(groupConv.id);
    expect(directConv).toMatchObject({ unread_count: 1, needs_attention: 1 });
    expect(groupConv).toMatchObject({ unread_count: 1, needs_attention: 1 });

    // 2. Phone self-reply clears 待回复 and deduplicates on replay.
    const phoneReply = wxMsg({
      externalId: 'wx-out-2001',
      direction: 'out',
      authorName: '我',
      text: '已收到，明天上午确认',
    });
    expect((await edge.inbound([phoneReply])).body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
    expect((await edge.inbound([phoneReply])).body).toEqual({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] });
    expect(convByExternal(conns.wechat, 'wxid_synth_peer_01')).toMatchObject({ unread_count: 0, needs_attention: 0 });

    // 3. Read-only observation period keeps sending locked on WeChat.
    const trySend = await enableSend(conns.wechat);
    expect(trySend.status).toBe(409);
    expect(trySend.body.error.code).toBe('EDGE_OBSERVATION_PERIOD');

    // 4. Revoking the first edge and onboarding a second WeChat account keeps same externalIds isolated.
    await t.send('POST', `/v1/bridge/edges/${edgeId}/revoke`);
    const created2 = await t.send('POST', '/v1/bridge/edges', { name: '广州节点-测试号2', channels: ['wechat'], observationDays: 7 });
    expect(created2.status).toBe(201);
    const issued2 = await t.send('POST', `/v1/bridge/edges/${created2.body.id}/token`);
    const edge2 = fakeEdge(issued2.body.token);
    await edge2.poll(0);
    await edge2.status([{ channel: 'wechat', state: 'online', accountLabel: '脱敏测试微信2' }]);
    const conn2Id = (created2.body.connections as { id: string }[])[0]!.id;

    const secondAccount = await edge2.inbound([wxMsg({ text: '第二个微信账号的同编号消息' })]);
    expect(secondAccount.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
    const conv2 = convByExternal(conn2Id, 'wxid_synth_peer_01');
    expect(conv2.id).not.toBe(directConv.id);
    const msgs1 = await t.get(`/v1/conversations/${directConv.id}`);
    const msgs2 = await t.get(`/v1/conversations/${conv2.id}`);
    expect(msgs1.body.messages.map((m: { text: string }) => m.text)).toEqual([
      '脱敏微信私聊样例：请确认明天会议时间',
      '已收到，明天上午确认',
    ]);
    expect(msgs2.body.messages.map((m: { text: string }) => m.text)).toEqual(['第二个微信账号的同编号消息']);
  });

  it('keeps WeChat isolated from bound QQ on the same edge, preserves cached reads across disconnect/risk/revoke, and leaves QQ operational', async () => {
    const { edgeId, conns } = await setupEdge(7);
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };
    const push = (items: unknown[], qqAccountId?: string) => t.send('POST', '/v1/bridge/inbound', { items, qqAccountId }, auth);

    // Bind QQ account (mirrors Guangzhou QQ read-only production binding).
    expect((await t.send('POST', '/v1/bridge/qq/recovery', { accountId: '99999', gap: 'restart' }, auth)).status).toBe(200);
    const now = Date.now() + 1000;

    // WeChat-only inbound succeeds without qqAccountId and never mutates QQ recovery cursors.
    const wxBatch = await push([
      wxMsg({
        conversation: { externalId: '10001', title: '同名微信会话', chatType: 'direct' },
        externalId: 'shared-ext-1',
        text: '微信渠道独立消息',
        sentAt: iso(now),
      }),
    ]);
    expect(wxBatch.status).toBe(200);
    expect(wxBatch.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
    expect(t.ctx.db.all('SELECT * FROM chat_data.qq_recovery_cursors WHERE connection_id = ?', [conns.qq])).toEqual([]);

    // QQ inbound with the exact same conversation externalId & message externalId remains separate and still enforces qqAccountId.
    const unsignedQq = await push([inMsg({ externalId: 'shared-ext-1', sentAt: iso(now) })]);
    expect(unsignedQq.status).toBe(409);
    expect(unsignedQq.body.error.code).toBe('QQ_ACCOUNT_MISMATCH');

    const qqBatch = await push([inMsg({ externalId: 'shared-ext-1', text: 'QQ 渠道独立消息', sentAt: iso(now) })], '99999');
    expect(qqBatch.status).toBe(200);
    expect(qqBatch.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
    expect(t.ctx.db.all('SELECT * FROM chat_data.qq_recovery_cursors WHERE connection_id = ?', [conns.qq])).toHaveLength(1);

    // Mixed batch with wrong qqAccountId rejects only QQ while accepting WeChat.
    const mixed = await push(
      [
        wxMsg({ externalId: 'wx-mixed-1', text: '混合批次中的微信消息', sentAt: iso(now + 1000) }),
        inMsg({ externalId: 'qq-mixed-1', text: '错误QQ号应被拒绝', sentAt: iso(now + 1000) }),
      ],
      '88888',
    );
    expect(mixed.status).toBe(200);
    expect(mixed.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [{ index: 1, code: 'QQ_ACCOUNT_MISMATCH' }] });

    const wxConv = convByExternal(conns.wechat, '10001');
    const qqConv = convByExternal(conns.qq, '10001');
    expect(wxConv.id).not.toBe(qqConv.id);

    // WeChat logged_out / risk does NOT affect QQ; cached WeChat messages stay readable.
    await t.send('POST', '/v1/bridge/status', { channels: [{ channel: 'wechat', state: 'risk', detail: '模拟风控信号' }] }, auth);
    expect((await t.get(`/v1/connections/${conns.wechat}`)).body).toMatchObject({ status: 'error', lastErrorCode: 'RISK_SIGNAL', canSendAsSelf: false });
    expect((await t.get(`/v1/connections/${conns.qq}`)).body).toMatchObject({ status: 'ok', lastErrorCode: null });

    const qqAfterWxRisk = await push([inMsg({ externalId: 'qq-after-wx-risk', text: '微信风控后 QQ 仍正常收信', sentAt: iso(now + 2000) })], '99999');
    expect(qqAfterWxRisk.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });

    // Edge silent/offline keeps cached WeChat and QQ messages readable.
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?', [Date.now() - 5 * 60_000]);
    expect(sweepEdges(t.ctx)).toBeGreaterThanOrEqual(1);
    const cachedWx = await t.get(`/v1/conversations/${wxConv.id}`);
    expect(cachedWx.status).toBe(200);
    expect(cachedWx.body.messages.map((m: { text: string }) => m.text)).toEqual(['微信渠道独立消息']);
    expect(cachedWx.body.permission.canSendAsSelf).toBe(false);

    // After revoke, inbound is rejected with 401 while cached WeChat messages remain readable.
    await t.send('POST', `/v1/bridge/edges/${edgeId}/revoke`);
    expect((await push([wxMsg({ externalId: 'wx-after-revoke' })])).status).toBe(401);
    expect((await t.get(`/v1/conversations/${wxConv.id}`)).body.messages).toHaveLength(1);
    expect((await t.get(`/v1/conversations/${qqConv.id}`)).body.messages).toHaveLength(2);
  });

  it('rejects WeChat inbound cleanly on a QQ-only edge without affecting QQ', async () => {
    const created = await t.send('POST', '/v1/bridge/edges', { name: '广州 QQ 专用节点', channels: ['qq'], observationDays: 7 });
    expect(created.status).toBe(201);
    const issued = await t.send('POST', `/v1/bridge/edges/${created.body.id}/token`);
    const edge = fakeEdge(issued.body.token);
    await edge.poll(0);
    await edge.status([{ channel: 'qq', state: 'online', accountLabel: '脱敏 QQ 小号' }]);

    const r = await edge.inbound([
      wxMsg({ externalId: 'wx-unconfigured' }),
      inMsg({ externalId: 'qq-only-ok', text: 'QQ 专用节点正常接收' }),
    ]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      accepted: 1,
      duplicates: 0,
      matchedSends: 0,
      rejected: [{ index: 0, code: 'CHANNEL_NOT_CONFIGURED' }],
    });
  });
});

describe('QQ 小号 iPhone / 桌面只读收信、双入口转待办回源与观察期核对', () => {
  it('converges /messages and /inbox task conversion on the same QQ message, separates two messages in one chat, and keeps phone self-replies out of pending inbox', async () => {
    const { edgeId, conns } = await setupEdge(7);
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };
    const push = (items: unknown[], qqAccountId = '99999') =>
      t.send('POST', '/v1/bridge/inbound', { items, qqAccountId }, auth);

    expect((await t.send('POST', '/v1/bridge/qq/recovery', { accountId: '99999', gap: 'restart' }, auth)).status).toBe(200);
    const baseMs = Date.now() + 2_000;
    const directMarkerA = 'synthetic-qq-iphone-direct-A-8811';
    const directMarkerB = 'synthetic-qq-iphone-direct-B-8812';
    const groupMarker = 'synthetic-qq-iphone-group-at-8813';
    const replyMarker = 'synthetic-qq-iphone-phone-reply-8814';

    // A private explicit mention, an ordinary private message and a group explicit mention.
    const batch1 = await push([
      inMsg({
        externalId: 'qq-dm-1',
        directMention: true,
        text: `私聊测试1 ${directMarkerA}`,
        sentAt: iso(baseMs),
      }),
      inMsg({
        externalId: 'qq-dm-2',
        text: `私聊测试2 ${directMarkerB}`,
        sentAt: iso(baseMs + 1_000),
      }),
      inMsg({
        conversation: { externalId: '20002', title: '智能网络与计算群', chatType: 'group' },
        externalId: 'qq-grp-1',
        authorName: '课程助教',
        text: `@我 群内提及测试 ${groupMarker}`,
        directMention: true,
        mentionsMe: true,
        sentAt: iso(baseMs + 2_000),
      }),
    ]);
    expect(batch1.status).toBe(200);
    expect(batch1.body).toEqual({ accepted: 3, duplicates: 0, matchedSends: 0, rejected: [] });

    // 2. Duplicate replay creates neither duplicate messages nor duplicate inbox items.
    const replay = await push([
      inMsg({ externalId: 'qq-dm-1', text: `私聊测试1 ${directMarkerA}`, sentAt: iso(baseMs) }),
      inMsg({
        conversation: { externalId: '20002', title: '智能网络与计算群', chatType: 'group' },
        externalId: 'qq-grp-1',
        authorName: '课程助教',
        text: `@我 群内提及测试 ${groupMarker}`,
        directMention: true,
        mentionsMe: true,
        sentAt: iso(baseMs + 2_000),
      }),
    ]);
    expect(replay.body).toEqual({ accepted: 0, duplicates: 2, matchedSends: 0, rejected: [] });

    const directConv = convByExternal(conns.qq, '10001');
    const groupConv = convByExternal(conns.qq, '20002');
    const directDetail = (await t.get(`/v1/conversations/${directConv.id}`)).body;
    const groupDetail = (await t.get(`/v1/conversations/${groupConv.id}`)).body;
    expect(directDetail.permission).toMatchObject({ canRead: true, canSendAsSelf: false });
    expect(groupDetail.conversation).toMatchObject({ mentionsMe: true, unreadCount: 1, needsAttention: true, canSendAsSelf: false });

    const dmMsg1 = directDetail.messages.find((m: any) => m.text.includes(directMarkerA));
    const dmMsg2 = directDetail.messages.find((m: any) => m.text.includes(directMarkerB));
    const grpMsg1 = groupDetail.messages[0];
    expect(dmMsg1.mine).toBe(false);
    expect(dmMsg2.mine).toBe(false);
    expect(grpMsg1.mine).toBe(false);

    // Only the explicit mentions appear in the inbox with neutral previews and exact deep links.
    const pendingInbox = (await t.get('/v1/inbox?status=pending')).body.items.filter(
      (i: any) => i.source.connectionId === conns.qq,
    );
    expect(pendingInbox).toHaveLength(2);
    const inboxDm1 = pendingInbox.find((i: any) => i.source.messageId === dmMsg1.id);
    const inboxDm2 = pendingInbox.find((i: any) => i.source.messageId === dmMsg2.id);
    const inboxGrp1 = pendingInbox.find((i: any) => i.source.messageId === grpMsg1.id);
    expect(inboxDm1.source.href).toBe(`/messages/${directConv.id}?highlightMessage=${dmMsg1.id}`);
    expect(inboxDm2).toBeUndefined();
    expect(inboxGrp1.source.href).toBe(`/messages/${groupConv.id}?highlightMessage=${grpMsg1.id}`);
    expect(inboxGrp1.title).toContain('@我');

    // 4. Converting the same QQ message from /messages and from /inbox yields the exact same task (both orders).
    const fromMessagesFirst = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'message', id: dmMsg1.id },
    });
    expect(fromMessagesFirst.status).toBe(201);
    expect(fromMessagesFirst.body.created).toBe(true);
    const fromInboxSecond = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'inbox', id: inboxDm1.id },
    });
    expect(fromInboxSecond.status).toBe(200);
    expect(fromInboxSecond.body.created).toBe(false);
    expect(fromInboxSecond.body.task.id).toBe(fromMessagesFirst.body.task.id);
    expect(fromInboxSecond.body.task.source).toMatchObject({
      type: 'message',
      connectionId: conns.qq,
      conversationId: directConv.id,
      messageId: dmMsg1.id,
      label: 'QQ原消息',
      href: `/messages/${directConv.id}?highlightMessage=${dmMsg1.id}`,
    });

    const fromInboxFirst = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'inbox', id: inboxGrp1.id },
    });
    expect(fromInboxFirst.status).toBe(201);
    const fromMessagesSecond = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'message', id: grpMsg1.id },
    });
    expect(fromMessagesSecond.status).toBe(200);
    expect(fromMessagesSecond.body.task.id).toBe(fromInboxFirst.body.task.id);
    expect(fromMessagesSecond.body.task.source.href).toBe(`/messages/${groupConv.id}?highlightMessage=${grpMsg1.id}`);

    // 5. Two different QQ messages in the same conversation yield two distinct tasks, each pointing to its own bubble.
    const secondDmTask = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'message', id: dmMsg2.id },
    });
    expect(secondDmTask.status).toBe(201);
    expect(secondDmTask.body.task.id).not.toBe(fromMessagesFirst.body.task.id);
    expect(secondDmTask.body.task.source.href).toBe(`/messages/${directConv.id}?highlightMessage=${dmMsg2.id}`);

    // Navigating back to each task's source href locates the exact bubble in the conversation thread.
    const located1 = await t.get(`/v1/conversations/${directConv.id}?highlightMessage=${dmMsg1.id}`);
    const located2 = await t.get(`/v1/conversations/${directConv.id}?highlightMessage=${dmMsg2.id}`);
    expect(located1.status).toBe(200);
    expect(located2.status).toBe(200);
    expect(located1.body.messages.some((m: any) => m.id === dmMsg1.id)).toBe(true);
    expect(located2.body.messages.some((m: any) => m.id === dmMsg2.id)).toBe(true);

    // 6. Phone QQ manual reply shows as '我' (mine: true, direction: 'out'), clears unread/attention, and adds NO pending inbox item.
    const inboxBeforeReply = (await t.get('/v1/inbox?status=pending')).body.items.filter(
      (i: any) => i.source.connectionId === conns.qq,
    );
    expect(inboxBeforeReply).toHaveLength(0); // all 3 inbound were converted to tasks above

    const phoneReply = await push([
      inMsg({
        externalId: 'qq-dm-reply-1',
        direction: 'out',
        authorName: '我',
        text: `手机QQ手动回复 ${replyMarker}`,
        sentAt: iso(baseMs + 5_000),
      }),
    ]);
    expect(phoneReply.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
    const afterReply = (await t.get(`/v1/conversations/${directConv.id}`)).body;
    const replyBubble = afterReply.messages.find((m: any) => m.text.includes(replyMarker));
    expect(replyBubble).toMatchObject({ direction: 'out', mine: true, authorName: '我', status: 'sent' });
    expect(afterReply.conversation).toMatchObject({
      unreadCount: 0,
      mentionsMe: false,
      needsAttention: false,
      preview: `我：手机QQ手动回复 ${replyMarker}`,
      canSendAsSelf: false,
    });
    const inboxAfterReply = (await t.get('/v1/inbox?status=pending')).body.items.filter(
      (i: any) => i.source.connectionId === conns.qq,
    );
    expect(inboxAfterReply).toHaveLength(0);

    // 7. Read-only enforcement preserves draft when attempting to send from the workbench during observation period.
    await t.send('PUT', `/v1/conversations/${directConv.id}/draft`, { text: '保留草稿测试', baseVersion: 0 }, { 'if-match': '0' });
    const blockedSend = await send(directConv.id, '保留草稿测试', 1);
    expect(blockedSend.status).toBe(403);
    expect(blockedSend.body.error.code).toBe('CHANNEL_READ_ONLY');
    expect((await t.get(`/v1/conversations/${directConv.id}`)).body.draft.text).toBe('保留草稿测试');

    // 8. System disk (system.db) contains zero bytes of QQ private message text.
    t.ctx.db.raw.exec('PRAGMA main.wal_checkpoint(TRUNCATE)');
    for (const f of ['system.db', 'system.db-wal']) {
      const path = join(folder, f);
      if (existsSync(path)) {
        const bytes = readFileSync(path);
        for (const secret of [directMarkerA, directMarkerB, groupMarker, replyMarker]) {
          expect(bytes.includes(Buffer.from(secret))).toBe(false);
        }
      }
    }
  });

  it('summarizes the 7-day QQ observation period (to 2026-11-27 18:27 Beijing time), elapsed vs remaining hours, initial 24h milestone, and interruption gaps', async () => {
    const startMs = Date.parse('2026-11-20T18:27:00+08:00');
    const endMs = Date.parse('2026-11-27T18:27:00+08:00');
    const { edgeId, conns } = await setupEdge(7);
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };

    // Align the connection and edge timestamps with the production baseline (2026-11-20 18:27 -> 2026-11-27 18:27 Beijing time).
    const cfg = JSON.parse(t.ctx.db.get<{ config: string }>('SELECT config FROM connections WHERE id = ?', [conns.qq])!.config);
    cfg.observationEndsAt = endMs;
    t.ctx.db.run('UPDATE connections SET created_at = ?, last_verified_at = ?, config = ? WHERE id = ?', [
      startMs,
      Date.parse('2026-11-21T01:40:00+08:00'),
      JSON.stringify(cfg),
      conns.qq,
    ]);
    await t.send('POST', '/v1/bridge/qq/recovery', { accountId: '99999', gap: 'restart' }, auth);
    t.ctx.db.run('UPDATE chat_data.qq_recovery_accounts SET bound_at = ? WHERE connection_id = ?', [
      Date.parse('2026-11-21T18:28:00+08:00'),
      conns.qq,
    ]);
    await t.send(
      'POST',
      '/v1/bridge/inbound',
      {
        items: [inMsg({ externalId: 'obs-1', sentAt: '2026-11-21T18:29:00+08:00' })],
        qqAccountId: '99999',
      },
      auth,
    );

    const ownerId = t.ctx.db.get<{ owner_id: string }>('SELECT owner_id FROM connections WHERE id = ?', [conns.qq])!.owner_id;

    // At 12h elapsed (2026-11-21 06:27 Beijing time): initial 24h not yet reached.
    const at12h = Date.parse('2026-11-21T06:27:00+08:00');
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?, agent_version = ? WHERE id = ?', [at12h - 5_000, 'edge-0.2.0', edgeId]);
    const summary12h = summarizeQqObservation(t.ctx, ownerId, at12h)!;
    expect(summary12h).toMatchObject({
      connectionId: conns.qq,
      edgeId,
      status: 'ok',
      channelState: 'online',
      canRead: true,
      canSendAsSelf: false,
      edgeOnline: true,
      agentVersion: 'edge-0.2.0',
      observationStartsAt: '2026-11-20T18:27:00+08:00',
      observationEndsAt: '2026-11-27T18:27:00+08:00',
      totalHours: 168,
      elapsedHours: 12,
      remainingHours: 156,
      passedInitial24h: false,
      observationCompleted: false,
      cursorCount: 1,
    });

    // At 27h 48m elapsed (2026-11-21 22:15 Beijing time): passed initial 24h, 140.2h remaining.
    const at27h48m = Date.parse('2026-11-21T22:15:00+08:00');
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ? WHERE id = ?', [at27h48m - 10_000, edgeId]);
    const summary27h = summarizeQqObservation(t.ctx, ownerId, at27h48m)!;
    expect(summary27h).toMatchObject({
      elapsedHours: 27.8,
      remainingHours: 140.2,
      passedInitial24h: true,
      observationCompleted: false,
      canRead: true,
      canSendAsSelf: false,
      edgeOnline: true,
    });

    // At observation end (2026-11-27 18:27 Beijing time): 168h elapsed, 0h remaining.
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ? WHERE id = ?', [endMs - 5_000, edgeId]);
    const summaryDone = summarizeQqObservation(t.ctx, ownerId, endMs)!;
    expect(summaryDone).toMatchObject({
      elapsedHours: 168,
      remainingHours: 0,
      passedInitial24h: true,
      observationCompleted: true,
      canSendAsSelf: false,
    });
  });
});

describe('QQ 本人发送会话范围隔离与全链路门禁', () => {
  const groupInMsg = (over: Record<string, unknown> = {}) =>
    inMsg({
      conversation: { externalId: '20002', title: '合成测试群', chatType: 'group' },
      externalId: 'q-grp-1',
      authorName: '群友甲',
      text: '群里测试一下',
      ...over,
    });

  it('enforces direct-only vs group scope on both server and edge, preserving drafts on refusal', async () => {
    const { edgeId, edge, conns } = await setupEdge(0);
    await edge.inbound([inMsg(), groupInMsg()]);
    const directConvId = convByExternal(conns.qq, '10001').id;
    const groupConvId = convByExternal(conns.qq, '20002').id;

    // Empty scope array is refused when enabling self-send.
    const emptyScope = await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, { canSendAsSelf: true, allowedSendKinds: [] });
    expect(emptyScope.status).toBe(400);

    // Enable direct-only sending.
    const directOnly = await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct'],
    });
    expect(directOnly.status).toBe(200);
    expect(directOnly.body).toMatchObject({ canSendAsSelf: true, replyScope: '仅私聊（仅已有会话）' });

    const edgeView = (await t.get(`/v1/bridge/edges/${edgeId}`)).body;
    expect(edgeView.connections.find((c: any) => c.channel === 'qq').allowedSendKinds).toEqual(['direct']);

    // Direct conversation is sendable; group conversation is blocked with clear reason.
    expect((await t.get(`/v1/conversations/${directConvId}`)).body.permission).toMatchObject({ canSendAsSelf: true, reason: null });
    expect((await t.get(`/v1/conversations/${groupConvId}`)).body.permission).toMatchObject({
      canSendAsSelf: false,
      reason: 'QQ当前未获准在群聊以本人身份回复',
    });

    // Save a draft in the group conversation; attempting to send must return 403 SEND_SCOPE_NOT_ALLOWED and keep the draft.
    await t.send('PUT', `/v1/conversations/${groupConvId}/draft`, { text: '群聊草稿保留测试', baseVersion: 0 }, { 'if-match': '0' });
    const blockedGroup = await send(groupConvId, '群聊草稿保留测试', 1);
    expect(blockedGroup.status).toBe(403);
    expect(blockedGroup.body.error.code).toBe('SEND_SCOPE_NOT_ALLOWED');
    expect((await t.get(`/v1/conversations/${groupConvId}`)).body.draft).toMatchObject({ text: '群聊草稿保留测试', version: 1 });
    expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.edge_commands WHERE kind='send'")!.n).toBe(0);

    // Direct send succeeds and delivers once.
    const directSend = await send(directConvId, '私聊获准测试');
    expect(directSend.status).toBe(201);
    const directDrain = t.ctx.jobs.drain();
    const directCmd = await edge.next('send');
    expect(directCmd.payload).toMatchObject({ conversationExternalId: '10001', chatType: 'direct', text: '私聊获准测试' });
    await edge.result(directCmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(directCmd), at: iso() });
    await directDrain;
    expect((await t.get(`/v1/messages/${directSend.body.id}`)).body.status).toBe('sent');
    expect(edge.deliveries).toHaveLength(1);

    // Dual-side defense: even if server expands to ['direct', 'group'], a direct-only edge agent still refuses group sends.
    const bothScopes = await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct', 'group'],
    });
    expect(bothScopes.status).toBe(200);
    expect(bothScopes.body.replyScope).toBe('私聊与群聊（仅已有会话）');

    const { createAgent } = await import(new URL('../../deploy/edge/agent.mjs', import.meta.url).href);
    const onebotCalls: string[] = [];
    const onebot = {
      connected: true,
      async call(action: string) {
        onebotCalls.push(action);
        if (action === 'get_login_info') return { status: 'ok', data: { user_id: 99999 } };
        if (action === 'get_status') return { status: 'ok', data: { online: true } };
        if (action === 'send_group_msg') return { status: 'ok', retcode: 0, data: { message_id: 88 } };
        return { status: 'ok', data: {} };
      },
    };
    const directOnlyAgent = createAgent({
      server: 'http://localhost',
      token: 'she_unused',
      accountId: '99999',
      allowedSendKinds: ['direct'],
      onebot,
      fetchImpl: async () => Response.json({ ok: true }),
    });
    await directOnlyAgent.checkLogin();

    // Advance rate limit window by using a fresh edge/connection or waiting? Use a separate synthetic command to edge agent directly + server roundtrip.
    const edgeRefusal = await directOnlyAgent.execute({
      id: 'cmd-group-guard',
      kind: 'send',
      channel: 'qq',
      payload: { conversationExternalId: '20002', chatType: 'group', clientMessageId: cmid(), text: '双侧门禁群聊测试' },
    });
    expect(edgeRefusal).toMatchObject({ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', retryable: false });
    expect(onebotCalls).not.toContain('send_group_msg');
  });

  it('blocks in-flight sends when permission is narrowed or revoked before dispatch or pickup', async () => {
    const { edge, conns } = await setupEdge(0);
    await edge.inbound([inMsg(), groupInMsg()]);
    const groupConvId = convByExternal(conns.qq, '20002').id;
    const directConvId = convByExternal(conns.qq, '10001').id;

    // 1. Narrow scope from ['direct', 'group'] to ['direct'] after POST but before dispatchMessage runs.
    await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct', 'group'] });
    const queuedGroup = await send(groupConvId, '撤回群聊权限前入队');
    expect(queuedGroup.status).toBe(201);
    await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/messages/${queuedGroup.body.id}`)).body).toMatchObject({
      status: 'failed',
      canRetry: false,
      failure: { code: 'SEND_SCOPE_NOT_ALLOWED' },
    });
    expect(await edge.poll(0)).toEqual([]);
    expect(edge.deliveries).toHaveLength(0);

    // 2. Disable self-send while a command is already pending in edge_commands: pickCommands must not hand it to the edge.
    const pendingSend = await send(directConvId, '取走前一键关闭');
    expect(pendingSend.status).toBe(201);
    const draining = t.ctx.jobs.drain();
    // Wait briefly for enqueueCommand to insert the pending row, then disable self-send before edge polls.
    for (let i = 0; i < 20; i++) {
      const cnt = t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.edge_commands WHERE kind='send' AND status='pending'")!.n;
      if (cnt > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, { canSendAsSelf: false });
    expect(await edge.poll(0)).toEqual([]);
    await draining;
    expect((await t.get(`/v1/messages/${pendingSend.body.id}`)).body.status).toBe('failed');
    expect(edge.deliveries).toHaveLength(0);
  });

  it('late receipt confirms pending_confirmation without allowing retry and preserves a newer draft', async () => {
    const { edge, conns } = await setupEdge(0);
    const convId = await conversationReady(conns, edge);
    await t.send('PUT', `/v1/conversations/${convId}/draft`, { text: '第一条消息 A', baseVersion: 0 }, { 'if-match': '0' });
    const msgA = await send(convId, '第一条消息 A', 1);
    expect(msgA.status).toBe(201);
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    const platformId = edge.deliver(cmd); // delivered, receipt lost/delayed
    await sending;

    // Outcome unknown -> pending_confirmation, retry forbidden (409).
    expect((await t.get(`/v1/messages/${msgA.body.id}`)).body).toMatchObject({
      status: 'pending_confirmation',
      canRetry: false,
      canReconcile: true,
    });
    expect((await t.send('POST', `/v1/messages/${msgA.body.id}/retry`)).status).toBe(409);

    // User drafts a newer message B (version 2) while A is still pending_confirmation.
    await t.send('PUT', `/v1/conversations/${convId}/draft`, { text: '新草稿 B 必须保留', baseVersion: 1 }, { 'if-match': '1' });

    // Late receipt for A arrives: A becomes sent, newer draft B stays intact.
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: platformId, at: iso() });
    expect((await t.get(`/v1/messages/${msgA.body.id}`)).body.status).toBe('sent');
    expect((await t.get(`/v1/conversations/${convId}`)).body.draft).toMatchObject({ text: '新草稿 B 必须保留', version: 2 });
    expect(edge.deliveries).toHaveLength(1);
  });

  it('delivers exactly once across duplicate clicks, offline failure, and reconnect recovery', async () => {
    const { edge, conns } = await setupEdge(0);
    const convId = await conversationReady(conns, edge);
    const id = cmid();

    // Edge goes offline -> send fails cleanly with BRIDGE_OFFLINE and zero deliveries.
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?', [Date.now() - 10 * 60_000]);
    const first = await t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: id, text: '断线恢复只投递一次', draftVersion: 0 });
    expect(first.status).toBe(201);
    // Duplicate click with the same clientMessageId is idempotent.
    const dup = await t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: id, text: '断线恢复只投递一次', draftVersion: 0 });
    expect(dup.status).toBe(200);
    expect(dup.body.id).toBe(first.body.id);
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/messages/${first.body.id}`)).body).toMatchObject({ status: 'failed', canRetry: true, failure: { code: 'BRIDGE_OFFLINE' } });
    expect(edge.deliveries).toHaveLength(0);

    // Edge reconnects (poll restores liveness) -> explicit retry delivers exactly once.
    await edge.poll(0);
    const retried = await t.send('POST', `/v1/messages/${first.body.id}/retry`);
    expect(retried.status).toBe(200);
    const sending = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await sending;

    // Another duplicate POST with the same clientMessageId after delivery does not re-send.
    const afterDup = await t.send('POST', `/v1/conversations/${convId}/messages`, { clientMessageId: id, text: '断线恢复只投递一次', draftVersion: 0 });
    expect(afterDup.status).toBe(200);
    await t.ctx.jobs.drain();
    expect(edge.deliveries).toHaveLength(1);
    expect(outRows(convId)).toHaveLength(1);
    expect(outRows(convId)[0]).toMatchObject({ status: 'sent', client_message_id: id });
  });

  it('one-click disable of self-send keeps read-only receiving and preserves original draft', async () => {
    const { edgeId, edge, conns } = await setupEdge(0);
    const convId = await conversationReady(conns, edge);
    await t.send('PUT', `/v1/conversations/${convId}/draft`, { text: '停用发送前未发草稿', baseVersion: 0 }, { 'if-match': '0' });

    // One-click disable self-send on the QQ connection.
    const disabled = await t.send('PUT', `/v1/connections/${conns.qq}/permissions`, { canSendAsSelf: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body).toMatchObject({ status: 'ok', canRead: true, canSendAsSelf: false });
    expect((await t.get(`/v1/bridge/edges/${edgeId}`)).body.connections.find((c: any) => c.channel === 'qq').allowedSendKinds).toEqual([]);

    // Sending is now refused, draft stays intact.
    const refused = await send(convId, '停用发送前未发草稿', 1);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('CHANNEL_READ_ONLY');
    expect((await t.get(`/v1/conversations/${convId}`)).body.draft).toMatchObject({ text: '停用发送前未发草稿', version: 1 });

    // Read-only inbound receiving continues working unaffected.
    const incoming = await edge.inbound([inMsg({ externalId: 'q-after-disable', text: '停用发信后仍可收信' })]);
    expect(incoming.body).toMatchObject({ accepted: 1, duplicates: 0, rejected: [] });
    const detail = (await t.get(`/v1/conversations/${convId}`)).body;
    expect(detail.messages.some((m: any) => m.text === '停用发信后仍可收信')).toBe(true);
    expect(detail.permission).toMatchObject({ canRead: true, canSendAsSelf: false });
  });
});

describe('个人微信 · 本人发送隔离状态机与单聊/群聊分别授权', () => {
  const wxDirectMsg = (over: Record<string, unknown> = {}) => ({
    channel: 'wechat',
    conversation: { externalId: 'wxid_synth_dm_01', title: '脱敏微信好友', chatType: 'direct' },
    externalId: 'wx-in-dm-1',
    direction: 'in',
    authorName: '脱敏微信好友',
    text: '微信单聊脱敏入站消息',
    sentAt: iso(),
    ...over,
  });

  const wxGroupMsg = (over: Record<string, unknown> = {}) => ({
    channel: 'wechat',
    conversation: { externalId: '99887766@chatroom', title: '脱敏微信测试群', chatType: 'group' },
    externalId: 'wx-in-grp-1',
    direction: 'in',
    authorName: '群成员乙',
    text: '@我 微信群聊脱敏入站消息',
    mentionsMe: true,
    sentAt: iso(),
    ...over,
  });

  it('enforces direct-only vs group authorization for WeChat, reconciles platform message IDs, and keeps clientMessageId idempotent', async () => {
    const { edgeId, edge, conns } = await setupEdge(0);
    await edge.inbound([wxDirectMsg(), wxGroupMsg()]);
    const dmConvId = convByExternal(conns.wechat, 'wxid_synth_dm_01').id;
    const grpConvId = convByExternal(conns.wechat, '99887766@chatroom').id;

    // Only direct scope authorized on WeChat.
    const directPerm = await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct'],
    });
    expect(directPerm.status).toBe(200);
    expect(directPerm.body).toMatchObject({ canSendAsSelf: true, replyScope: '仅私聊（仅已有会话）' });
    expect((await t.get(`/v1/bridge/edges/${edgeId}`)).body.connections.find((c: any) => c.channel === 'wechat').allowedSendKinds).toEqual([
      'direct',
    ]);

    // Group send is refused with 403 SEND_SCOPE_NOT_ALLOWED and preserves draft with zero commands.
    expect((await t.get(`/v1/conversations/${grpConvId}`)).body.permission).toMatchObject({
      canSendAsSelf: false,
      reason: '微信当前未获准在群聊以本人身份回复',
    });
    await t.send('PUT', `/v1/conversations/${grpConvId}/draft`, { text: '微信群聊草稿保留', baseVersion: 0 }, { 'if-match': '0' });
    const blockedGroup = await send(grpConvId, '微信群聊草稿保留', 1);
    expect(blockedGroup.status).toBe(403);
    expect(blockedGroup.body.error.code).toBe('SEND_SCOPE_NOT_ALLOWED');
    expect((await t.get(`/v1/conversations/${grpConvId}`)).body.draft).toMatchObject({ text: '微信群聊草稿保留', version: 1 });
    expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.edge_commands WHERE kind='send'")!.n).toBe(0);

    // Direct send succeeds with stable clientMessageId and verifiable platform externalMessageId.
    const cid = cmid();
    await t.send('PUT', `/v1/conversations/${dmConvId}/draft`, { text: '微信单聊本人回复测试', baseVersion: 0 }, { 'if-match': '0' });
    const first = await t.send('POST', `/v1/conversations/${dmConvId}/messages`, {
      clientMessageId: cid,
      text: '微信单聊本人回复测试',
      draftVersion: 1,
    });
    expect(first.status).toBe(201);
    const dup = await t.send('POST', `/v1/conversations/${dmConvId}/messages`, {
      clientMessageId: cid,
      text: '微信单聊本人回复测试',
      draftVersion: 1,
    });
    expect(dup.status).toBe(200);
    expect(dup.body.id).toBe(first.body.id);

    const drain = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    expect(cmd.channel).toBe('wechat');
    expect(cmd.payload).toMatchObject({
      conversationExternalId: 'wxid_synth_dm_01',
      chatType: 'direct',
      clientMessageId: cid,
      text: '微信单聊本人回复测试',
    });
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: 'wx_srv_dm_1001', at: iso() });
    await drain;

    const byCid = await t.get(`/v1/conversations/${dmConvId}/messages/${cid}`);
    expect(byCid.status).toBe(200);
    expect(byCid.body).toMatchObject({
      id: first.body.id,
      status: 'sent',
      clientMessageId: cid,
      sourceKey: `msg:wechat:${conns.wechat}:wxid_synth_dm_01:wx_srv_dm_1001`,
    });
    expect((await t.get(`/v1/conversations/${dmConvId}`)).body.draft.text).toBe('');

    // Platform echo with the same verifiable message ID deduplicates cleanly.
    const echo = await edge.inbound([
      wxDirectMsg({ externalId: 'wx_srv_dm_1001', direction: 'out', authorName: '我', text: '微信单聊本人回复测试' }),
    ]);
    expect(echo.body).toMatchObject({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] });
    expect(outRows(dmConvId)).toHaveLength(1);
    expect(outRows(dmConvId)[0]).toMatchObject({ status: 'sent', client_message_id: cid, external_id: 'wx_srv_dm_1001' });
  });

  it('allows WeChat group send only when group scope is granted and intercepts pending commands if scope is revoked before pickup', async () => {
    const { edge, conns } = await setupEdge(0);
    await edge.inbound([wxGroupMsg()]);
    const grpConvId = convByExternal(conns.wechat, '99887766@chatroom').id;

    // Grant both direct and group scopes.
    const granted = await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct', 'group'],
    });
    expect(granted.status).toBe(200);
    expect(granted.body.replyScope).toBe('私聊与群聊（仅已有会话）');

    const cidGrp = cmid();
    const grpSend = await t.send('POST', `/v1/conversations/${grpConvId}/messages`, {
      clientMessageId: cidGrp,
      text: '微信群聊获准本人回复',
      draftVersion: 0,
    });
    expect(grpSend.status).toBe(201);
    const drain = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    expect(cmd.channel).toBe('wechat');
    expect(cmd.payload).toMatchObject({
      conversationExternalId: '99887766@chatroom',
      chatType: 'group',
      clientMessageId: cidGrp,
    });
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: 'wx_srv_grp_2001', at: iso() });
    await drain;

    expect((await t.get(`/v1/messages/${grpSend.body.id}`)).body).toMatchObject({
      status: 'sent',
      clientMessageId: cidGrp,
      sourceKey: `msg:wechat:${conns.wechat}:99887766@chatroom:wx_srv_grp_2001`,
    });

    // Fresh WeChat edge: narrow scope to direct-only while a group send command is pending pickup -> rejected as SEND_SCOPE_NOT_ALLOWED, zero delivery.
    await t.send('POST', `/v1/bridge/edges/${(await t.get('/v1/bridge/edges')).body.items[0].id}/revoke`);
    const next = await setupEdge(0);
    await next.edge.inbound([wxGroupMsg({ externalId: 'wx-in-grp-2' })]);
    const grp2Id = convByExternal(next.conns.wechat, '99887766@chatroom').id;
    await t.send('PUT', `/v1/connections/${next.conns.wechat}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct', 'group'],
    });
    const pendingGrp = await send(grp2Id, '取走前缩窄群聊权限');
    expect(pendingGrp.status).toBe(201);
    const draining = t.ctx.jobs.drain();
    for (let i = 0; i < 20; i++) {
      const cnt = t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.edge_commands WHERE kind='send' AND status='pending'")!.n;
      if (cnt > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.send('PUT', `/v1/connections/${next.conns.wechat}/permissions`, {
      canSendAsSelf: true,
      allowedSendKinds: ['direct'],
    });
    expect(await next.edge.poll(0)).toEqual([]);
    await draining;
    expect((await t.get(`/v1/messages/${pendingGrp.body.id}`)).body).toMatchObject({
      status: 'failed',
      canRetry: false,
      failure: { code: 'SEND_SCOPE_NOT_ALLOWED' },
    });
    expect(next.edge.deliveries).toHaveLength(0);
  });

  it('holds WeChat lost-receipt sends in pending_confirmation without retry, preserves newer draft B on late receipt, and reconciles not_delivered before retry', async () => {
    const { edge, conns } = await setupEdge(0);
    await edge.inbound([wxDirectMsg()]);
    const dmConvId = convByExternal(conns.wechat, 'wxid_synth_dm_01').id;
    await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });

    // Send A from draft v1; edge takes command and delivers, but receipt is lost/delayed.
    await t.send('PUT', `/v1/conversations/${dmConvId}/draft`, { text: '微信消息 A（回执延迟）', baseVersion: 0 }, { 'if-match': '0' });
    const cidA = cmid();
    const msgA = await t.send('POST', `/v1/conversations/${dmConvId}/messages`, {
      clientMessageId: cidA,
      text: '微信消息 A（回执延迟）',
      draftVersion: 1,
    });
    expect(msgA.status).toBe(201);
    const sendingA = t.ctx.jobs.drain();
    const cmdA = await edge.next('send');
    const platformIdA = edge.deliver(cmdA);
    await sendingA;

    expect((await t.get(`/v1/messages/${msgA.body.id}`)).body).toMatchObject({
      status: 'pending_confirmation',
      canRetry: false,
      canReconcile: true,
      clientMessageId: cidA,
    });
    expect((await t.send('POST', `/v1/messages/${msgA.body.id}/retry`)).status).toBe(409);

    // User drafts newer message B (v2) while A is pending_confirmation.
    await t.send('PUT', `/v1/conversations/${dmConvId}/draft`, { text: '微信新草稿 B 必须保留', baseVersion: 1 }, { 'if-match': '1' });

    // Late receipt for A confirms A as sent while preserving draft B intact.
    await edge.result(cmdA.id, { outcome: 'accepted', externalMessageId: platformIdA, at: iso() });
    expect((await t.get(`/v1/messages/${msgA.body.id}`)).body).toMatchObject({
      status: 'sent',
      clientMessageId: cidA,
      sourceKey: `msg:wechat:${conns.wechat}:wxid_synth_dm_01:${platformIdA}`,
    });
    expect((await t.get(`/v1/conversations/${dmConvId}`)).body.draft).toMatchObject({
      text: '微信新草稿 B 必须保留',
      version: 2,
    });
    expect(edge.deliveries).toHaveLength(1);

    // Reconcile flow on a fresh edge: lost receipt -> lookup reports not_delivered -> failed -> retry with same clientMessageId succeeds once.
    await t.send('POST', `/v1/bridge/edges/${(await t.get('/v1/bridge/edges')).body.items[0].id}/revoke`);
    const next = await setupEdge(0);
    await next.edge.inbound([wxDirectMsg({ externalId: 'wx-in-dm-2' })]);
    const dm2Id = convByExternal(next.conns.wechat, 'wxid_synth_dm_01').id;
    await t.send('PUT', `/v1/connections/${next.conns.wechat}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });

    const cidLookup = cmid();
    const msgLookup = await t.send('POST', `/v1/conversations/${dm2Id}/messages`, {
      clientMessageId: cidLookup,
      text: '微信核对未送达后重试',
      draftVersion: 0,
    });
    const sendDrain = t.ctx.jobs.drain();
    await next.edge.next('send'); // picked, never delivered, never answered
    await sendDrain;
    expect((await t.get(`/v1/messages/${msgLookup.body.id}`)).body.status).toBe('pending_confirmation');

    const recPromise = t.send('POST', `/v1/messages/${msgLookup.body.id}/reconcile`);
    const lookupCmd = await next.edge.next('lookup');
    expect(lookupCmd.channel).toBe('wechat');
    expect(lookupCmd.payload.clientMessageId).toBe(cidLookup);
    await next.edge.result(lookupCmd.id, { outcome: 'not_delivered' });
    const rec = await recPromise;
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ status: 'failed', canRetry: true, failure: { code: 'NOT_DELIVERED' } });
    expect(next.edge.deliveries).toHaveLength(0);
  });

  it('retries definite WeChat failure with the same clientMessageId and disables sending on risk signal', async () => {
    const { edge, conns } = await setupEdge(0);
    await edge.inbound([wxDirectMsg()]);
    const dmConvId = convByExternal(conns.wechat, 'wxid_synth_dm_01').id;
    await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });

    // 1. Definite retryable failure (edge offline -> BRIDGE_OFFLINE, 0 deliveries), then reconnect and retry with same clientMessageId.
    const cid = cmid();
    await t.send('PUT', `/v1/conversations/${dmConvId}/draft`, { text: '微信明确失败后原ID重试', baseVersion: 0 }, { 'if-match': '0' });
    t.ctx.db.run('UPDATE chat_edges SET last_poll_at = ?', [Date.now() - 10 * 60_000]);
    const created = await t.send('POST', `/v1/conversations/${dmConvId}/messages`, {
      clientMessageId: cid,
      text: '微信明确失败后原ID重试',
      draftVersion: 1,
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/messages/${created.body.id}`)).body).toMatchObject({
      status: 'failed',
      canRetry: true,
      clientMessageId: cid,
      failure: { code: 'BRIDGE_OFFLINE' },
    });
    expect((await t.get(`/v1/conversations/${dmConvId}`)).body.draft.text).toBe('微信明确失败后原ID重试');

    await edge.poll(0);
    const retried = await t.send('POST', `/v1/messages/${created.body.id}/retry`);
    expect(retried.status).toBe(200);
    const retryDrain = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    expect(cmd.payload.clientMessageId).toBe(cid);
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await retryDrain;
    expect((await t.get(`/v1/messages/${created.body.id}`)).body).toMatchObject({ status: 'sent', clientMessageId: cid });
    expect(edge.deliveries).toHaveLength(1);
    expect(outRows(dmConvId)).toHaveLength(1);

    // 2. Risk signal immediately disables WeChat self-send and blocks retry.
    await t.send('POST', `/v1/bridge/edges/${(await t.get('/v1/bridge/edges')).body.items[0].id}/revoke`);
    const risky = await setupEdge(0);
    await risky.edge.inbound([wxDirectMsg({ externalId: 'wx-in-risk' })]);
    const riskConvId = convByExternal(risky.conns.wechat, 'wxid_synth_dm_01').id;
    await t.send('PUT', `/v1/connections/${risky.conns.wechat}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });
    const riskSend = await send(riskConvId, '触发微信风控测试');
    const riskDrain = t.ctx.jobs.drain();
    const riskCmd = await risky.edge.next('send');
    await risky.edge.result(riskCmd.id, {
      outcome: 'rejected',
      code: 'WECHAT_RISK',
      message: '微信检测到异常登录环境',
      retryable: false,
      riskSignal: true,
    });
    await riskDrain;
    expect((await t.get(`/v1/messages/${riskSend.body.id}`)).body).toMatchObject({
      status: 'failed',
      canRetry: false,
      failure: { code: 'RISK_SIGNAL' },
    });
    expect((await t.get(`/v1/connections/${risky.conns.wechat}`)).body).toMatchObject({
      status: 'error',
      canSendAsSelf: false,
      lastErrorCode: 'RISK_SIGNAL',
    });
    expect((await t.send('POST', `/v1/messages/${riskSend.body.id}/retry`)).status).toBe(403);
  });

  it('one-click disable and revoke keep cached WeChat messages and drafts readable while isolating all text on chat.db', async () => {
    const { edgeId, edge, conns } = await setupEdge(0);
    const inMarker = 'synthetic-wx-send-in-7711';
    const outMarker = 'synthetic-wx-send-out-7712';
    const draftMarker = 'synthetic-wx-send-draft-7713';

    await edge.inbound([wxDirectMsg({ text: `微信单聊原文 ${inMarker}` })]);
    const dmConvId = convByExternal(conns.wechat, 'wxid_synth_dm_01').id;
    await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });

    // Send and confirm one WeChat reply.
    const sentRes = await send(dmConvId, `微信已发正文 ${outMarker}`);
    const drain = t.ctx.jobs.drain();
    const cmd = await edge.next('send');
    await edge.result(cmd.id, { outcome: 'accepted', externalMessageId: edge.deliver(cmd), at: iso() });
    await drain;
    expect((await t.get(`/v1/messages/${sentRes.body.id}`)).body.status).toBe('sent');

    // Save an unsent draft, then one-click disable self-send.
    await t.send('PUT', `/v1/conversations/${dmConvId}/draft`, { text: `微信停用前草稿 ${draftMarker}`, baseVersion: 0 }, { 'if-match': '0' });
    const disabled = await t.send('PUT', `/v1/connections/${conns.wechat}/permissions`, { canSendAsSelf: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body).toMatchObject({ status: 'ok', canRead: true, canSendAsSelf: false });
    expect((await t.get(`/v1/bridge/edges/${edgeId}`)).body.connections.find((c: any) => c.channel === 'wechat').allowedSendKinds).toEqual([]);

    const refused = await send(dmConvId, `微信停用前草稿 ${draftMarker}`, 1);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('CHANNEL_READ_ONLY');
    expect((await t.get(`/v1/conversations/${dmConvId}`)).body.draft.text).toBe(`微信停用前草稿 ${draftMarker}`);

    // Read-only receiving continues after disabling self-send.
    const afterDisable = await edge.inbound([wxDirectMsg({ externalId: 'wx-in-after-disable', text: '微信停用发送后只读继续' })]);
    expect(afterDisable.body).toMatchObject({ accepted: 1, duplicates: 0, rejected: [] });

    // Full edge revoke keeps cached messages and original draft readable.
    await t.send('POST', `/v1/bridge/edges/${edgeId}/revoke`);
    const cached = (await t.get(`/v1/conversations/${dmConvId}`)).body;
    expect(cached.messages.some((m: any) => m.text.includes(inMarker))).toBe(true);
    expect(cached.messages.some((m: any) => m.text.includes(outMarker))).toBe(true);
    expect(cached.draft.text).toBe(`微信停用前草稿 ${draftMarker}`);

    // Strict private volume isolation: zero WeChat body/sent/draft bytes on system.db.
    t.ctx.db.raw.exec('PRAGMA main.wal_checkpoint(TRUNCATE)');
    t.ctx.db.raw.exec('PRAGMA chat_data.wal_checkpoint(TRUNCATE)');
    for (const f of ['system.db', 'system.db-wal']) {
      const p = join(folder, f);
      if (existsSync(p)) {
        const bytes = readFileSync(p);
        for (const secret of [inMarker, outMarker, draftMarker]) {
          expect(bytes.includes(Buffer.from(secret))).toBe(false);
        }
      }
    }
    const chatBytes = readFileSync(join(folder, 'chat.db'));
    for (const secret of [inMarker, outMarker, draftMarker]) {
      expect(chatBytes.includes(Buffer.from(secret))).toBe(true);
    }
  });
});

it('records one private operator grant for the verified secondary QQ while keeping the ordinary observation deadline', async () => {
  const created = await t.send('POST', '/v1/bridge/edges', { name: '隔离小号', channels: ['qq'] });
  const id = created.body.connections[0].id;
  const token = (await t.send('POST', `/v1/bridge/edges/${created.body.id}/token`)).body.token;
  const auth = { authorization: 'Bearer ' + token };
  const edge = fakeEdge(token);
  await edge.poll(0);
  await edge.status([{ channel: 'qq', state: 'online' }]);
  await t.send('POST', '/v1/bridge/qq/recovery', { accountId: '99999', gap: 'restart' }, auth);
  const conn = () => t.ctx.db.get<{ owner_id: string; version: number; can_send_as_self: number; config: string }>(
    'SELECT owner_id, version, can_send_as_self, config FROM connections WHERE id=?', [id])!;
  const original = conn();
  const grant = (account: string) => approveSecondaryQqPrivateReplies(t.ctx, original.owner_id, account);
  expect((await enableSend(id)).status).toBe(409);
  expect(() => grant('99998')).toThrow();
  expect(conn().can_send_as_self).toBe(0);
  grant('99999');
  const allowed = conn();
  expect(allowed.can_send_as_self).toBe(1);
  expect(JSON.parse(allowed.config)).toMatchObject({ allowedSendKinds: ['direct'], sendEnabled: true,
    observationEndsAt: JSON.parse(original.config).observationEndsAt, privateRepliesApprovedAt: expect.any(Number) });
  grant('99999');
  expect(conn().version).toBe(allowed.version);
  expect((await t.send('PUT', `/v1/connections/${id}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['group'] })).status).toBe(409);
  await edge.status([{ channel: 'qq', state: 'risk' }]);
  await edge.status([{ channel: 'qq', state: 'online' }]);
  expect(() => grant('99999')).toThrow();
  expect(conn().can_send_as_self).toBe(0);
});
