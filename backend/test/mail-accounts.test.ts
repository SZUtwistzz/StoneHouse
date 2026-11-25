import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { GOOGLE_CALLBACK, GOOGLE_MAIL_SCOPE, MAIL_ORIGIN, MailProviderError, type MailGateway } from '../src/connectors/mail/types.js';
import { createSession } from '../src/modules/auth/routes.js';

const gateway = {
  verifyImap: vi.fn<MailGateway['verifyImap']>(), exchangeGoogle: vi.fn<MailGateway['exchangeGoogle']>(),
  revokeGoogle: vi.fn<MailGateway['revokeGoogle']>(), sync: vi.fn<MailGateway['sync']>(), readBody: vi.fn<MailGateway['readBody']>(),
};
let built: BuiltApp;
let cookie: string;
const owner = 'own_local_test';
const headers = () => ({ cookie, 'idempotency-key': randomUUID(), host: '127.0.0.1:5174', origin: MAIL_ORIGIN });
function start(connectionId?: string) {
  return built.app.inject({ method: 'POST', url: '/v1/mail/oauth/google/start', headers: headers(), payload: connectionId ? { connectionId } : {} });
}
function callback(state: string, session = cookie) {
  return built.app.inject({ method: 'GET', url: '/v1/mail/oauth/google/callback?code=synthetic-code&state=' + encodeURIComponent(state),
    headers: { cookie: session, host: '127.0.0.1:5174' } });
}
beforeEach(async () => {
  vi.resetAllMocks();
  built = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, {
    databasePath: ':memory:', credentialsKey: Buffer.alloc(32, 17), devAutoLogin: false, devRoutesEnabled: false,
  }), { mail: gateway, googleClient: () => ({ clientId: 'client.apps.googleusercontent.com', clientSecret: 'example-secret' }) });
  built.ctx.db.run('INSERT INTO owners(id, display_name, created_at) VALUES(?,?,?)',[owner, 'Test', Date.now()]);
  cookie = 'sh_mail_session=' + createSession(built.ctx, owner, 'cookie', 'A').token;
});
afterEach(async () => { await built.close(); });

