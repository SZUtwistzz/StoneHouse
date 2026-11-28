import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { WORKBENCH_DOMAIN, WORKBENCH_HTTPS_ORIGIN, ownerTotpForHost } from '../../config.js';
import { abilities, requestedScopes, scopeCoveredBy, FeishuApiError, type FeishuGrant } from '../../connectors/feishu/client.js';
import { MAIL_COOKIE } from '../../connectors/mail/types.js';
import { AuthSourceError, DeliveryUnknownError, type ChatAdapter } from '../../connectors/types.js';
import { sha256 } from '../../platform/crypto.js';
import type { Db, Migration } from '../../platform/db/db.js';
import { AppError, Errors, ErrorEnvelopeSchema } from '../../platform/errors.js';
import { errorResponses, resolveSession, SESSION_COOKIE } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { getConnectionRow, ConnectionViewSchema, toConnectionView, type ConnectionRow } from '../connections/repo.js';
import { IdParams } from '../shared.js';
import { syncFeishuConnection } from './sync.js';

export const feishuAccountMigration: Migration = {
  id: 'feishu_user_oauth',
  sql: `
    ALTER TABLE connections ADD COLUMN feishu_auth_epoch INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE connections ADD COLUMN feishu_refresh_started INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE feishu_oauth_states (
      state_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE, app_id TEXT NOT NULL,
      requested_scopes TEXT NOT NULL, initial_epoch INTEGER NOT NULL, verifier_enc TEXT NOT NULL, expires_at INTEGER NOT NULL, consent_at INTEGER NOT NULL
    );
  `,
};
export const feishuOauthCallbackMigration: Migration = {
  id: 'feishu_oauth_callback_url',
  sql: `ALTER TABLE feishu_oauth_states ADD COLUMN callback_url TEXT;`,
};
type Account = ConnectionRow & { feishu_auth_epoch: number; feishu_refresh_started: number };
type State = {
  connection_id: string | null;
  app_id: string;
  requested_scopes: string;
  initial_epoch: number;
  verifier_enc: string;
  consent_at: number;
  callback_url: string | null;
};
type Purpose = 'read' | 'send' | 'verify';
type Identity = { tenantKey: string; openId: string; name: string };
type Metadata = {
  tenantKey: string;
  openId: string;
  appId: string;
  scopes: string[];
  allowedScopes?: string[];
  readEnabled: boolean;
  sendEnabled: boolean;
  organizationConsentAt: number;
  inboxSince?: number;
  pendingSendDisable?: boolean;
};
type AccountAccess = {
  epoch: number;
  openId: string;
  tenantKey: string;
  directRead: boolean;
  groupRead: boolean;
  sendAsSelf: boolean;
};
type Operation<T> = (token: string, account: AccountAccess) => Promise<T>;
const changed = () => Errors.conflict('FEISHU_AUTH_CHANGED', '飞书连接已变化，请刷新');
const expires = () => new AuthSourceError('飞书用户授权需要更新');

function configuration(ctx: AppContext) {
  try {
    const c = ctx.feishuConfig();
    if (!c?.appId || !c.appSecret || c.callbackUrl !== ctx.feishuCallbackUrl) return null;
    requestedScopes(c);
    return c;
  } catch {
    return null;
  }
}
function requireStorage(ctx: AppContext) {
  if (!ctx.db.chatStorageReady || !ctx.secrets.available)
    throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '请先配置独立聊天存储和凭据密钥');
}
function account(ctx: AppContext, owner: string, id: string) {
  const row = getConnectionRow(ctx, owner, id) as Account;
  if (row.adapter !== 'feishu-user' || row.is_demo || row.category !== 'chat' || row.provider !== 'feishu')
    throw Errors.notFound('飞书连接');
  return row;
}
function requestCallbackUrl(ctx: AppContext, host: string | undefined): string {
  if (ctx.config.domainTotp && host === WORKBENCH_DOMAIN) {
    return WORKBENCH_HTTPS_ORIGIN + '/v1/chat/oauth/feishu/callback';
  }
  return ctx.feishuCallbackUrl;
}
function activeSession(ctx: AppContext, owner: string, session: string | null, host?: string) {
  return (
    !!session &&
    !!ctx.db.get(
      `SELECT 1 FROM sessions WHERE owner_id=? AND id=? AND kind='cookie'
    AND revoked_at IS NULL AND expires_at>? AND (?=0 OR second_factor_verified=1)`,
      [owner, session, Date.now(), !!ownerTotpForHost(ctx.config, host)],
    )
  );
}
type Fence = {
  owner_id: string;
  connection_id: string;
  epoch: number;
  grant_id: string | null;
  enabled: number;
  send_enabled: number;
};

