import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** 广州节点程序（deploy/edge/agent.mjs）的纯逻辑：消息转换与 NapCat 指令执行，不连网络。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const agentModule: string = new URL('../../deploy/edge/agent.mjs', import.meta.url).href;
const { createAgent, eventToItem, parseAllowedSendKinds, segmentsToText } = (await import(agentModule)) as any;

const SELF = 99999;
const names = { friends: new Map([['10001', '罗晨浩']]), groups: new Map([['20002', '智能网络与计算']]) };
const now = Math.floor(Date.now() / 1000);

function fakeNapCat(responses: Record<string, unknown>) {
  const calls: { action: string; params: unknown }[] = [];
  return {
    calls,
    connected: true,
    onEvent: () => {},
    onState: () => {},
    async run() {},
    async call(action: string, params: unknown) {
      calls.push({ action, params });
      const r = responses[action];
      if (r instanceof Error) throw r;
      return r ?? { status: 'failed', retcode: 1404 };
    },
  };
}
const agentWith = (responses: Record<string, unknown>, allowedSendKinds: string[] | string | null = ['direct', 'group']) => {
  const onebot = fakeNapCat({ get_login_info: { status: 'ok', data: { user_id: SELF } }, get_status: { status: 'ok', data: { online: true } }, ...responses });
  const agent = createAgent({
    server: 'https://example.invalid',
    token: 'she_test',
    accountId: String(SELF),
    ...(allowedSendKinds !== null ? { allowedSendKinds } : {}),
    onebot,
    fetchImpl: async () => new Response('{}'),
  });
  return { agent, onebot };
};
const lookup = (chatType = 'direct') => ({
  id: 'cmd_1',
  kind: 'lookup',
  channel: 'qq',
  payload: { conversationExternalId: '10001', chatType, clientMessageId: 'c1', text: '好的', sentAfter: new Date((now - 60) * 1000).toISOString() },
});
const mine = (id: number, time: number, text = '好的') => ({ message_id: id, time, user_id: SELF, message: [{ type: 'text', data: { text } }] });

describe('消息转换', () => {
  it('turns segments into readable text and detects @我', () => {
    expect(segmentsToText([{ type: 'at', data: { qq: String(SELF) } }, { type: 'text', data: { text: ' 交一下' } }, { type: 'image', data: {} }], String(SELF))).toEqual({
      text: '@我 交一下[图片]',
      mentionsMe: true,
    });
    expect(segmentsToText([{ type: 'reply', data: {} }], String(SELF)).text).toBe('[消息]');
  });

  it('maps private, group and own messages; skips chats with myself', () => {
    const base = { self_id: SELF, time: now, message: [{ type: 'text', data: { text: '在吗' } }] };
    expect(eventToItem({ ...base, post_type: 'message', message_type: 'private', user_id: 10001, message_id: 1 }, names)).toMatchObject({
      conversation: { externalId: '10001', title: '罗晨浩', chatType: 'direct' },
      direction: 'in',
      externalId: '1',
    });
    expect(eventToItem({ ...base, post_type: 'message', message_type: 'group', group_id: 20002, user_id: 3, sender: { card: '助教' }, message_id: 2 }, names)).toMatchObject({
      conversation: { externalId: '20002', title: '智能网络与计算', chatType: 'group' },
      authorName: '助教',
    });
    expect(eventToItem({ ...base, post_type: 'message_sent', message_type: 'private', user_id: SELF, target_id: 10001, message_id: 3 }, names)).toMatchObject({
      conversation: { externalId: '10001' },
      direction: 'out',
    });
    expect(eventToItem({ ...base, post_type: 'message_sent', message_type: 'private', user_id: SELF, target_id: SELF, message_id: 4 }, names)).toBeNull();
  });

  it('uses only top-level structured self mentions for inbox admission', () => {
    const group = { post_type: 'message', message_type: 'group', self_id: SELF, time: now,
      group_id: 20002, user_id: 10001, message_id: 1 };
    const at = (target: unknown) => ({ type: 'at', data: { qq: target } });
    const normalize = (message: unknown, override = {}) => eventToItem({ ...group, ...override, message }, names);
    expect(normalize([at(SELF)])).toMatchObject({ mentionsMe: true, directMention: true });
    expect(normalize([at(String(SELF))], { message_type: 'private' }).directMention).toBe(true);
    expect(normalize([at('all')]).mentionsMe).toBe(true);
    for (const message of [[at('all')], [at(10002)], [at([SELF])], '@我', `[CQ:at,qq=${SELF}]`,
      [{ type: 'text', data: { text: '@我' } }], [{ type: 'forward', data: { content: [at(SELF)] } }],
      [{ type: 'reply', data: { content: [at(SELF)] } }]]) {
      expect(normalize(message).directMention).toBeUndefined();
    }
    expect(normalize([at(SELF)], { user_id: SELF }).directMention).toBeUndefined();
  });
});

