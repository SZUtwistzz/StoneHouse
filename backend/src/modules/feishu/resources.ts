import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { FeishuApiError, type FeishuAttachment } from '../../connectors/feishu/client.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { getConnectionRow, type ConnectionRow } from '../connections/repo.js';
import { getConversationRow, getMessageRow, type MessageRow } from '../messaging/service.js';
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

export function feishuAttachmentView(ctx: AppContext, conn: ConnectionRow, row: MessageRow, chat?: ChatMeta, meta?: MessageMeta) {
  if (conn.adapter !== 'feishu-user' || !conn.can_read) return {};
  const files = attachments(meta ?? messageMeta(ctx, row.id));
  if (!files.length) return {};
  const conv = getConversationRow(ctx, row.owner_id, row.conversation_id);
  const info = chat ?? chatMeta(ctx, conv.id);
  const granted = JSON.parse(conn.config) as { groupRead?: boolean; directRead?: boolean };
  if (info?.read_error === 'PERMISSION_DENIED' || !(conv.chat_type === 'group' ? granted.groupRead : granted.directRead)) return {};
  const enabled = conv.chat_type === 'group' && groupDownloads(ctx, conn, info);
  return { feishuAttachments: files.map(({kind, name}, index) => ({
    kind, name, ...(enabled ? { downloadUrl: '/v1/messages/' + encodeURIComponent(row.id) + '/feishu-attachments/' + index } : {}),
  })) };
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
}
