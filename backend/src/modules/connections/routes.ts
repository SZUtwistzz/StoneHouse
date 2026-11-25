import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { JobContext } from '../../platform/jobs.js';
import { AppError } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import { syncLmsConnection } from '../campus/sync.js';
import { ConnectionViewSchema, getConnectionRow, toConnectionView, updateConnectionState, type ConnectionRow } from './repo.js';
import { Errors } from '../../platform/errors.js';
import { saveFeishuSendPreference } from '../feishu/accounts.js';
import { EDGE_SEND_SCOPES, assertEdgeSendAllowed, edgeReplyScopeLabel, normalizeEdgeSendKinds } from '../bridge/service.js';
import { syncFeishuConnection } from '../feishu/sync.js';
import { queueChangke, SZU_ADAPTER } from '../campus/changke.js';
import { beginGoogle } from '../mail/accounts.js';

export const SYNC_JOB = 'connection.sync';
const MAIL_SYNC_JOB = 'mail.sync';

type SyncFn = (ctx: AppContext, ownerId: string, connectionId: string, trigger: string) => Promise<unknown>;
const syncers = new Map<ConnectionRow['category'], SyncFn>([['campus', syncLmsConnection]]);
export function registerSyncer(category: ConnectionRow['category'], fn: SyncFn): void {
  syncers.set(category, fn);
}

export function enqueueSync(ctx: AppContext, row: ConnectionRow, trigger: string): string | null {
  if (row.adapter === SZU_ADAPTER) return queueChangke(ctx,row.owner_id,row.id);
  const isRealMail = row.category === 'email' && !row.is_demo;
  const key = `sync:${row.id}`;
  return ctx.jobs.enqueue(isRealMail ? MAIL_SYNC_JOB : SYNC_JOB, { connectionId: row.id, trigger }, {
    ownerId: row.owner_id, dedupeKey: key, serialKey: isRealMail ? key : undefined, maxAttempts: 3,
  });
}

export function registerConnectionJobs(ctx: AppContext): void {
  const run = async (job: JobContext<{ connectionId: string; trigger: string }>) => {
    const row = getConnectionRow(ctx, job.ownerId!, job.payload.connectionId);
    const fn = syncers.get(row.category);
    if (row.adapter === SZU_ADAPTER) return; // Only the rate-limited private browser job may read this source.
    if (!fn || row.status === 'disconnected') return;
    await fn(ctx, row.owner_id, row.id, job.payload.trigger);
  };
  ctx.jobs.register(SYNC_JOB, run);
  ctx.jobs.register(MAIL_SYNC_JOB, run, { concurrency: 3 });
}