describe('发送与核对', () => {
  it('sends to a group with send_group_msg and reports the platform id', async () => {
    const { agent, onebot } = agentWith({ send_group_msg: { status: 'ok', retcode: 0, data: { message_id: 42 } } });
    await agent.checkLogin();
    const r = await agent.execute({ id: 'c', kind: 'send', channel: 'qq', payload: { conversationExternalId: '20002', chatType: 'group', clientMessageId: 'x', text: '收到' } });
    expect(r).toMatchObject({ outcome: 'accepted', externalMessageId: '42' });
    expect(onebot.calls.at(-1)).toEqual({ action: 'send_group_msg', params: { group_id: 20002, message: [{ type: 'text', data: { text: '收到' } }] } });
  });

  it('a platform refusal worded as risk control is flagged as a risk signal', async () => {
    const { agent } = agentWith({ send_private_msg: { status: 'failed', retcode: 1200, wording: '账号存在风控，请稍后再试' } });
    await agent.checkLogin();
    const r = await agent.execute({ id: 'c', kind: 'send', channel: 'qq', payload: { conversationExternalId: '10001', chatType: 'direct', clientMessageId: 'x', text: 'hi' } });
    expect(r).toMatchObject({ outcome: 'rejected', riskSignal: true, retryable: false });
  });

  it('a timeout is not reported, so the workbench reconciles instead of resending', async () => {
    const { agent } = agentWith({ send_private_msg: new Error('napcat call timeout') });
    await agent.checkLogin();
    expect(await agent.execute({ id: 'c', kind: 'send', channel: 'qq', payload: { conversationExternalId: '10001', chatType: 'direct', clientMessageId: 'x', text: 'hi' } })).toBeNull();
  });

  it('lookup finds my message in the original conversation', async () => {
    const { agent } = agentWith({ get_friend_msg_history: { status: 'ok', data: { messages: [mine(7, now - 120, '旧的'), mine(8, now - 10)] } } });
    await agent.checkLogin();
    expect(await agent.execute(lookup())).toMatchObject({ outcome: 'delivered', externalMessageId: '8' });
  });

  it('says 未送达 only when the history covers the whole time since sending', async () => {
    const short = agentWith({ get_friend_msg_history: { status: 'ok', data: { messages: [mine(1, now - 120, '更早的消息')] } } });
    await short.agent.checkLogin();
    expect(await short.agent.execute(lookup())).toEqual({ outcome: 'not_delivered' });

    // 50 条全在发送之后、都不匹配：更早的部分没查到，不能断言未送达。
    const busy = Array.from({ length: 50 }, (_, i) => ({ ...mine(100 + i, now - 5), user_id: 123 }));
    const full = agentWith({ get_friend_msg_history: { status: 'ok', data: { messages: busy } } });
    await full.agent.checkLogin();
    expect(await full.agent.execute(lookup())).toEqual({ outcome: 'unknown' });

    const down = agentWith({ get_friend_msg_history: new Error('napcat not connected') });
    expect(await down.agent.execute(lookup())).toEqual({ outcome: 'unknown' });
  });

  it('commands for a channel this edge does not run are refused, never guessed', async () => {
    const { agent } = agentWith({});
    expect(await agent.execute({ id: 'c', kind: 'send', channel: 'wechat', payload: {} })).toMatchObject({ outcome: 'rejected', retryable: false });
    expect(await agent.execute({ ...lookup(), channel: 'wechat' })).toEqual({ outcome: 'unknown' });
  });

  it('honours the private send scope from the deployed receiver entry point', () => {
    const preload = fileURLToPath(new URL('./fixtures/qq-send-entry.mjs', import.meta.url));
    const run = spawnSync(process.execPath, ['--import', preload, fileURLToPath(agentModule)], {
      env: { STONEHOUSE_URL: 'http://127.0.0.1:5175', STONEHOUSE_EDGE_TOKEN: 'synthetic',
        STONEHOUSE_QQ_ACCOUNT_ID: String(SELF), STONEHOUSE_QQ_SEND_SCOPES: 'direct' },
      encoding: 'utf8', timeout: 5000,
    });
    expect(run.status, run.error?.message ?? run.stderr).toBe(0);
    expect(run.stdout).toContain('Verified one private send and zero group sends');
  });

  it('defaults to read-only (fail-closed) when allowedSendKinds is omitted, blocking direct and group sends while keeping lookup', async () => {
    const { agent, onebot } = agentWith(
      {
        send_private_msg: { status: 'ok', retcode: 0, data: { message_id: 11 } },
        send_group_msg: { status: 'ok', retcode: 0, data: { message_id: 12 } },
        get_friend_msg_history: { status: 'ok', data: { messages: [mine(8, now - 10)] } },
      },
      null,
    );
    await agent.checkLogin();
    const directRes = await agent.execute({
      id: 'c1',
      kind: 'send',
      channel: 'qq',
      payload: { conversationExternalId: '10001', chatType: 'direct', clientMessageId: 'x1', text: '私聊测试' },
    });
    const groupRes = await agent.execute({
      id: 'c2',
      kind: 'send',
      channel: 'qq',
      payload: { conversationExternalId: '20002', chatType: 'group', clientMessageId: 'x2', text: '群聊测试' },
    });
    expect(directRes).toMatchObject({ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', retryable: false });
    expect(groupRes).toMatchObject({ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', retryable: false });
    expect(onebot.calls.some((c) => c.action === 'send_private_msg' || c.action === 'send_group_msg')).toBe(false);
    // Read-only reconciliation lookup remains available even when send scopes are locked.
    expect(await agent.execute(lookup())).toMatchObject({ outcome: 'delivered', externalMessageId: '8' });
  });

  it('enforces direct-only send scope on edge: allows direct, rejects group without calling OneBot', async () => {
    expect([...parseAllowedSendKinds(' direct , invalid , ')]).toEqual(['direct']);
    expect([...parseAllowedSendKinds('')]).toEqual([]);
    const { agent, onebot } = agentWith(
      {
        send_private_msg: { status: 'ok', retcode: 0, data: { message_id: 21 } },
        send_group_msg: { status: 'ok', retcode: 0, data: { message_id: 22 } },
      },
      'direct',
    );
    await agent.checkLogin();
    const directRes = await agent.execute({
      id: 'c1',
      kind: 'send',
      channel: 'qq',
      payload: { conversationExternalId: '10001', chatType: 'direct', clientMessageId: 'x1', text: '仅私聊允许' },
    });
    const groupRes = await agent.execute({
      id: 'c2',
      kind: 'send',
      channel: 'qq',
      payload: { conversationExternalId: '20002', chatType: 'group', clientMessageId: 'x2', text: '群聊必须拒绝' },
    });
    expect(directRes).toMatchObject({ outcome: 'accepted', externalMessageId: '21' });
    expect(groupRes).toMatchObject({ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', retryable: false });
    expect(onebot.calls.filter((c) => c.action === 'send_private_msg')).toHaveLength(1);
    expect(onebot.calls.filter((c) => c.action === 'send_group_msg')).toHaveLength(0);
  });
});

describe('中断与批次回执', () => {
  const inbound = (id: number) => ({ post_type: 'message', message_type: 'private', message_id: id,
    user_id: 10001, self_id: SELF, time: now + id, message: '合成', sender: { nickname: '测试' } });
  const online = () => fakeNapCat({ get_login_info: { status: 'ok', data: { user_id: SELF } },
    get_status: { status: 'ok', data: { online: true } } });

  it('keeps only transiently rejected items for retry, recording the gap before removing acknowledged items', async () => {
    const pushes: string[][] = [];
    const reasons: string[] = [];
    const agent = createAgent({ server: '', token: 'test', accountId: String(SELF), onebot: online(),
      fetchImpl: async (path: string, opt: { body: string }) => {
        const b = JSON.parse(opt.body);
        if (path.endsWith('/status')) return Response.json({ ok: true });
        if (path.endsWith('/recovery')) { reasons.push(b.gap); return Response.json({ scopes: [], truncated: false }); }
        pushes.push(b.items.map((x: {externalId:string}) => x.externalId));
        return Response.json(pushes.length === 1
          ? { accepted: 1, duplicates: 0, matchedSends: 0, rejected: [{ index: 1, code: 'TEMPORARY' }] }
          : { accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });
      } });
    await agent.checkLogin();
    agent.onEvent(inbound(1)); agent.onEvent(inbound(2));
    await expect(agent.flushOnce()).rejects.toThrow('partial');
    expect(agent.queue.map((x: {externalId:string}) => x.externalId)).toEqual(['2']);
    await agent.flushOnce();
    expect(pushes).toEqual([['1','2'], ['2']]);
    expect(reasons).toContain('rejected');
  });

  it('retains queued and in-flight rows during a burst, and durably reports overflow on the next pass', async () => {
    const accepted = new Set<string>();
    const gaps: string[] = [];
    let burst = true;
    const agent = createAgent({ server: '', token: 'test', accountId: String(SELF), onebot: online(),
      fetchImpl: async (path: string, opt: { body: string }) => {
        const b = JSON.parse(opt.body);
        if (path.endsWith('/status')) return Response.json({ ok: true });
        if (path.endsWith('/recovery')) { gaps.push(b.gap); return Response.json({ scopes: [], truncated: false }); }
        if (burst) {
          burst = false;
          for (let i = 2; i <= 5001; i++) agent.onEvent(inbound(i));
        }
        for (const item of b.items) accepted.add(item.externalId);
        return Response.json({ accepted: b.items.length, duplicates: 0, matchedSends: 0, rejected: [] });
      } });
    await agent.checkLogin();
    agent.onEvent(inbound(1));
    await agent.flushOnce();
    await agent.flushOnce();
    expect(accepted.size).toBe(5000);
    expect(accepted.has('5000')).toBe(true);
    expect(accepted.has('5001')).toBe(false);
    expect(gaps).toContain('overflow');
    expect(agent.queue).toHaveLength(0);
  });
});

describe('QQ 大号独立只读接收器', () => {
  const group = (id: number, groupId: number, message: unknown) => ({
    post_type: 'message', message_type: 'group', group_id: groupId, user_id: 10001,
    self_id: SELF, time: now + id, message_id: id, message,
  });
  const direct = (id: number) => ({
    post_type: 'message', message_type: 'private', user_id: 10001, self_id: SELF,
    time: now + id, message_id: id, message: '合成私聊',
  });
  const at = (qq: number | string) => [{ type: 'at', data: { qq } }];

  function mainAgent(fullGroupIds = '', scopes: unknown[] = [], history: Record<string, unknown[]> = {}, confirmedRole = 'main_read_only') {
    const pushed: string[] = [];
    const gaps: string[] = [];
    const onebot = fakeNapCat({
      get_status: { status: 'ok', data: { online: true } }, get_login_info: { status: 'ok', data: { user_id: SELF } },
    });
    const call = onebot.call.bind(onebot);
    onebot.call = async (action, params) => {
      const result = await call(action, params);
      if (action.endsWith('_msg_history')) {
        const ref = params as { group_id?: number; user_id?: number };
        return { status: 'ok', data: { messages: history[String(ref.group_id ?? ref.user_id)] ?? [] } };
      }
      return result;
    };
    const agent = createAgent({
      accountId: String(SELF), mainReadOnly: true, fullGroupIds, allowedSendKinds: 'direct,group',
      server: '', token: 'test', onebot,
      fetchImpl: async (path: string, options: { body: string }) => {
        const body = JSON.parse(options.body);
        if (path.endsWith('/status')) return Response.json({});
        if (path.endsWith('/recovery')) {
          gaps.push(body.gap);
          expect(body.qqAccountRole).toBe('main_read_only');
          expect(body.accountId).toBe(String(SELF));
          return Response.json({ scopes, truncated: false, qqAccountRole: confirmedRole });
        }
        expect(body.qqAccountRole).toBe('main_read_only');
        expect(body.qqAccountId).toBe(String(SELF));
        pushed.push(...body.items.map((item: { externalId: string }) => item.externalId));
        return Response.json({ accepted: body.items.length, duplicates: 0, matchedSends: 0, rejected: [] });
      },
    });
    return { agent, onebot, pushed, gaps };
  }

  const examples = [
    direct(1), group(2, 20002, '指定群普通消息'), group(3, 20002, at(SELF)), group(4, 30003, at(String(SELF))),
    group(5, 30003, '其他群普通消息'), group(6, 30003, at('all')), group(7, 30003, at(12345)),
    group(8, 30003, '[CQ:at,qq=99999] @我'), group(9, 30003, [{ type: 'text', data: { text: '@我' } }]),
    group(11, 30003, [{ type: 'forward', data: { content: at(SELF) } }]),
  ];

  it('scopes secondary account reads independently of owner-private replies', async () => {
    const agent = createAgent({ server: '', token: 'test', accountId: String(SELF),
      secondaryFullGroupIds: '20002', allowedSendKinds: ['direct'], onebot: fakeNapCat({
        get_login_info: { status: 'ok', data: { user_id: SELF } }, get_status: { status: 'ok', data: { online: true } },
      }),
      fetchImpl: async () => Response.json({}) });
    await agent.checkLogin();
    for (const event of examples) agent.onEvent(event);
    expect(agent.queue.map((item: { externalId: string }) => item.externalId)).toEqual(['1', '2', '3', '4']);
    expect(await agent.execute({ ...lookup('group'), kind: 'send' })).toMatchObject({ code: 'SEND_SCOPE_NOT_ALLOWED' });
    expect(() => createAgent({ secondaryFullGroupIds: '*' })).toThrow();
  });

  it('filters before queue, group lookup and upload, and rejects sends and outbound reconciliation', async () => {
    const { agent, onebot, pushed, gaps } = mainAgent('20002');
    await agent.checkLogin();
    for (const event of examples) agent.onEvent(event);
    agent.onEvent(group(10, 40004, '不应查询群名'));
    expect(agent.queue.map((item: { externalId: string }) => item.externalId)).toEqual(['1', '2', '3', '4']);
    await agent.flushOnce();
    expect(pushed).toEqual(['1', '2', '3', '4']);
    expect(gaps).toEqual(['restart']);
    expect(onebot.calls.filter(c => c.action === 'get_group_info').map(c => c.params)).toEqual([
      { group_id: 20002 }, { group_id: 30003 },
    ]);
    for (const chatType of ['group', 'direct']) {
      expect(await agent.execute({ ...lookup(chatType), kind: 'send' })).toMatchObject({ outcome: 'rejected', retryable: false });
      expect(await agent.execute(lookup(chatType))).toEqual({ outcome: 'unknown' });
    }
    expect(onebot.calls.some(c => c.action.startsWith('send_') || c.action.endsWith('_msg_history'))).toBe(false);
  });

  it('applies the same scope after interruption and coalesces history/live overlap within the account and conversation', async () => {
    const refs = [['direct', '10001'], ['group', '20002'], ['group', '30003']];
    const scopes = refs.map(([chatType, externalId]) => ({ chatType, externalId, messageId: '0', sentAt: now * 1000 }));
    const history: Record<string, unknown[]> = {
      '10001': [direct(0), direct(1)], '20002': [group(0, 20002, '游标'), ...examples.slice(1, 3)],
      '30003': [group(0, 30003, at(SELF)), ...examples.slice(3), { ...group(10, 30003, at(SELF)), self_id: 88888 }],
    };
    const { agent, pushed } = mainAgent('20002', scopes, history);
    await agent.checkLogin();
    agent.onEvent(examples[2]);
    await agent.flushOnce();
    expect(pushed).toEqual(['1', '2', '3', '4']);
    expect(agent.queue).toHaveLength(0);
  });

  it('fails closed at the deployed CLI entry when main configuration is incomplete or mixed with the secondary account', () => {
    const env = { STONEHOUSE_URL: 'http://127.0.0.1:5175', NAPCAT_WS_URL: 'ws://127.0.0.1:3002',
      NAPCAT_WS_TOKEN: 'synthetic', STONEHOUSE_EDGE_TOKEN: 'synthetic' };
    const cli = fileURLToPath(agentModule);
    const invalid: { args: string[]; config: Record<string, string>; error: string }[] = [
      { args: ['--qq-main-read-only'], config: {}, error: 'STONEHOUSE_QQ_MAIN_ACCOUNT_ID' },
      { args: [], config: { STONEHOUSE_QQ_MAIN_FULL_GROUP_IDS: '' }, error: 'STONEHOUSE_QQ_MAIN_ACCOUNT_ID' },
      { args: [], config: { STONEHOUSE_QQ_MAIN_ACCOUNT_ID: String(SELF), STONEHOUSE_QQ_ACCOUNT_ID: '88888' }, error: 'separate' },
      { args: [], config: { STONEHOUSE_QQ_MAIN_ACCOUNT_ID: String(SELF), STONEHOUSE_URL: 'https://example.invalid' }, error: 'tunnel' },
      { args: [], config: { STONEHOUSE_QQ_MAIN_ACCOUNT_ID: String(SELF), STONEHOUSE_QQ_MAIN_FULL_GROUP_IDS: '*' }, error: 'Invalid main QQ group' },
    ];
    for (const { args, config, error } of invalid) {
      const run = spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...config }, encoding: 'utf8', timeout: 3000 });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(error);
      expect(run.stdout).not.toContain('edge starting');
    }
  });

  it('requires explicit confirmation of a main-account connection before uploading anything', async () => {
    const { agent, pushed } = mainAgent('', [], {}, '');
    await agent.checkLogin();
    agent.onEvent(direct(1));
    await expect(agent.flushOnce()).rejects.toThrow();
    expect(pushed).toEqual([]);
    expect(agent.queue).toHaveLength(1);
  });

  it('treats an empty group list as mention-only, rejects ambiguous config and ignores events from another login', async () => {
    const { agent, pushed } = mainAgent();
    await agent.checkLogin();
    for (const event of examples) agent.onEvent(event);
    agent.onEvent({ ...direct(15), self_id: 77777 });
    await agent.flushOnce();
    expect(pushed).toEqual([]);
    await agent.checkLogin();
    await agent.flushOnce();
    expect(pushed).toEqual(['1', '3', '4']);
    expect(() => mainAgent('20002,*')).toThrow();
  });
});