function fence(db: Db, owner: string, id: string) {
  return db.get<Fence>(`SELECT * FROM ${db.chatTable('feishu_grant_fences')} WHERE owner_id=? AND connection_id=?`, [
    owner,
    id,
  ]);
}
function fenceMatches(db: Db, row: Account) {
  if (!db.chatStorageReady || !row.credentials_enc) return false;
  const current = fence(db, row.owner_id, row.id);
  return !!current?.enabled && current.epoch === row.feishu_auth_epoch && current.grant_id === sha256(row.credentials_enc);
}
function saveFence(db: Db, row: Account) {
  db.run(
    `INSERT INTO ${db.chatTable('feishu_grant_fences')}(owner_id,connection_id,epoch,grant_id,enabled,send_enabled) VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner_id,connection_id) DO UPDATE SET epoch=excluded.epoch,grant_id=excluded.grant_id,enabled=excluded.enabled,send_enabled=excluded.send_enabled`,
    [
      row.owner_id,
      row.id,
      row.feishu_auth_epoch,
      row.credentials_enc ? sha256(row.credentials_enc) : null,
      !!row.credentials_enc,
      metadata(row).sendEnabled === true,
    ],
  );
}
/** Called within the same transaction as the workbench permission switch. */
export function saveFeishuSendPreference(ctx: AppContext, row: ConnectionRow, enabled: boolean) {
  if (!ctx.db.chatStorageReady) {
    if (enabled) throw changed();
    return;
  }
  if (enabled && !fenceMatches(ctx.db, row as Account)) throw changed();
  ctx.db.run(`UPDATE ${ctx.db.chatTable('feishu_grant_fences')} SET send_enabled=? WHERE owner_id=? AND connection_id=?`, [
    enabled,
    row.owner_id,
    row.id,
  ]);
}

