import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MAIL_COOKIE } from '../../connectors/mail/types.js';
import { savedClientFingerprint, SavedSourceError, type SavedProvider, type SavedTarget, type SavedToken } from '../../connectors/saved/types.js';
import { personalToken } from '../../connectors/saved/zhihu.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import type { Migration } from '../../platform/db/db.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses, resolveSession, SESSION_COOKIE } from '../../platform/http.js';
import { toBjIsoOrNull } from '../../platform/time.js';
import { maintainSavedCollections, readSaved, pruneSavedMembership } from './saved-sync.js';

export const savedOAuthMigration: Migration = {
  id: 'saved_collection_oauth_sessions_v1',
  sql: `
    CREATE TABLE saved_account_epochs (
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      provider TEXT NOT NULL, revision INTEGER NOT NULL, generation INTEGER NOT NULL, revoke_until INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner_id, provider)
    );
    CREATE TABLE saved_oauth_states (
      state_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      provider TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, verifier_enc TEXT NOT NULL,
      revision INTEGER NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      UNIQUE(owner_id, provider)
    );
  `,
};

const base = '/v1/collections/saved-accounts';
const providerSchema = z.enum(['youtube', 'x', 'zhihu']);
const params = z.object({ provider: providerSchema });
const target = z.object({ id: z.string().min(1), name: z.string() });
const status = z.enum(['connected', 'needs_reauth', 'error']);
const failureKind = z.enum(['auth','temporary','billing','quota','target']);
const accountView = z.object({
  lastError:failureKind.optional(), nextRetryAt:z.string().optional(),
  name: z.string(), status, targets: z.array(target), lastSuccessAt: z.string().nullable(), revision: z.number().int(),
});
const ok = z.object({ ok: z.literal(true) });
const management = { idempotency: false } as const;
const tags = ['collections'];
const matchHeaders = z.object({ 'if-match': z.string().regex(/^"[0-9]+"$/) }).passthrough();
const manageUrls = {
  youtube: 'https://myaccount.google.com/connections',
  x: 'https://x.com/settings/connected_apps',
  zhihu: 'https://developer.zhihu.com/profile',
};
const ttl = 10 * 60_000;

type Account = {
  external_id: string; account_name: string; credentials_enc: string; targets_json: string;
  status: z.infer<typeof status>; last_success_at: number | null; revision: number; last_error: string | null; next_sync_at: number;
};
type Fence = { revision: number; generation: number; expires_at: number };
type Pending = Fence & { client_id: string; redirect_uri: string; verifier_enc: string };

function requirePrivateHost(req: FastifyRequest) {
  if (req.headers.host !== 'localhost:5175' && req.headers.host !== '127.0.0.1:5174') throw Errors.notFound('入口');
}

function session(ctx: AppContext, req: FastifyRequest) {
  requirePrivateHost(req);
  const token = req.cookies[ctx.mail ? MAIL_COOKIE : SESSION_COOKIE];
  const user = !req.headers.authorization && token && resolveSession(ctx.db, token, !!ctx.config.ownerTotp);
  if (!user || !ctx.db.get("SELECT 1 FROM sessions WHERE id=? AND kind='cookie'", [user.id])) throw Errors.unauthenticated();
  return user;
}

function requireLiveSession(ctx: AppContext, owner: string, sessionId: string) {
  if (!ctx.db.get(`SELECT 1 FROM sessions WHERE owner_id=? AND id=? AND kind='cookie' AND revoked_at IS NULL
    AND expires_at > ? AND (?=0 OR second_factor_verified=1)`, [owner, sessionId, Date.now(), !!ctx.config.ownerTotp])) {
    throw Errors.unauthenticated();
  }
}

function source(ctx: AppContext, provider: SavedProvider) {
  const configured = ctx.savedSources[provider];
  if (!configured || !ctx.secrets.available) throw Errors.conflict('SAVED_SOURCE_UNCONFIGURED', '请先配置此来源');
  return configured;
}

function account(ctx: AppContext, owner: string, provider: SavedProvider) {
  return ctx.db.get<Account>('SELECT * FROM saved_accounts WHERE owner_id=? AND provider=?', [owner, provider]);
}

function version(ctx: AppContext, owner: string, provider: SavedProvider) {
  const row = ctx.db.get<{ revision: number }>(`SELECT MAX(revision) AS revision FROM (
    SELECT revision FROM saved_accounts WHERE owner_id=? AND provider=?
    UNION ALL SELECT revision FROM saved_account_epochs WHERE owner_id=? AND provider=?)`, [owner, provider, owner, provider]);
  return row?.revision ?? 0;
}