describe('private mailbox authorization', () => {
  it('binds a one-time Google grant to the initiating browser, verifies PKCE, and stores only encrypted credentials', async () => {
    const begin = await start();
    expect(begin.statusCode).toBe(200);
    const url = new URL(begin.json().authorizeUrl);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_MAIL_SCOPE);
    expect(url.searchParams.get('redirect_uri')).toBe(GOOGLE_CALLBACK);
    expect(url.searchParams.get('access_type')).toBe('offline');
    const state = url.searchParams.get('state')!;
    const otherCookie = 'sh_mail_session=' + createSession(built.ctx, owner, 'cookie', 'B').token;
    expect((await callback(state, otherCookie)).headers.location).toContain('mail=expired');
    expect(gateway.exchangeGoogle).not.toHaveBeenCalled();
    gateway.exchangeGoogle.mockResolvedValue({ email: 'owner@example.com', refreshToken: 'synthetic-refresh-token' });
    expect((await callback(state)).headers.location).toContain('mail=connected');
    const verifier = gateway.exchangeGoogle.mock.calls[0]![1];
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect((await callback(state)).headers.location).toContain('mail=expired');
    expect(gateway.exchangeGoogle).toHaveBeenCalledTimes(1);
    const account = built.ctx.db.get<{id:string; credentials_enc:string;can_send_as_self:number}>('SELECT * FROM connections')!;
    expect(account.can_send_as_self).toBe(0);
    expect(account.credentials_enc).not.toContain('synthetic-refresh-token');
    expect(JSON.parse(built.ctx.secrets.open(account.credentials_enc)).refreshToken).toBe('synthetic-refresh-token');
    const second = new URL((await start(account.id)).json().authorizeUrl);
    gateway.exchangeGoogle.mockResolvedValue({ email:'wrong@example.com',refreshToken:'synthetic-other' });
    expect((await callback(second.searchParams.get('state')!)).headers.location).toContain('mail=account_mismatch');
    expect(built.ctx.db.get<{n:number}>('SELECT count(*) n FROM connections')?.n).toBe(1);
    expect(built.ctx.db.get<{x:string}>('SELECT credentials_enc x FROM connections')?.x).toBe(account.credentials_enc);
  });
  it('binds a student mailbox read-only and rejects unrelated domains before contacting the provider', async () => {
    const send = (email: string) => built.app.inject({method:'POST',url:'/v1/mail/accounts/imap',headers:headers(),
      payload:{provider:'szu_exmail',email,authCode:'synthetic-code'}});
    expect((await send('reader@mails.szu.edu.cn.example.org')).statusCode).toBe(400);
    expect(gateway.verifyImap).not.toHaveBeenCalled();
    const result = await send('fictional-student@mails.szu.edu.cn');
    expect(result.statusCode).toBe(200);
    expect(result.json().connection).toMatchObject({provider:'szu_exmail',canRead:true,canSendAsSelf:false});
  });
  it('validates each IMAP account, refuses write permissions and immediately drops credentials on disconnect', async () => {
    const payload = { provider:'qqmail', email:'stonehouse-test@qq.com', authCode:'test-only-auth-code' };
    const send = () => built.app.inject({method:'POST',url:'/v1/mail/accounts/imap',headers:headers(),payload});
    const response = await send();
    expect(response.statusCode).toBe(200);
    const connection = response.json().connection;
    expect(connection).toMatchObject({demo:false,canSendAsSelf:false,provider:'qqmail'});
    expect(response.body).not.toContain(payload.authCode);
    expect((await send()).json().connection.id).toBe(connection.id);
    const write = await built.app.inject({method:'PUT',url:'/v1/connections/' + connection.id + '/permissions', headers:headers(),payload:{canSendAsSelf:true}});
    expect(write.statusCode).toBe(403);
    const disconnected = await built.app.inject({method:'POST',url:'/v1/mail/accounts/' + connection.id + '/disconnect',headers:headers()});
    expect(disconnected.json()).toMatchObject({remoteRevoked:false,manageUrl:'https://mail.qq.com/',connection:{status:'disconnected',canRead:false}});
    expect(built.ctx.db.get<{x:string|null}>('SELECT credentials_enc x FROM connections')?.x).toBeNull();
    await built.ctx.jobs.drain();
    expect(gateway.sync).not.toHaveBeenCalled();
  });
  it('returns a clean callback URL when an authorization session expires or is missing', async () => {
    const begin = new URL((await start()).json().authorizeUrl);
    const result = await callback(begin.searchParams.get('state')!, '');
    expect(result.statusCode).toBe(303);
    expect(result.headers.location).toBe('/connections?mail=expired');
    expect(result.body).not.toContain('synthetic-code');
    expect(gateway.exchangeGoogle).not.toHaveBeenCalled();
  });

  it('retains a confirmed Google revocation after refresh and repeat disconnects, then permits a new grant', async () => {
    gateway.exchangeGoogle.mockResolvedValue({ email: 'reader@example.test', refreshToken: 'synthetic-grant' });
    gateway.revokeGoogle.mockResolvedValue(true);
    const authorize = async (id?: string) => callback(new URL((await start(id)).json().authorizeUrl).searchParams.get('state')!);
    await authorize();
    const id = built.ctx.db.get<{id: string}>('SELECT id FROM connections')!.id;
    const disconnect = () => built.app.inject({method:'POST', url:'/v1/mail/accounts/'+id+'/disconnect', headers:headers()});
    const first = (await disconnect()).json();
    expect(first).toMatchObject({ remoteRevoked:true, connection:{status:'disconnected',note:expect.stringContaining('Google 已撤销')} });
    const fresh = (await built.app.inject({method:'GET', url:'/v1/connections/'+id, headers:headers()})).json();
    expect(fresh.note).toBe(first.connection.note);
    expect((await disconnect()).json()).toEqual(first);
    expect(gateway.revokeGoogle).toHaveBeenCalledTimes(1);
    expect((await authorize(id)).headers.location).toContain('mail=connected');
    const rebound = (await built.app.inject({method:'GET', url:'/v1/connections/'+id, headers:headers()})).json();
    expect(rebound.note).toContain('最近 30 天');
  });

  it('clears an unreadable local Google grant and still shows the official revoke link', async () => {
    gateway.exchangeGoogle.mockResolvedValue({ email:'reader@example.test', refreshToken:'synthetic-grant' });
    await callback(new URL((await start()).json().authorizeUrl).searchParams.get('state')!);
    const id = built.ctx.db.get<{id:string}>('SELECT id FROM connections')!.id;
    built.ctx.db.run("UPDATE connections SET credentials_enc='damaged' WHERE id=?", [id]);
    const result = await built.app.inject({method:'POST', url:'/v1/mail/accounts/'+id+'/disconnect', headers:headers()});
    expect(result.json()).toMatchObject({remoteRevoked:false, manageUrl:'https://myaccount.google.com/connections', connection:{status:'disconnected'}});
    expect(built.ctx.db.get<{c:string|null}>('SELECT credentials_enc c FROM connections WHERE id=?',[id])!.c).toBeNull();
    expect(gateway.revokeGoogle).not.toHaveBeenCalled();
  });

  it('keeps IMAP setup available when the local Google configuration cannot be opened', async () => {
    built.ctx.googleClient = () => { throw new Error('synthetic unavailable config'); };
    const setup = await built.app.inject({method:'GET',url:'/v1/mail/setup',headers:headers()});
    expect(setup.statusCode).toBe(200);
    expect(setup.json()).toMatchObject({enabled:true,googleConfigured:false,googleConfigIssue:'unreadable'});
    expect((await start()).json().error.code).toBe('MAIL_GOOGLE_CONFIG_REQUIRED');
  });

  it('discards an IMAP verification in flight when the owner disconnects', async () => {
    const payload = {provider:'netease',email:'stonehouse-fixture@163.com',authCode:'fake-credential'};
    const add = await built.app.inject({method:'POST',url:'/v1/mail/accounts/imap',headers:headers(),payload});
    const id = add.json().connection.id;
    let reportStarted!: () => void;
    const started = new Promise<void>(resolve => { reportStarted = resolve; });
    gateway.verifyImap.mockImplementationOnce(async (_credentials, signal) => {
      reportStarted();
      await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), {once:true}));
    });
    const reauth = built.app.inject({method:'POST',url:'/v1/mail/accounts/imap',headers:headers(),payload:{...payload,connectionId:id}}).then(r => r.statusCode);
    await started;
    await built.app.inject({method:'POST',url:'/v1/mail/accounts/'+id+'/disconnect',headers:headers()});
    expect(await reauth).toBe(409);
    expect(built.ctx.db.get<{status:string}>('SELECT status FROM connections WHERE id=?',[id])?.status).toBe('disconnected');
  });

  it('validates NetEase 163 domain, maps classified verify errors safely, and isolates disconnect to that single account', async () => {
    const send = (payload: { provider: 'netease' | 'qqmail'; email: string; authCode: string }) =>
      built.app.inject({ method: 'POST', url: '/v1/mail/accounts/imap', headers: headers(), payload });

    expect((await send({ provider: 'netease', email: 'reader@163.com.example.org', authCode: 'synthetic-code' })).statusCode).toBe(400);
    expect((await send({ provider: 'netease', email: 'reader@qq.com', authCode: 'synthetic-code' })).statusCode).toBe(400);
    expect(gateway.verifyImap).not.toHaveBeenCalled();

    gateway.verifyImap.mockRejectedValueOnce(new MailProviderError('temporary', 'Unsafe Login. kefu@188.com'));
    const blocked = await send({ provider: 'netease', email: 'reader@163.com', authCode: 'synthetic-code' });
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json().error).toMatchObject({ code: 'MAIL_PROVIDER_UNAVAILABLE', retryable: true });
    expect(blocked.body).not.toContain('kefu@188.com');

    gateway.verifyImap.mockRejectedValueOnce(new MailProviderError('auth', 'raw-password-error'));
    const rejected = await send({ provider: 'netease', email: 'reader@163.com', authCode: 'bad-code' });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().error).toMatchObject({ code: 'MAIL_IMAP_AUTH' });
    expect(rejected.body).not.toContain('raw-password-error');

    const qq = (await send({ provider: 'qqmail', email: 'peer@qq.com', authCode: 'qq-fixture-code' })).json().connection;
    const neteaseRes = await send({ provider: 'netease', email: 'Reader@163.com', authCode: 'netease-fixture-code' });
    expect(neteaseRes.statusCode).toBe(200);
    expect(neteaseRes.body).not.toContain('netease-fixture-code');
    const netease = neteaseRes.json().connection;
    expect(netease).toMatchObject({
      provider: 'netease',
      accountLabel: 'reader@163.com',
      canRead: true,
      canSendAsSelf: false,
      status: 'ok',
    });

    const write = await built.app.inject({
      method: 'PUT',
      url: '/v1/connections/' + netease.id + '/permissions',
      headers: headers(),
      payload: { canSendAsSelf: true },
    });
    expect(write.statusCode).toBe(403);

    const disconnected = await built.app.inject({
      method: 'POST',
      url: '/v1/mail/accounts/' + netease.id + '/disconnect',
      headers: headers(),
    });
    expect(disconnected.json()).toMatchObject({
      remoteRevoked: false,
      manageUrl: 'https://mail.163.com/',
      connection: { id: netease.id, status: 'disconnected', canRead: false },
    });
    expect(built.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [netease.id])?.c).toBeNull();

    const qqAfter = (await built.app.inject({ method: 'GET', url: '/v1/connections/' + qq.id, headers: headers() })).json();
    expect(qqAfter).toMatchObject({ id: qq.id, status: 'ok', canRead: true });
    expect(built.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [qq.id])?.c).not.toBeNull();
  });

  it('supports @qq.com and @foxmail.com for QQ Mail, reauthorizes expired credentials, and stays completely isolated from QQ chat connections', async () => {
    const send = (payload: { provider: 'qqmail'; email: string; authCode: string; connectionId?: string }) =>
      built.app.inject({ method: 'POST', url: '/v1/mail/accounts/imap', headers: headers(), payload });

    // Reject non-QQ domains before contacting imap.qq.com.
    expect((await send({ provider: 'qqmail', email: 'reader@qq.com.example.org', authCode: 'code-1' })).statusCode).toBe(400);
    expect((await send({ provider: 'qqmail', email: 'reader@gmail.com', authCode: 'code-1' })).statusCode).toBe(400);
    expect(gateway.verifyImap).not.toHaveBeenCalled();

    // Seed an independent QQ chat message connection (provider='qq', category='chat').
    const qqChatId = 'conn_qq_chat_edge';
    built.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
        status, can_read, can_send_as_self, read_scope, reply_scope, is_demo, created_at, updated_at)
       VALUES (?, ?, 'qq', 'chat', 'QQ 小号只读', '10001', '10001', 'napcat', 'ok', 1, 0, '私聊与群 @', '未授权', 0, ?, ?)`,
      [qqChatId, owner, Date.now(), Date.now()],
    );

    // Connect an active in-use @qq.com mailbox and a secondary @foxmail.com test mailbox.
    const primaryRes = await send({ provider: 'qqmail', email: 'Primary@qq.com', authCode: 'primary-qq-code' });
    expect(primaryRes.statusCode).toBe(200);
    const primary = primaryRes.json().connection;
    expect(primary).toMatchObject({
      provider: 'qqmail',
      category: 'email',
      accountLabel: 'primary@qq.com',
      canRead: true,
      canSendAsSelf: false,
      replyScope: '在原邮箱回复',
      status: 'ok',
    });

    const foxmailRes = await send({ provider: 'qqmail', email: 'Alias@foxmail.com', authCode: 'disposable-foxmail-code' });
    expect(foxmailRes.statusCode).toBe(200);
    const foxmail = foxmailRes.json().connection;
    expect(foxmail).toMatchObject({
      provider: 'qqmail',
      accountLabel: 'alias@foxmail.com',
      canRead: true,
      canSendAsSelf: false,
      status: 'ok',
    });

    // Simulate disposable auth code expiration on the test mailbox and verify reauth isolation.
    built.ctx.db.run(
      "UPDATE connections SET status = 'needs_reauth', last_error_code = 'MAIL_REAUTH_REQUIRED' WHERE id = ?",
      [foxmail.id],
    );
    const mismatch = await send({
      provider: 'qqmail',
      email: 'primary@qq.com',
      authCode: 'wrong-target-code',
      connectionId: foxmail.id,
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe('MAIL_ACCOUNT_MISMATCH');

    gateway.verifyImap.mockRejectedValueOnce(new MailProviderError('auth', 'revoked-qq-auth-code'));
    const failedReauth = await send({
      provider: 'qqmail',
      email: 'alias@foxmail.com',
      authCode: 'expired-qq-code',
      connectionId: foxmail.id,
    });
    expect(failedReauth.statusCode).toBe(409);
    expect(failedReauth.json().error.code).toBe('MAIL_IMAP_AUTH');
    expect(failedReauth.body).not.toContain('revoked-qq-auth-code');

    const recovered = await send({
      provider: 'qqmail',
      email: 'alias@foxmail.com',
      authCode: 'new-valid-foxmail-code',
      connectionId: foxmail.id,
    });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().connection).toMatchObject({ id: foxmail.id, status: 'ok', lastErrorCode: null });

    // Mail endpoints must reject targeting the QQ chat message connection and leave both primary QQ Mail & QQ Chat intact.
    expect(
      (
        await send({
          provider: 'qqmail',
          email: 'primary@qq.com',
          authCode: 'any-code',
          connectionId: qqChatId,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.app.inject({
          method: 'POST',
          url: '/v1/mail/accounts/' + qqChatId + '/disconnect',
          headers: headers(),
        })
      ).statusCode,
    ).toBe(404);

    expect((await built.app.inject({ method: 'GET', url: '/v1/connections/' + primary.id, headers: headers() })).json()).toMatchObject({
      id: primary.id,
      provider: 'qqmail',
      status: 'ok',
      canRead: true,
    });
    expect((await built.app.inject({ method: 'GET', url: '/v1/connections/' + qqChatId, headers: headers() })).json()).toMatchObject({
      id: qqChatId,
      provider: 'qq',
      category: 'chat',
      status: 'ok',
      canRead: true,
      canSendAsSelf: false,
    });
  });

  it('validates SZU Student Mail (@mails.szu.edu.cn), reauthorizes expired Tencent Exmail dedicated passwords, and isolates disconnect from active Gmail and QQ Mail connections', async () => {
    const send = (payload: { provider: 'szu_exmail' | 'qqmail'; email: string; authCode: string; connectionId?: string }) =>
      built.app.inject({ method: 'POST', url: '/v1/mail/accounts/imap', headers: headers(), payload });

    // Reject non-SZU student mailbox domains before contacting Tencent Exmail IMAP.
    for (const invalidEmail of ['student@szu.edu.cn', 'student@qq.com', 'student@mails.szu.edu.cn.example.org']) {
      expect((await send({ provider: 'szu_exmail', email: invalidEmail, authCode: 'synthetic-szu-code' })).statusCode).toBe(400);
    }
    expect(gateway.verifyImap).not.toHaveBeenCalled();

    // Seed an active Gmail connection and connect an active QQ Mail connection plus an active SZU Student Mail connection.
    const gmailId = 'conn_gmail_active';
    const sealedGmail = built.ctx.secrets.seal(
      JSON.stringify({ provider: 'gmail', email: 'owner@gmail.com', refreshToken: 'active-gmail-refresh' }),
    );
    built.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
        status, can_read, can_send_as_self, read_scope, reply_scope, credentials_enc, is_demo, created_at, updated_at)
       VALUES (?, ?, 'gmail', 'email', 'Gmail · owner@gmail.com', 'owner@gmail.com', 'owner@gmail.com', 'gmail-api',
        'ok', 1, 0, '读取收件箱', '在原邮箱回复', ?, 0, ?, ?)`,
      [gmailId, owner, sealedGmail, Date.now(), Date.now()],
    );
    const qqMail = (
      await send({ provider: 'qqmail', email: 'active@qq.com', authCode: 'active-qq-code' })
    ).json().connection;
    const szuActiveRes = await send({
      provider: 'szu_exmail',
      email: '2024100001@mails.szu.edu.cn',
      authCode: 'szu-active-dedicated-pass',
    });
    expect(szuActiveRes.statusCode).toBe(200);
    expect(szuActiveRes.body).not.toContain('szu-active-dedicated-pass');
    const szuActive = szuActiveRes.json().connection;
    expect(szuActive).toMatchObject({
      provider: 'szu_exmail',
      category: 'email',
      displayName: '深大学生邮箱 · 2024100001@mails.szu.edu.cn',
      accountLabel: '2024100001@mails.szu.edu.cn',
      canRead: true,
      canSendAsSelf: false,
      readScope: '读取收件箱',
      replyScope: '在原邮箱回复',
      status: 'ok',
    });

    // Connect an isolated disposable SZU test credential to verify password expiration, reauth, and disconnect receipt.
    const szuDisposable = (
      await send({
        provider: 'szu_exmail',
        email: '2024100002@mails.szu.edu.cn',
        authCode: 'szu-disposable-pass-1',
      })
    ).json().connection;

    // Write permissions must always be rejected for SZU Student Mail.
    const writeAttempt = await built.app.inject({
      method: 'PUT',
      url: '/v1/connections/' + szuDisposable.id + '/permissions',
      headers: headers(),
      payload: { canSendAsSelf: true },
    });
    expect(writeAttempt.statusCode).toBe(403);

    // Simulate dedicated password expiration / revocation on the disposable SZU account.
    built.ctx.db.run(
      "UPDATE connections SET status = 'needs_reauth', last_error_code = 'MAIL_REAUTH_REQUIRED' WHERE id = ?",
      [szuDisposable.id],
    );
    const mismatch = await send({
      provider: 'szu_exmail',
      email: '2024100001@mails.szu.edu.cn',
      authCode: 'wrong-target-pass',
      connectionId: szuDisposable.id,
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe('MAIL_ACCOUNT_MISMATCH');

    gateway.verifyImap.mockRejectedValueOnce(new MailProviderError('auth', 'revoked-exmail-dedicated-pass'));
    const rejectedReauth = await send({
      provider: 'szu_exmail',
      email: '2024100002@mails.szu.edu.cn',
      authCode: 'expired-pass',
      connectionId: szuDisposable.id,
    });
    expect(rejectedReauth.statusCode).toBe(409);
    expect(rejectedReauth.json().error.code).toBe('MAIL_IMAP_AUTH');
    expect(rejectedReauth.body).not.toContain('revoked-exmail-dedicated-pass');

    const recovered = await send({
      provider: 'szu_exmail',
      email: '2024100002@mails.szu.edu.cn',
      authCode: 'szu-disposable-pass-2',
      connectionId: szuDisposable.id,
    });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().connection).toMatchObject({ id: szuDisposable.id, status: 'ok', lastErrorCode: null });

    // Disconnect the disposable SZU test account and verify manageUrl points to https://exmail.qq.com/login while active SZU, Gmail, and QQ Mail stay online.
    const disconnected = await built.app.inject({
      method: 'POST',
      url: '/v1/mail/accounts/' + szuDisposable.id + '/disconnect',
      headers: headers(),
    });
    expect(disconnected.statusCode).toBe(200);
    expect(disconnected.json()).toMatchObject({
      remoteRevoked: false,
      manageUrl: 'https://exmail.qq.com/login',
      connection: { id: szuDisposable.id, status: 'disconnected', canRead: false },
    });
    expect(
      built.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [szuDisposable.id])?.c,
    ).toBeNull();

    for (const activeId of [szuActive.id, gmailId, qqMail.id]) {
      const view = (await built.app.inject({ method: 'GET', url: '/v1/connections/' + activeId, headers: headers() })).json();
      expect(view).toMatchObject({ id: activeId, status: 'ok', canRead: true });
      expect(
        built.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [activeId])?.c,
      ).not.toBeNull();
    }
  });

  it('rejects a different web origin, forged Host or an anonymous browser on the private server', async () => {
    const url = '/v1/mail/oauth/google/start';
    for (const bad of [{origin:'http://localhost:5173'}, {host:'foreign.example:5174'}]) {
      expect((await built.app.inject({method:'POST', url, headers:{...headers(),...bad}, payload:{}})).statusCode).toBe(403);
    }
    expect((await built.app.inject({method:'POST', url, headers:{...headers(),cookie:''},payload:{}})).statusCode).toBe(401);
  });
});
