import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { getConnectionRow } from '../connections/repo.js';
import { getMessageRow } from '../messaging/service.js';
import { authEdge, edgeHub, mediaConnection, POLL_MAX_WAIT_MS } from './service.js';
import { mediaJobs, readMedia, retryMedia, unavailable, uploadMedia, uploadQqAvatar } from './media.js';
import { AvatarJobTarget, AvatarUpload, MAX_MEDIA_BYTES, MediaIndex, MediaRef, MediaTarget, MediaUpload, QqId } from './media-schema.js';

const ok = { 200: z.object({ ok: z.literal(true) }), ...errorResponses };
const edgeRoute = { public: true, idempotency: false as const };
const edgeDocs = { tags: ['bridge-edge'], security: [{ bearer: [] }] };

export function registerQqMedia(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.post('/v1/bridge/qq/media', {
    config: edgeRoute,
    bodyLimit: 4 * Math.ceil(MAX_MEDIA_BYTES / 3) + 4096,
    onRequest: async (req) => {
      authEdge(ctx, req);
    },
    schema: { ...edgeDocs, summary: '接收已绑定小号原消息的图片或头像', body: MediaUpload, response: ok },
    handler: async (req) =>
      uploadMedia(ctx, () => mediaConnection(ctx, authEdge(ctx, req), req.body.accountId), req.body),
  });
  r.post('/v1/bridge/qq/avatars', {
    config: edgeRoute,
    bodyLimit: 4 * Math.ceil(MAX_MEDIA_BYTES / 3) + 4096,
    onRequest: async (req) => {
      authEdge(ctx, req);
    },
    schema: { ...edgeDocs, summary: '接收已绑定小号的群头像、联系人头像或自身头像', body: AvatarUpload, response: ok },
    handler: async (req) =>
      uploadQqAvatar(ctx, () => mediaConnection(ctx, authEdge(ctx, req), req.body.accountId), req.body),
  });
  r.post('/v1/bridge/qq/media/jobs', {
    config: edgeRoute,
    schema: {
      ...edgeDocs,
      summary: '领取本账号待补读的图片与头像',
      body: z.strictObject({ accountId: QqId }),
      querystring: z.object({
        visibleOnly: z.literal('1').optional(),
        waitMs: z.coerce.number().int().min(0).max(POLL_MAX_WAIT_MS).default(0),
      }),
      response: {
        200: z.object({
          visible: z.array(MediaRef).max(120).optional(),
          jobs: z.array(MediaRef.extend({ imageIndexes: z.array(MediaIndex).max(32).optional() })),
          avatars: z.array(AvatarJobTarget).max(16).optional(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req, reply) => {
      const connection = () => mediaConnection(ctx, authEdge(ctx, req), req.body.accountId);
      const conn = connection();
      const visibleOnly = req.query.visibleOnly === '1';
      const result = mediaJobs(ctx, conn, visibleOnly, req.body.accountId);
      if (!visibleOnly || result.visible.length || !req.query.waitMs) return result;
      const abort = new AbortController();
      const close = () => abort.abort();
      reply.raw.once('close', close);
      try {
        await edgeHub(ctx).waitForCommands('media/' + conn.id, req.query.waitMs, abort.signal);
        return mediaJobs(ctx, connection(), true, req.body.accountId);
      } finally {
        reply.raw.off('close', close);
      }
    },
  });
  r.post('/v1/bridge/qq/media/unavailable', {
    config: edgeRoute,
    schema: { ...edgeDocs, summary: '标记原消息剩余媒体暂不可取', body: MediaTarget, response: ok },
    handler: async (req) =>
      unavailable(ctx, mediaConnection(ctx, authEdge(ctx, req), req.body.accountId), req.body),
  });
  r.post('/v1/messages/:id/media/:index/retry', {
    schema: {
      tags: ['messages'],
      summary: '重新补读此原消息图片',
      params: z.object({ id: z.string(), index: z.coerce.number().int().min(0).max(31) }),
      response: ok,
    },
    handler: async (req) => {
      if (!req.sessionId) throw Errors.unauthenticated();
      const row = getMessageRow(ctx, req.ownerId, req.params.id);
      return retryMedia(ctx, getConnectionRow(ctx, req.ownerId, row.connection_id), row, req.params.index);
    },
  });
  r.get('/v1/chat/media/:id', {
    schema: {
      tags: ['messages'],
      summary: '读取已授权会话图片或缩略图',
      params: z.object({ id: z.string().max(100) }),
      querystring: z.object({ size: z.literal('thumb').optional() }),
      response: {
        200: {
          content: { 'image/webp': { schema: z.custom<Buffer>().meta({ type: 'string', format: 'binary' }) } },
        },
        ...errorResponses,
      },
    },
    handler: async (req, reply) => {
      reply
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('cross-origin-resource-policy', 'same-origin')
        .header('referrer-policy', 'no-referrer');
      if (!req.sessionId) throw Errors.unauthenticated();
      const site = req.headers['sec-fetch-site'];
      if (
        (site && site !== 'same-origin' && site !== 'none') ||
        (req.headers.origin && req.headers.origin !== req.protocol + '://' + req.headers.host)
      ) {
        throw new AppError(403, 'MEDIA_ORIGIN_FORBIDDEN', '请从工作台打开图片');
      }
      const bytes = readMedia(ctx, req.ownerId, req.params.id, req.query.size === 'thumb');
      return reply.type('image/webp').send(bytes);
    },
  });
}
