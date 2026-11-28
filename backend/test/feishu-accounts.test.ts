import { backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createSession } from '../src/modules/auth/routes.js';
import { FEISHU_SCOPES, FeishuApiError, FeishuClient, type FeishuGrant } from '../src/connectors/feishu/client.js';
import { sha256 } from '../src/platform/crypto.js';
import { withFeishuAccount } from '../src/modules/feishu/accounts.js';
import { MAIL_COOKIE, MAIL_ORIGIN, type MailGateway } from '../src/connectors/mail/types.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}

const cb = '/v1/chat/oauth/feishu/callback';
const owner = 'own_fixture';
let built: BuiltApp, cookie: string;
const grant = (changes: Partial<FeishuGrant> = {}): FeishuGrant => ({
  accessToken: 'access-fixture',
  refreshToken: 'refresh-fixture',
  expiresAt: Date.now() + 3600_000,
  refreshExpiresAt: Date.now() + 86400_000,
  scopes: FEISHU_SCOPES,
  ...changes,
});
const headers = () => ({ host: new URL(MAIL_ORIGIN).host, origin: MAIL_ORIGIN, cookie, 'idempotency-key': randomUUID() });
const start = (connectionId?: string, consent = true, readOnly?: boolean) =>
  built.app.inject({
    method: 'POST',
    url: '/v1/chat/oauth/feishu/start',
    headers: headers(),
    payload: { organizationAllowsSingapore: consent, connectionId, readOnly },
  });
const finish = (state: string, c = cookie) =>
  built.app.inject({ url: cb + '?state=' + state + '&code=fake', headers: { host: new URL(MAIL_ORIGIN).host, cookie: c } });
async function bind() {
  const url = new URL((await start()).json().authorizeUrl);
  expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
  return built.ctx.db.get<{ id: string; credentials_enc: string }>('SELECT id,credentials_enc FROM connections')!;
}
const disconnect = (id: string) =>
  built.app.inject({ method: 'POST', url: '/v1/chat/accounts/' + id + '/disconnect', headers: headers() });
