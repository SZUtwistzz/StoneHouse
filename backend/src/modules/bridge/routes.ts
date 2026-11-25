import { WORKBENCH_DOMAIN } from '../../config.js';
import { AppError } from '../../platform/errors.js';
import { PUBLIC_WORKBENCH } from '../../connectors/mail/types.js';
import { registerQqMedia } from './media-routes.js';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import {
  ChannelStatusInputSchema,
  CommandViewSchema,
  CreateEdgeSchema,
  EdgeViewSchema,
  InboundItemSchema,
  InboundResultSchema,
  POLL_MAX_WAIT_MS, QqRecoverySchema, QqGapSchema, QqAccountIdSchema, QqAccountRoleSchema, qqRecovery, verifyQqBinding,
  authEdge,
  completeCommand,
  createEdge,
  edgeHub,
  getEdge,
  ingestEdgeBatch,
  pickCommands,
  reportEdgeStatus,
  revokeEdge,
  rotateEdgeToken,
  toEdgeView,
  touchEdge,
  type EdgeRow,
} from './service.js';

/**
 * 国内边缘节点 ↔ 工作台。
 *
 * Owner routes (cookie session): create an edge, issue its token, revoke it.
 * Edge routes (`Authorization: Bearer she_…`): long-poll commands, push inbound messages,
 * report channel state, report command results. Edge routes never return chat content other
 * than the text of commands the owner asked to send.
 */
