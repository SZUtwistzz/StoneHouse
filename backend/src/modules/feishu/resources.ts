import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { FeishuApiError, type FeishuAttachment } from '../../connectors/feishu/client.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { getConnectionRow, type ConnectionRow } from '../connections/repo.js';
import { getConversationRow, getMessageRow, type MessageRow } from '../messaging/service.js';
import { cachedChatMediaItems, decodeRasterBytes, upsertChatMediaItem } from '../bridge/chat-media-store.js';
import type { ViewPart } from '../bridge/media-schema.js';
import { withFeishuAccount } from './accounts.js';
import { chatMeta, messageMeta, type ChatMeta, type MessageMeta } from './store.js';

function attachments(meta: MessageMeta | undefined): FeishuAttachment[] {
  if (!meta?.attachments_json || meta.deleted) return [];
  return JSON.parse(meta.attachments_json) as FeishuAttachment[];
}

function groupDownloads(ctx: AppContext, conn: ConnectionRow, chat: ChatMeta | undefined) {
  if (conn.status !== 'ok' || !conn.can_read || !chat?.audience_confirmed || chat.read_error === 'PERMISSION_DENIED') return false;
  const config = JSON.parse(conn.config) as { groupRead?: boolean; appId?: string };
  const app = ctx.feishuConfig();
  return !!app && app.appId === config.appId && !!config.groupRead && !!app.resourceChatIds?.includes(chat.chat_id);
}

export function feishuAttachmentView(
  ctx: AppContext,
  conn: ConnectionRow,
  row: MessageRow,
  chat?: ChatMeta,
  meta?: MessageMeta,
  cachedByMsg?: Map<string, Map<number, { id: string; width?: number; height?: number }>>,
) {
  if (conn.adapter !== 'feishu-user' || !conn.can_read) return {};
  const files = attachments(meta ?? messageMeta(ctx, row.id));
  if (!files.length) return {};
  const conv = getConversationRow(ctx, row.owner_id, row.conversation_id);
  const info = chat ?? chatMeta(ctx, conv.id);
  const granted = JSON.parse(conn.config) as { groupRead?: boolean; directRead?: boolean };
  if (info?.read_error === 'PERMISSION_DENIED' || !(conv.chat_type === 'group' ? granted.groupRead : granted.directRead)) return {};
  const enabled = conv.chat_type === 'group' && groupDownloads(ctx, conn, info);
  const feishuAttachments = files.map(({ kind, name }, index) => ({
    kind,
    name,
    ...(enabled ? { downloadUrl: '/v1/messages/' + encodeURIComponent(row.id) + '/feishu-attachments/' + index } : {}),
  }));
  let parts: z.infer<typeof ViewPart>[] | undefined;
  if (enabled && files.some((f) => f.kind === 'image')) {
    const cached = (cachedByMsg ?? cachedChatMediaItems(ctx, [row.id])).get(row.id);
    const out: z.infer<typeof ViewPart>[] = [];
    const cleanedText = row.text.replace(/［图片］/g, '').trim();
    if (cleanedText) out.push({ type: 'text', text: cleanedText });
    let imgIndex = 0;
    files.forEach((f, attachmentIndex) => {
      if (f.kind !== 'image') return;
      const hit = cached?.get(attachmentIndex);
      if (hit) {
        out.push({
          type: 'image',
          index: imgIndex++,
          status: 'ready',
          url: '/v1/chat/media/' + hit.id,
          thumbnailUrl: '/v1/chat/media/' + hit.id + '?size=thumb',
          ...(hit.width ? { width: hit.width } : {}),
          ...(hit.height ? { height: hit.height } : {}),
        });
      } else {
        const preview = '/v1/messages/' + encodeURIComponent(row.id) + '/feishu-attachments/' + attachmentIndex + '/preview';
        out.push({
          type: 'image',
          index: imgIndex++,
          status: 'ready',
          url: preview,
          thumbnailUrl: preview + '?size=thumb',
        });
      }
    });
    if (out.length) parts = out;
  }
  return { feishuAttachments, ...(parts ? { parts } : {}) };
}