beforeEach(async () => {
  built = await buildApp(
    loadConfig(
      { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
      { databasePath: ':memory:', credentialsKey: Buffer.alloc(32, 7), devAutoLogin: false, devRoutesEnabled: false },
    ),
    {
      mail: {} as MailGateway,
      feishuFetch: vi.fn(async () => {
        throw new Error('Unexpected network');
      }),
      feishuConfig: () => ({ appId: 'cli_fixture', appSecret: 'secret-fixture', callbackUrl: MAIL_ORIGIN + cb }),
      chatDatabasePath: ':memory:',
    },
  );
  built.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner, '测试', Date.now()]);
  cookie = MAIL_COOKIE + '=' + createSession(built.ctx, owner, 'cookie', 'A').token;
  vi.spyOn(built.ctx.feishu, 'exchange').mockResolvedValue(grant());
  vi.spyOn(built.ctx.feishu, 'identity').mockResolvedValue({
    openId: 'ou_fixture',
    tenantKey: 'tenant-A',
    name: '测试身份',
  });
});
afterEach(async () => {
  await built.close();
  vi.restoreAllMocks();
});
describe('Feishu account lifecycle', () => {
  const readOnlyScopes = FEISHU_SCOPES.filter((scope) => scope !== 'im:message.send_as_user');
  it('rotates a stored v2 grant via v3 and closes the connection if the replacement is revoked', async () => {
    const oldRefresh = 'synthetic-v2+/=&';
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(
      grant({ scopes: readOnlyScopes, refreshToken: oldRefresh, expiresAt: Date.now() - 1000 }),
    );
    const url = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const { id } = built.ctx.db.get<{ id: string }>('SELECT id FROM connections')!;

    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        code: 0, access_token: 'synthetic-v3-access', refresh_token: 'synthetic-v3-refresh', token_type: 'Bearer',
        expires_in: 15, refresh_token_expires_in: 3600, scope: readOnlyScopes.join(' '),
      }))
      .mockResolvedValueOnce(Response.json({ code: 20064, error: 'invalid_grant' }, { status: 400 }));
    built.ctx.feishu = new FeishuClient(transport);
    const read = vi.fn(async (token: string) => token);
    expect(await withFeishuAccount(built.ctx, owner, id, read)).toBe('synthetic-v3-access');
    // The replacement is within the refresh window on the next normal read.
    await expect(withFeishuAccount(built.ctx, owner, id, read)).rejects.toThrow();
    await expect(withFeishuAccount(built.ctx, owner, id, read)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls.map(([url, init]) => {
      const form = new URLSearchParams(String(init?.body));
      return [String(url), form.get('refresh_token'), form.get('scope')];
    })).toEqual([oldRefresh, 'synthetic-v3-refresh'].map(token =>
      ['https://accounts.feishu.cn/oauth/v3/token', token, readOnlyScopes.join(' ')]));
    expect(built.ctx.db.get('SELECT status,credentials_enc,can_read,can_send_as_self FROM connections WHERE id=?', [id]))
      .toEqual({ status: 'needs_reauth', credentials_enc: null, can_read: 0, can_send_as_self: 0 });
  });
  it.each([
    ['exchange', 20009, 'app_unavailable'],
    ['exchange', 20069, 'app_unavailable'],
    ['identity', 20010, 'app_availability'],
    ['exchange', 20068, 'scope_mismatch'],
    ['exchange', 20049, 'verification_failed'],
  ] as const)('classifies %s failure %d without publishing provider details', async (stage, providerCode, result) => {
    const log = vi.spyOn(built.ctx.log, 'warn');
    const error = new FeishuApiError('permission', providerCode);
    error.message = 'synthetic-provider-body-access-fixture';
    vi.mocked(built.ctx.feishu[stage]).mockRejectedValueOnce(error);
    const uri = new URL((await start()).json().authorizeUrl);
    const response = await finish(uri.searchParams.get('state')!);
    expect(response.headers.location).toBe('/connections?feishu=' + result);
    expect(response.body).toBe('');
    expect(log.mock.calls).toEqual([[{ stage, kind: 'permission', providerCode }, 'feishu oauth callback failed']]);
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
  });
  it('keeps raw provider callback and untyped bind errors out of diagnostics', async () => {
    const log = vi.spyOn(built.ctx.log, 'warn');
    const uri = new URL((await start()).json().authorizeUrl);
    const state = uri.searchParams.get('state')!;
    const rejected = await built.app.inject({
      url: cb + '?state=' + state + '&error=provider-secret-fixture',
      headers: { host: new URL(MAIL_ORIGIN).host, cookie },
    });
    expect(rejected.headers.location).toBe('/connections?feishu=failed');
    expect(log.mock.calls).toEqual([[{ stage: 'provider_callback' }, 'feishu oauth callback failed']]);
    log.mockClear();
    const next = new URL((await start()).json().authorizeUrl);
    vi.spyOn(built.ctx.secrets, 'seal').mockImplementationOnce(() => { throw new Error('synthetic-private-token'); });
    expect((await finish(next.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=failed');
    expect(log.mock.calls).toEqual([[{ stage: 'bind' }, 'feishu oauth callback failed']]);
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
  });
  it('rejects a full-scope token for a read-only challenge before looking up identity', async () => {
    const url = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(readOnlyScopes);
    const state = url.searchParams.get('state')!;
    const row = built.ctx.db.get<{ requested_scopes: string }>(
      'SELECT requested_scopes FROM feishu_oauth_states WHERE state_hash=?',
      [sha256(state)],
    )!;
    expect(JSON.parse(row.requested_scopes)).toEqual(readOnlyScopes);
    expect((await finish(state)).headers.location).toBe('/connections?feishu=scope_mismatch');
    expect(vi.mocked(built.ctx.feishu.exchange).mock.calls[0]![3]).toEqual(readOnlyScopes);
    expect(built.ctx.feishu.identity).not.toHaveBeenCalled();
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
  });
  it('preserves read-only scope through rotation and permits a later full reauthorization', async () => {
    const url = new URL((await start(undefined, true, true)).json().authorizeUrl);
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(
      grant({ scopes: readOnlyScopes, expiresAt: Date.now() - 100 }),
    );
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const account = built.ctx.db.get<{ id: string; config: string; can_send_as_self: number }>(
      'SELECT id,config,can_send_as_self FROM connections',
    )!;
    expect(JSON.parse(account.config)).toMatchObject({ scopes: readOnlyScopes, allowedScopes: readOnlyScopes });
    expect(account.can_send_as_self).toBe(0);
    const refresh = vi.spyOn(built.ctx.feishu, 'refresh').mockResolvedValue(grant({ scopes: readOnlyScopes }));
    expect(await withFeishuAccount(built.ctx, owner, account.id, async (_token, rights) => rights)).toMatchObject({
      directRead: true,
      groupRead: true,
      sendAsSelf: false,
    });
    expect(refresh.mock.calls[0]![2]).toEqual(readOnlyScopes);
    const full = new URL((await start(account.id, true, false)).json().authorizeUrl);
    expect(full.searchParams.get('scope')!.split(' ')).toEqual(FEISHU_SCOPES);
    expect((await finish(full.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    expect(built.ctx.db.get('SELECT id,can_send_as_self FROM connections')).toMatchObject({
      id: account.id,
      can_send_as_self: 1,
    });
  });
  it('does not create a connection when a read-only callback grants no chat access', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({ scopes: ['offline_access', 'im:message'] }));
    const url = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=scope_mismatch');
    expect((await built.app.inject({ url: '/v1/chat/setup', headers: headers() })).json().accounts).toEqual([]);
  });
  it('disables the previous grant when the same account reauthorizes without any chat access', async () => {
    const row = await bind();
    const url = new URL((await start(row.id, true, true)).json().authorizeUrl);
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({ scopes: ['offline_access'] }));
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=scope_mismatch');
    expect(built.ctx.db.get('SELECT status,can_read,can_send_as_self,credentials_enc FROM connections WHERE id=?', [row.id]))
      .toEqual({ status: 'needs_reauth', can_read: 0, can_send_as_self: 0, credentials_enc: null });
    expect((await built.app.inject({ url: '/v1/chat/setup', headers: headers() })).json().accounts[0])
      .toMatchObject({ connectionId: row.id, directRead: false, groupRead: false, sendAsSelf: false });
    const enableSend = await built.app.inject({ method: 'PUT', url: '/v1/connections/' + row.id + '/permissions',
      headers: headers(), payload: { canSendAsSelf: true } });
    expect(enableSend.statusCode).toBe(403);
  });
  it('requires reauthorization when rotation removes all chat access', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({ expiresAt: Date.now() - 100 }));
    const row = await bind();
    vi.spyOn(built.ctx.feishu, 'refresh').mockResolvedValueOnce(grant({ scopes: ['offline_access'] }));
    const read = vi.fn(async () => 1);
    await expect(withFeishuAccount(built.ctx, owner, row.id, read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(built.ctx.db.get('SELECT status,can_read,can_send_as_self,credentials_enc FROM connections WHERE id=?', [row.id]))
      .toEqual({ status: 'needs_reauth', can_read: 0, can_send_as_self: 0, credentials_enc: null });
  });
  it('retains only group reads on a narrower reauthorization and stops at expiry without offline access', async () => {
    const row = await bind();
    const url = new URL((await start(row.id, true, true)).json().authorizeUrl);
    const expiresAt = Date.now() + 600_000;
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({
      scopes: ['im:message', 'im:message.group_msg:get_as_user'], expiresAt, refreshToken: null, refreshExpiresAt: null,
    }));
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const setup = await built.app.inject({ url: '/v1/chat/setup', headers: headers() });
    expect(setup.json().accounts).toEqual([expect.objectContaining({
      connectionId: row.id, directRead: false, groupRead: true, sendAsSelf: false,
    })]);
    const refresh = vi.spyOn(built.ctx.feishu, 'refresh');
    vi.spyOn(Date, 'now').mockReturnValue(expiresAt + 1);
    const read = vi.fn(async () => 1);
    await expect(withFeishuAccount(built.ctx, owner, row.id, read)).rejects.toThrow();
    expect(refresh).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(built.ctx.db.get('SELECT status,can_read,can_send_as_self FROM connections WHERE id=?', [row.id]))
      .toEqual({ status: 'needs_reauth', can_read: 0, can_send_as_self: 0 });
  });
  it('requires a read-capable scope combination and rejects client-supplied scopes', async () => {
    const config = built.ctx.feishuConfig()!;
    built.ctx.feishuConfig = () => ({ ...config, scopes: ['im:message', 'im:message.send_as_user'] });
    const response = await start(undefined, true, true);
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('FEISHU_READ_SCOPE_UNAVAILABLE');
    const arbitraryScopes = await built.app.inject({
      method: 'POST',
      url: '/v1/chat/oauth/feishu/start',
      headers: headers(),
      payload: { organizationAllowsSingapore: true, scopes: ['im:other'] },
    });
    expect(arbitraryScopes.statusCode).toBe(400);
    expect(built.ctx.db.get('SELECT state_hash FROM feishu_oauth_states')).toBeUndefined();
    built.ctx.feishuConfig = () => ({
      ...config,
      scopes: ['im:message:readonly', 'im:message.group_msg:get_as_user', 'im:message.send_as_user'],
    });
    const groupOnly = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect(groupOnly.searchParams.get('scope')).toBe('im:message:readonly im:message.group_msg:get_as_user');
  });
  it('refuses an overbroad token before identity or persistence', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValue(grant({ scopes: [...FEISHU_SCOPES, 'drive:drive'] }));
    const uri = new URL((await start()).json().authorizeUrl);
    expect((await finish(uri.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=scope_mismatch');
    expect(built.ctx.feishu.identity).not.toHaveBeenCalled();
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
  });
  it.each(['disconnect', 'disable send'])(
    'restores the older main database next to private state after %s',
    async (action) => {
      const row = await bind();
      const dir = mkdtempSync(join(tmpdir(), 'sh-feishu-restore-'));
      const main = join(dir, 'system.db'),
        chat = join(dir, 'chat.db');
      try {
        await backup(built.ctx.db.raw, main);
        if (action === 'disconnect') expect((await disconnect(row.id)).statusCode).toBe(200);
        else
          expect(
            (
              await built.app.inject({
                method: 'PUT',
                url: '/v1/connections/' + row.id + '/permissions',
                headers: headers(),
                payload: { canSendAsSelf: false },
              })
            ).statusCode,
          ).toBe(200);
        await backup(built.ctx.db.raw, chat, { source: 'chat_data' });
        const restored = await buildApp(
          { ...built.ctx.config, databasePath: main },
          {
            mail: {} as MailGateway,
            chatDatabasePath: chat,
            feishuConfig: built.ctx.feishuConfig,
            feishuFetch: vi.fn(async () => {
              throw new Error('unexpected transport');
            }),
          },
        );
        try {
          const operation = vi.fn(async () => 1);
          if (action === 'disable send') {
            expect(await withFeishuAccount(restored.ctx, owner, row.id, operation)).toBe(1);
            const connection = await restored.app.inject({ url: '/v1/connections/' + row.id, headers: headers() });
            expect(connection.json()).toMatchObject({ canRead: true, canSendAsSelf: false });
            return;
          }
          await expect(withFeishuAccount(restored.ctx, owner, row.id, operation)).rejects.toThrow();
          expect(operation).not.toHaveBeenCalled();
          const setup = await restored.app.inject({ url: '/v1/chat/setup', headers: headers() });
          expect(setup.json().accounts[0]).toMatchObject({ directRead: false, groupRead: false, sendAsSelf: false });
        } finally {
          await restored.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it('requires private storage and a configured app before it creates any OAuth state', async () => {
    const c = built.ctx.feishuConfig;
    built.ctx.feishuConfig = () => null;
    expect((await start()).json().error.code).toBe('FEISHU_CONFIG_REQUIRED');
    built.ctx.feishuConfig = c;
    vi.spyOn(built.ctx.db, 'chatStorageReady', 'get').mockReturnValue(false);
    expect((await start()).json().error.code).toBe('CHAT_STORAGE_UNAVAILABLE');
    expect(built.ctx.db.get('SELECT state_hash FROM feishu_oauth_states')).toBeUndefined();
  });
  it('consumes only the owning session challenge and compares verified identity on rebind', async () => {
    expect((await start(undefined, false)).statusCode).toBe(400);
    const uri = new URL((await start()).json().authorizeUrl);
    const state = uri.searchParams.get('state')!;
    const cookieB = MAIL_COOKIE + '=' + createSession(built.ctx, owner, 'cookie', 'B').token;
    expect((await finish(state, cookieB)).headers.location).toBe('/connections?feishu=expired');
    expect(built.ctx.feishu.exchange).not.toHaveBeenCalled();
    expect((await finish(state)).headers.location).toBe('/connections?feishu=connected');
    const verifier = vi.mocked(built.ctx.feishu.exchange).mock.calls[0]![2];
    expect(sha256(verifier)).toBe(uri.searchParams.get('code_challenge'));
    expect((await finish(state)).headers.location).toBe('/connections?feishu=expired');
    const row = built.ctx.db.get<{ id: string; credentials_enc: string }>('SELECT id,credentials_enc FROM connections')!;
    expect(row.credentials_enc).not.toContain('refresh-fixture');
    const log = vi.spyOn(built.ctx.log, 'warn');
    const rebind = new URL((await start(row.id)).json().authorizeUrl);
    vi.mocked(built.ctx.feishu.identity).mockResolvedValue({ openId: 'ou_fixture', tenantKey: 'other', name: '测试身份' });
    expect((await finish(rebind.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=account_mismatch');
    expect(log.mock.calls).toEqual([[{ stage: 'bind', appCode: 'FEISHU_ACCOUNT_MISMATCH' }, 'feishu oauth callback failed']]);
    expect(built.ctx.db.get<{ s: string }>('SELECT credentials_enc s FROM connections')?.s).toBe(row.credentials_enc);
  });
  it('binds the smaller actual read grant returned for a configured scope ceiling', async () => {
    const c = built.ctx.feishuConfig()!;
    built.ctx.feishuConfig = () => ({
      ...c,
      scopes: ['offline_access', 'im:message:readonly', 'im:message.p2p_msg:get_as_user'],
    });
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValue(
      grant({ scopes: ['im:message:readonly', 'im:message.p2p_msg:get_as_user'] }),
    );
    const url = new URL((await start()).json().authorizeUrl);
    expect(url.searchParams.get('scope')).not.toContain('send_as_user');
    expect((await finish(url.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const setup = await built.app.inject({ url: '/v1/chat/setup', headers: headers() });
    expect(setup.json().accounts[0]).toMatchObject({ directRead: true, groupRead: false, sendAsSelf: false });
    expect(setup.body).not.toContain('secret-fixture');
    const row = built.ctx.db.get<{ id: string; can_read: number; can_send_as_self: number }>('SELECT * FROM connections')!;
    expect(row).toMatchObject({ can_read: 1, can_send_as_self: 0 });
    await expect(
      withFeishuAccount(built.ctx, owner, row.id, (token) =>
        built.ctx.feishu.searchMessages(token, { startMs: 1, endMs: 10000 }),
      ),
    ).rejects.toMatchObject({ kind: 'permission' });
  });
  it('does not request identity with a late exchange result after disconnect', async () => {
    const row = await bind();
    const uri = new URL((await start(row.id)).json().authorizeUrl);
    const started = deferred<void>(),
      release = deferred<FeishuGrant>();
    vi.mocked(built.ctx.feishu.exchange).mockImplementationOnce(async () => {
      started.resolve();
      return release.promise;
    });
    const callback = finish(uri.searchParams.get('state')!).then((res) => res.headers.location);
    await started.promise;
    await disconnect(row.id);
    release.resolve(grant());
    expect(await callback).toBe('/connections?feishu=failed');
    expect(built.ctx.feishu.identity).toHaveBeenCalledTimes(1);
  });
  it('rejects a grant after logout while identity is being verified', async () => {
    const uri = new URL((await start()).json().authorizeUrl);
    const started = deferred<void>(),
      release = deferred<void>();
    vi.mocked(built.ctx.feishu.identity).mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { tenantKey: 'tenant-A', openId: 'ou_fixture', name: '测试' };
    });
    const callback = finish(uri.searchParams.get('state')!).then((res) => res.headers.location);
    await started.promise;
    built.ctx.db.run('UPDATE sessions SET revoked_at=? WHERE owner_id=?', [Date.now(), owner]);
    release.resolve();
    expect(await callback).not.toBe('/connections?feishu=connected');
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
  });
  it('rotates once for simultaneous callers and never restores disconnected credentials from a late refresh', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValue(grant({ expiresAt: Date.now() - 1000 }));
    const row = await bind();
    const started = deferred<void>(),
      release = deferred<FeishuGrant>();
    const refresh = vi.spyOn(built.ctx.feishu, 'refresh').mockImplementation(async () => {
      started.resolve();
      return release.promise;
    });
    const op = vi.fn(async () => 42);
    const reads = Promise.allSettled([
      withFeishuAccount(built.ctx, owner, row.id, op),
      withFeishuAccount(built.ctx, owner, row.id, op),
    ]);
    await started.promise;
    expect(refresh).toHaveBeenCalledTimes(1);
    expect((await disconnect(row.id)).json().connection.status).toBe('disconnected');
    release.resolve(grant({ refreshToken: 'later' }));
    expect((await reads).every((x) => x.status === 'rejected')).toBe(true);
    expect(op).not.toHaveBeenCalled();
    expect(built.ctx.db.get<{ s: string | null }>('SELECT credentials_enc s FROM connections')?.s).toBeNull();
  });
  it('does not regain an unapproved send permission during token rotation', async () => {
    const partial = ['offline_access', 'im:message', 'im:message.p2p_msg:get_as_user'];
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValue(grant({ expiresAt: Date.now() - 100, scopes: partial }));
    const row = await bind();
    const refresh = vi
      .spyOn(built.ctx.feishu, 'refresh')
      .mockResolvedValue(grant({ scopes: [...partial, 'im:message.send_as_user'] }));
    const op = vi.fn(async () => 42);
    await expect(withFeishuAccount(built.ctx, owner, row.id, op)).rejects.toThrow();
    expect(refresh.mock.calls[0]![2]).toEqual(partial);
    expect(op).not.toHaveBeenCalled();
    expect(
      built.ctx.db.get('SELECT credentials_enc,can_send_as_self,status FROM connections WHERE id=?', [row.id]),
    ).toMatchObject({ credentials_enc: null, can_send_as_self: 0, status: 'needs_reauth' });
  });
  it('uses returned scopes on refresh and honours a locally disabled send preference', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValue(grant({ expiresAt: Date.now() - 1000 }));
    const row = await bind();
    built.ctx.db.run(
      "UPDATE connections SET can_send_as_self=0,config=json_set(config,'$.sendEnabled',json('false')) WHERE id=?",
      [row.id],
    );
    vi.spyOn(built.ctx.feishu, 'refresh').mockResolvedValue(grant({ accessToken: 'rotated', refreshToken: 'next-refresh' }));
    expect(await withFeishuAccount(built.ctx, owner, row.id, async (token) => token)).toBe('rotated');
    const updated = built.ctx.db.get<{ credentials_enc: string; can_send_as_self: number }>('SELECT * FROM connections')!;
    expect(updated.can_send_as_self).toBe(0);
    expect(JSON.parse(built.ctx.secrets.open(updated.credentials_enc)).refreshToken).toBe('next-refresh');
  });
  it('handles access_denied by consuming state, blocking replay, and preserving existing read-only accounts', async () => {
    const fresh = new URL((await start(undefined, true, true)).json().authorizeUrl);
    const freshState = fresh.searchParams.get('state')!;
    const denied = await built.app.inject({
      url: cb + '?state=' + freshState + '&error=access_denied',
      headers: { host: new URL(MAIL_ORIGIN).host, cookie },
    });
    expect(denied.statusCode).toBe(303);
    expect(denied.headers.location).toBe('/connections?feishu=denied');
    expect(denied.headers['cache-control']).toBe('no-store');
    expect(denied.headers['referrer-policy']).toBe('no-referrer');
    expect(built.ctx.feishu.exchange).not.toHaveBeenCalled();
    expect(built.ctx.feishu.identity).not.toHaveBeenCalled();
    expect(built.ctx.db.get('SELECT id FROM connections')).toBeUndefined();
    // Replaying the consumed state must fail without calling token exchange.
    expect((await finish(freshState)).headers.location).toBe('/connections?feishu=expired');
    expect(built.ctx.feishu.exchange).not.toHaveBeenCalled();

    // Bind a read-only account, then deny a reauthorization attempt; existing account stays intact.
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({ scopes: readOnlyScopes }));
    const roStart = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect((await finish(roStart.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const existing = built.ctx.db.get<{ id: string; credentials_enc: string }>('SELECT id,credentials_enc FROM connections')!;
    const setup = await built.app.inject({ url: '/v1/chat/setup', headers: headers() });
    expect(setup.json().accounts).toEqual([
      {
        connectionId: existing.id,
        directRead: true,
        groupRead: true,
        sendAsSelf: false,
        missingScopes: ['im:message.send_as_user'],
      },
    ]);
    const enableSend = await built.app.inject({
      method: 'PUT',
      url: '/v1/connections/' + existing.id + '/permissions',
      headers: headers(),
      payload: { canSendAsSelf: true },
    });
    expect(enableSend.statusCode).toBe(403);
    expect(enableSend.json().error.code).toBe('FEISHU_SEND_SCOPE_REQUIRED');

    const reauth = new URL((await start(existing.id, true, false)).json().authorizeUrl);
    const reauthDenied = await built.app.inject({
      url: cb + '?state=' + reauth.searchParams.get('state')! + '&error=access_denied',
      headers: { host: new URL(MAIL_ORIGIN).host, cookie },
    });
    expect(reauthDenied.headers.location).toBe('/connections?feishu=denied');
    expect(built.ctx.db.get<{ credentials_enc: string; status: string }>('SELECT credentials_enc,status FROM connections WHERE id=?', [existing.id])).toEqual({
      credentials_enc: existing.credentials_enc,
      status: 'ok',
    });
  });
  it('preserves credentials on rate-limited refresh and revokes the grant on auth failure', async () => {
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(
      grant({ scopes: readOnlyScopes, expiresAt: Date.now() - 1000 }),
    );
    const startUrl = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect((await finish(startUrl.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const row = built.ctx.db.get<{ id: string; credentials_enc: string }>('SELECT id,credentials_enc FROM connections')!;
    const refresh = vi.spyOn(built.ctx.feishu, 'refresh');

    refresh.mockRejectedValueOnce(new FeishuApiError('rate_limit', 99991400, 5000));
    await expect(withFeishuAccount(built.ctx, owner, row.id, async () => 'ok')).rejects.toMatchObject({
      kind: 'rate_limit',
      providerCode: 99991400,
    });
    expect(
      built.ctx.db.get<{ status: string; feishu_refresh_started: number; credentials_enc: string }>(
        'SELECT status,feishu_refresh_started,credentials_enc FROM connections WHERE id=?',
        [row.id],
      ),
    ).toEqual({ status: 'ok', feishu_refresh_started: 0, credentials_enc: row.credentials_enc });

    // Revoked refresh token must clear credentials, disable the private fence, and require reauth.
    refresh.mockRejectedValueOnce(new FeishuApiError('auth', 20064));
    await expect(withFeishuAccount(built.ctx, owner, row.id, async () => 'ok')).rejects.toThrow();
    expect(
      built.ctx.db.get('SELECT status,can_read,can_send_as_self,credentials_enc,last_error_code FROM connections WHERE id=?', [
        row.id,
      ]),
    ).toMatchObject({
      status: 'needs_reauth',
      can_read: 0,
      can_send_as_self: 0,
      credentials_enc: null,
      last_error_code: 'AUTH_EXPIRED',
    });
    expect(
      built.ctx.db.get(`SELECT enabled FROM ${built.ctx.db.chatTable('feishu_grant_fences')} WHERE connection_id=?`, [
        row.id,
      ]),
    ).toEqual({ enabled: 0 });
  });

  it('reports sendConfigured, blocks explicit full auth on read-only app config, and keeps existing im:message:readonly working after server upgrade', async () => {
    const base = built.ctx.feishuConfig()!;
    const roServerScopes = [
      'offline_access',
      'im:chat:read',
      'search:message',
      'im:message:readonly',
      'im:message.p2p_msg:get_as_user',
      'im:message.group_msg:get_as_user',
    ];
    built.ctx.feishuConfig = () => ({ ...base, scopes: roServerScopes });
    const roSetup = await built.app.inject({ url: '/v1/chat/setup', headers: headers() });
    expect(roSetup.json().sendConfigured).toBe(false);
    const blockedFull = await start(undefined, true, false);
    expect(blockedFull.statusCode).toBe(409);
    expect(blockedFull.json().error.code).toBe('FEISHU_SEND_SCOPE_UNCONFIGURED');

    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(
      grant({ scopes: roServerScopes, expiresAt: Date.now() - 1000 }),
    );
    const roStart = new URL((await start(undefined, true, true)).json().authorizeUrl);
    expect((await finish(roStart.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    const row = built.ctx.db.get<{ id: string }>('SELECT id FROM connections')!;

    // Upgrade server config to default FEISHU_SCOPES (im:message + im:message.send_as_user, without im:message:readonly).
    built.ctx.feishuConfig = () => ({ ...base });
    const upgradedSetup = await built.app.inject({ url: '/v1/chat/setup', headers: headers() });
    expect(upgradedSetup.json().sendConfigured).toBe(true);
    const refresh = vi.spyOn(built.ctx.feishu, 'refresh').mockResolvedValueOnce(grant({ scopes: roServerScopes }));
    expect(await withFeishuAccount(built.ctx, owner, row.id, async (token) => token)).toBe('access-fixture');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh.mock.calls[0]![2]).toEqual(roServerScopes);

    // Reauthorize with full scopes succeeds and enables sendAsSelf.
    vi.mocked(built.ctx.feishu.exchange).mockResolvedValueOnce(grant({ scopes: FEISHU_SCOPES }));
    const fullStart = new URL((await start(row.id, true, false)).json().authorizeUrl);
    expect(fullStart.searchParams.get('scope')!.split(' ')).toEqual(FEISHU_SCOPES);
    expect((await finish(fullStart.searchParams.get('state')!)).headers.location).toBe('/connections?feishu=connected');
    expect(built.ctx.db.get('SELECT can_send_as_self FROM connections WHERE id=?', [row.id])).toEqual({
      can_send_as_self: 1,
    });
  });

  it('completes Feishu OAuth on the public domain with a TOTP-verified session and rejects unverified or cross-host callbacks', async () => {
    vi.stubEnv('STONE_HOUSE_CLOUD', '1');
    vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
    vi.resetModules();
    const { buildApp: buildProdApp } = await import('../src/app.js');
    const { loadConfig: loadProdConfig } = await import('../src/config.js');
    const { createSession: createProdSession } = await import('../src/modules/auth/routes.js');
    // MAIL_ORIGIN is locked at import time above; clear STONE_HOUSE_CLOUD so chat volume runs on non-Linux dev hosts.
    vi.stubEnv('STONE_HOUSE_CLOUD', '0');
    const domain = 'stonehousedesk.cn';
    const domainOrigin = 'https://' + domain;
    const domainCallback = domainOrigin + cb;
    const prod = await buildProdApp(
      loadProdConfig(
        {
          NODE_ENV: 'production',
          LOG_LEVEL: 'silent',
          DATABASE_PATH: ':memory:',
          CREDENTIALS_KEY: Buffer.alloc(32, 9).toString('base64'),
        },
        {
          cookieSecure: false,
          domainTotp: 'A'.repeat(32),
        },
      ),
      {
        mail: {} as MailGateway,
        feishuFetch: vi.fn(async () => {
          throw new Error('Unexpected network');
        }),
        feishuConfig: () => ({
          appId: 'cli_domain',
          appSecret: 'secret-domain',
          callbackUrl: 'http://localhost:5175' + cb,
        }),
        chatDatabasePath: ':memory:',
      },
    );
    try {
      prod.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner, '测试', Date.now()]);
      const verified = createProdSession(prod.ctx, owner, 'cookie', 'Domain', true);
      const unverified = createProdSession(prod.ctx, owner, 'cookie', 'Local', false);
      const domainCookie = MAIL_COOKIE + '=' + verified.token;
      const localCookie = MAIL_COOKIE + '=' + unverified.token;

      const setupRes = await prod.app.inject({ url: '/v1/chat/setup', headers: { host: domain, cookie: domainCookie } });
      expect(setupRes.statusCode).toBe(200);
      expect(setupRes.json()).toMatchObject({ callbackUrl: domainCallback, sendConfigured: true });

      const startRes = await prod.app.inject({
        method: 'POST',
        url: '/v1/chat/oauth/feishu/start',
        headers: { host: domain, origin: domainOrigin, cookie: domainCookie },
        payload: { organizationAllowsSingapore: true },
      });
      expect(startRes.statusCode).toBe(200);
      const authUrl = new URL(startRes.json().authorizeUrl);
      expect(authUrl.searchParams.get('redirect_uri')).toBe(domainCallback);
      const state = authUrl.searchParams.get('state')!;

      // Unverified cookie on domain cannot consume the state.
      const unverifiedCb = await prod.app.inject({
        url: cb + '?state=' + state + '&code=fake',
        headers: { host: domain, cookie: localCookie },
      });
      expect(unverifiedCb.statusCode).toBe(303);
      expect(unverifiedCb.headers.location).toBe('/connections?feishu=expired');

      const exchangeSpy = vi.spyOn(prod.ctx.feishu, 'exchange').mockResolvedValueOnce(grant());
      vi.spyOn(prod.ctx.feishu, 'identity').mockResolvedValueOnce({
        openId: 'ou_domain',
        tenantKey: 'tenant-domain',
        name: 'Domain User',
      });
      const okCb = await prod.app.inject({
        url: cb + '?state=' + state + '&code=fake',
        headers: { host: domain, cookie: domainCookie },
      });
      expect(okCb.statusCode).toBe(303);
      expect(okCb.headers.location).toBe('/connections?feishu=connected');
      expect(exchangeSpy.mock.calls[0]![0].callbackUrl).toBe(domainCallback);
    } finally {
      await prod.close();
      vi.unstubAllEnvs();
    }
  });
});
