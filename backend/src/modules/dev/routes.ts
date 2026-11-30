import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { MockLmsConfig } from '../../connectors/mock/lms.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { toBjIso } from '../../platform/time.js';
import { AUTUMN_ICS, DEMO_PASSWORD, seedDemo1119 } from '../../scenarios/demo-1119.js';
import { DEMO_IDS } from '../../scenarios/ids.js';
import { findConnectionByProvider, getConnectionRow, updateConnectionState } from '../connections/repo.js';
import { syncLmsConnection } from '../campus/sync.js';
import { getConversationRow, ingestInbound } from '../messaging/service.js';

/**
 * Development-only controls (never registered in production): reset the isolated scenario,
 * pin the business clock, and change the *mock source* (e.g. a teacher moving a deadline).
 * Source changes still reach Stone House only through the normal sync path.
 */
export function registerScenarioReset(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post('/v1/dev/scenarios/:name/reset', {
    config: { idempotency: false, public: true },
    schema: {
      tags: ['dev'],
      summary: '重置隔离样例（仅开发环境）',
      params: z.object({ name: z.enum(['demo-1119']) }),
      response: { 200: z.object({ scenario: z.string(), ownerId: z.string(), now: z.string(), password: z.string() }), ...errorResponses },
    },
    handler: async () => {
      const { ownerId } = await seedDemo1119(ctx);
      return { scenario: 'demo-1119', ownerId, now: toBjIso(ctx.clock.now()), password: DEMO_PASSWORD };
    },
  });
}

export function registerDevRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const dev = { idempotency: false as const };

  r.get('/v1/dev/clock', {
    schema: { tags: ['dev'], response: { 200: z.object({ now: z.string(), pinned: z.boolean() }) } },
    handler: async () => ({ now: toBjIso(ctx.clock.now()), pinned: ctx.clock.fixed }),
  });

  r.put('/v1/dev/clock', {
    config: dev,
    schema: {
      tags: ['dev'],
      summary: '固定业务时钟（null = 恢复真实时间）',
      body: z.object({ at: z.string().datetime({ offset: true }).nullable() }),
      response: { 200: z.object({ now: z.string(), pinned: z.boolean() }) },
    },
    handler: async (req) => {
      ctx.db.run('INSERT INTO personal_agent_demo_clock(singleton,pinned_at) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET pinned_at=excluded.pinned_at',
        [req.body.at ? Date.parse(req.body.at) : null]);
      if (req.body.at) ctx.clock.pin(Date.parse(req.body.at));
      else ctx.clock.unpin();
      return { now: toBjIso(ctx.clock.now()), pinned: ctx.clock.fixed };
    },
  });

  r.get('/v1/dev/fixtures/autumn-2026.ics', {
    config: { public: true },
    schema: { tags: ['dev'], summary: '17 页演示用课表文件' },
    handler: async (_req, reply) => reply.type('text/calendar; charset=utf-8').send(AUTUMN_ICS),
  });

  r.patch('/v1/dev/mock/changke/assignments/:externalId', {
    config: dev,
    schema: {
      tags: ['dev'],
      summary: '模拟老师在畅课修改作业（例如截止 23:59 → 13:50），随后走正常同步',
      params: z.object({ externalId: z.string() }),
      body: z.object({
        deadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
        platformStatus: z.enum(['pending', 'submitted', 'unknown']).optional(),
        title: z.string().optional(),
        sync: z.boolean().default(true),
      }),
      response: { 200: z.object({ sync: z.unknown().nullable() }), ...errorResponses },
    },
    handler: async (req) => {
      const conn = findConnectionByProvider(ctx, req.ownerId, 'changke');
      if (!conn || conn.adapter !== 'mock-lms') throw new AppError(409, 'NOT_MOCK', '当前畅课连接不是模拟来源');
      const b = req.body;
      const sets: string[] = [];
      const params: Record<string, unknown> = { conn: conn.id, ext: req.params.externalId };
      if (b.deadlineAt !== undefined) {
        sets.push('deadline_at = @deadline', 'deadline_precision = @precision');
        params.deadline = b.deadlineAt ? Date.parse(b.deadlineAt) : null;
        params.precision = b.deadlineAt ? 'datetime' : 'none';
      }
      if (b.platformStatus) {
        sets.push('platform_status = @status');
        params.status = b.platformStatus;
      }
      if (b.title) {
        sets.push('title = @title');
        params.title = b.title;
      }
      if (sets.length) {
        const res = ctx.db.run(`UPDATE mock_lms_assignments SET ${sets.join(', ')} WHERE connection_id = @conn AND external_id = @ext`, params as never);
        if (res.changes === 0) throw Errors.notFound('模拟畅课作业');
      }
      return { sync: b.sync ? await syncLmsConnection(ctx, req.ownerId, conn.id, 'dev') : null };
    },
  });

  r.put('/v1/dev/mock/changke/config', {
    config: dev,
    schema: {
      tags: ['dev'],
      summary: '模拟畅课故障：单门课失败、授权过期',
      body: z.object({
        failScopes: z.array(z.string()).optional(),
        failMode: z.enum(['auth', 'unavailable']).optional(),
        authExpired: z.boolean().optional(),
      }),
      response: { 200: z.object({ config: z.unknown() }), ...errorResponses },
    },
    handler: async (req) => {
      const conn = getConnectionRow(ctx, req.ownerId, findConnectionByProvider(ctx, req.ownerId, 'changke')?.id ?? DEMO_IDS.conn.changke);
      const cfg = { ...(JSON.parse(conn.config) as MockLmsConfig), ...req.body };
      ctx.db.tx(() => updateConnectionState(ctx, conn, { config: JSON.stringify(cfg) }, 'dev_config'));
      return { config: cfg };
    },
  });

  r.post('/v1/dev/jobs/drain', {
    config: dev,
    schema: { tags: ['dev'], summary: '立即执行所有到期后台任务', response: { 200: z.object({ ran: z.number().int() }) } },
    handler: async () => ({ ran: await ctx.jobs.drain() }),
  });
}

