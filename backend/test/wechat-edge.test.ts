import { mkdtempSync, readFileSync, rmSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupFeishuAccountStore } from '../src/modules/feishu/accounts.js';
import { setupFeishuChatStore } from '../src/modules/feishu/sync.js';
import { edgeTiming } from '../src/modules/bridge/service.js';
import { setupEdgeChatStore } from '../src/modules/bridge/store.js';
import { makeApp, type TestApp } from './helpers.js';

/**
 * 广州微信节点（deploy/edge/wechat-agent.mjs）。前半部分是纯逻辑：归一化、64 位 ID、发件箱、发送闸门。
 * 后半部分把节点程序接到真实的工作台应用上（fetch → app.inject），模拟驱动扮演微信平台，
 * 每个用例同时断言工作台记录与平台实际收到的消息条数。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const agentUrl: string = new URL('../../deploy/edge/wechat-agent.mjs', import.meta.url).href;
const mockUrl: string = new URL('../../deploy/edge/wechat-drivers/mock.mjs', import.meta.url).href;
const W = (await import(agentUrl)) as any;
const { MockDriver } = (await import(mockUrl)) as any;

const SELF = 'wxid_synth_self';
const PEER = 'wxid_synth_peer';
const ROOM = '20261123@chatroom';
const BIG = '7312345678901234567'; // > 2^53
const sec = (ms = Date.now()) => Math.floor(ms / 1000);
const names = new Map([[PEER, '脱敏好友'], [ROOM, '脱敏测试群'], ['wxid_member', '群成员甲']]);
const norm = (raw: Record<string, unknown>) => W.normalize({ newMsgId: BIG, createTime: sec(), ...raw }, { self: SELF, names });

let dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'sh-wx-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('64 位消息 ID', () => {
  it('keeps newMsgId exact through JSON and refuses already-rounded numbers', () => {
    const parsed = W.parseJsonBig(`{"NewMsgId":${BIG},"MsgType":1,"small":42,"f":1.5,"neg":-9007199254740993}`);
    expect(parsed).toEqual({ NewMsgId: BIG, MsgType: 1, small: 42, f: 1.5, neg: '-9007199254740993' });
    expect(W.msgIdString(BIG)).toBe(BIG);
    expect(W.msgIdString(Number(BIG))).toBeNull(); // 已经失真的 Number 不能再当作 ID
    expect(W.msgIdString(12345)).toBe('12345');
    expect(W.msgIdString(BigInt(BIG))).toBe(BIG);
    expect(W.msgIdString('00123')).toBe('123');
    expect(W.msgIdString('12a')).toBeNull();
  });
});

describe('微信消息归一化', () => {
  it('maps direct, own-from-phone and group messages; parses the sender prefix and @我', () => {
    expect(norm({ msgType: 1, from: PEER, to: SELF, content: '明天几点开会？' })).toMatchObject({
      kind: 'message',
      item: { channel: 'wechat', conversation: { externalId: PEER, title: '脱敏好友', chatType: 'direct' }, externalId: BIG, direction: 'in', authorName: '脱敏好友', text: '明天几点开会？' },
    });
    expect(norm({ msgType: 1, from: SELF, to: PEER, content: '十点' })).toMatchObject({
      kind: 'message', item: { conversation: { externalId: PEER }, direction: 'out', authorName: '我', text: '十点' },
    });
    const g = norm({
      msgType: 1, from: ROOM, to: SELF, content: 'wxid_member:\n@我 交一下实验报告',
      msgSource: `<msgsource><atuserlist><![CDATA[,${SELF}]]></atuserlist></msgsource>`,
    });
    expect(g).toMatchObject({ kind: 'message', item: { conversation: { externalId: ROOM, title: '脱敏测试群', chatType: 'group' }, authorName: '群成员甲', text: '@我 交一下实验报告', mentionsMe: true, directMention: true } });
    expect(norm({ msgType: 1, from: ROOM, to: SELF, content: 'wxid_x:\n全体注意', msgSource: '<msgsource><atuserlist>notify@all</atuserlist></msgsource>' }).item.mentionsMe).toBe(true);
    expect(norm({ msgType: 1, from: ROOM, to: SELF, content: 'wxid_x:\n普通消息' }).item).not.toMatchObject({ mentionsMe: true });
    expect(norm({ msgType: 1, from: ROOM, to: SELF, content: 'wxid_x:\n嗯', senderName: '群昵称乙' }).item.authorName).toBe('群昵称乙');
    expect(norm({ msgType: 1, from: SELF, to: ROOM, content: '我在群里发的' })).toMatchObject({ item: { direction: 'out', authorName: '我', text: '我在群里发的' } });
  });

  it('reads direct mentions from the current message metadata only', () => {
    const list = '<atuserlist>' + SELF + '</atuserlist>';
    const source = (content: string) => '<msgsource>' + content + '</msgsource>';
    const mention = (msgSource: string, extra = {}) => norm({
      msgType: 1, from: ROOM, to: SELF, content: 'wxid_member:\n@我 ' + list, msgSource, ...extra,
    }).item.directMention;
    expect(mention(source('<metadata><extra/></metadata>' + list))).toBe(true);
    expect(mention(source(list), { from: PEER })).toBe(true);
    for (const metadata of ['', '<atuserlist>notify@all</atuserlist>', '<atuserlist>wxid_other</atuserlist>',
      '<refermsg>' + list + '</refermsg>', '<forward>' + list + '</forward>', '<!--' + list + '-->',
      '<![CDATA[' + list + ']]>', '<atuserlist><target>' + SELF + '</target></atuserlist>']) {
      expect(mention(source(metadata))).toBeUndefined();
    }
    expect(mention('', { msgType: 49, content: '<msg><appmsg><refermsg>' + list + '</refermsg></appmsg></msg>' })).toBeUndefined();
    expect(mention(source(list), { from: SELF, to: ROOM })).toBeUndefined();
    expect(mention(source(list), { content: SELF + ':\n@我' })).toBeUndefined();
    expect(mention(source(list), { to: 'wxid_other' })).toBeUndefined();
  });

  it('skips non-personal chats, internal events and malformed input', () => {
    for (const peer of [SELF, 'filehelper', 'weixin', 'gh_abcdef123456', 'abc@openim', 'fmessage']) {
      expect(norm({ msgType: 1, from: peer, to: SELF, content: 'x' }).kind).toBe('skip');
    }
    expect(norm({ msgType: 51, from: PEER, to: SELF, content: '<msg/>' })).toEqual({ kind: 'skip', reason: 'internal' });
    expect(norm({ msgType: 10000, from: PEER, to: SELF, content: '你已添加了对方' })).toEqual({ kind: 'skip', reason: 'system' });
    expect(W.normalize({ newMsgId: 1.5, msgType: 1, from: PEER, to: SELF, content: 'x', createTime: sec() }, { self: SELF, names })).toEqual({ kind: 'skip', reason: 'bad_id' });
    expect(norm({ msgType: 1, from: 'bad id!', to: SELF, content: 'x' })).toEqual({ kind: 'skip', reason: 'bad_peer' });
    expect(norm({ msgType: 1, from: PEER, to: SELF, content: 'x', createTime: 'soon' })).toEqual({ kind: 'skip', reason: 'bad_time' });
  });

  it('turns media and app messages into placeholders without amounts or action links', () => {
    // impeccable-disable-next-line broken-image -- Synthetic WeChat XML, parsed as message data.
    expect(norm({ msgType: 3, from: PEER, to: SELF, content: '<msg><img/></msg>' }).item.text).toBe('[图片]');
    expect(norm({ msgType: 34, from: PEER, to: SELF, content: '' }).item.text).toBe('[语音]');
    expect(norm({ msgType: 47, from: PEER, to: SELF, content: '' }).item.text).toBe('[表情]');
    const app = (type: number, extra = '') => `<msg><appmsg><title>标题 &amp; 说明</title><type>${type}</type>${extra}</appmsg></msg>`;
    expect(norm({ msgType: 49, from: PEER, to: SELF, content: app(5) }).item.text).toBe('[链接] 标题 & 说明');
    expect(norm({ msgType: 49, from: PEER, to: SELF, content: app(6) }).item.text).toBe('[文件] 标题 & 说明');
    expect(norm({ msgType: 49, from: PEER, to: SELF, content: app(2000, '<wcpayinfo><feedesc>¥88.00</feedesc></wcpayinfo>') }).item.text).toBe('[转账] 请在手机上处理');
    expect(norm({ msgType: 49, from: PEER, to: SELF, content: app(2001) }).item.text).toBe('[红包] 请在手机上处理');
    const quote = `<msg><appmsg><title>好的，收到</title><type>57</type><refermsg><type>1</type><displayname>脱敏好友</displayname><content>wxid_member:\n明早九点集合</content></refermsg></appmsg></msg>`;
    expect(norm({ msgType: 49, from: PEER, to: SELF, content: quote }).item.text).toBe('好的，收到\n「脱敏好友：明早九点集合」');
    const r = norm({ msgType: 9999, from: PEER, to: SELF, content: '' });
    expect(r).toMatchObject({ kind: 'message', unsupported: true, item: { text: '[暂不支持的消息]' } });
  });

  it('reads a revoke notice as a recall of the original newMsgId', () => {
    const content = `wxid_member:\n<sysmsg type="revokemsg"><revokemsg><session>${ROOM}</session><msgid>1</msgid><newmsgid>${BIG}</newmsgid><replacemsg><![CDATA["群成员甲" 撤回了一条消息]]></replacemsg></revokemsg></sysmsg>`;
    expect(W.normalize({ newMsgId: '1001', msgType: 10002, from: ROOM, to: SELF, content, createTime: sec() }, { self: SELF, names })).toMatchObject({
      kind: 'recall',
      item: { conversation: { externalId: ROOM, chatType: 'group' }, externalId: '1001', recallOf: BIG, text: '"群成员甲" 撤回了一条消息' },
    });
    expect(norm({ msgType: 10002, from: PEER, to: SELF, content: '<sysmsg type="pat"><pat/></sysmsg>' })).toEqual({ kind: 'skip', reason: 'system' });
  });
});

describe('持久发件箱', () => {
  const item = (id: string, at = Date.now()) => ({ channel: 'wechat', conversation: { externalId: PEER, title: '好友', chatType: 'direct' }, externalId: id, direction: 'in', authorName: '好友', text: `消息 ${id}`, sentAt: new Date(at).toISOString() });

  it('survives a restart, deduplicates, forgets acknowledged items and tolerates a torn last line', () => {
    const file = join(tempDir(), 'outbox.jsonl');
    const a = new W.Outbox(file).load();
    expect(a.putMany([item('1'), item('2'), item('1')])).toEqual({ added: 2, duplicates: 1, overflow: 0 });
    a.ack([item('1')]);
    a.close();
    appendFileSync(file, '{"op":"put","key":"torn'); // 写到一半断电
    const b = new W.Outbox(file).load();
    expect(b.pending().map((p: any) => p.item.externalId)).toEqual(['2']);
    expect(b.putMany([item('2')]).duplicates).toBe(1);
    b.close();
    expect(readFileSync(file, 'utf8')).not.toContain('torn');
  });

  it('drops entries older than the TTL on load and refuses new items when full', () => {
    const file = join(tempDir(), 'outbox.jsonl');
    let now = Date.now();
    const a = new W.Outbox(file, { now: () => now, maxItems: 2 }).load();
    expect(a.putMany([item('1'), item('2'), item('3')])).toEqual({ added: 2, duplicates: 0, overflow: 1 });
    a.close();
    now += 25 * 3_600_000;
    const b = new W.Outbox(file, { now: () => now }).load();
    expect(b.size).toBe(0);
    expect(b.expiredOnLoad).toBe(2);
    b.close();
  });
});

describe('发送闸门', () => {
  const p = (over: Record<string, unknown> = {}) => ({ conversationExternalId: PEER, chatType: 'direct', clientMessageId: 'c', text: '好的', ...over });
  const ok = { online: true, fused: false, known: () => true };

  it('is read-only by default and enforces scope, target shape and known conversations', () => {
    expect(new W.SendGate().check(p(), ok)).toMatchObject({ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', message: '广州微信节点当前为只读模式，已拒绝本人发送' });
    const g = new W.SendGate({ allowedSendKinds: 'direct' });
    expect(g.check(p({ chatType: 'group', conversationExternalId: ROOM }), ok)).toMatchObject({ code: 'SEND_SCOPE_NOT_ALLOWED' });
    expect(g.check(p({ conversationExternalId: ROOM }), ok)).toMatchObject({ code: 'TARGET_MISMATCH' });
    const both = new W.SendGate({ allowedSendKinds: ['direct', 'group'] });
    expect(both.check(p({ chatType: 'group', conversationExternalId: PEER }), ok)).toMatchObject({ code: 'TARGET_MISMATCH' });
    expect(g.check(p(), { ...ok, known: () => false })).toMatchObject({ code: 'UNKNOWN_CONVERSATION' });
    expect(g.check(p({ text: '   ' }), ok)).toMatchObject({ code: 'EMPTY_TEXT' });
    expect(g.check(p({ text: '字'.repeat(4001) }), ok)).toMatchObject({ code: 'TEXT_TOO_LONG' });
    expect(g.check(p(), { ...ok, online: false })).toMatchObject({ code: 'WECHAT_OFFLINE', retryable: true });
    expect(g.check(p(), { ...ok, fused: true })).toMatchObject({ code: 'WECHAT_FUSED', retryable: false });
    expect(g.check(p(), ok)).toBeNull();
  });

  it('holds sends locally: one per 3 seconds and 60 per hour', () => {
    let now = 1_000_000;
    const g = new W.SendGate({ allowedSendKinds: 'direct', now: () => now });
    for (let i = 0; i < 60; i++) {
      expect(g.check(p(), ok)).toBeNull();
      g.record();
      expect(g.check(p(), ok)).toMatchObject({ code: 'RATE_LIMITED' });
      now += 3_000;
    }
    expect(g.check(p(), ok)).toMatchObject({ code: 'RATE_LIMITED', message: '本小时发送已达上限，为保护账号已暂停' });
    now += 3_600_000;
    expect(g.check(p(), ok)).toBeNull();
  });

  it('maps driver states onto honest channel states', () => {
    expect(W.channelStateFor('online')).toEqual({ state: 'online' });
    expect(W.channelStateFor('need_scan').state).toBe('logged_out');
    for (const s of ['need_verify', 'kicked', 'risk_limited']) expect(W.channelStateFor(s).state).toBe('risk');
    expect(W.channelStateFor('offline').state).toBe('connecting');
  });
});

describe('节点程序与模拟驱动（不连工作台）', () => {
  function rig(opts: Record<string, unknown> = {}) {
    const calls: { path: string; body: any }[] = [];
    const driver = new MockDriver({ self: SELF });
    const agent = W.createWeChatAgent({
      server: 'https://example.invalid',
      token: 'she_test',
      driver,
      accountWxid: SELF,
      allowedSendKinds: ['direct'],
      stateDir: (opts.stateDir as string) ?? tempDir(),
      fetchImpl: async (url: string, init: any) => {
        calls.push({ path: new URL(url).pathname, body: init.body ? JSON.parse(init.body) : null });
        return new Response('{}');
      },
      ...opts,
    });
    driver.handlers = { onEvent: agent.onEvent, onStatus: agent.onStatus };
    return { agent, driver, calls };
  }
  const sendCmd = (text = '好的', to = PEER) => ({ id: 'cmd_1', kind: 'send', channel: 'wechat', payload: { conversationExternalId: to, chatType: 'direct', clientMessageId: 'c1', text } });

  it('never forwards a different logged-in account', async () => {
    const { agent, driver, calls } = rig({ accountWxid: 'wxid_authorized_other' });
    driver.setStatus('online');
    driver.emit({ msgType: 1, from: PEER, to: SELF, content: '不该被转发' });
    expect(agent.outbox.size).toBe(0);
    expect(agent.stats.wrongAccount).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.find((c) => c.path === '/v1/bridge/status')?.body.channels[0]).toMatchObject({ channel: 'wechat', state: 'connecting', detail: '请核对已授权的微信小号绑定' });
    agent.outbox.close();
  });

  it('sends only to known conversations and reports the exact platform id', async () => {
    const { agent, driver } = rig();
    driver.setStatus('online');
    expect(await agent.execute(sendCmd())).toMatchObject({ outcome: 'rejected', code: 'UNKNOWN_CONVERSATION' });
    driver.emit({ msgType: 1, from: PEER, to: SELF, content: '在吗' });
    const r = await agent.execute(sendCmd());
    expect(r).toMatchObject({ outcome: 'accepted' });
    expect(r.externalMessageId).toBe(driver.platform.at(-1).newMsgId);
    expect(BigInt(r.externalMessageId) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(driver.platform.filter((m: any) => m.from === SELF)).toHaveLength(1);
    agent.outbox.close();
  });

  it('an unknown outcome is not reported and never resent; lookup then finds it', async () => {
    const { agent, driver } = rig();
    driver.setStatus('online');
    driver.emit({ msgType: 1, from: PEER, to: SELF, content: '在吗' });
    driver.failNextSend('lost');
    const sentAfter = new Date(Date.now() - 1000).toISOString();
    expect(await agent.execute(sendCmd('结果不明的一条'))).toBeNull();
    expect(driver.platform.filter((m: any) => m.from === SELF)).toHaveLength(1);
    const lookup = { id: 'cmd_2', kind: 'lookup', channel: 'wechat', payload: { conversationExternalId: PEER, chatType: 'direct', clientMessageId: 'c1', text: '结果不明的一条', sentAfter } };
    expect(await agent.execute(lookup)).toMatchObject({ outcome: 'delivered', externalMessageId: driver.platform.at(-1).newMsgId });
    expect(await agent.execute({ ...lookup, payload: { ...lookup.payload, text: '从没发过' } })).toEqual({ outcome: 'not_delivered' });
    driver.setStatus('offline');
    expect(await agent.execute(lookup)).toEqual({ outcome: 'unknown' });
    agent.outbox.close();
  });

  it('offline is a definite failure; a risk refusal trips a fuse that survives restarts', async () => {
    const stateDir = tempDir();
    const first = rig({ stateDir });
    first.driver.setStatus('online');
    first.driver.emit({ msgType: 1, from: PEER, to: SELF, content: '在吗' });
    first.driver.failNextSend('offline');
    expect(await first.agent.execute(sendCmd())).toMatchObject({ outcome: 'rejected', code: 'WECHAT_OFFLINE', retryable: true });
    first.driver.failNextSend('risk');
    await new Promise((r) => setTimeout(r, 3_100)); // 节点限速 3 秒
    expect(await first.agent.execute(sendCmd())).toMatchObject({ outcome: 'rejected', code: 'WECHAT_RISK', riskSignal: true, retryable: false });
    expect(existsSync(join(stateDir, 'fuse.json'))).toBe(true);
    first.agent.outbox.close();

    const second = rig({ stateDir });
    second.driver.setStatus('online');
    expect(second.agent.fused).toMatchObject({ reason: 'send_rejected' });
    expect(await second.agent.execute(sendCmd())).toMatchObject({ outcome: 'rejected', code: 'WECHAT_FUSED' });
    expect(second.driver.platform.filter((m: any) => m.from === SELF)).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(second.calls.filter((c) => c.path === '/v1/bridge/status').at(-1)?.body.channels[0].state).toBe('risk');
    second.agent.outbox.close();
  }, 15_000);

  it('a verification request from the platform trips the fuse and reports risk, without retrying login', async () => {
    const { agent, driver, calls } = rig();
    driver.setStatus('online');
    driver.setStatus('need_verify');
    await new Promise((r) => setTimeout(r, 10));
    expect(agent.fused).toMatchObject({ reason: 'need_verify' });
    expect(calls.filter((c) => c.path === '/v1/bridge/status').at(-1)?.body.channels[0]).toMatchObject({ state: 'risk' });
    agent.outbox.close();
  });

  it('commands for another channel are refused, never guessed', async () => {
    const { agent } = rig();
    expect(await agent.execute({ ...sendCmd(), channel: 'qq' })).toMatchObject({ outcome: 'rejected', code: 'CHANNEL_NOT_ON_EDGE' });
    expect(await agent.execute({ id: 'x', kind: 'lookup', channel: 'qq', payload: {} })).toEqual({ outcome: 'unknown' });
    agent.outbox.close();
  });
});

describe('微信节点 ⇄ 工作台全链路（模拟驱动）', () => {
  let t: TestApp;
  let folder: string;
  const timing = { ...edgeTiming };
  const agents: any[] = [];

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'sh-wx-e2e-'));
    t = await makeApp({}, { dbPath: join(folder, 'system.db') });
    t.ctx.db.attachChatStorage(join(folder, 'chat.db'));
    setupFeishuChatStore(t.ctx.db);
    setupFeishuAccountStore(t.ctx.db);
    setupEdgeChatStore(t.ctx.db);
    Object.assign(edgeTiming, { pickupMs: 2_000, sendWaitMs: 3_000, lookupWaitMs: 2_000 });
  });
  afterEach(async () => {
    await Promise.allSettled(agents.splice(0).map((a) => a.stop())); // 断言失败也要停掉节点程序
    Object.assign(edgeTiming, timing);
    await t.close();
    rmSync(folder, { recursive: true, force: true });
  });

  /** 节点程序的 fetch 直接打到进程内的工作台。 */
  const injectFetch = (down: { value: boolean }) => async (url: string, init: any) => {
    if (down.value) throw new TypeError('fetch failed');
    const u = new URL(url);
    const r = await t.app.inject({ method: init.method, url: u.pathname + u.search, headers: init.headers, payload: init.body });
    return new Response(r.payload || null, { status: r.statusCode });
  };

  async function wechatEdge() {
    const created = await t.send('POST', '/v1/bridge/edges', { name: '广州微信节点', channels: ['wechat'], observationDays: 0 });
    expect(created.status).toBe(201);
    const issued = await t.send('POST', `/v1/bridge/edges/${created.body.id}/token`);
    return { edgeId: created.body.id as string, token: issued.body.token as string, connId: created.body.connections[0].id as string };
  }

  function startAgent(token: string, stateDir: string, down = { value: false }) {
    const driver = new MockDriver({ self: SELF });
    driver.contacts.set(PEER, '脱敏好友');
    const agent = W.createWeChatAgent({
      server: 'http://localhost:5175', token, driver, accountWxid: SELF, allowedSendKinds: ['direct'], stateDir,
      fetchImpl: injectFetch(down), pollWaitMs: 200, heartbeatMs: 60_000,
    });
    agents.push(agent);
    return { agent, driver, down };
  }

  const until = async (cond: () => boolean | Promise<boolean>, ms = 5_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await cond()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('condition not met in time');
  };
  const rows = (connId: string) =>
    t.ctx.db.all<{ direction: string; text: string; external_id: string; status: string | null; client_message_id: string | null }>(
      'SELECT direction, text, external_id, status, client_message_id FROM messages WHERE connection_id = ? ORDER BY sent_at, created_at', [connId]);

  it('receives in real time, replies once with the platform id, merges the echo by id and applies a recall', async () => {
    const { token, connId } = await wechatEdge();
    const { agent, driver } = startAgent(token, tempDir());
    driver.echoOwnSends = true;
    await agent.start();
    await until(async () => (await t.get(`/v1/connections/${connId}`)).body.status === 'ok');

    const incoming = driver.emit({ msgType: 1, from: PEER, to: SELF, content: '脱敏：明天十点开会可以吗？' });
    await until(() => rows(connId).length === 1);
    expect(rows(connId)[0]).toMatchObject({ direction: 'in', text: '脱敏：明天十点开会可以吗？', external_id: incoming.newMsgId });
    const conv = t.ctx.db.get<{ id: string; title: string; needs_attention: number }>('SELECT id, title, needs_attention FROM conversations WHERE connection_id = ?', [connId])!;
    expect(conv).toMatchObject({ title: '脱敏好友', needs_attention: 1 });

    expect((await t.send('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] })).status).toBe(200);
    const sent = await t.send('POST', `/v1/conversations/${conv.id}/messages`, { clientMessageId: 'cmid-wx-e2e-1', text: '可以，十点见', draftVersion: 0 });
    expect(sent.status).toBe(201);
    const dispatch = t.ctx.jobs.drain(); // 发送任务等待广州节点回报
    await until(() => rows(connId).some((m) => m.direction === 'out' && m.status === 'sent'));
    await dispatch;
    const platformSends = driver.platform.filter((m: any) => m.from === SELF);
    expect(platformSends).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 300)); // 回声到达并被合并
    const outs = rows(connId).filter((m) => m.direction === 'out');
    expect(outs).toEqual([{ direction: 'out', text: '可以，十点见', external_id: platformSends[0].newMsgId, status: 'sent', client_message_id: 'cmid-wx-e2e-1' }]);

    // 对方撤回入站消息：原文替换为占位，搜索不再命中。
    driver.emit({
      msgType: 10002, from: PEER, to: SELF,
      content: `<sysmsg type="revokemsg"><revokemsg><newmsgid>${incoming.newMsgId}</newmsgid><replacemsg><![CDATA["脱敏好友" 撤回了一条消息]]></replacemsg></revokemsg></sysmsg>`,
    });
    const original = () => rows(connId).find((m) => m.external_id === incoming.newMsgId)!;
    await until(() => original().text !== '脱敏：明天十点开会可以吗？');
    expect(original()).toMatchObject({ direction: 'in', text: '脱敏好友 撤回了一条消息' });
    expect(rows(connId)).toHaveLength(2);
    const search = await t.get(`/v1/search?q=${encodeURIComponent('十点开会')}`);
    expect(JSON.stringify(search.body)).not.toContain('明天十点开会');
    await agent.stop();
  });

  it('keeps messages on disk while the workbench is unreachable and delivers them exactly once after a restart', async () => {
    const { token, connId } = await wechatEdge();
    const stateDir = tempDir();
    const down = { value: true };
    const first = startAgent(token, stateDir, down);
    await first.agent.start();
    const firstSent = sec() - 1;
    first.driver.emit({ createTime: firstSent, msgType: 1, from: PEER, to: SELF, content: '断网期间的消息 1' });
    first.driver.emit({ createTime: firstSent + 1, msgType: 1, from: ROOM, to: SELF, content: 'wxid_member:\n断网期间的群消息 2' });
    await new Promise((r) => setTimeout(r, 200));
    expect(first.agent.outbox.size).toBe(2);
    expect(rows(connId)).toHaveLength(0);
    await first.agent.stop(); // 进程退出

    const second = startAgent(token, stateDir);
    await second.agent.start();
    await until(() => rows(connId).length === 2);
    await until(() => second.agent.outbox.size === 0);
    expect(rows(connId).map((m) => m.text)).toEqual(['断网期间的消息 1', '断网期间的群消息 2']);
    // 同一批消息被平台重放：工作台按 ID 去重，不重复入库。
    for (const ev of first.driver.platform) second.agent.onEvent(ev);
    await new Promise((r) => setTimeout(r, 300));
    expect(rows(connId)).toHaveLength(2);
    await second.agent.stop();
  });

  it('a recall only touches the exact message on the same connection and is idempotent', async () => {
    const a = await wechatEdge();
    const auth = { authorization: `Bearer ${a.token}` };
    await t.get('/v1/bridge/commands?waitMs=0', auth);
    await t.send('POST', '/v1/bridge/status', { channels: [{ channel: 'wechat', state: 'online' }] }, auth);
    const conversation = { externalId: PEER, title: '脱敏好友', chatType: 'direct' };
    const base = { channel: 'wechat', conversation, direction: 'in', authorName: '脱敏好友', sentAt: new Date().toISOString() };
    const push = (items: unknown[]) => t.send('POST', '/v1/bridge/inbound', { items }, auth);
    expect((await push([{ ...base, externalId: BIG, text: '要被撤回的话' }, { ...base, externalId: '42', text: '保留的话' }])).body).toMatchObject({ accepted: 2 });
    const recall = { ...base, externalId: '9001', recallOf: BIG, text: '"脱敏好友" 撤回了一条消息' };
    expect((await push([recall])).body).toMatchObject({ accepted: 1, duplicates: 0 });
    expect((await push([recall, { ...recall, externalId: '9002' }])).body).toMatchObject({ accepted: 0, duplicates: 2 });
    expect((await push([{ ...recall, externalId: '9003', recallOf: '777' }])).body).toMatchObject({ accepted: 0, duplicates: 1 });
    expect((await push([{ ...recall, externalId: '9004', conversation: { ...conversation, chatType: 'group' } }])).body).toMatchObject({ duplicates: 1 });
    expect(Object.fromEntries(rows(a.connId).map(m => [m.external_id, m.text]))).toEqual({
      [BIG]: '脱敏好友 撤回了一条消息', '42': '保留的话',
    });
    expect(rows(a.connId)).toHaveLength(2); // 撤回通知本身不新增气泡
    expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM chat_data.search_index WHERE body LIKE '%要被撤回%'")?.n ?? 0).toBe(0);
  });

  it('the edge refuses a send the workbench would allow when the edge itself is read-only', async () => {
    const { token, connId } = await wechatEdge();
    const driver = new MockDriver({ self: SELF });
    const agent = W.createWeChatAgent({ server: 'http://localhost:5175', token, driver, accountWxid: SELF, allowedSendKinds: [], stateDir: tempDir(), fetchImpl: injectFetch({ value: false }), pollWaitMs: 200, heartbeatMs: 60_000 });
    agents.push(agent);
    await agent.start();
    driver.emit({ msgType: 1, from: PEER, to: SELF, content: '在吗' });
    await until(() => rows(connId).length === 1);
    await t.send('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });
    const conv = t.ctx.db.get<{ id: string }>('SELECT id FROM conversations WHERE connection_id = ?', [connId])!;
    await t.send('POST', `/v1/conversations/${conv.id}/messages`, { clientMessageId: 'cmid-wx-ro', text: '不应发出', draftVersion: 0 });
    const dispatch = t.ctx.jobs.drain();
    await until(() => rows(connId).some((m) => m.direction === 'out' && m.status === 'failed'));
    await dispatch;
    expect(driver.platform.filter((m: any) => m.from === SELF)).toHaveLength(0);
    const msg = await t.get(`/v1/conversations/${conv.id}/messages/cmid-wx-ro`);
    expect(msg.body).toMatchObject({ status: 'failed', canRetry: false, failure: { code: 'SEND_SCOPE_NOT_ALLOWED' } });
    await agent.stop();
  });
});
