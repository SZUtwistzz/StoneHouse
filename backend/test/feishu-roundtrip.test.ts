import { randomUUID, webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { FEISHU_SCOPES } from '../src/connectors/feishu/client.js';
import { MAIL_ORIGIN } from '../src/connectors/mail/types.js';
import { ingestFeishuMessage } from '../src/modules/feishu/store.js';
import { applyDelivered } from '../src/modules/messaging/service.js';
import { setOwnerPassword } from '../src/modules/auth/routes.js';
import { toBjIso } from '../src/platform/time.js';

it('syncs new direct and group messages and persists a topic reply across two signed-in clients', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'stone-feishu-roundtrip-'));
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, {
    databasePath: join(folder, 'workbench.db'), credentialsKey: Buffer.alloc(32, 29), devAutoLogin: false, devRoutesEnabled: false,
  });
  const callback = '/v1/chat/oauth/feishu/callback';
  const resourceChatIds: string[] = [];
  const appConfig = { resourceChatIds, appId: 'cli_roundtrip_fixture', appSecret: 'synthetic-secret', callbackUrl: MAIL_ORIGIN + callback };
  const owner = 'own_roundtrip_fixture';
  const password = 'synthetic roundtrip password';
  const verifiedUser = 'ou_roundtrip_owner';
  const token = 'synthetic-user-access';
  const startAt = Math.floor(Date.now() / 1000) * 1000;
  const arrivedAt = startAt + 5000;
  const acceptedAt = startAt + 12000;
  const chats = [
    { chat_id: 'oc_direct_fixture', chat_mode: 'p2p', name: '测试私聊' },
    { chat_id: 'oc_group_fixture', chat_mode: 'group', name: '测试项目组' },
  ];
  const wireMessage = (messageId: string, chatId: string, text: string, sentAt: number, from = 'ou_roundtrip_peer') => ({
    message_id: messageId, chat_id: chatId, msg_type: 'text', create_time: String(sentAt),
    sender: { id: from, sender_type: 'user', id_type: 'open_id', sender_name: '测试成员' },
    body: { content: JSON.stringify({ text }) },
  });
  const direct = wireMessage('om_fixture_direct', chats[0]!.chat_id, '私聊中的新消息', arrivedAt);
  const group = {
    ...wireMessage('om_fixture_group', chats[1]!.chat_id, '@_user_1 请看设计稿', arrivedAt),
    mentions: [{ id: verifiedUser, key: '@_user_1', name: '测试本人' }],
  };
  const file = { ...wireMessage('om_fixture_file', group.chat_id, '', arrivedAt), msg_type: 'file',
    body: { content: JSON.stringify({ file_name: '课件.pdf', file_key: 'file_attachment' }) }, deleted: false };
  let resourceCalls = 0;
  const ok = (data: unknown) => Response.json({ code: 0, data });
  const page = (items: unknown[]) => ok({ items, has_more: false });
  const deliveries: unknown[] = [];
  const unexpected: string[] = [];
  let codeChallenge = '';
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === 'https://accounts.feishu.cn/oauth/v3/token') {
      expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
      const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
      expect(form.code).toBe('synthetic-code');
      expect(form.redirect_uri).toBe(appConfig.callbackUrl);
      expect(form.code_verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
      const hash = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(form.code_verifier));
      expect(Buffer.from(hash).toString('base64url')).toBe(codeChallenge);
      return Response.json({ code: 0, access_token: token, expires_in: 3600, scope: FEISHU_SCOPES.join(' '), token_type: 'Bearer' });
    }
    expect(url.origin).toBe('https://open.feishu.cn');
    if (url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      expect(JSON.parse(String(init?.body))).toEqual({app_id:appConfig.appId,app_secret:appConfig.appSecret});
      return Response.json({code:0,tenant_access_token:'synthetic-bot',expire:7200});
    }
    if (url.pathname === '/open-apis/im/v1/messages/om_fixture_file/resources/file_attachment') {
      resourceCalls++;
      expect(url.searchParams.get('type')).toBe('file');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-bot');
      return new Response('%PDF-test', { headers:{'content-type':'application/pdf'} });
    }
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
    if (url.pathname === '/open-apis/authen/v1/user_info') return ok({ open_id: verifiedUser, tenant_key: 'tenant_fixture', name: '测试本人' });
    if (url.pathname === '/open-apis/im/v1/chats') return page(chats);
    if (url.pathname.startsWith('/open-apis/im/v1/chats/')) return ok(chats.find(chat => url.pathname.endsWith('/' + chat.chat_id)));
    if (url.pathname === '/open-apis/im/v1/messages/search') {
      const { filter } = JSON.parse(String(init?.body));
      const item = filter.chat_type === 'p2p' ? direct : group;
      const inWindow = Date.parse(filter.time_range.start_time) <= arrivedAt && Date.parse(filter.time_range.end_time) >= arrivedAt;
      return page(inWindow ? [{ id: item.message_id }] : []);
    }
    if (url.pathname === '/open-apis/im/v1/messages/mget') {
      return ok({ items: [direct, group, file].filter(item => url.searchParams.getAll('message_ids').includes(item.message_id)) });
    }
    if (url.pathname === '/open-apis/im/v1/messages' && init?.method === 'GET') {
      return page([direct, group].filter(item => item.chat_id === url.searchParams.get('container_id') && arrivedAt <= Number(url.searchParams.get('end_time')) * 1000));
    }
    if (url.pathname === `/open-apis/im/v1/messages/${group.message_id}/reply` && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      deliveries.push(payload);
      return ok({
        ...wireMessage('om_fixture_reply', group.chat_id, JSON.parse(payload.content).text, acceptedAt, verifiedUser),
        root_id: group.message_id, parent_id: group.message_id, thread_id: 'omt_fixture_topic',
      });
    }
    unexpected.push(url.pathname);
    throw new Error(`Unexpected Feishu fixture route ${url.pathname}`);
  });
  const deps = { chatDatabasePath: join(folder, 'chat.db'), feishuConfig: () => appConfig, feishuFetch: transport };

  let built: BuiltApp | undefined;
  try {
    built = await buildApp(config, deps);
    built.ctx.clock.pin(startAt);
    built.ctx.db.run("UPDATE schema_migrations SET applied_at=? WHERE id='015_priority_inbox'", [startAt]);
    built.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner, '测试工作台本人', startAt]);
    await setOwnerPassword(built.ctx, owner, password);
    async function login(deviceName: string) {
      const res = await built!.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { deviceName, password, mode: 'cookie' } });
      expect(res.statusCode).toBe(200);
      const raw = res.headers['set-cookie'];
      const cookie = (Array.isArray(raw) ? raw[0] : raw)!.split(';')[0]!;
      const sessionId: string = res.json().sessionId;
      const session = await built!.app.inject({ url: '/v1/auth/session', headers: { cookie } });
      expect(session.json()).toMatchObject({ owner: { id: owner }, session: { id: sessionId, deviceName }, devAutoLogin: false });
      return {
        sessionId,
        get: (url: string) => built!.app.inject({ url, headers: { cookie } }),
        write: (method: 'POST' | 'PUT', url: string, payload: object, key = randomUUID()) => built!.app.inject({
          method, url, payload, headers: { cookie, 'idempotency-key': key },
        }),
      };
    }
    const desk = await login('测试桌面');
    const phone = await login('测试手机');
    expect(desk.sessionId).not.toBe(phone.sessionId);

    const started = await desk.write('POST', '/v1/chat/oauth/feishu/start', { organizationAllowsSingapore: true });
    expect(started.statusCode).toBe(200);
    const authorize = new URL(started.json().authorizeUrl);
    expect(authorize.origin + authorize.pathname).toBe('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    codeChallenge = authorize.searchParams.get('code_challenge')!;
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const finished = await desk.get(`${callback}?${new URLSearchParams({ state: authorize.searchParams.get('state')!, code: 'synthetic-code' })}`);
    expect(finished.statusCode).toBe(303);
    expect(finished.headers.location).toBe('/connections?feishu=connected');
    expect((await phone.get('/v1/chat/setup')).json()).toMatchObject({
      storageReady: true, appConfigured: true, accounts: [{ directRead: true, groupRead: true, sendAsSelf: true }],
    });
    await built.ctx.jobs.drain();

    const listPath = '/v1/conversations?filter=unread';
    expect((await desk.get(listPath)).json().items).toEqual([]);
    built.ctx.clock.pin(startAt + 11000);
    expect((await phone.write('POST', '/v1/chat/activity', {})).json()).toEqual({ queued: true });
    await built.ctx.jobs.drain();
    const list = (await desk.get(listPath)).json<{ items: Array<{ id: string; title: string }> }>();
    expect((await phone.get(listPath)).json().items).toEqual(list.items);
    expect(list.items).toHaveLength(2);
    const directPath = '/v1/conversations/' + list.items.find(item => item.title === chats[0]!.name)!.id;
    const groupPath = '/v1/conversations/' + list.items.find(item => item.title === chats[1]!.name)!.id;
    expect((await desk.get(directPath)).json()).toMatchObject({
      conversation: { unreadCount: 1, chatType: 'direct' }, messages: [{ mine: false, text: '私聊中的新消息' }],
    });
    const groupThread = (await phone.get(groupPath)).json();
    expect(groupThread).toMatchObject({
      conversation: { unreadCount: 1, mentionsMe: true }, messages: [{ text: '@测试本人 请看设计稿', canReplyInThread: true }],
      permission: { accountLabel: '测试本人', canSendAsSelf: true },
    });
    const inbox = (await desk.get('/v1/inbox')).json();
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0].source).toMatchObject({ type: 'message', messageId: groupThread.messages[0].id,
      conversationId: groupThread.conversation.id, connectionId: groupThread.permission.connectionId });
    expect((await phone.get('/v1/inbox')).json()).toEqual(inbox);

    const send = { clientMessageId: randomUUID(), text: '我会更新设计稿。', draftVersion: 1, replyToMessageId: groupThread.messages[0].id };
    const saved = await desk.write('PUT', groupPath + '/draft', { text: send.text, baseVersion: 0, replyToMessageId: send.replyToMessageId });
    expect(saved.statusCode).toBe(200);
    expect((await phone.get(groupPath)).json().draft).toEqual(saved.json());
    const sent = await phone.write('POST', groupPath + '/messages', send, send.clientMessageId);
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toMatchObject({ status: 'sending', confirmedAt: null });
    const newer = await desk.write('PUT', groupPath + '/draft', { text: '另一个未发送草稿。', baseVersion: 1, replyToMessageId: null });
    expect(newer.statusCode).toBe(200);
    await built.ctx.jobs.drain();
    expect(deliveries).toEqual([{ uuid: expect.any(String), msg_type: 'text', content: JSON.stringify({ text: send.text }), reply_in_thread: true }]);

    await built.close();
    built = undefined;
    built = await buildApp(config, deps);
    expect((await phone.get('/v1/inbox')).json().items.map((item: { id: string }) => item.id)).toEqual([inbox.items[0].id]);
    const receiptPath = groupPath + '/messages/' + send.clientMessageId;
    const receipt = (await phone.get(receiptPath)).json();
    expect(receipt).toMatchObject({ id: sent.json().id, mine: true, status: 'sent', confirmedAt: toBjIso(acceptedAt) });
    expect((await desk.get(receiptPath)).json()).toEqual(receipt);
    expect((await phone.get(groupPath)).json().draft).toEqual(newer.json());
    const replay = await desk.write('POST', groupPath + '/messages', send, send.clientMessageId);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json().id).toBe(receipt.id);
    const sameMessage = await desk.write('POST', groupPath + '/messages', send);
    expect(sameMessage.statusCode).toBe(200);
    expect(sameMessage.json()).toEqual(receipt);
    await built.ctx.jobs.drain();
    expect(deliveries).toHaveLength(1);
    const verifiedFile = (await built.ctx.feishu.getMessages(token,[file.message_id]))[0]!;
    ingestFeishuMessage(built.ctx, owner, groupThread.permission.connectionId, verifiedUser, verifiedFile, startAt);
    const getFile = async () => (await phone.get(groupPath)).json().messages.find((m: {text:string}) => m.text.includes('课件.pdf'));
    const storedFile = await getFile();
    expect(storedFile.feishuAttachments).toEqual([{ name:'课件.pdf', kind:'file' }]);
    const download = '/v1/messages/' + storedFile.id + '/feishu-attachments/0';
    expect((await desk.get(download)).statusCode).toBe(403);
    resourceChatIds.push(group.chat_id);
    expect((await getFile()).feishuAttachments[0].downloadUrl).toBe(download);
    expect((await built.app.inject({url:download})).statusCode).toBe(401);
    const attachment = await phone.get(download);
    expect(attachment.statusCode).toBe(200);
    expect(attachment.rawPayload.toString()).toBe('%PDF-test');
    expect(attachment.headers['cache-control']).toContain('no-store');
    expect(attachment.headers['content-disposition']).toContain('attachment;');
    file.deleted = true;
    expect((await phone.get(download)).statusCode).toBe(404);
    expect(resourceCalls).toBe(1);
    expect(unexpected).toEqual([]);
  } finally {
    await built?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('covers direct/group/topic sends, timeout reconciliation preserving draft B on late receipt, and missing-permission sub-scenarios', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'stone-feishu-send-matrix-'));
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, {
    databasePath: join(folder, 'workbench.db'), credentialsKey: Buffer.alloc(32, 31), devAutoLogin: false, devRoutesEnabled: false,
  });
  const callback = '/v1/chat/oauth/feishu/callback';
  const appConfig = { appId: 'cli_send_matrix_fixture', appSecret: 'synthetic-secret', callbackUrl: MAIL_ORIGIN + callback };
  const owner = 'own_send_matrix_fixture';
  const password = 'synthetic matrix password';
  const verifiedUser = 'ou_matrix_owner';
  const token = 'synthetic-matrix-access';
  const startAt = Math.floor(Date.now() / 1000) * 1000;
  const arrivedAt = startAt + 5000;
  const acceptedAt = startAt + 15000;
  const readOnlyScopes = FEISHU_SCOPES.filter(s => s !== 'im:message.send_as_user');
  const chats = [
    { chat_id: 'oc_direct_matrix', chat_mode: 'p2p', name: '测试私聊联系人' },
    { chat_id: 'oc_group_matrix', chat_mode: 'group', name: '测试话题群' },
  ];
  const wireMessage = (messageId: string, chatId: string, text: string, sentAt: number, from = 'ou_matrix_peer') => ({
    message_id: messageId, chat_id: chatId, msg_type: 'text', create_time: String(sentAt),
    sender: { id: from, sender_type: 'user', id_type: 'open_id', sender_name: '测试同伴' },
    body: { content: JSON.stringify({ text }) },
  });
  const directIn = wireMessage('om_matrix_direct_in', chats[0]!.chat_id, '单聊收到请回复', arrivedAt);
  const groupIn = wireMessage('om_matrix_group_in', chats[1]!.chat_id, '群内讨论原消息', arrivedAt);
  const ok = (data: unknown) => Response.json({ code: 0, data });
  const page = (items: unknown[]) => ok({ items, has_more: false });

  let currentGrantScopes = [...readOnlyScopes];
  let nextSendFailure: { status: number; code: number; msg: string } | null = null;
  let sendSeq = 0;
  const sentRequests: Array<{ pathname: string; query: string; body: Record<string, unknown> }> = [];

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === 'https://accounts.feishu.cn/oauth/v3/token') {
      return Response.json({
        code: 0,
        access_token: token,
        refresh_token: 'synthetic-refresh-token',
        expires_in: 3600,
        refresh_token_expires_in: 86400,
        scope: currentGrantScopes.join(' '),
        token_type: 'Bearer',
      });
    }
    if (url.pathname === '/open-apis/authen/v1/user_info') {
      return ok({ open_id: verifiedUser, tenant_key: 'tenant_matrix', name: '测试本人' });
    }
    if (url.pathname === '/open-apis/im/v1/chats') return page(chats);
    if (url.pathname.startsWith('/open-apis/im/v1/chats/')) {
      return ok(chats.find(c => url.pathname.endsWith('/' + c.chat_id)));
    }
    if (url.pathname === '/open-apis/im/v1/messages/search') {
      const { filter } = JSON.parse(String(init?.body));
      const item = filter.chat_type === 'p2p' ? directIn : groupIn;
      const inWindow = Date.parse(filter.time_range.start_time) <= arrivedAt && Date.parse(filter.time_range.end_time) >= arrivedAt;
      return page(inWindow ? [{ id: item.message_id }] : []);
    }
    if (url.pathname === '/open-apis/im/v1/messages/mget') {
      return ok({ items: [directIn, groupIn].filter(item => url.searchParams.getAll('message_ids').includes(item.message_id)) });
    }
    if (url.pathname === '/open-apis/im/v1/messages' && init?.method === 'GET') {
      return page([directIn, groupIn].filter(item => item.chat_id === url.searchParams.get('container_id')));
    }
    if (init?.method === 'POST' && (url.pathname === '/open-apis/im/v1/messages' || /^\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/.test(url.pathname))) {
      const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
      sentRequests.push({ pathname: url.pathname, query: url.searchParams.toString(), body: payload });
      if (nextSendFailure) {
        const fail = nextSendFailure;
        nextSendFailure = null;
        return Response.json({ code: fail.code, msg: fail.msg }, { status: fail.status });
      }
      const msgId = `om_matrix_out_${++sendSeq}`;
      const text = JSON.parse(String(payload.content)).text as string;
      if (url.pathname.endsWith('/reply')) {
        return ok({
          ...wireMessage(msgId, chats[1]!.chat_id, text, acceptedAt + sendSeq * 1000, verifiedUser),
          root_id: groupIn.message_id,
          parent_id: groupIn.message_id,
          thread_id: 'omt_matrix_topic',
        });
      }
      return ok(wireMessage(msgId, String(payload.receive_id), text, acceptedAt + sendSeq * 1000, verifiedUser));
    }
    throw new Error(`Unexpected Feishu route ${url.pathname}`);
  });

  let built: BuiltApp | undefined;
  try {
    built = await buildApp(config, {
      chatDatabasePath: join(folder, 'chat.db'),
      feishuConfig: () => appConfig,
      feishuFetch: transport,
    });
    built.ctx.clock.pin(startAt);
    built.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner, '测试本人', startAt]);
    await setOwnerPassword(built.ctx, owner, password);

    const loginRes = await built.app.inject({
      method: 'POST', url: '/v1/auth/login', payload: { deviceName: '测试桌面', password, mode: 'cookie' },
    });
    const rawCookie = loginRes.headers['set-cookie'];
    const cookie = (Array.isArray(rawCookie) ? rawCookie[0] : rawCookie)!.split(';')[0]!;
    const client = {
      get: (url: string) => built!.app.inject({ url, headers: { cookie } }),
      write: (method: 'POST' | 'PUT', url: string, payload?: object, key = randomUUID()) =>
        built!.app.inject({ method, url, payload, headers: { cookie, 'idempotency-key': key } }),
    };

    // 1. Sub-scenario: 20027 pending approval -> bind in read-only mode (6 read scopes, no im:message.send_as_user)
    const roStart = await client.write('POST', '/v1/chat/oauth/feishu/start', {
      organizationAllowsSingapore: true, readOnly: true,
    });
    expect(roStart.statusCode).toBe(200);
    const roUrl = new URL(roStart.json().authorizeUrl);
    expect(roUrl.searchParams.get('scope')!.split(' ')).toEqual(readOnlyScopes);
    const roFinish = await client.get(`${callback}?${new URLSearchParams({ state: roUrl.searchParams.get('state')!, code: 'ro-code' })}`);
    expect(roFinish.statusCode).toBe(303);
    expect(roFinish.headers.location).toBe('/connections?feishu=connected');

    const roSetup = (await client.get('/v1/chat/setup')).json();
    expect(roSetup.accounts).toEqual([
      expect.objectContaining({
        directRead: true,
        groupRead: true,
        sendAsSelf: false,
        missingScopes: ['im:message.send_as_user'],
      }),
    ]);
    const connId: string = roSetup.accounts[0].connectionId;

    await built.ctx.jobs.drain();
    built.ctx.clock.pin(startAt + 11000);
    await client.write('POST', '/v1/chat/activity', {});
    await built.ctx.jobs.drain();

    const list = (await client.get('/v1/conversations?filter=all')).json<{ items: Array<{ id: string; title: string; chatType: string }> }>();
    const directConvId = list.items.find(i => i.chatType === 'direct')!.id;
    const groupConvId = list.items.find(i => i.chatType === 'group')!.id;
    const directPath = `/v1/conversations/${directConvId}`;
    const groupPath = `/v1/conversations/${groupConvId}`;

    // Cannot enable send permission without im:message.send_as_user
    const enableWithoutScope = await client.write('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: true });
    expect(enableWithoutScope.statusCode).toBe(403);
    expect(enableWithoutScope.json().error.code).toBe('FEISHU_SEND_SCOPE_REQUIRED');

    // Saving a draft in read-only mode works, but sending is blocked with 403 CHANNEL_READ_ONLY and draft is kept
    await client.write('PUT', `${directPath}/draft`, { text: '只读模式保留草稿', baseVersion: 0 });
    const roThread = (await client.get(directPath)).json();
    expect(roThread.permission).toMatchObject({
      canRead: true,
      canSendAsSelf: false,
      reason: '飞书当前为只读，不能以本人身份回复',
    });
    const roSend = await client.write('POST', `${directPath}/messages`, {
      clientMessageId: 'cmid-readonly-blocked', text: '只读模式保留草稿', draftVersion: 1,
    });
    expect(roSend.statusCode).toBe(403);
    expect(roSend.json().error.code).toBe('CHANNEL_READ_ONLY');
    expect((await client.get(directPath)).json().draft).toMatchObject({ text: '只读模式保留草稿', version: 1 });
    expect(sentRequests).toHaveLength(0);

    // 2. Reauthorize with full 7 scopes after organization approves im:message.send_as_user
    currentGrantScopes = [...FEISHU_SCOPES];
    const fullStart = await client.write('POST', '/v1/chat/oauth/feishu/start', {
      organizationAllowsSingapore: true, connectionId: connId, readOnly: false,
    });
    const fullUrl = new URL(fullStart.json().authorizeUrl);
    expect(fullUrl.searchParams.get('scope')!.split(' ')).toEqual(FEISHU_SCOPES);
    const fullFinish = await client.get(`${callback}?${new URLSearchParams({ state: fullUrl.searchParams.get('state')!, code: 'full-code' })}`);
    expect(fullFinish.headers.location).toBe('/connections?feishu=connected');
    expect((await client.get('/v1/chat/setup')).json().accounts[0]).toMatchObject({
      connectionId: connId, directRead: true, groupRead: true, sendAsSelf: true, missingScopes: [],
    });

    // 3. Dual-switch gate: owner disables workbench reply switch (canSendAsSelf: false) while platform grant has sendAsSelf: true
    const disableSwitch = await client.write('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: false });
    expect(disableSwitch.statusCode).toBe(200);
    expect(disableSwitch.json().canSendAsSelf).toBe(false);
    const switchBlocked = await client.write('POST', `${directPath}/messages`, {
      clientMessageId: 'cmid-switch-disabled', text: '只读模式保留草稿', draftVersion: 1,
    });
    expect(switchBlocked.statusCode).toBe(403);
    expect(switchBlocked.json().error.code).toBe('CHANNEL_READ_ONLY');
    expect(sentRequests).toHaveLength(0);

    // Re-enable workbench reply switch
    const enableSwitch = await client.write('PUT', `/v1/connections/${connId}/permissions`, { canSendAsSelf: true });
    expect(enableSwitch.statusCode).toBe(200);
    expect(enableSwitch.json().canSendAsSelf).toBe(true);

    // 4. Direct chat (p2p) send with original clientMessageId
    const directSend = await client.write('POST', `${directPath}/messages`, {
      clientMessageId: 'cmid-direct-send-01', text: '只读模式保留草稿', draftVersion: 1,
    });
    expect(directSend.statusCode).toBe(201);
    await built.ctx.jobs.drain();
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]).toMatchObject({
      pathname: '/open-apis/im/v1/messages',
      query: 'receive_id_type=chat_id',
      body: {
        receive_id: chats[0]!.chat_id,
        msg_type: 'text',
        content: JSON.stringify({ text: '只读模式保留草稿' }),
        uuid: expect.any(String),
      },
    });
    const directAfter = (await client.get(directPath)).json();
    const directSentMsg = directAfter.messages.find((m: any) => m.clientMessageId === 'cmid-direct-send-01');
    expect(directSentMsg).toMatchObject({
      mine: true,
      authorName: '我',
      authorType: 'user',
      status: 'sent',
      text: '只读模式保留草稿',
      confirmedAt: toBjIso(acceptedAt + 1000),
    });
    expect(directAfter.draft).toMatchObject({ text: '', version: 2 });

    // 5. Group chat normal send (receive_id_type=chat_id) + Group topic reply (reply_in_thread: true)
    await client.write('PUT', `${groupPath}/draft`, { text: '群聊普通回复', baseVersion: 0 });
    const groupNormal = await client.write('POST', `${groupPath}/messages`, {
      clientMessageId: 'cmid-group-normal-01', text: '群聊普通回复', draftVersion: 1,
    });
    expect(groupNormal.statusCode).toBe(201);
    await built.ctx.jobs.drain();
    expect(sentRequests[1]).toMatchObject({
      pathname: '/open-apis/im/v1/messages',
      query: 'receive_id_type=chat_id',
      body: { receive_id: chats[1]!.chat_id, msg_type: 'text', content: JSON.stringify({ text: '群聊普通回复' }) },
    });

    const groupDetail = (await client.get(groupPath)).json();
    const rootLocalId: string = groupDetail.messages.find((m: any) => m.text === '群内讨论原消息').id;
    await client.write('PUT', `${groupPath}/draft`, { text: '群聊话题内回复', baseVersion: 2, replyToMessageId: rootLocalId });
    const groupTopic = await client.write('POST', `${groupPath}/messages`, {
      clientMessageId: 'cmid-group-topic-01', text: '群聊话题内回复', draftVersion: 3, replyToMessageId: rootLocalId,
    });
    expect(groupTopic.statusCode).toBe(201);
    await built.ctx.jobs.drain();
    expect(sentRequests[2]).toMatchObject({
      pathname: `/open-apis/im/v1/messages/${groupIn.message_id}/reply`,
      body: { reply_in_thread: true, msg_type: 'text', content: JSON.stringify({ text: '群聊话题内回复' }) },
    });

    // 6. Send A times out (230049 uncertain delivery) -> blocks retry & duplicate send -> user drafts B -> late receipt of A clears only A and keeps B
    await client.write('PUT', `${directPath}/draft`, { text: 'A：超时待核对消息', baseVersion: 2 });
    nextSendFailure = { status: 400, code: 230049, msg: 'The message is being sent.' };
    const sendA = await client.write('POST', `${directPath}/messages`, {
      clientMessageId: 'cmid-timeout-A', text: 'A：超时待核对消息', draftVersion: 3,
    });
    expect(sendA.statusCode).toBe(201);
    await built.ctx.jobs.drain();

    const msgAId: string = sendA.json().id;
    const pendingA = (await client.get(`/v1/messages/${msgAId}`)).json();
    expect(pendingA).toMatchObject({
      id: msgAId,
      status: 'pending_confirmation',
      canReconcile: true,
      canRetry: false,
      clientMessageId: 'cmid-timeout-A',
      draftVersion: 3,
    });
    // Retry is forbidden while pending_confirmation
    expect((await client.write('POST', `/v1/messages/${msgAId}/retry`)).statusCode).toBe(409);
    // Duplicate send from the same draftVersion is blocked
    const dupA = await client.write('POST', `${directPath}/messages`, {
      clientMessageId: 'cmid-timeout-A-dup', text: 'A：超时待核对消息', draftVersion: 3,
    });
    expect(dupA.statusCode).toBe(409);
    expect(dupA.json().error.code).toBe('PREVIOUS_SEND_UNCONFIRMED');

    // User refreshes and drafts B (version 4)
    const draftB = await client.write('PUT', `${directPath}/draft`, { text: 'B：超时后新起草的内容', baseVersion: 3 });
    expect(draftB.statusCode).toBe(200);
    expect(draftB.json()).toMatchObject({ text: 'B：超时后新起草的内容', version: 4 });

    // Late receipt for A arrives: A becomes sent, draft B (version 4) is untouched
    applyDelivered(built.ctx, msgAId, 'om_matrix_late_A', acceptedAt + 9000);
    expect((await client.get(`/v1/messages/${msgAId}`)).json()).toMatchObject({
      id: msgAId,
      status: 'sent',
      confirmedAt: toBjIso(acceptedAt + 9000),
    });
    expect((await client.get(directPath)).json().draft).toMatchObject({
      text: 'B：超时后新起草的内容',
      version: 4,
    });

    // 7. Definite platform rejections: group muted (230013) -> failed (PLATFORM_REJECTED) -> retry on same bubble with same clientMessageId & uuid; rate limit (99991400) -> RATE_LIMITED; token revoked (99991663) -> AUTH_REVOKED
    await client.write('PUT', `${groupPath}/draft`, { text: '禁言群测试发送', baseVersion: 4 });
    nextSendFailure = { status: 403, code: 230013, msg: 'no permission to send message in this chat' };
    const mutedSend = await client.write('POST', `${groupPath}/messages`, {
      clientMessageId: 'cmid-group-muted-01', text: '禁言群测试发送', draftVersion: 5,
    });
    expect(mutedSend.statusCode).toBe(201);
    await built.ctx.jobs.drain();
    const mutedId: string = mutedSend.json().id;
    const mutedView = (await client.get(`/v1/messages/${mutedId}`)).json();
    expect(mutedView).toMatchObject({
      id: mutedId,
      status: 'failed',
      canRetry: true,
      canReconcile: false,
      failure: { code: 'PLATFORM_REJECTED' },
    });
    const firstMutedUuid = sentRequests.at(-1)!.body.uuid;

    // Retry after group is unmuted: reuses the exact same bubble, clientMessageId, and deterministic Feishu uuid
    const retried = await client.write('POST', `/v1/messages/${mutedId}/retry`);
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ id: mutedId, status: 'sending', clientMessageId: 'cmid-group-muted-01' });
    await built.ctx.jobs.drain();
    expect(sentRequests.at(-1)!.body.uuid).toBe(firstMutedUuid);
    expect((await client.get(`/v1/messages/${mutedId}`)).json()).toMatchObject({
      id: mutedId,
      status: 'sent',
      clientMessageId: 'cmid-group-muted-01',
    });

    // Rate limited (99991400) -> RATE_LIMITED
    await client.write('PUT', `${groupPath}/draft`, { text: '频控测试消息', baseVersion: 6 });
    nextSendFailure = { status: 429, code: 99991400, msg: 'rate limit exceeded' };
    const rateSend = await client.write('POST', `${groupPath}/messages`, {
      clientMessageId: 'cmid-group-rate-01', text: '频控测试消息', draftVersion: 7,
    });
    await built.ctx.jobs.drain();
    expect((await client.get(`/v1/messages/${rateSend.json().id}`)).json()).toMatchObject({
      status: 'failed',
      canRetry: true,
      failure: { code: 'RATE_LIMITED' },
    });

    // Auth revoked on platform (99991663) -> AUTH_REVOKED and connection transitions to needs_reauth
    await client.write('PUT', `${groupPath}/draft`, { text: '撤权测试消息', baseVersion: 7 });
    nextSendFailure = { status: 401, code: 99991663, msg: 'user access token invalid' };
    const authSend = await client.write('POST', `${groupPath}/messages`, {
      clientMessageId: 'cmid-group-auth-01', text: '撤权测试消息', draftVersion: 8,
    });
    await built.ctx.jobs.drain();
    expect((await client.get(`/v1/messages/${authSend.json().id}`)).json()).toMatchObject({
      status: 'failed',
      canRetry: true,
      failure: { code: 'AUTH_REVOKED', nextAction: { kind: 'reauthorize', href: '/connections' } },
    });
    expect((await client.get(`/v1/connections/${connId}`)).json()).toMatchObject({
      id: connId,
      status: 'needs_reauth',
      canSendAsSelf: false,
    });
  } finally {
    await built?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
