import { describe, it, expect, vi } from 'vitest';
import { FeishuClient, abilities, type FeishuAppConfig } from '../src/connectors/feishu/client.js';

const app: FeishuAppConfig = { appId: 'cli_test', appSecret: 'test-secret', callbackUrl: 'https://example.test/oauth' };
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const ok = (data: unknown) => Response.json({ code: 0, data });
function stub(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => responses.shift()!);
}
const message = {
  message_id: 'om_a',
  chat_id: 'oc_1',
  msg_type: 'text',
  create_time: '1710000000000',
  sender: { id: 'ou_user', sender_type: 'user', id_type: 'open_id' },
  body: { content: '{"text":"早上好"}' },
};

describe('official Feishu user API', () => {
  it('keeps readable localized posts and labeled attachment keys, and clears recalled attachments', async () => {
    const localized = { ...message, msg_type: 'post', body: { content: JSON.stringify({ zh_cn: {
      title: '验收', content: [[{ tag: 'text', text: '图例' }, { tag: 'img', image_key: 'img_fixture' }]],
    } }) } };
    const file = { ...message, message_id: 'om_doc', msg_type: 'file',
      body: { content: JSON.stringify({ file_key: 'file_fixture', file_name: '资料.pdf' }) } };
    const client = new FeishuClient(stub(ok({ items: [localized, file, { ...file, message_id: 'om_withdrawn', deleted: true }] })));
    const data = await client.getMessages('test', ['om_a','om_doc','om_withdrawn']);
    expect(data[0]).toMatchObject({ text: '验收\n图例［图片］', attachments: [{ kind: 'image', key: 'img_fixture', name: '图片' }] });
    expect(data[1]).toMatchObject({ attachments: [{ kind: 'file', key: 'file_fixture', name: '资料.pdf' }] });
    expect(data[2]).toMatchObject({ text: '消息已撤回', attachments: [] });
  });

  it('posts the PKCE verifier, original callback and explicit scope to the PKCE-compatible v2 token endpoint', async () => {
    const api = stub(
      Response.json({ code: 0, access_token: 'user', expires_in: 3600, scope: 'im:message', token_type: 'Bearer' }),
    );
    const client = new FeishuClient(api);
    const grant = await client.exchange(app, 'fixture+code&=', verifier, ['im:message']);
    expect(grant.scopes).toEqual(['im:message']);
    const [url, init] = api.mock.calls[0]!;
    expect(String(url)).toBe('https://open.feishu.cn/open-apis/authen/v2/oauth/token');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json; charset=utf-8');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(JSON.parse(String(init?.body))).toEqual({
      client_id: app.appId, client_secret: app.appSecret, grant_type: 'authorization_code',
      code: 'fixture+code&=', code_verifier: verifier, redirect_uri: app.callbackUrl, scope: 'im:message',
    });
    expect(init?.redirect).toBe('error');
  });
  it('rejects a missing or malformed verifier locally and never retries a rejected code', async () => {
    const api = stub(Response.json({ code: 20049 }, { status: 400 }));
    const client = new FeishuClient(api);
    for (const invalid of ['', 'too-short', 'a'.repeat(129), '汉'.repeat(43)]) {
      await expect(client.exchange(app, 'synthetic', invalid)).rejects.toMatchObject({ kind: 'invalid_response' });
    }
    expect(api).not.toHaveBeenCalled();
    await expect(client.exchange(app, 'synthetic', verifier)).rejects.toMatchObject({ providerCode: 20049 });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('requests explicit scopes on exchange and refresh and accepts a smaller actual result', async () => {
    const config = { ...app, scopes: ['offline_access', 'im:message', 'im:message.send_as_user'] };
    const payload = {
      code: 0,
      access_token: 'synthetic',
      token_type: 'Bearer',
      expires_in: 100,
      scope: 'offline_access im:message',
      refresh_token: 'synthetic-refresh',
    };
    const api = stub(Response.json(payload), Response.json({ ...payload, refresh_token: 'fixture-rotated' }));
    const c = new FeishuClient(api);
    const grant = await c.exchange(config, 'code', verifier);
    expect((await c.refresh(config, grant.refreshToken!, grant.scopes)).refreshToken).toBe('fixture-rotated');
    const [exchange, refresh] = api.mock.calls;
    expect(JSON.parse(String(exchange![1]?.body)).scope).toBe(config.scopes.join(' '));
    const [url, init] = refresh!;
    expect(String(url)).toBe('https://accounts.feishu.cn/oauth/v3/token');
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      grant_type: 'refresh_token', refresh_token: 'synthetic-refresh', scope: grant.scopes.join(' '),
      client_id: app.appId, client_secret: app.appSecret,
    });
  });
  it('rejects malformed or overbroad v3 refresh responses without falling back', async () => {
    const payload = { code: 0, access_token: 'fixture', expires_in: 3600, scope: 'im:message', token_type: 'Bearer' };
    for (const [overrides, kind] of [
      [{ scope: undefined }, 'invalid_response'],
      [{ token_type: undefined }, 'invalid_response'],
      [{ token_type: 'unknown' }, 'invalid_response'],
      [{ scope: 'im:message im:message.send_as_user' }, 'permission'],
    ] as const) {
      const api = stub(Response.json({ ...payload, ...overrides }));
      await expect(new FeishuClient(api).refresh(app, 'fixture', ['im:message'])).rejects.toMatchObject({ kind });
      expect(api).toHaveBeenCalledTimes(1);
    }
  });
  it('uses typed time-window searches, repeated batch IDs, omits bounds for thread history', async () => {
    const api = stub(
      ok({ items: [{ id: 'om_a' }], has_more: true, page_token: 'next' }),
      ok({ items: [message] }),
      ok({ items: [], has_more: false }),
    );
    const client = new FeishuClient(api);
    expect(await client.searchMessages('user', { startMs: 1710000000012, endMs: 1710001000045, chatType: 'p2p' })).toEqual({
      items: ['om_a'],
      nextPageToken: 'next',
    });
    const [url, req] = api.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe('/open-apis/im/v1/messages/search');
    expect(new Headers(req?.headers).get('authorization')).toBe('Bearer user');
    expect(JSON.parse(String(req?.body)).filter).toEqual({
      chat_type: 'p2p',
      time_range: { start_time: '2024-03-09T16:00:00Z', end_time: '2024-03-09T16:16:41Z' },
    });
    expect((await client.getMessages('user', ['om_a', 'om_b']))[0]).toMatchObject({
      id: 'om_a',
      chatId: 'oc_1',
      text: '早上好',
    });
    expect(new URL(String(api.mock.calls[1]![0])).searchParams.getAll('message_ids')).toEqual(['om_a', 'om_b']);
    await client.history('user', { containerType: 'thread', containerId: 'omt_1', startMs: 1, endMs: 5000 });
    expect(new URL(String(api.mock.calls[2]![0])).searchParams.has('start_time')).toBe(false);
  });
  it('requires both send grants and refuses ambiguous receipts', async () => {
    expect(abilities(['im:message.send_as_user']).sendAsSelf).toBe(false);
    expect(abilities(['im:message', 'im:message.send_as_user']).sendAsSelf).toBe(true);
    const api = stub(
      ok({ ...message, chat_id: 'other' }),
      ok({ ...message, root_id: 'om_root', parent_id: 'om_root', thread_id: 'omt_1' }),
    );
    const client = new FeishuClient(api);
    const input = { externalConversationId: 'oc_1', clientMessageId: 'logical-0001', text: '早上好' };
    await expect(client.send('user', 'ou_user', input)).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(await client.send('user', 'ou_user', { ...input, threadRootId: 'om_root' })).toMatchObject({
      externalMessageId: 'om_a',
    });
    expect(new URL(String(api.mock.calls[1]![0])).pathname).toBe('/open-apis/im/v1/messages/om_root/reply');
    expect(JSON.parse(String(api.mock.calls[1]![1]?.body))).toMatchObject({
      reply_in_thread: true,
      uuid: expect.any(String),
    });
  });
  it('binds a reply receipt to the expected topic when replying to one of its children', async () => {
    const reply = { ...message, thread_id: 'omt_topic', root_id: 'om_root', parent_id: 'om_root' };
    const client = new FeishuClient(stub(ok(reply), ok({ ...reply, thread_id: 'omt_other', root_id: 'om_child' })));
    const req = {
      externalConversationId: 'oc_1',
      clientMessageId: 'logical-1',
      text: '早上好',
      threadRootId: 'om_child',
      expectedThreadId: 'omt_topic',
    };
    expect(await client.send('u', 'ou_user', req)).toMatchObject({ outcome: 'accepted' });
    await expect(client.send('u', 'ou_user', req)).rejects.toMatchObject({ kind: 'invalid_response' });
  });
  it('preserves uncertain delivery when Feishu reports 230049 message still sending', async () => {
    const api = stub(Response.json({ code: 230049, msg: 'The message is being sent.' }, { status: 400 }));
    await expect(
      new FeishuClient(api).send('user', 'ou_user', {
        externalConversationId: 'oc_1',
        clientMessageId: 'logical-id',
        text: '消息',
      }),
    ).rejects.toMatchObject({ kind: 'unavailable', providerCode: 230049 });
  });
  it('redacts upstream errors, preserves rate-limit delays, and rejects truncated pagination', async () => {
    const api = stub(
      Response.json({ code: 99991400, msg: 'private contents' }, { status: 429, headers: { 'Retry-After': '7' } }),
      ok({ has_more: true, items: [] }),
    );
    const client = new FeishuClient(api);
    await expect(client.listChats('user')).rejects.toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 7000,
      message: expect.not.stringContaining('private'),
    });
    await expect(client.listChats('user')).rejects.toMatchObject({ kind: 'invalid_response' });
  });
  it('resolves placeholder Feishu default names to en_name when available', async () => {
    const api = stub(
      ok({ open_id: 'ou_1', tenant_key: 't_1', name: '用户054008', en_name: 'Russell' }),
      ok({ open_id: 'ou_2', tenant_key: 't_1', name: '林晨', en_name: 'Chen' }),
    );
    const client = new FeishuClient(api);
    expect(await client.identity('u1')).toEqual({ openId: 'ou_1', tenantKey: 't_1', name: 'Russell' });
    expect(await client.identity('u2')).toEqual({ openId: 'ou_2', tenantKey: 't_1', name: '林晨' });
  });
});
