import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ownerTotpForHost, WORKBENCH_DOMAIN, WORKBENCH_HTTPS_ORIGIN } from '../../config.js';
import { GOOGLE_CALLBACK, GOOGLE_CALLBACK_PATH, GOOGLE_MAIL_SCOPE, MAIL_COOKIE, MailProviderError, type MailCredentials, type MailProvider } from '../../connectors/mail/types.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, ErrorEnvelopeSchema, Errors } from '../../platform/errors.js';
import { errorResponses, resolveSession } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { ConnectionViewSchema, getConnectionRow, toConnectionView, type ConnectionRow } from '../connections/repo.js';
import { enqueueSync } from '../connections/routes.js';
import { IdParams } from '../shared.js';

const NAMES = { gmail: 'Gmail', qqmail: 'QQ 邮箱', netease: '网易 163 邮箱', szu_exmail: '深大学生邮箱' };
const MANAGE = { gmail: 'https://myaccount.google.com/connections', qqmail: 'https://mail.qq.com/', netease: 'https://mail.163.com/', szu_exmail: 'https://exmail.qq.com/login' };
const READING_NOTE = '最近 30 天的收件箱，打开邮件时读取正文。';
const DISCONNECTED_NOTE = '本机已停止同步。可前往邮箱管理授权，核对或撤销服务商的授权。';
const AUTH_LIFETIME_MS = 10 * 60_000;
type Account = ConnectionRow & { mail_auth_epoch: number; mail_revoke_until: number };

const OAuthChallengeSchema = z.object({
  verifier: z.string().min(1),
  redirectUri: z.string().min(1),
});

function googleCallbackForHost(ctx: AppContext, host?: string): string {
  return ctx.config.domainTotp && host === WORKBENCH_DOMAIN
    ? WORKBENCH_HTTPS_ORIGIN + GOOGLE_CALLBACK_PATH
    : GOOGLE_CALLBACK;
}

function sealOAuthChallenge(ctx: AppContext, verifier: string, redirectUri: string): string {
  return ctx.secrets.seal(JSON.stringify({ verifier, redirectUri }));
}

function openOAuthChallenge(ctx: AppContext, sealed: string): { verifier: string; redirectUri: string } {
  const raw = ctx.secrets.open(sealed);
  if (raw.startsWith('{')) {
    const parsed = OAuthChallengeSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  }
  return { verifier: raw, redirectUri: GOOGLE_CALLBACK };
}

function gateway(ctx: AppContext) {
  if (!ctx.mail || !ctx.secrets.available) throw new AppError(403, 'MAIL_PRIVATE_ONLY', '请在本机专用工作台连接真实邮箱');
  return ctx.mail;
}

function googleConfiguration(ctx: AppContext) {
  try { return { client: ctx.mail ? ctx.googleClient() : null, issue: null }; }
  catch { return { client: null, issue: 'unreadable' as const }; }
}

function realAccount(ctx: AppContext, owner: string, id: string, provider?: MailProvider): Account {
  const row = getConnectionRow(ctx, owner, id) as Account;
  if (row.is_demo || row.category !== 'email' || !Object.hasOwn(NAMES, row.provider) || (provider && row.provider !== provider)) {
    throw Errors.notFound('邮箱连接');
  }
  return row;
}

function latestEpoch(ctx: AppContext, owner: string): number {
  return ctx.db.get<{ epoch: number }>('SELECT COALESCE(MAX(mail_auth_epoch), 0) AS epoch FROM connections WHERE owner_id = ?', [owner])!.epoch;
}

function activeSession(ctx: AppContext, owner: string, id: string | null, requireSecondFactor = false) {
  return !!id && !!ctx.db.get(
    `SELECT 1 FROM sessions WHERE id = ? AND owner_id = ? AND kind = 'cookie' AND revoked_at IS NULL AND expires_at > ? AND (? = 0 OR second_factor_verified = 1)`,
    [id, owner, Date.now(), requireSecondFactor ? 1 : 0],
  );
}