export function registerBridgeRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.addHook('onRequest', async req => {
    if (req.routeOptions.config.public && req.routeOptions.url?.startsWith('/v1/bridge/') &&
        (PUBLIC_WORKBENCH || req.headers.host?.split(':')[0]?.toLowerCase() === WORKBENCH_DOMAIN)) {
      throw new AppError(404, 'ROUTE_NOT_FOUND', '此操作使用私有工作台入口。');
    }
  });
  registerQqMedia(app, ctx);
  const r = app.withTypeProvider<ZodTypeProvider>();
  const edgeRoute = { public: true, idempotency: false as const };

  // ---------------- owner ----------------

  r.get('/v1/bridge/edges', {
    schema: { tags: ['bridge'], summary: '国内节点列表（46 连接页）', response: { 200: z.object({ items: z.array(EdgeViewSchema) }), ...errorResponses } },
    handler: async (req) => ({
      items: ctx.db
        .all<EdgeRow>('SELECT * FROM chat_edges WHERE owner_id = ? ORDER BY created_at', [req.ownerId])
        .map((e) => toEdgeView(ctx, e)),
    }),
  });

  r.post('/v1/bridge/edges', {
    schema: {
      tags: ['bridge'],
      summary: '新建国内节点。QQ 大号单独绑定且仅能接收，其他渠道默认只读',
      body: CreateEdgeSchema,
      response: { 201: EdgeViewSchema, ...errorResponses },
    },
    handler: async (req, reply) => reply.status(201).send(toEdgeView(ctx, createEdge(ctx, req.ownerId, req.body))),
  });

  r.post('/v1/bridge/edges/:id/token', {
    schema: {
      tags: ['bridge'],
      summary: '签发节点令牌（替换旧令牌）。明文只在首次响应中出现',
      params: IdParams,
      response: {
        201: z.object({ edgeId: z.string(), token: z.string().describe('she_… 只显示这一次') }),
        200: z.object({ edgeId: z.string(), token: z.null() }).describe('同一签发动作的重放，不再返回明文'),
        ...errorResponses,
      },
    },
    handler: async (req, reply) => {
      const { edge, token } = rotateEdgeToken(ctx, req.ownerId, req.params.id, req.idem!.key);
      reply.header('cache-control', 'no-store');
      if (token) return reply.status(201).send({ edgeId: edge.id, token });
      return reply.status(200).send({ edgeId: edge.id, token: null });
    },
  });

  r.post('/v1/bridge/edges/:id/revoke', {
    schema: {
      tags: ['bridge'],
      summary: '一键停用：令牌失效、未取走的指令作废、QQ 与微信连接断开',
      params: IdParams,
      response: { 200: EdgeViewSchema, ...errorResponses },
    },
    handler: async (req) => toEdgeView(ctx, revokeEdge(ctx, req.ownerId, req.params.id)),
  });

  r.get('/v1/bridge/edges/:id', {
    schema: { tags: ['bridge'], params: IdParams, response: { 200: EdgeViewSchema, ...errorResponses } },
    handler: async (req) => toEdgeView(ctx, getEdge(ctx, req.ownerId, req.params.id)),
  });

  // ---------------- edge ----------------

  r.get('/v1/bridge/commands', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'],
      summary: '节点长轮询取指令。每条指令只交付一次；空闲时最多挂起 waitMs',
      security: [{ bearer: [] }],
      querystring: z.object({
        waitMs: z.coerce.number().int().min(0).max(POLL_MAX_WAIT_MS).default(POLL_MAX_WAIT_MS),
        agentVersion: z.string().max(40).optional(),
      }),
      response: { 200: z.object({ commands: z.array(CommandViewSchema), serverTime: z.string() }), ...errorResponses },
    },
    handler: async (req) => {
      const edge = authEdge(ctx, req);
      touchEdge(ctx, edge, req.query.agentVersion);
      let commands = pickCommands(ctx, edge);
      if (!commands.length && req.query.waitMs > 0) {
        const abort = new AbortController();
        req.raw.once('close', () => abort.abort());
        await edgeHub(ctx).waitForCommands(edge.id, req.query.waitMs, abort.signal);
        const current = ctx.db.get<EdgeRow>('SELECT * FROM chat_edges WHERE id = ? AND revoked_at IS NULL', [edge.id]);
        if (current) {
          touchEdge(ctx, current);
          commands = pickCommands(ctx, current);
        }
      }
      return { commands, serverTime: new Date().toISOString() };
    },
  });

  r.post('/v1/bridge/commands/:id/result', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'],
      summary: '回报指令结果。send：accepted / rejected；lookup：delivered / not_delivered / unknown。相同结果可重复回报',
      security: [{ bearer: [] }],
      params: IdParams,
      body: z.record(z.string(), z.unknown()),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => completeCommand(ctx, authEdge(ctx, req), req.params.id, req.body),
  });

  r.post('/v1/bridge/inbound', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'],
      summary: '推送新消息（含本人在手机上发出的消息）。按平台消息 ID 去重，节点可放心重放',
      security: [{ bearer: [] }],
      body: z.object({ items: z.array(InboundItemSchema).min(1).max(200), mediaReplayOnly: z.literal(true).optional(), qqAccountId: QqAccountIdSchema.optional(), qqAccountRole: QqAccountRoleSchema }),
      response: { 200: InboundResultSchema, ...errorResponses },
    },
    handler: async (req) => ingestEdgeBatch(ctx, authEdge(ctx, req), req.body.items, req.body.qqAccountId, req.body.qqAccountRole, req.body.mediaReplayOnly),
  });

  r.post('/v1/bridge/qq/recovery', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'], summary: '取得本节点已绑定 QQ 账号的已确认会话游标，登记历史缺口',
      security: [{ bearer: [] }], body: z.object({ accountId: QqAccountIdSchema, gap: QqGapSchema, qqAccountRole: QqAccountRoleSchema }),
      response: { 200: QqRecoverySchema, ...errorResponses },
    },
    handler: async (req) => qqRecovery(ctx, authEdge(ctx, req), req.body.accountId, req.body.gap, req.body.qqAccountRole),
  });

  r.post('/v1/bridge/qq/recovery/verify', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'], summary: '核对当前节点的 QQ 账号及聊天卷绑定',
      security: [{ bearer: [] }], body: z.object({ accountId: QqAccountIdSchema }),
      response: { 200: z.object({ verified: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => verifyQqBinding(ctx, authEdge(ctx, req), req.body.accountId),
  });

  r.post('/v1/bridge/status', {
    config: edgeRoute,
    schema: {
      tags: ['bridge-edge'],
      summary: '回报 QQ / 微信登录状态。risk 会立即关闭该渠道的本人发送',
      security: [{ bearer: [] }],
      body: z.object({ channels: z.array(ChannelStatusInputSchema).min(1).max(2) }),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => {
      const edge = authEdge(ctx, req);
      touchEdge(ctx, edge);
      reportEdgeStatus(ctx, edge, req.body.channels);
      return { ok: true as const };
    },
  });
}