/** Mock chat platform controls: fault injection, inbound messages, and what the platform actually received. */
export function registerDevChatRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const dev = { idempotency: false as const };
  const ConnParams = z.object({ connectionId: z.string() });

  r.put('/v1/dev/mock/chat/:connectionId/faults', {
    config: dev,
    schema: {
      tags: ['dev'],
      summary: '为下一次发送/核对注入故障（按顺序消费）',
      params: ConnParams,
      body: z.object({ faults: z.array(z.enum(['reject', 'timeout', 'receipt_lost', 'lookup_unavailable', 'auth_revoked'])) }),
      response: { 200: z.object({ faults: z.array(z.string()) }), ...errorResponses },
    },
    handler: async (req) => {
      const conn = getConnectionRow(ctx, req.ownerId, req.params.connectionId);
      if (conn.adapter !== 'mock-chat') throw new AppError(409, 'NOT_MOCK', '不是模拟渠道');
      const cfg = { ...(JSON.parse(conn.config) as Record<string, unknown>), faults: req.body.faults };
      ctx.db.run('UPDATE connections SET config = ? WHERE id = ?', [JSON.stringify(cfg), conn.id]);
      return { faults: req.body.faults };
    },
  });

  r.post('/v1/dev/mock/chat/:connectionId/incoming', {
    config: dev,
    schema: {
      tags: ['dev'],
      summary: '模拟对方发来一条消息',
      params: ConnParams,
      body: z.object({ conversationId: z.string(), authorName: z.string(), text: z.string().min(1), mentionsMe: z.boolean().default(false), externalId: z.string().optional() }),
      response: { 200: z.object({ messageId: z.string(), created: z.boolean() }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const conv = getConversationRow(ctx, req.ownerId, req.body.conversationId);
        return ingestInbound(ctx, req.ownerId, req.params.connectionId, {
          conversationExternalId: conv.external_id,
          externalId: req.body.externalId ?? `dev-${Date.now()}`,
          authorName: req.body.authorName,
          text: req.body.text,
          sentAt: ctx.clock.now(),
          mentionsMe: req.body.mentionsMe,
        });
      }),
  });

  r.get('/v1/dev/mock/chat/:connectionId/deliveries', {
    schema: {
      tags: ['dev'],
      summary: '模拟平台实际收到的消息（核对「一次发送只投递一次」）',
      params: ConnParams,
      response: { 200: z.object({ items: z.array(z.object({ clientMessageId: z.string(), externalConversationId: z.string(), deliveredAt: z.string() })) }) },
    },
    handler: async (req) => ({
      items: ctx.db
        .all<{ client_message_id: string; external_conversation_id: string; delivered_at: number }>(
          'SELECT client_message_id, external_conversation_id, delivered_at FROM mock_chat_deliveries WHERE connection_id = ? ORDER BY delivered_at',
          [req.params.connectionId],
        )
        .map((d) => ({ clientMessageId: d.client_message_id, externalConversationId: d.external_conversation_id, deliveredAt: toBjIso(d.delivered_at) })),
    }),
  });
}