export function registerFeishuResources(app: FastifyInstance, ctx: AppContext) {
  let downloading = 0;
  app.withTypeProvider<ZodTypeProvider>().get('/v1/messages/:id/feishu-attachments/:index', {
    schema: { tags: ['messages'], summary: '下载已授权飞书群消息中的一个附件',
      params: z.object({id: z.string().min(1).max(100), index: z.coerce.number().int().min(0).max(31)}),
      response: { 200: {content: {'application/octet-stream': {schema: z.custom<Buffer>().meta({type:'string',format:'binary'})}}}, ...errorResponses } },
    handler: async (req, reply) => {
      reply.header('cache-control','private, no-store').header('x-content-type-options','nosniff')
        .header('cross-origin-resource-policy','same-origin').header('referrer-policy','no-referrer');
      if (!req.sessionId) throw Errors.unauthenticated();
      const site = req.headers['sec-fetch-site'];
      if ((site && site !== 'same-origin' && site !== 'none') ||
          (req.headers.origin && req.headers.origin !== req.protocol + '://' + req.headers.host)) throw Errors.notFound('附件');
      const message = getMessageRow(ctx, req.ownerId, req.params.id);
      const connection = getConnectionRow(ctx, req.ownerId, message.connection_id);
      if (connection.adapter !== 'feishu-user' || !message.external_id) throw Errors.notFound('附件');
      const conv = getConversationRow(ctx, req.ownerId, message.conversation_id);
      const chat = chatMeta(ctx, conv.id);
      const asset = attachments(messageMeta(ctx, message.id))[req.params.index];
      if (!chat || !asset) throw Errors.notFound('附件');
      const denied = () => new AppError(403, 'FEISHU_RESOURCE_UNAVAILABLE', '此附件需在原飞书会话中查看');
      const check = () => {
        if (conv.chat_type !== 'group' || !groupDownloads(ctx, getConnectionRow(ctx, req.ownerId, connection.id), chatMeta(ctx, conv.id))) throw denied();
        if (attachments(messageMeta(ctx, message.id))[req.params.index]?.key !== asset.key) throw Errors.notFound('附件');
      };
      check();
      if (downloading >= 2) throw Errors.rateLimited(2);
      downloading++;
      try {
        const data = await withFeishuAccount(ctx, req.ownerId, connection.id, async (token, access) => {
          if (!access.groupRead) throw denied();
          const [live] = await ctx.feishu.getMessages(token, [message.external_id!]);
          if (!live || live.deleted || live.chatId !== chat.chat_id || live.attachments?.[req.params.index]?.key !== asset.key ||
              live.attachments[req.params.index]?.kind !== asset.kind) throw Errors.notFound('附件');
          check();
          try {
            return await ctx.feishu.downloadGroupResource(ctx.feishuConfig()!, live.id, asset, check);
          } catch (e) {
            if (e instanceof AppError) throw e;
            if (e instanceof RangeError) throw new AppError(413, 'FEISHU_RESOURCE_TOO_LARGE', '附件较大，请在原飞书会话中打开');
            if (e instanceof FeishuApiError && ['permission','auth','rejected'].includes(e.kind)) throw denied();
            throw new AppError(503, 'FEISHU_RESOURCE_TEMPORARY', '附件暂时无法下载，稍后可重试', {retryable:true});
          }
        });
        check();
        // RFC 5987 name is label only; company documents must not render as active same-origin content.
        const name = encodeURIComponent(Buffer.from(asset.name, 'utf8').toString('utf8')).replace(/['()*]/g, ch => '%' + ch.charCodeAt(0).toString(16));
        return reply.header('content-disposition', "attachment; filename=\"attachment\"; filename*=UTF-8''" + name)
          .type('application/octet-stream').send(data);
      } catch (e) {
        if (e instanceof FeishuApiError && e.kind === 'permission') throw denied();
        if (e instanceof FeishuApiError) throw new AppError(503, 'FEISHU_RESOURCE_TEMPORARY', '附件暂时无法下载，稍后可重试', {retryable:true});
        throw e;
      } finally { downloading--; }
    },
  });

  app.withTypeProvider<ZodTypeProvider>().get('/v1/messages/:id/feishu-attachments/:index/preview', {
    schema: {
      tags: ['messages'],
      summary: '安全内联预览已授权飞书群消息中的图片附件（转静态 WebP 缓存）',
      params: z.object({ id: z.string().min(1).max(100), index: z.coerce.number().int().min(0).max(31) }),
      querystring: z.object({ size: z.literal('thumb').optional() }),
      response: {
        200: { content: { 'image/webp': { schema: z.custom<Buffer>().meta({ type: 'string', format: 'binary' }) } } },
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
      )
        throw Errors.notFound('图片');
      const message = getMessageRow(ctx, req.ownerId, req.params.id);
      const connection = getConnectionRow(ctx, req.ownerId, message.connection_id);
      if (connection.adapter !== 'feishu-user' || !message.external_id) throw Errors.notFound('图片');
      const conv = getConversationRow(ctx, req.ownerId, message.conversation_id);
      const chat = chatMeta(ctx, conv.id);
      const asset = attachments(messageMeta(ctx, message.id))[req.params.index];
      if (!chat || !asset || asset.kind !== 'image') throw Errors.notFound('图片');
      const denied = () => new AppError(403, 'FEISHU_RESOURCE_UNAVAILABLE', '此图片需在原飞书会话中查看');
      const check = () => {
        if (conv.chat_type !== 'group' || !groupDownloads(ctx, getConnectionRow(ctx, req.ownerId, connection.id), chatMeta(ctx, conv.id)))
          throw denied();
        if (attachments(messageMeta(ctx, message.id))[req.params.index]?.key !== asset.key) throw Errors.notFound('图片');
      };
      check();
      const wantThumb = req.query.size === 'thumb';
      if (ctx.db.chatStorageReady) {
        const cached = ctx.db.get<{ data: Uint8Array }>(
          `SELECT ${wantThumb ? 'b.thumb' : 'b.bytes'} AS data
           FROM chat_data.chat_media_items i
           JOIN chat_data.qq_media_blobs b ON b.hash=i.hash
           WHERE i.message_id=? AND i.part_index=? AND i.hash IS NOT NULL`,
          [message.id, req.params.index],
        );
        if (cached) return reply.type('image/webp').send(Buffer.from(cached.data));
      }
      if (downloading >= 2) throw Errors.rateLimited(2);
      downloading++;
      try {
        const raw = await withFeishuAccount(ctx, req.ownerId, connection.id, async (token, access) => {
          if (!access.groupRead) throw denied();
          const [live] = await ctx.feishu.getMessages(token, [message.external_id!]);
          if (
            !live ||
            live.deleted ||
            live.chatId !== chat.chat_id ||
            live.attachments?.[req.params.index]?.key !== asset.key ||
            live.attachments[req.params.index]?.kind !== 'image'
          )
            throw Errors.notFound('图片');
          check();
          try {
            return await ctx.feishu.downloadGroupResource(ctx.feishuConfig()!, live.id, asset, check);
          } catch (e) {
            if (e instanceof AppError) throw e;
            if (e instanceof RangeError) throw new AppError(413, 'FEISHU_RESOURCE_TOO_LARGE', '图片较大，请在原飞书会话中打开');
            if (e instanceof FeishuApiError && ['permission', 'auth', 'rejected'].includes(e.kind)) throw denied();
            throw new AppError(503, 'FEISHU_RESOURCE_TEMPORARY', '图片暂时无法读取，稍后可重试', { retryable: true });
          }
        });
        check();
        const decoded = await decodeRasterBytes(raw, 'image');
        if (ctx.db.chatStorageReady) {
          ctx.db.tx(() => {
            check();
            upsertChatMediaItem(ctx, connection.id, message.id, req.params.index, decoded, ctx.clock.now());
          });
        }
        return reply.type('image/webp').send(wantThumb ? decoded.thumb : decoded.full);
      } catch (e) {
        if (e instanceof FeishuApiError && e.kind === 'permission') throw denied();
        if (e instanceof FeishuApiError) throw new AppError(503, 'FEISHU_RESOURCE_TEMPORARY', '图片暂时无法读取，稍后可重试', { retryable: true });
        throw e;
      } finally {
        downloading--;
      }
    },
  });
}