export function setupFeishuAccountStore(db: Db) {
  if (!db.chatStorageReady) return;
  db.tx(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ${db.chatTable('feishu_grant_fences')}(owner_id TEXT NOT NULL,connection_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,grant_id TEXT,enabled INTEGER NOT NULL,send_enabled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner_id,connection_id))`);
    if (!db.get("SELECT 1 FROM pragma_table_info('feishu_grant_fences','chat_data') WHERE name='send_enabled'"))
      db.exec(`ALTER TABLE ${db.chatTable('feishu_grant_fences')} ADD COLUMN send_enabled INTEGER NOT NULL DEFAULT 0`);
    const rows = db.all<Account>("SELECT * FROM connections WHERE adapter='feishu-user' AND is_demo=0");
    for (const row of rows) {
      if (row.credentials_enc && !fenceMatches(db, row)) {
        // A system backup cannot revive a grant invalidated on the independent chat disk.
        db.run(
          `UPDATE connections SET credentials_enc=NULL,can_read=0,can_send_as_self=0,status='needs_reauth',
          last_error_code='FEISHU_GRANT_MISMATCH',version=version+1,updated_at=? WHERE id=?`,
          [Date.now(), row.id],
        );
      } else if (row.credentials_enc) {
        const config = metadata(row);
        const prior = fence(db, row.owner_id, row.id)!;
        const enabled = config.pendingSendDisable ? false : prior.send_enabled === 1;
        const canSend = enabled && abilities(config.scopes).sendAsSelf;
        if (enabled !== config.sendEnabled || !!row.can_send_as_self !== canSend || config.pendingSendDisable) {
          config.sendEnabled = enabled;
          delete config.pendingSendDisable;
          db.run('UPDATE connections SET config=?,can_send_as_self=?,version=version+1,updated_at=? WHERE id=?', [
            JSON.stringify(config),
            canSend,
            Date.now(),
            row.id,
          ]);
          if (!enabled && prior.send_enabled)
            db.run(`UPDATE ${db.chatTable('feishu_grant_fences')} SET send_enabled=0 WHERE owner_id=? AND connection_id=?`, [
              row.owner_id,
              row.id,
            ]);
        }
      } else if (!row.credentials_enc && row.status === 'disconnected') {
        const previous = fence(db, row.owner_id, row.id);
        if (previous?.enabled && previous.epoch < row.feishu_auth_epoch) saveFence(db, row);
      }
    }
  });
}
function latest(ctx: AppContext, owner: string) {
  const main = ctx.db.get<{ n: number }>('SELECT COALESCE(MAX(feishu_auth_epoch),0) n FROM connections WHERE owner_id=?', [
    owner,
  ])!.n;
  if (!ctx.db.chatStorageReady) return main;
  const priv = ctx.db.get<{ n: number }>(
    `SELECT COALESCE(MAX(epoch),0) n FROM ${ctx.db.chatTable('feishu_grant_fences')} WHERE owner_id=?`,
    [owner],
  )!.n;
  return Math.max(main, priv);
}
function metadata(row: Account): Metadata {
  return JSON.parse(row.config) as Metadata;
}
function hasMessageAccess(scopes: string[]) {
  const { directRead, groupRead, sendAsSelf } = abilities(scopes);
  return directRead || groupRead || sendAsSelf;
}
function granted(config: Metadata) {
  const rights = abilities(config.scopes);
  return {
    ...rights,
    canRead: config.readEnabled && (rights.directRead || rights.groupRead),
    canSend: config.sendEnabled && rights.sendAsSelf,
  };
}
function readScope(config: Metadata) {
  const caps = granted(config);
  if (caps.directRead && caps.groupRead) return '本人可见的单聊和群聊';
  if (caps.directRead) return '本人可见的单聊';
  if (caps.groupRead) return '本人可见的群聊';
  return '读取权限未授予';
}
function cancelQueued(ctx: AppContext, owner: string, id: string) {
  ctx.db.run(`DELETE FROM jobs WHERE owner_id=? AND status='queued' AND dedupe_key IN (?,?)`, [
    owner,
    'feishu.sync:' + id,
    'sync:' + id,
  ]);
}
function bind(
  ctx: AppContext,
  owner: string,
  session: string,
  state: State,
  identity: Identity,
  grant: FeishuGrant,
  host?: string,
) {
  return ctx.db.tx(() => {
    requireStorage(ctx);
    if (!activeSession(ctx, owner, session, host)) throw Errors.unauthenticated();
    if (configuration(ctx)?.appId !== state.app_id || latest(ctx, owner) > state.initial_epoch) throw changed();
    const key = JSON.stringify([state.app_id, identity.tenantKey, identity.openId]);
    const row = ctx.db.get<Account>('SELECT * FROM connections WHERE owner_id=? AND provider=? AND external_account_id=?', [
      owner,
      'feishu',
      key,
    ]);
    if (state.connection_id && state.connection_id !== row?.id)
      throw Errors.conflict('FEISHU_ACCOUNT_MISMATCH', '请使用原飞书账号和组织重新授权');
    if (row && (row.adapter !== 'feishu-user' || row.is_demo || row.feishu_auth_epoch > state.initial_epoch))
      throw changed();
    const id = row?.id ?? newId('conn'),
      now = Date.now();
    const old = row && metadata(row);
    const previousFence = row && fence(ctx.db, owner, row.id);
    const scoped = new Set<string>(JSON.parse(state.requested_scopes));
    const allowedScopes = requestedScopes(configuration(ctx)!).filter((s) => scoped.has(s));
    if (grant.scopes.some((s) => !allowedScopes.includes(s))) throw new FeishuApiError('permission', 20068);
    const scopes = grant.scopes;
    if (!hasMessageAccess(scopes)) {
      if (row) reauthorize(ctx, row);
      return null;
    }
    const config: Metadata = {
      tenantKey: identity.tenantKey,
      openId: identity.openId,
      appId: state.app_id,
      scopes,
      allowedScopes,
      readEnabled: old?.readEnabled ?? true,
      sendEnabled: previousFence ? !!previousFence.send_enabled : (old?.sendEnabled ?? true),
      organizationConsentAt: state.consent_at,
      inboxSince: ctx.clock.now(),
    };
    const caps = granted(config);
    ctx.db.run(
      `INSERT INTO connections(id,owner_id,provider,category,display_name,account_label,external_account_id,adapter,status,
      can_read,can_send_as_self,read_scope,reply_scope,note,config,credentials_enc,is_demo,feishu_auth_epoch,
      last_verified_at,created_at,updated_at) VALUES(?,?,'feishu','chat','飞书',?,?,'feishu-user','ok',?,?,?,?,?,?,?,0,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_label=excluded.account_label,status='ok',can_read=excluded.can_read,
      can_send_as_self=excluded.can_send_as_self,read_scope=excluded.read_scope,reply_scope=excluded.reply_scope,
      note=excluded.note,config=excluded.config,credentials_enc=excluded.credentials_enc,feishu_auth_epoch=excluded.feishu_auth_epoch,
      feishu_refresh_started=0,last_verified_at=excluded.last_verified_at,last_error_code=NULL,version=version+1,updated_at=excluded.updated_at`,
      [
        id,
        owner,
        identity.name || identity.openId,
        key,
        caps.canRead,
        caps.canSend,
        readScope(config),
        caps.sendAsSelf ? '本人发送' : '本人发送权限未授予',
        '保留最近 30 天可见聊天记录。',
        JSON.stringify({ ...config, ...abilities(scopes) }),
        ctx.secrets.seal(JSON.stringify(grant)),
        latest(ctx, owner) + 1,
        now,
        now,
        now,
      ],
    );
    saveFence(ctx.db, account(ctx, owner, id));
    cancelQueued(ctx, owner, id);
    ctx.events.record(owner, 'connection.updated', 'connection', id, { reason: 'feishu_authorized' });
    if (caps.canRead) syncFeishuConnection(ctx, owner, id);
    return id;
  });
}

function reauthorize(ctx: AppContext, row: Account) {
  ctx.db.tx(() => {
    const r = ctx.db.run(
      `UPDATE connections SET status='needs_reauth',credentials_enc=NULL,can_read=0,can_send_as_self=0,
      feishu_refresh_started=0,feishu_auth_epoch=?,last_error_code='AUTH_EXPIRED',version=version+1,updated_at=?
      WHERE id=? AND owner_id=? AND feishu_auth_epoch=? AND credentials_enc=?`,
      [latest(ctx, row.owner_id) + 1, Date.now(), row.id, row.owner_id, row.feishu_auth_epoch, row.credentials_enc],
    );
    if (r.changes) {
      saveFence(ctx.db, account(ctx, row.owner_id, row.id));
      cancelQueued(ctx, row.owner_id, row.id);
      ctx.events.record(row.owner_id, 'connection.updated', 'connection', row.id, { reason: 'feishu_auth_expired' });
    }
  });
}
function activeAccount(ctx: AppContext, owner: string, id: string, epoch?: number) {
  requireStorage(ctx);
  const row = account(ctx, owner, id);
  if (epoch != null && epoch !== row.feishu_auth_epoch) throw changed();
  if (!fenceMatches(ctx.db, row) || row.status === 'disconnected' || !row.credentials_enc || row.status === 'needs_reauth')
    throw expires();
  const c = configuration(ctx),
    meta = metadata(row);
  if (!c || meta.appId !== c.appId) throw changed();
  if (meta.scopes.some((s) => !scopeCoveredBy(s, requestedScopes(c)))) throw changed();
  return row;
}

// A process can serve multiple reads at once. The persisted claim also survives worker death:
// a refresh with an unknown result must never reuse a single-use refresh token.
const refreshing = new WeakMap<AppContext, Map<string, Promise<void>>>();
async function rotate(ctx: AppContext, row: Account, grant: FeishuGrant) {
  const c = configuration(ctx);
  if (!c) throw changed();
  if (!grant.refreshToken || (grant.refreshExpiresAt && grant.refreshExpiresAt <= Date.now())) {
    reauthorize(ctx, row);
    throw expires();
  }
  const claim = ctx.db.run(
    `UPDATE connections SET feishu_refresh_started=? WHERE id=? AND feishu_auth_epoch=?
    AND credentials_enc=? AND feishu_refresh_started=0`,
    [Date.now(), row.id, row.feishu_auth_epoch, row.credentials_enc],
  );
  if (!claim.changes) {
    const actual = activeAccount(ctx, row.owner_id, row.id, row.feishu_auth_epoch);
    if (actual.credentials_enc !== row.credentials_enc) return;
    if (actual.feishu_refresh_started && actual.feishu_refresh_started < Date.now() - 30_000) {
      reauthorize(ctx, actual);
      throw expires();
    }
    throw new FeishuApiError('unavailable');
  }
  let next: FeishuGrant;
  try {
    const prior = metadata(row);
    const ceiling = prior.scopes.filter((s) => grant.scopes.includes(s) && scopeCoveredBy(s, requestedScopes(c)));
    if (!ceiling.length) throw new FeishuApiError('permission', 20068);
    next = await ctx.feishu.refresh(c, grant.refreshToken, ceiling);
    if (next.scopes.some((s) => !ceiling.includes(s))) throw new FeishuApiError('permission', 20068);
    if (!hasMessageAccess(next.scopes)) throw new FeishuApiError('permission');
  } catch (err) {
    if (
      err instanceof FeishuApiError &&
      (err.kind === 'rate_limit' || err.providerCode === 20050 || err.providerCode === 20072)
    ) {
      ctx.db.run(
        'UPDATE connections SET feishu_refresh_started=0 WHERE id=? AND feishu_auth_epoch=? AND credentials_enc=?',
        [row.id, row.feishu_auth_epoch, row.credentials_enc],
      );
      throw err;
    }
    // A transport failure can lose a successful rotation. Ask for a new grant.
    reauthorize(ctx, row);
    throw expires();
  }
  ctx.db.tx(() => {
    const current = activeAccount(ctx, row.owner_id, row.id, row.feishu_auth_epoch);
    if (current.credentials_enc !== row.credentials_enc) throw changed();
    const meta = metadata(current);
    const allowed = meta.allowedScopes ?? meta.scopes;
    const scopes = next.scopes.filter((s) => allowed.includes(s) && scopeCoveredBy(s, requestedScopes(c)));
    const config = { ...meta, scopes };
    const caps = granted(config);
    const prior = metadata(current).scopes;
    const scopeChanged = prior.length !== scopes.length || prior.some((s) => !scopes.includes(s));
    ctx.db.run(
      `UPDATE connections SET credentials_enc=?,config=?,can_read=?,can_send_as_self=?,read_scope=?,reply_scope=?,
      feishu_refresh_started=0,feishu_auth_epoch=?,version=version+1,updated_at=? WHERE id=?`,
      [
        ctx.secrets.seal(JSON.stringify(next)),
        JSON.stringify({ ...config, ...abilities(scopes) }),
        caps.canRead,
        caps.canSend,
        readScope(config),
        caps.sendAsSelf ? '本人发送' : '本人发送权限未授予',
        scopeChanged ? latest(ctx, current.owner_id) + 1 : current.feishu_auth_epoch,
        Date.now(),
        row.id,
      ],
    );
    saveFence(ctx.db, account(ctx, row.owner_id, row.id));
    if (scopeChanged)
      ctx.events.record(row.owner_id, 'connection.updated', 'connection', row.id, { reason: 'feishu_grants_changed' });
  });
}

async function useAccount<T>(
  ctx: AppContext,
  owner: string,
  id: string,
  purpose: Purpose,
  operation: Operation<T>,
): Promise<T> {
  const first = activeAccount(ctx, owner, id);
  const epoch = first.feishu_auth_epoch;
  const firstConfig = metadata(first);
  const unpack = (r: Account): FeishuGrant => JSON.parse(ctx.secrets.open(r.credentials_enc!)) as FeishuGrant;
  if (
    (purpose === 'send' && (!first.can_send_as_self || !firstConfig.sendEnabled || !abilities(firstConfig.scopes).sendAsSelf)) ||
    (purpose === 'read' && !first.can_read)
  )
    throw new FeishuApiError('permission');
  const firstGrant = unpack(first);
  if (firstGrant.expiresAt <= Date.now() + 30_000) {
    let pool = refreshing.get(ctx);
    if (!pool) {
      pool = new Map();
      refreshing.set(ctx, pool);
    }
    const key = id + '/' + epoch;
    let pending = pool.get(key);
    if (!pending) {
      pending = rotate(ctx, first, firstGrant).finally(() => pool!.delete(key));
      pool.set(key, pending);
    }
    await pending;
  }
  const row = activeAccount(ctx, owner, id, epoch),
    config = metadata(row);
  const check = (scope?: string) => {
    const current = activeAccount(ctx, owner, id, epoch);
    const currentConfig = metadata(current);
    if (scope && !currentConfig.scopes.includes(scope)) throw new FeishuApiError('permission');
    if (
      (purpose === 'send' && (!current.can_send_as_self || !currentConfig.sendEnabled || !abilities(currentConfig.scopes).sendAsSelf)) ||
      (purpose === 'read' && !current.can_read)
    )
      throw new FeishuApiError('permission');
  };
  const token = unpack(row).accessToken;
  try {
    const value = await ctx.feishu.guarded(check, () =>
      operation(token, { epoch, openId: config.openId, tenantKey: config.tenantKey, ...abilities(config.scopes) }),
    );
    if (purpose !== 'send') check();
    return value;
  } catch (err) {
    if (err instanceof FeishuApiError && err.kind === 'auth') {
      reauthorize(ctx, row);
      throw expires();
    }
    throw err;
  }
}
export function withFeishuAccount<T>(ctx: AppContext, owner: string, id: string, operation: Operation<T>) {
  return useAccount(ctx, owner, id, 'read', operation);
}

export function createFeishuAdapter(ctx: AppContext): ChatAdapter {
  return {
    kind: 'chat',
    async verify(conn) {
      try {
        return await useAccount(ctx, conn.ownerId, conn.id, 'verify', async (token, access) => {
          const who = await ctx.feishu.identity(token);
          if (who.openId !== access.openId || who.tenantKey !== access.tenantKey) throw new FeishuApiError('auth');
          const row = account(ctx, conn.ownerId, conn.id);
          return { ok: true, canRead: !!row.can_read, canSendAsSelf: !!row.can_send_as_self };
        });
      } catch (err) {
        return { ok: false, errorCode: err instanceof AuthSourceError ? 'AUTH_EXPIRED' : 'UNREACHABLE' };
      }
    },
    async send(conn, req) {
      let dispatched = false;
      try {
        return await useAccount(ctx, conn.ownerId, conn.id, 'send', async (token, access) => {
          dispatched = true;
          return ctx.feishu.send(token, access.openId, req);
        });
      } catch (err) {
        if (
          err instanceof FeishuApiError &&
          (err.kind === 'permission' ||
            err.kind === 'rate_limit' ||
            (err.kind === 'rejected' &&
              [
                230001, 230011, 230015, 230017, 230019, 230022, 230025, 230028, 230029, 230034, 230036, 230054, 230055,
                230071, 230072, 230075, 230099, 230110, 230111, 232009,
              ].includes(err.providerCode ?? -1)))
        ) {
          return {
            outcome: 'rejected',
            code: 'FEISHU_' + err.kind.toUpperCase(),
            message: '飞书未接受本次发送',
            retryable: true,
          };
        }
        if (err instanceof AuthSourceError || !dispatched) {
          return { outcome: 'rejected', code: 'FEISHU_AUTH_CHANGED', message: '飞书授权暂不可用', retryable: true };
        }
        throw new DeliveryUnknownError();
      }
    },
    async lookupDelivery() {
      return { outcome: 'unknown' };
    },
  };
}

export function registerFeishuAccounts(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    '/v1/chat/setup',
    {
      schema: {
        tags: ['chat'],
        summary: '查看飞书存储、应用配置与实际授权',
        response: {
          200: z.object({
            storageReady: z.boolean(),
            appConfigured: z.boolean(),
            sendConfigured: z.boolean(),
            callbackUrl: z.string(),
            accounts: z.array(
              z.object({
                connectionId: z.string(),
                directRead: z.boolean(),
                groupRead: z.boolean(),
                sendAsSelf: z.boolean(),
                missingScopes: z.array(z.string()),
              }),
            ),
          }),
          ...errorResponses,
        },
      },
    },
    async (req) => {
      const c = configuration(ctx);
      const rows = ctx.db.all<Account>(
        "SELECT * FROM connections WHERE owner_id=? AND adapter='feishu-user' AND is_demo=0",
        [req.ownerId],
      );
      return {
        storageReady: ctx.db.chatStorageReady,
        appConfigured: !!c,
        sendConfigured: !!(c && abilities(requestedScopes(c)).sendAsSelf),
        callbackUrl: requestCallbackUrl(ctx, req.headers.host),
        accounts: rows.map((row) => ({
          connectionId: row.id,
          ...abilities(fenceMatches(ctx.db, row) ? metadata(row).scopes : []),
        })),
      };
    },
  );
  r.post(
    '/v1/chat/oauth/feishu/start',
    {
      config: { idempotency: false },
      schema: {
        tags: ['chat'],
        summary: '同意数据处理地区后发起飞书本人授权',
        body: z.strictObject({
          organizationAllowsSingapore: z.literal(true),
          connectionId: z.string().max(80).optional(),
          readOnly: z.boolean().optional(),
        }),
        response: { 200: z.object({ authorizeUrl: z.string() }), ...errorResponses, 503: ErrorEnvelopeSchema },
      },
    },
    async (req) => {
      if (!activeSession(ctx, req.ownerId, req.sessionId, req.headers.host)) throw Errors.unauthenticated();
      requireStorage(ctx);
      const c = configuration(ctx);
      if (!c) throw Errors.conflict('FEISHU_CONFIG_REQUIRED', '请先配置飞书企业自建应用');
      if (req.body.connectionId) account(ctx, req.ownerId, req.body.connectionId);
      const scopes = requestedScopes(c).filter((scope) => !req.body.readOnly || scope !== 'im:message.send_as_user');
      if (req.body.readOnly) {
        const { directRead, groupRead } = abilities(scopes);
        if (!directRead && !groupRead)
          throw Errors.conflict('FEISHU_READ_SCOPE_UNAVAILABLE', '请先配置可读取本人单聊或群聊消息的飞书用户权限');
      } else if (req.body.readOnly === false && !abilities(scopes).sendAsSelf) {
        throw Errors.conflict('FEISHU_SEND_SCOPE_UNCONFIGURED', '当前服务器飞书应用配置未启用本人发送权限，请先更新配置');
      }
      const callbackUrl = requestCallbackUrl(ctx, req.headers.host);
      const state = randomBytes(32).toString('base64url'),
        verifier = randomBytes(48).toString('base64url'),
        now = Date.now();
      ctx.db.tx(() => {
        ctx.db.run('DELETE FROM feishu_oauth_states WHERE expires_at<=?', [now]);
        ctx.db.run(
          `INSERT INTO feishu_oauth_states(state_hash,owner_id,session_id,connection_id,app_id,requested_scopes,initial_epoch,verifier_enc,expires_at,consent_at,callback_url)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          [
            sha256(state),
            req.ownerId,
            req.sessionId,
            req.body.connectionId,
            c.appId,
            JSON.stringify(scopes),
            latest(ctx, req.ownerId),
            ctx.secrets.seal(verifier),
            now + 600_000,
            now,
            callbackUrl,
          ],
        );
      });
      const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
      url.search = new URLSearchParams({
        client_id: c.appId,
        redirect_uri: callbackUrl,
        response_type: 'code',
        scope: scopes.join(' '),
        state,
        code_challenge: sha256(verifier),
        code_challenge_method: 'S256',
        prompt: 'consent',
      }).toString();
      return { authorizeUrl: url.href };
    },
  );
  r.get(
    '/v1/chat/oauth/feishu/callback',
    {
      config: { public: true },
      schema: {
        tags: ['chat'],
        summary: '完成绑定到本人浏览器的飞书授权',
        querystring: z.object({
          state: z.string().max(256).optional(),
          code: z.string().max(4096).optional(),
          error: z.string().max(256).optional(),
        }),
        response: { 303: z.null(), ...errorResponses },
      },
    },
    async (req, reply) => {
      const finish = (status: string) =>
        reply
          .header('referrer-policy', 'no-referrer')
          .header('cache-control', 'no-store')
          .redirect('/connections?feishu=' + status, 303);
      const cookie = req.cookies[ctx.mail ? MAIL_COOKIE : SESSION_COOKIE];
      const session = cookie && resolveSession(ctx.db, cookie, !!ownerTotpForHost(ctx.config, req.headers.host));
      if (!session || !activeSession(ctx, session.owner_id, session.id, req.headers.host)) return finish('expired');
      const state = ctx.db.get<State>(
        `DELETE FROM feishu_oauth_states WHERE state_hash=? AND session_id=? AND owner_id=? AND expires_at>?
      RETURNING app_id,requested_scopes,initial_epoch,connection_id,consent_at,verifier_enc,callback_url`,
        [sha256(req.query.state ?? ''), session.id, session.owner_id, Date.now()],
      );
      if (!state) return finish('expired');
      const callbackUrl = requestCallbackUrl(ctx, req.headers.host);
      if (state.callback_url && state.callback_url !== callbackUrl) return finish('expired');
      if (req.query.error === 'access_denied') return finish('denied');
      let stage: 'provider_callback' | 'exchange' | 'identity' | 'bind' = 'provider_callback';
      if (req.query.error || !req.query.code) {
        ctx.log.warn({ stage }, 'feishu oauth callback failed');
        return finish('failed');
      }
      try {
        requireStorage(ctx);
        const c = configuration(ctx);
        if (!c || c.appId !== state.app_id) throw changed();
        if (latest(ctx, session.owner_id) > state.initial_epoch) throw changed();
        const challengeScopes = new Set<string>(JSON.parse(state.requested_scopes));
        const ceiling = requestedScopes(c).filter((s) => challengeScopes.has(s));
        if (!ceiling.length) throw new FeishuApiError('permission', 20068);
        stage = 'exchange';
        const grant = await ctx.feishu.exchange(
          { ...c, callbackUrl },
          req.query.code,
          ctx.secrets.open(state.verifier_enc),
          ceiling,
        );
        if (grant.scopes.some((s) => !ceiling.includes(s))) throw new FeishuApiError('permission', 20068);
        if (!activeSession(ctx, session.owner_id, session.id, req.headers.host)) return finish('expired');
        if (
          state.connection_id &&
          account(ctx, session.owner_id, state.connection_id).feishu_auth_epoch > state.initial_epoch
        ) {
          throw changed();
        }
        stage = 'identity';
        const identity = await ctx.feishu.identity(grant.accessToken);
        stage = 'bind';
        if (!bind(ctx, session.owner_id, session.id, state, identity, grant, req.headers.host)) {
          ctx.log.warn({ stage, appCode: 'FEISHU_READ_SCOPE_UNAVAILABLE' }, 'feishu oauth callback failed');
          return finish('scope_mismatch');
        }
        return finish('connected');
      } catch (err) {
        if (err instanceof FeishuApiError) {
          ctx.log.warn({ stage, kind: err.kind, providerCode: err.providerCode }, 'feishu oauth callback failed');
          if (err.providerCode === 20049) return finish('verification_failed');
          if (err.providerCode === 20068) return finish('scope_mismatch');
          if (err.providerCode === 20009 || err.providerCode === 20069) return finish('app_unavailable');
          if (err.providerCode === 20010) return finish('app_availability');
        } else if (err instanceof AppError) {
          ctx.log.warn({ stage, appCode: err.code }, 'feishu oauth callback failed');
          if (err.code === 'FEISHU_ACCOUNT_MISMATCH') return finish('account_mismatch');
        } else {
          ctx.log.warn({ stage }, 'feishu oauth callback failed');
        }
        return finish('failed');
      }
    },
  );
  r.post(
    '/v1/chat/accounts/:id/disconnect',
    {
      schema: {
        tags: ['chat'],
        summary: '清除飞书本人凭据并停止本地同步',
        params: IdParams,
        response: {
          200: z.object({ connection: ConnectionViewSchema, remoteRevoked: z.literal(false) }),
          ...errorResponses,
        },
      },
    },
    async (req) => {
      if (!activeSession(ctx, req.ownerId, req.sessionId, req.headers.host)) throw Errors.unauthenticated();
      const row = account(ctx, req.ownerId, req.params.id);
      ctx.db.tx(() => {
        // Invalidate even a pending rebind initiated while already disconnected.
        ctx.db.run(
          `UPDATE connections SET credentials_enc=NULL,feishu_auth_epoch=?,feishu_refresh_started=0,status='disconnected',
        can_read=0,can_send_as_self=0,config=json_set(config,'$.scopes',json('[]'),'$.directRead',json('false'),'$.groupRead',json('false'),'$.sendAsSelf',json('false')),
        read_scope='读取已关闭',reply_scope='本人发送已关闭',note='工作台已停止同步，可在飞书中撤销应用授权。',last_error_code=NULL,
        version=version+1,updated_at=? WHERE id=?`,
          [latest(ctx, req.ownerId) + 1, Date.now(), row.id],
        );
        if (ctx.db.chatStorageReady) saveFence(ctx.db, account(ctx, req.ownerId, row.id));
        else
          ctx.db.run('UPDATE connections SET note=? WHERE id=?', [
            '本机凭据已清除。聊天盘未连接，请在飞书撤销授权，或接回聊天盘后再次断开。',
            row.id,
          ]);
        ctx.db.run('DELETE FROM feishu_oauth_states WHERE connection_id=?', [row.id]);
        cancelQueued(ctx, req.ownerId, row.id);
        ctx.events.record(req.ownerId, 'connection.updated', 'connection', row.id, { reason: 'feishu_disconnected' });
      });
      return { connection: toConnectionView(ctx, account(ctx, req.ownerId, row.id)), remoteRevoked: false as const };
    },
  );
}