function checkRevision(ctx: AppContext, owner: string, provider: SavedProvider, expected: number) {
  const current = version(ctx, owner, provider);
  if (current !== expected) throw Errors.versionConflict({ revision: current });
}

function trackRevision(ctx: AppContext, owner: string, provider: SavedProvider, revision: number) {
  ctx.db.run(`INSERT INTO saved_account_epochs(owner_id,provider,revision,generation) VALUES(?,?,?,0)
    ON CONFLICT(owner_id,provider) DO UPDATE SET revision=excluded.revision`, [owner, provider, revision]);
  ctx.db.run('DELETE FROM saved_oauth_states WHERE owner_id=? AND provider=?', [owner, provider]);
  ctx.events.record(owner, 'connection.updated', 'saved_account', provider, { revision });
}

function begin(ctx: AppContext, owner: string, provider: SavedProvider): Fence {
  if (ctx.db.get('SELECT 1 FROM saved_account_epochs WHERE owner_id=? AND provider=? AND revoke_until>?',
    [owner, provider, Date.now()])) throw Errors.conflict('SAVED_REVOCATION_PENDING', '来源正在撤销旧授权，请稍后连接');
  const revision = version(ctx, owner, provider);
  const { generation } = ctx.db.get<{ generation: number }>(`INSERT INTO saved_account_epochs(owner_id,provider,revision,generation)
    VALUES(?,?,?,1) ON CONFLICT(owner_id,provider) DO UPDATE SET generation=generation+1 RETURNING generation`, [owner, provider, revision])!;
  ctx.db.run('DELETE FROM saved_oauth_states WHERE (owner_id=? AND provider=?) OR expires_at<=?', [owner, provider, Date.now()]);
  return { revision, generation, expires_at: Date.now() + ttl };
}

function checkGrant(ctx: AppContext, owner: string, sessionId: string, provider: SavedProvider, fence: Fence) {
  requireLiveSession(ctx, owner, sessionId);
  checkRevision(ctx, owner, provider, fence.revision);
  const live = ctx.db.get('SELECT 1 FROM saved_account_epochs WHERE owner_id=? AND provider=? AND generation=?',
    [owner, provider, fence.generation]);
  if (!live || Date.now() >= fence.expires_at) throw Errors.conflict('SAVED_AUTH_CHANGED', '授权已过期，请重新连接');
}

function bind(ctx: AppContext, owner: string, sessionId: string, provider: SavedProvider, fence: Fence,
  identity: { id: string; name: string }, token: SavedToken, fingerprint: string) {
  if (!identity.id.trim() || !identity.name.trim() || !token.accessToken.trim()) throw Errors.conflict('SAVED_GRANT_INVALID', '来源授权未完成');
  ctx.db.tx(() => {
    checkGrant(ctx, owner, sessionId, provider, fence);
    if (savedClientFingerprint(provider, source(ctx, provider).app) !== fingerprint) {
      throw Errors.conflict('SAVED_AUTH_CHANGED', '来源配置已变化，请重新连接');
    }
    const previous = account(ctx, owner, provider);
    const same = previous?.external_id === identity.id;
    if (same && !token.refreshToken && provider !== 'zhihu') {
      try {
        const prior = JSON.parse(ctx.secrets.open(previous.credentials_enc)) as SavedToken;
        if (prior.clientFingerprint === fingerprint && prior.refreshToken) token = { ...token, refreshToken: prior.refreshToken };
      } catch { /* A newly authorized account can replace an unreadable grant. */ }
    }
    if (previous && !same) {
      pruneSavedMembership(ctx, owner, provider, []);
      // Removing the old account also clears its pending scans and hidden-item preferences.
      ctx.db.run('DELETE FROM saved_accounts WHERE owner_id=? AND provider=?', [owner, provider]);
    }
    const revision = fence.revision + 1;
    ctx.db.run(`INSERT INTO saved_accounts
      (owner_id,provider,external_id,account_name,credentials_enc,targets_json,status,last_success_at,next_sync_at,revision,last_error)
      VALUES(?,?,?,?,?,?,'connected',?,?,?,NULL) ON CONFLICT(owner_id,provider) DO UPDATE SET
      external_id=excluded.external_id,account_name=excluded.account_name,credentials_enc=excluded.credentials_enc,
      targets_json=excluded.targets_json,status='connected',last_success_at=excluded.last_success_at,next_sync_at=excluded.next_sync_at,
      revision=excluded.revision,granted_at=excluded.granted_at,last_error=NULL`, [owner, provider, identity.id, identity.name, ctx.secrets.seal(JSON.stringify({ ...token, clientFingerprint: fingerprint })),
      same ? previous.targets_json : '[]', same ? previous.last_success_at : null, ctx.clock.now(), revision]);
    trackRevision(ctx, owner, provider, revision);
  });
}