function bind(ctx: AppContext, owner: string, session: string | null, creds: MailCredentials, initialEpoch: number, target?: string | null, requireSecondFactor = false) {
  return ctx.db.tx(() => {
    if (!activeSession(ctx, owner, session, requireSecondFactor)) throw Errors.unauthenticated();
    const email = creds.email.trim().toLowerCase();
    let row = ctx.db.get<Account>('SELECT * FROM connections WHERE owner_id = ? AND provider = ? AND external_account_id = ?', [owner, creds.provider, email]);
    if (target && row?.id !== target) throw Errors.conflict('MAIL_ACCOUNT_MISMATCH', '请使用原先连接的邮箱重新授权');
    if (row && (row.is_demo || row.mail_auth_epoch > initialEpoch || row.mail_revoke_until > Date.now())) {
      throw Errors.conflict('MAIL_AUTH_CHANGED', '连接状态已变化，请重新发起授权');
    }
    const now = ctx.clock.now();
    const id = row?.id ?? newId('conn');
    const epoch = latestEpoch(ctx, owner) + 1;
    const encrypted = ctx.secrets.seal(JSON.stringify({ ...creds, email }));
    if (row) {
      ctx.db.afterCommit(() => ctx.mailReads.cancel(id));
      ctx.db.run(`UPDATE connections SET credentials_enc = ?, mail_auth_epoch = ?, status = 'ok', can_read = 1,
        can_send_as_self = 0, note = ?, config = json_remove(config, '$.mailRemoteRevoked'),
        last_verified_at = ?, last_error_code = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
      [encrypted, epoch, READING_NOTE, now, now, id]);
    } else {
      ctx.db.run(`INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter, status,
        can_read, can_send_as_self, read_scope, reply_scope, note, last_verified_at, credentials_enc, mail_auth_epoch, created_at, updated_at)
        VALUES (?,?,?,'email',?,?,?,?,'ok',1,0,?,'在原邮箱回复',?,?,?,?,?,?)`,
      [id, owner, creds.provider, NAMES[creds.provider] + ' · ' + email, email, email, creds.provider === 'gmail' ? 'gmail-api' : 'imap',
        '读取收件箱', READING_NOTE, now, encrypted, epoch, now, now]);
    }
    row = realAccount(ctx, owner, id);
    ctx.events.record(owner, 'connection.updated', 'connection', id, { reason: 'mail_authorized' });
    ctx.db.run("UPDATE jobs SET dedupe_key = NULL WHERE owner_id = ? AND status = 'running' AND dedupe_key = ?", [owner, 'sync:' + id]);
    enqueueSync(ctx, row, 'authorized');
    return toConnectionView(ctx, row);
  });
}

export function beginGoogle(ctx: AppContext, owner: string, session: string | null, target?: string, host?: string) {
  gateway(ctx);
  const requireSecondFactor = !!ownerTotpForHost(ctx.config, host);
  if (!activeSession(ctx, owner, session, requireSecondFactor)) throw Errors.unauthenticated();
  const {client} = googleConfiguration(ctx);
  if (!client) throw new AppError(409, 'MAIL_GOOGLE_CONFIG_REQUIRED', '请先在本机配置 Google Web 客户端');
  const row = target ? realAccount(ctx, owner, target, 'gmail') : null;
  if (row && row.mail_revoke_until > Date.now()) throw Errors.conflict('MAIL_AUTH_CHANGED', '正在撤销此邮箱的授权，请稍后重试');
  const callbackUrl = googleCallbackForHost(ctx, host);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM mail_oauth_states WHERE expires_at <= ?', [Date.now()]);
    ctx.db.run('INSERT INTO mail_oauth_states (state_hash,owner_id,session_id,connection_id,verifier_enc,initial_epoch,expires_at) VALUES(?,?,?,?,?,?,?)',
      [sha256(state), owner, session, target ?? null, sealOAuthChallenge(ctx, verifier, callbackUrl), latestEpoch(ctx, owner), Date.now() + AUTH_LIFETIME_MS]);
  });
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({ client_id: client.clientId, redirect_uri: callbackUrl, response_type: 'code',
    scope: GOOGLE_MAIL_SCOPE, access_type: 'offline', prompt: 'consent', state, code_challenge: sha256(verifier), code_challenge_method: 'S256' }).toString();
  if (row) url.searchParams.set('login_hint', row.external_account_id);
  return url.href;
}

export function registerMailAccountRoutes(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get('/v1/mail/setup', {
    schema: { tags: ['mail'], summary: '本机真实邮箱接入状态（46）', response: { 200: z.object({
      enabled: z.boolean(), googleConfigured: z.boolean(), googleConfigIssue: z.literal('unreadable').nullable(), callbackUrl: z.string(),
    }), ...errorResponses } },
  }, async (req) => {
    const {client, issue} = googleConfiguration(ctx);
    return { enabled: !!ctx.mail, googleConfigured: !!client, googleConfigIssue: issue, callbackUrl: googleCallbackForHost(ctx, req.headers.host) };
  });

  r.post('/v1/mail/oauth/google/start', {
    config: { idempotency: false }, // Authorization challenges are short-lived and bound to this browser.
    schema: { tags: ['mail'], summary: '由已登录浏览器发起 Gmail 只读授权', body: z.object({ connectionId: z.string().max(64).optional() }),
      response: { 200: z.object({ authorizeUrl: z.string() }), ...errorResponses } },
  }, async req => ({ authorizeUrl: beginGoogle(ctx, req.ownerId, req.sessionId, req.body.connectionId, req.headers.host) }));

  r.get('/v1/mail/oauth/google/callback', {
    config: { public: true }, // Missing/expired sessions also get a clean redirect, never a callback URL with a lingering code.
    schema: { tags: ['mail'], summary: 'Google 回调，回到连接管理并显示结果',
      querystring: z.object({ state: z.string().max(256).optional(), code: z.string().max(4096).optional(), error: z.string().max(256).optional() }),
      response: { 303: z.null().meta({ description: '重定向至本机连接管理页，携带本次授权结果',
        headers: { Location: { type: 'string', description: '本机连接管理路径及授权结果' } } }), ...errorResponses } },
  }, async (req, reply) => {
    const finish = (result: 'connected' | 'expired' | 'denied' | 'account_mismatch' | 'failed') =>
      reply.header('referrer-policy', 'no-referrer').header('cache-control', 'no-store').redirect('/connections?mail=' + result, 303);
    const requireSecondFactor = !!ownerTotpForHost(ctx.config, req.headers.host);
    const cookie = req.cookies[MAIL_COOKIE];
    const session = cookie ? resolveSession(ctx.db, cookie, requireSecondFactor) : undefined;
    if (!ctx.mail || !session || !activeSession(ctx, session.owner_id, session.id, requireSecondFactor)) return finish('expired');
    const mail = ctx.mail;
    const expectedCallback = googleCallbackForHost(ctx, req.headers.host);
    const pending = ctx.db.get<{ verifier_enc: string; connection_id: string | null; initial_epoch: number }>(
      `DELETE FROM mail_oauth_states WHERE state_hash = ? AND owner_id = ? AND session_id = ? AND expires_at > ?
       RETURNING verifier_enc, connection_id, initial_epoch`,
      [sha256(req.query.state ?? ''), session.owner_id, session.id, Date.now()]);
    if (!pending) return finish('expired');
    if (req.query.error || !req.query.code) return finish(req.query.error === 'access_denied' ? 'denied' : 'failed');
    try {
      const code = req.query.code;
      const challenge = openOAuthChallenge(ctx, pending.verifier_enc);
      if (challenge.redirectUri !== expectedCallback) return finish('expired');
      const grant = await ctx.mailReads.run(pending.connection_id ?? session.id, signal =>
        mail.exchangeGoogle(code, challenge.verifier, signal, expectedCallback));
      bind(ctx, session.owner_id, session.id, { provider: 'gmail', ...grant }, pending.initial_epoch, pending.connection_id, requireSecondFactor);
      return finish('connected');
    } catch (err) {
      if (err instanceof AppError && err.code === 'MAIL_ACCOUNT_MISMATCH') return finish('account_mismatch');
      return finish('failed');
    }
  });

  r.post('/v1/mail/accounts/imap', {
    schema: { tags: ['mail'], summary: '验证专用授权码并连接只读邮箱',
      body: z.object({ provider: z.enum(['qqmail','netease','szu_exmail']), email: z.string().trim().email().max(254),
        authCode: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/), connectionId: z.string().max(64).optional() }),
      response: { 200: z.object({ connection: ConnectionViewSchema }), ...errorResponses, 503: ErrorEnvelopeSchema } },
  }, async req => {
    const mail = gateway(ctx);
    const requireSecondFactor = !!ownerTotpForHost(ctx.config, req.headers.host);
    if (!activeSession(ctx, req.ownerId, req.sessionId, requireSecondFactor)) throw Errors.unauthenticated();
    const { provider, authCode, connectionId } = req.body;
    const email = req.body.email.toLowerCase();
    const domains = { qqmail: ['qq.com', 'foxmail.com'], netease: ['163.com'], szu_exmail: ['mails.szu.edu.cn'] };
    if (!domains[provider].includes(email.slice(email.lastIndexOf('@') + 1))) throw Errors.validation([{ path: 'email', message: '邮箱域名与所选服务商不匹配' }]);
    const target = connectionId ? realAccount(ctx, req.ownerId, connectionId, provider) : null;
    if (target && target.external_account_id !== email) throw Errors.conflict('MAIL_ACCOUNT_MISMATCH', '请使用原邮箱地址重新授权');
    const initialEpoch = latestEpoch(ctx, req.ownerId);
    const creds = { provider, email, authCode };
    try {
      const existing = target ?? ctx.db.get<{id:string}>(
        'SELECT id FROM connections WHERE owner_id = ? AND provider = ? AND external_account_id = ?', [req.ownerId, provider, email]);
      await ctx.mailReads.run(existing?.id ?? req.sessionId!, signal => mail.verifyImap(creds, signal));
    } catch (err) {
      if (err instanceof MailProviderError && err.kind === 'auth') throw new AppError(409, 'MAIL_IMAP_AUTH', '邮箱验证未通过，请检查 IMAP 服务和专用授权码');
      throw new AppError(503, 'MAIL_PROVIDER_UNAVAILABLE', '暂时无法连接邮箱服务，请稍后重试', { retryable: true });
    }
    return { connection: bind(ctx, req.ownerId, req.sessionId, creds, initialEpoch, connectionId, requireSecondFactor) };
  });

  r.post('/v1/mail/accounts/:id/disconnect', {
    schema: { tags: ['mail'], summary: '停止读取并撤销本机凭据', params: IdParams,
      response: { 200: z.object({ connection: ConnectionViewSchema, remoteRevoked: z.boolean(), manageUrl: z.string() }), ...errorResponses } },
  }, async req => {
    const mail = gateway(ctx);
    const requireSecondFactor = !!ownerTotpForHost(ctx.config, req.headers.host);
    if (!activeSession(ctx, req.ownerId, req.sessionId, requireSecondFactor)) throw Errors.unauthenticated();
    const row = realAccount(ctx, req.ownerId, req.params.id);
    const manageUrl = MANAGE[row.provider as MailProvider];
    if (row.status === 'disconnected' && !row.credentials_enc) {
      return { connection: toConnectionView(ctx, row), remoteRevoked: JSON.parse(row.config).mailRemoteRevoked === 1, manageUrl };
    }
    let token: string | undefined;
    if (row.provider === 'gmail' && row.credentials_enc) {
      try {
        const saved: MailCredentials = JSON.parse(ctx.secrets.open(row.credentials_enc));
        if (saved.provider === 'gmail' && typeof saved.refreshToken === 'string') token = saved.refreshToken;
      } catch { /* Damaged credentials can still be removed locally. */ }
    }
    const epoch = ctx.db.tx(() => {
      const next = latestEpoch(ctx, req.ownerId) + 1;
      const hold = token ? Date.now() + 120_000 : 0;
      ctx.db.run(`UPDATE connections SET credentials_enc = NULL, can_read = 0, can_send_as_self = 0, status = 'disconnected',
        note = ?, config = json_remove(config, '$.mailRemoteRevoked'), last_error_code = NULL,
        mail_auth_epoch = ?, mail_revoke_until = ?, version = version + 1, updated_at = ? WHERE id = ?`,
      [DISCONNECTED_NOTE, next, hold, Date.now(), row.id]);
      ctx.db.run('DELETE FROM mail_oauth_states WHERE connection_id = ?', [row.id]);
      ctx.db.run("DELETE FROM jobs WHERE owner_id = ? AND dedupe_key = ? AND status = 'queued'", [row.owner_id, 'sync:' + row.id]);
      ctx.events.record(row.owner_id, 'connection.updated', 'connection', row.id, { reason: 'mail_disconnected' });
      ctx.db.afterCommit(() => ctx.mailReads.cancel(row.id));
      return next;
    });
    let remoteRevoked = false;
    if (token) {
      try { remoteRevoked = await mail.revokeGoogle(token); } catch { /* The provider's management link remains available. */ }
      ctx.db.tx(() => {
        const update = ctx.db.run(`UPDATE connections SET mail_revoke_until = 0, note = ?,
          config = json_set(config, '$.mailRemoteRevoked', ?), version = version + 1, updated_at = ?
          WHERE id = ? AND mail_auth_epoch = ?`,
        [remoteRevoked ? '本机已停止同步，Google 已撤销授权。' : DISCONNECTED_NOTE, remoteRevoked ? 1 : 0, Date.now(), row.id, epoch]);
        if (update.changes) ctx.events.record(row.owner_id, 'connection.updated', 'connection', row.id, { reason: 'mail_revocation_checked' });
      });
    }
    return { connection: toConnectionView(ctx, realAccount(ctx, req.ownerId, row.id)), remoteRevoked, manageUrl };
  });
}