export function registerConnectionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/connections', {
    schema: {
      tags: ['connections'],
      summary: '连接管理列表（46）：读取权限、本人回复权限、同步时间',
      querystring: z.object({ category: z.enum(['chat', 'email', 'campus', 'code', 'life', 'homelab']).optional() }),
      response: { 200: z.object({ items: z.array(ConnectionViewSchema) }), ...errorResponses },
    },
    handler: async (req) => {
      const rows = ctx.db.all<ConnectionRow>(
        `SELECT * FROM connections WHERE owner_id = ? ${req.query.category ? 'AND category = ?' : ''} ORDER BY created_at, rowid`,
        req.query.category ? [req.ownerId, req.query.category] : [req.ownerId],
      );
      return { items: rows.map((row) => toConnectionView(ctx, row)) };
    },
  });

  r.get('/v1/connections/:id', {
    schema: { tags: ['connections'], params: IdParams, response: { 200: ConnectionViewSchema, ...errorResponses } },
    handler: async (req) => toConnectionView(ctx, getConnectionRow(ctx, req.ownerId, req.params.id)),
  });

  r.post('/v1/connections/:id/sync', {
    schema: {
      tags: ['connections'],
      summary: '立即同步。结果通过 SSE 事件 sync.completed 推送',
      params: IdParams,
      response: { 202: z.object({ queued: z.boolean(), jobId: z.string().nullable() }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const row = getConnectionRow(ctx, req.ownerId, req.params.id);
      if (row.adapter === SZU_ADAPTER) {
        const jobId = queueChangke(ctx,row.owner_id,row.id);
        return reply.status(202).send({queued:jobId !== null,jobId});
      }
      if (!row.is_demo && row.category === 'email' && row.status === 'needs_reauth') {
        throw new AppError(409, 'MAIL_REAUTH_REQUIRED', '请先重新授权此邮箱', { nextAction: { kind: 'reauthorize' } });
      }
      if (row.status === 'disconnected') {
        throw new AppError(409, 'CONNECTION_DISCONNECTED', `${row.display_name}尚未连接`, {
          nextAction: { kind: 'open_connection', href: `/connections?focus=${row.id}` },
        });
      }
      if (row.adapter === 'feishu-user' && !row.is_demo) {
        if (!ctx.db.chatStorageReady || !row.can_read || row.status !== 'ok') {
          throw new AppError(409, 'FEISHU_READ_UNAVAILABLE', '请在连接管理核对聊天存储和读取授权', { nextAction: { kind: 'open_connection', href: '/connections?focus=' + row.id } });
        }
        const queued = syncFeishuConnection(ctx, req.ownerId, row.id);
        return reply.status(202).send({ queued, jobId: null });
      }
      const jobId = ctx.db.tx(() => enqueueSync(ctx, row, 'manual'));
      return reply.status(202).send({ queued: true, jobId });
    },
  });

  r.post('/v1/connections/:id/reauthorize', {
    schema: {
      tags: ['connections'],
      summary: '重新授权。演示连接直接恢复；真实连接返回授权地址',
      params: IdParams,
      response: { 200: z.object({ connection: ConnectionViewSchema, authorizeUrl: z.string().nullable() }), ...errorResponses },
    },
    handler: async (req) => {
      const row = getConnectionRow(ctx, req.ownerId, req.params.id);
      if (row.adapter === SZU_ADAPTER) throw new AppError(409,'SZU_OWNER_LOGIN_REQUIRED','请从校园来源打开深大验证或更新密码',
        {nextAction:{kind:'open_connection',href:'/campus'}});
      if (!row.is_demo && row.category === 'email') {
        if (row.provider === 'gmail') return { connection: toConnectionView(ctx, row), authorizeUrl: beginGoogle(ctx, req.ownerId, req.sessionId, row.id) };
        throw new AppError(409, 'MAIL_AUTH_CODE_REQUIRED', '请在连接管理中更新此邮箱的客户端授权码', { nextAction: { kind: 'open_connection', href: '/connections?focus=' + row.id } });
      }
      if (row.adapter === 'feishu-user' && !row.is_demo) {
        throw new AppError(409, 'FEISHU_CONSENT_REQUIRED', '请在飞书授权页确认组织允许在新加坡存储会话', { nextAction: { kind: 'open_connection', href: '/connections?focus=' + row.id } });
      }
      if (row.is_demo !== 1) {
        throw new AppError(501, 'REAUTH_NOT_AVAILABLE', `${row.display_name}的真实授权流程尚未接入`, { nextAction: { kind: 'none' } });
      }
      ctx.db.tx(() => {
        const cfg = JSON.parse(row.config) as Record<string, unknown>;
        delete cfg.authExpired;
        delete cfg.failScopes;
        updateConnectionState(ctx, row, { status: 'ok', last_error_code: null, config: JSON.stringify(cfg), last_verified_at: ctx.clock.now() }, 'reauthorized');
        enqueueSync(ctx, row, 'reauthorized');
      });
      return { connection: toConnectionView(ctx, getConnectionRow(ctx, req.ownerId, row.id)), authorizeUrl: null };
    },
  });

  r.put('/v1/connections/:id/permissions', {
    schema: {
      tags: ['connections'],
      summary: '本人设置：允许或禁止以本人身份发送（例如把飞书设为只读）。If-Match 版本号',
      params: IdParams,
      body: z.object({
        canSendAsSelf: z.boolean(),
        allowedSendKinds: z.array(z.enum(EDGE_SEND_SCOPES)).max(2).optional(),
      }),
      response: { 200: ConnectionViewSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const row = getConnectionRow(ctx, req.ownerId, req.params.id);
        if (row.category === 'email' && !row.is_demo && req.body.canSendAsSelf) {
          throw new AppError(403, 'MAIL_READ_ONLY', '本机邮箱仅支持读取，请在原邮箱回复');
        }
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== row.version) throw Errors.versionConflict(toConnectionView(ctx, row));
        if (req.body.canSendAsSelf && row.category !== 'chat' && row.category !== 'email') {
          throw new AppError(409, 'SEND_NOT_SUPPORTED', `${row.display_name}不支持本人发送`);
        }
        const patch: { can_send_as_self: number; config?: string } = { can_send_as_self: req.body.canSendAsSelf ? 1 : 0 };
        let nextReplyScope: string | null = null;
        if (row.category === 'chat' && !row.is_demo) {
          const config = JSON.parse(row.config) as Record<string, unknown>;
          if (req.body.canSendAsSelf && row.adapter === 'edge') {
            assertEdgeSendAllowed(ctx, row);
            const normalized =
              req.body.allowedSendKinds !== undefined ? normalizeEdgeSendKinds(req.body.allowedSendKinds) : (['direct'] as const);
            if (normalized.length === 0) {
              throw new AppError(400, 'VALIDATION_ERROR', '开启本人发送时至少选择一个获准会话类型（私聊或群聊）');
            }
            config.allowedSendKinds = [...normalized];
            nextReplyScope = edgeReplyScopeLabel(true, normalized);
          } else if (!req.body.canSendAsSelf && row.adapter === 'edge') {
            config.allowedSendKinds = [];
            nextReplyScope = config.qqAccountRole === 'main_read_only' ? '仅接收消息' : edgeReplyScopeLabel(false, []);
          } else if (req.body.canSendAsSelf && (row.adapter !== 'feishu-user' || row.status !== 'ok' || !row.credentials_enc || !ctx.db.chatStorageReady || config.sendAsSelf !== true)) {
            throw new AppError(403, 'FEISHU_SEND_SCOPE_REQUIRED', '当前账号缺少可用的本人发送授权');
          }
          if (row.adapter === 'feishu-user') {
            saveFeishuSendPreference(ctx, row, req.body.canSendAsSelf);
            if (!ctx.db.chatStorageReady) config.pendingSendDisable = true;
            else delete config.pendingSendDisable;
          }
          patch.config = JSON.stringify({ ...config, sendEnabled: req.body.canSendAsSelf });
        }
        updateConnectionState(
          ctx,
          row,
          patch,
          req.body.canSendAsSelf ? 'send_enabled' : 'send_disabled',
        );
        if (nextReplyScope !== null) {
          ctx.db.run('UPDATE connections SET reply_scope = ? WHERE id = ?', [nextReplyScope, row.id]);
        }
        return toConnectionView(ctx, getConnectionRow(ctx, req.ownerId, row.id));
      }),
  });
}