function remoteError(err: unknown): never {
  if (err instanceof AppError) throw err;
  if (err instanceof SavedSourceError && err.kind === 'auth') throw Errors.conflict('SAVED_REAUTHORIZE', '请重新连接此来源');
  if (err instanceof SavedSourceError && err.kind === 'target') throw Errors.validation('收藏范围已变化，请重新选择');
  if (err instanceof SavedSourceError && err.kind === 'billing') throw new AppError(402, 'SAVED_SOURCE_BILLING', '请检查来源余额或计费设置');
  if (err instanceof SavedSourceError && err.kind === 'quota') throw new AppError(429, 'SAVED_SOURCE_QUOTA', '来源额度暂不可用');
  throw new AppError(503, 'SAVED_SOURCE_UNAVAILABLE', '来源暂时无法访问', { retryable: true });
}

async function availableTargets(ctx: AppContext, owner: string, sessionId: string, provider: SavedProvider, revision: number) {
  try {
    const { adapter } = source(ctx, provider);
    return await readSaved(ctx, owner, provider, () => {
      requireLiveSession(ctx, owner, sessionId);
      checkRevision(ctx, owner, provider, revision);
    }, access => adapter.targets(access));
  } catch (err) { return remoteError(err); }
}

export function registerSavedAccountRoutes(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(base, {
    schema: { tags, summary: '查看收藏来源与已选择的范围', response: {
      200: z.object({ items: z.array(z.object({ provider: providerSchema, configured: z.boolean(), account: accountView.nullable() })) }), ...errorResponses,
    } },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const owner = session(ctx, req).owner_id;
    return { items: providerSchema.options.map(provider => {
      const row = account(ctx, owner, provider);
      return { provider, configured: !!ctx.savedSources[provider] && ctx.secrets.available, account: row ? {
        name: row.account_name, status: row.status, targets: JSON.parse(row.targets_json) as SavedTarget[],
        lastSuccessAt: toBjIsoOrNull(row.last_success_at), revision: row.revision,
        lastError: failureKind.safeParse(row.last_error).data,
        nextRetryAt: row.status === 'error' ? toBjIsoOrNull(row.next_sync_at) ?? undefined : undefined,
      } : null };
    }) };
  });

  r.post(base + '/:provider/authorize', {
    config: management, schema: { tags, params, summary: '在当前私有会话中授权收藏来源', body: z.object({ acceptCharges: z.boolean().optional() }),
      response: { 200: z.union([z.object({ authorizationUrl: z.string() }), z.object({ connected: z.literal(true) })]), ...errorResponses } },
  }, async (req, reply) => {
    const user = session(ctx, req);
    const provider = req.params.provider;
    if ((provider === 'x' || provider === 'zhihu') && req.body.acceptCharges !== true) throw Errors.validation('请先确认来源使用费用');
    const { app: client, adapter } = source(ctx, provider);
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    if (provider === 'zhihu') {
      const fence = ctx.db.tx(() => begin(ctx, user.owner_id, provider));
      try {
        const fingerprint = savedClientFingerprint(provider, client);
        const token = personalToken(client);
        const identity = await adapter.identity(token.accessToken);
        bind(ctx, user.owner_id, user.id, provider, fence, identity, token, fingerprint);
        return { connected: true as const };
      } catch (err) { return remoteError(err); }
    }
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const authorizationUrl = adapter.authorize(client, state, sha256(verifier));
    ctx.db.tx(() => {
      const fence = begin(ctx, user.owner_id, provider);
      ctx.db.run(`INSERT INTO saved_oauth_states(state_hash,owner_id,provider,session_id,client_id,redirect_uri,verifier_enc,revision,generation,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, [sha256(state), user.owner_id, provider, user.id, client.clientId, client.redirectUri,
        ctx.secrets.seal(verifier), fence.revision, fence.generation, fence.expires_at]);
    });
    return { authorizationUrl };
  });

  r.get(base + '/:provider/callback', {
    config: { public: true, idempotency: false },
    schema: { tags, params, summary: '回到当前私有会话以完成 OAuth 连接',
      querystring: z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() }),
      response: { 303: z.null().meta({ description: '返回连接设置' }), ...errorResponses } },
  }, async (req, reply) => {
    requirePrivateHost(req);
    const provider = req.params.provider;
    if (provider === 'zhihu') throw Errors.notFound('授权回调');
    const finish = (result: 'connected' | 'denied' | 'failed' | 'billing' | 'quota') => reply.header('referrer-policy', 'no-referrer').header('cache-control', 'no-store')
      .redirect('/connections?saved=' + result + '&provider=' + provider, 303);
    try {
      const user = session(ctx, req);
      const { app: client, adapter } = source(ctx, provider);
      const expectedHost = new URL(client.redirectUri).host;
      const host = expectedHost === '127.0.0.1:5175' ? 'localhost:5175' : expectedHost;
      if (req.headers.host !== host) return finish('failed');
      const pending = ctx.db.get<Pending>(`DELETE FROM saved_oauth_states WHERE state_hash=? AND provider=? AND owner_id=?
        AND session_id=? AND expires_at>? RETURNING client_id,redirect_uri,verifier_enc,revision,generation,expires_at`,
      [sha256(req.query.state ?? ''), provider, user.owner_id, user.id, Date.now()]);
      if (!pending || pending.client_id !== client.clientId || pending.redirect_uri !== client.redirectUri) return finish('failed');
      if (req.query.error || !req.query.code) return finish(req.query.error === 'access_denied' ? 'denied' : 'failed');
      checkGrant(ctx, user.owner_id, user.id, provider, pending);
      const fingerprint = savedClientFingerprint(provider, client);
      const token = await adapter.exchange(client, req.query.code, ctx.secrets.open(pending.verifier_enc));
      checkGrant(ctx, user.owner_id, user.id, provider, pending);
      const identity = await adapter.identity(token.accessToken);
      bind(ctx, user.owner_id, user.id, provider, pending, identity, token, fingerprint);
      return finish('connected');
    } catch (err) {
      if (err instanceof SavedSourceError && (err.kind === 'billing' || err.kind === 'quota')) return finish(err.kind);
      return finish('failed');
    }
  });

  r.get(base + '/:provider/targets', {
    schema: { tags, params, summary: '列出本人可选择的收藏范围',
      response: { 200: z.object({ items: z.array(target), revision: z.number().int(), discoveryLimit: z.number().int().optional() }), 402: errorResponses[429], ...errorResponses } },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const user = session(ctx, req);
    const provider = req.params.provider;
    const row = account(ctx, user.owner_id, provider);
    if (!row) throw Errors.notFound('收藏账号');
    const items = await availableTargets(ctx, user.owner_id, user.id, provider, row.revision);
    requireLiveSession(ctx, user.owner_id, user.id);
    checkRevision(ctx, user.owner_id, provider, row.revision);
    return { items, revision: row.revision, discoveryLimit: provider === 'zhihu' ? 20 : undefined };
  });

  r.put(base + '/:provider/targets', {
    config: management, schema: { tags, params, headers: matchHeaders, summary: '选择同步的收藏范围',
      body: z.object({ targetIds: z.array(z.string().min(1).max(512)).max(200) }), response: { 200: ok, 402: errorResponses[429], ...errorResponses } },
  }, async req => {
    const user = session(ctx, req);
    const provider = req.params.provider;
    const revision = Number(req.headers['if-match'].slice(1, -1));
    checkRevision(ctx, user.owner_id, provider, revision);
    const row = account(ctx, user.owner_id, provider);
    if (!row) throw Errors.notFound('收藏账号');
    const ids = [...new Set(req.body.targetIds)];
    const existing = target.array().parse(JSON.parse(row.targets_json));
    const selected = new Set(existing.map(item => item.id));
    const items = ids.some(id => !selected.has(id)) ? await availableTargets(ctx, user.owner_id, user.id, provider, row.revision) : existing;
    // Zhihu's discovery endpoint is capped. An absent folder is still eligible only if
    // this account already selected it. New selections must appear in the live catalog.
    const candidates = provider === 'zhihu' ? [...existing, ...items] : items;
    const byId = new Map(candidates.map(item => [item.id, item]));
    const chosen = ids.map(id => {
      const item = byId.get(id);
      if (!item) throw Errors.validation('请选择当前账号可用的收藏范围');
      return { id: item.id, name: item.name };
    });
    ctx.db.tx(() => {
      requireLiveSession(ctx, user.owner_id, user.id);
      checkRevision(ctx, user.owner_id, provider, revision);
      pruneSavedMembership(ctx, user.owner_id, provider, ids);
      ctx.db.run('UPDATE saved_accounts SET targets_json=?,revision=?,next_sync_at=? WHERE owner_id=? AND provider=?',
        [JSON.stringify(chosen), revision + 1, ctx.clock.now(), user.owner_id, provider]);
      trackRevision(ctx, user.owner_id, provider, revision + 1);
    });
    return { ok: true as const };
  });

  r.post(base + '/:provider/sync', {
    config: management,
    schema: {
      tags,
      params,
      headers: matchHeaders,
      summary: '立即触发该来源的收藏同步（原地刷新标题与摘要）',
      response: { 200: z.object({ ok: z.literal(true), queued: z.literal(true) }), ...errorResponses },
    },
  }, async req => {
    const user = session(ctx, req);
    const provider = req.params.provider;
    const revision = Number(req.headers['if-match'].slice(1, -1));
    source(ctx, provider);
    ctx.db.tx(() => {
      requireLiveSession(ctx, user.owner_id, user.id);
      checkRevision(ctx, user.owner_id, provider, revision);
      const row = account(ctx, user.owner_id, provider);
      if (!row) throw Errors.notFound('收藏账号');
      if (row.status === 'needs_reauth') throw Errors.conflict('SAVED_REAUTHORIZE', '请重新连接此来源');
      const targets = target.array().parse(JSON.parse(row.targets_json));
      if (!targets.length) throw Errors.validation('请先选择至少一个同步清单');
      ctx.db.run('DELETE FROM saved_scans WHERE owner_id=? AND provider=?', [user.owner_id, provider]);
      ctx.db.run('UPDATE saved_accounts SET next_sync_at=?,last_error=NULL WHERE owner_id=? AND provider=?', [
        Date.now(),
        user.owner_id,
        provider,
      ]);
      ctx.events.record(user.owner_id, 'connection.updated', 'saved_account', provider, { syncRequested: true });
    });
    maintainSavedCollections(ctx);
    return { ok: true as const, queued: true as const };
  });

  r.delete(base + '/:provider', {
    config: management, schema: { tags, params, headers: matchHeaders, summary: '断开收藏来源并停止同步', response: {
      200: z.object({ ok: z.literal(true), remoteRevoked: z.boolean(), manageUrl: z.string() }), ...errorResponses,
    } },
  }, async req => {
    const user = session(ctx, req);
    const owner = user.owner_id;
    const provider = req.params.provider;
    const revision = Number(req.headers['if-match'].slice(1, -1));
    const configured = ctx.savedSources[provider];
    const token = ctx.db.tx(() => {
      checkRevision(ctx, owner, provider, revision);
      const row = account(ctx, owner, provider);
      let grant: SavedToken | null = null;
      if (row?.credentials_enc && configured?.adapter.revoke) {
        try {
          const stored = JSON.parse(ctx.secrets.open(row.credentials_enc)) as SavedToken;
          if (stored.clientFingerprint === savedClientFingerprint(provider, configured.app)) grant = stored;
        }
        catch { /* Local disconnection remains available for an unreadable grant. */ }
      }
      pruneSavedMembership(ctx, owner, provider, []);
      ctx.db.run('DELETE FROM saved_accounts WHERE owner_id=? AND provider=?', [owner, provider]);
      trackRevision(ctx, owner, provider, revision + 1);
      if (grant) ctx.db.run('UPDATE saved_account_epochs SET revoke_until=? WHERE owner_id=? AND provider=?',
        [Date.now() + 120_000, owner, provider]);
      return grant;
    });
    let remoteRevoked = false;
    if (token && configured?.adapter.revoke) {
      try {
        await configured.adapter.revoke(configured.app, token);
        remoteRevoked = true;
      } catch { /* The owner can still manage authorization at the provider. */ }
      finally {
        ctx.db.run('UPDATE saved_account_epochs SET revoke_until=0 WHERE owner_id=? AND provider=? AND revision=?', [owner, provider, revision + 1]);
      }
    }
    return { ok: true as const, remoteRevoked, manageUrl: manageUrls[provider] };
  });
}
