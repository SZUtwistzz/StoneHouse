import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { toBjIso } from '../../platform/time.js';

const HEARTBEAT_MS = 25_000;
const SHARED_LOG_POLL_MS = 2_000;

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/health', {
    config: { public: true },
    schema: {
      tags: ['system'],
      summary: '健康检查（不需要登录）',
      response: {
        200: z.object({
          ok: z.literal(true),
          version: z.string(),
          env: z.string(),
          now: z.string().describe('Business clock'),
          clockPinned: z.boolean(),
        }),
      },
    },
    handler: async () => {
      ctx.db.get('SELECT 1');
      return { ok: true as const, version: '0.1.0', env: ctx.config.env, now: toBjIso(ctx.clock.now()), clockPinned: ctx.clock.fixed };
    },
  });

  r.get('/v1/ops/ready/chat', {
    config: { public: true },
    schema: { hide: true },
    handler: async (req, reply) => {
      if (req.headers.host !== 'localhost:5175' || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)) {
        return reply.code(404).send({ ok: false });
      }
      const ready = ctx.db.chatStorageReady && !!ctx.db.get(
        "SELECT 1 FROM chat_data.sqlite_schema WHERE type='table' AND name='messages'",
      );
      return reply.code(ready ? 200 : 503).send({ ok: ready });
    },
  });

  /**
   * Server-Sent Events. Each event: `id: <seq>`, `event: <type>`, `data: {"type","entityType","entityId","payload","createdAt"}`.
   * Reconnect with `Last-Event-ID` (browsers do this automatically) or `?since=<seq>` to replay what was missed.
   * Clients treat events as invalidation hints and refetch the affected resource.
   */
  r.get('/v1/stream', {
    schema: {
      tags: ['system'],
      summary: '实时事件流（SSE）：回执、同步结果、改期、待办变化',
      querystring: z.object({ since: z.coerce.number().int().min(0).optional() }),
    },
    handler: async (req, reply) => {
      const lastId = Number(req.headers['last-event-id'] ?? req.query.since ?? NaN);
      const ownerId = req.ownerId;
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-request-id': req.id,
      });
      const write = (e: { seq: number; type: string; entityType: string; entityId: string; payload: unknown; createdAt: number }) =>
        res.write(
          `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify({ type: e.type, entityType: e.entityType, entityId: e.entityId, payload: e.payload, createdAt: toBjIso(e.createdAt) })}\n\n`,
        );
      let cursor = Number.isSafeInteger(lastId) && lastId >= 0 ? lastId : ctx.events.latestSeq(ownerId);
      let writable = res.write('retry: 3000\n: connected\n\n');
      const catchUp = () => {
        const pageSize = 500;
        while (writable) {
          const page = ctx.events.since(ownerId, cursor, pageSize);
          for (const event of page) {
            writable = write(event);
            cursor = event.seq;
            if (!writable) break;
          }
          if (page.length < pageSize) break;
        }
      };
      const resume = () => { writable = true; catchUp(); };
      res.on('drain', resume);
      // Other Vite instances can commit to the same database. A local notification is
      // a wake-up hint: only the ordered database read may advance this client's cursor.
      const unsubscribe = ctx.events.subscribe(ownerId, (event) => {
        if (event.seq > cursor) catchUp();
      });
      const poll = setInterval(catchUp, SHARED_LOG_POLL_MS);
      const hb = setInterval(() => {
        if (writable) writable = res.write(': hb\n\n');
      }, HEARTBEAT_MS);
      res.once('close', () => {
        clearInterval(hb);
        clearInterval(poll);
        res.off('drain', resume);
        unsubscribe();
      });
      if (writable && Number.isFinite(lastId)) catchUp();
    },
  });
}
