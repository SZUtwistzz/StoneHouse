import { feishuAttachmentView } from '../feishu/resources.js';
import { qqOpening, readQqThrough, resolveQqUnread } from './qq-unread.js';
import { cachedChatMediaItems } from '../bridge/chat-media-store.js';
import { conversationAvatar, messageMedia, messageMediaPage, prioritizeVisibleMedia } from '../bridge/media.js';
import { Errors } from '../../platform/errors.js';
import { chatActivity } from '../feishu/sync.js';
import { chatMeta, messageMeta, feishuCoverage, recount, conversationMessages, type ChatMeta } from '../feishu/store.js';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { listTimeLabel, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams, IsoTime, agoLabel } from '../shared.js';
import { CoverageSchema, STATUS_LABEL, getConnectionRow, type ConnectionRow } from '../connections/repo.js';
import {
  CHANNEL_LABEL,
  CHAT_TYPE_LABEL,
  DraftSchema,
  MessageViewSchema,
  SendInputSchema,
  SendPermissionSchema,
  getConversationRow,
  getDraft,
  getMessageRow,
  reconcileMessage,
  retryMessage,
  saveDraft,
  sendMessage,
  sendPermission,
  toMessageView,
  writableChatConnection,
  type ConversationRow,
  type MessageRow,
} from './service.js';

const FILTERS = ['attention', 'all', 'unread', 'mentions', 'direct', 'group'] as const;
const CHANNELS = ['wechat', 'feishu', 'qq'] as const;
const ChannelCountSchema = z.object({
  all: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
  attention: z.number().int().nonnegative(),
  mentions: z.number().int().nonnegative(),
});

export const ConversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  thread: z.boolean().optional(),
  platformChatUrl: z.string().nullable().optional(),
  chatTitle: z.string().nullable().optional(),
  channel: z.string().describe('wechat | feishu | qq'),
  channelLabel: z.string(),
  chatType: z.enum(['direct', 'group', 'bot']),
  chatTypeLabel: z.string(),
  avatarUrl: z.string().optional(),
  avatarChar: z.string(),
  avatarColor: z.string(),
  preview: z.string(),
  lastMessageAt: IsoTime.nullable(),
  timeLabel: z.string(),
  unreadCount: z.number().int(),
  mentionsMe: z.boolean(),
  needsAttention: z.boolean(),
  hasUnconfirmedSend: z.boolean().describe('An own message is sending / pending confirmation'),
  canSendAsSelf: z.boolean(),
  linkedEventId: z.string().nullable(),
  href: z.string(),
});

const ChannelStatusSchema = z.object({
  connectionId: z.string(),
  channel: z.string(),
  historyNote: z.string().optional(),
  name: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  accountLabel: z.string().nullable().optional(),
  lastSuccessLabel: z.string().nullable(),
  lastSuccessAt: IsoTime.nullable(),
  coverage: CoverageSchema.nullable(),
  canSendAsSelf: z.boolean(),
});

interface PreloadedSummaryData {
  last?: MessageRow;
  unconfirmed: number;
  meta?: ChatMeta;
}

function preloadConversationSummaries(ctx: AppContext, rows: ConversationRow[]): Map<string, PreloadedSummaryData> {
  const result = new Map<string, PreloadedSummaryData>();
  if (!rows.length) return result;
  const ids = rows.map(c => c.id);
  const placeholders = ids.map(() => '?').join(',');
  const metaByConv = new Map<string, ChatMeta>();
  if (ctx.db.chatStorageReady) {
    for (const m of ctx.db.all<ChatMeta>(
      `SELECT x.*,s.error read_error FROM ${ctx.db.chatTable('feishu_chat_meta')} x LEFT JOIN ${ctx.db.chatTable('feishu_scopes')} s ON s.conversation_id=x.conversation_id WHERE x.conversation_id IN (${placeholders})`,
      ids,
    )) metaByConv.set(m.conversation_id, m);
  }
  const unconfirmedByConv = new Map<string, number>();
  for (const row of ctx.db.all<{ conversation_id: string; n: number }>(
    `SELECT conversation_id, COUNT(*) AS n FROM messages WHERE conversation_id IN (${placeholders}) AND status IN ('sending','pending_confirmation') GROUP BY conversation_id`,
    ids,
  )) unconfirmedByConv.set(row.conversation_id, row.n);
  const lastByConv = new Map<string, MessageRow>();
  const regularIds = ids.filter(id => !metaByConv.get(id)?.thread_id);
  if (regularIds.length) {
    const regPlaceholders = regularIds.map(() => '?').join(',');
    for (const msg of ctx.db.all<MessageRow>(
      `SELECT * FROM (SELECT m.*, ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.sent_at DESC, m.id DESC) AS rn FROM messages m WHERE m.conversation_id IN (${regPlaceholders})) WHERE rn = 1`,
      regularIds,
    )) lastByConv.set(msg.conversation_id, msg);
  }
  for (const id of ids) {
    if (metaByConv.get(id)?.thread_id) {
      const membership = conversationMessages(ctx, id);
      const last = ctx.db.get<MessageRow>(
        `SELECT * FROM messages WHERE ${membership.where} ORDER BY sent_at DESC,id DESC LIMIT 1`,
        membership.params,
      );
      if (last) lastByConv.set(id, last);
    }
    result.set(id, { last: lastByConv.get(id), unconfirmed: unconfirmedByConv.get(id) ?? 0, meta: metaByConv.get(id) });
  }
  return result;
}

export function toConversationSummary(
  ctx: AppContext,
  c: ConversationRow,
  conn: ConnectionRow,
  preloaded?: PreloadedSummaryData,
): z.infer<typeof ConversationSummarySchema> {
  const now = ctx.clock.now();
  const last = preloaded ? preloaded.last : (() => {
    const membership = conversationMessages(ctx, c.id);
    return ctx.db.get<MessageRow>(
      `SELECT * FROM messages WHERE ${membership.where} ORDER BY sent_at DESC,id DESC LIMIT 1`,
      membership.params,
    );
  })();
  const unconfirmed = preloaded ? preloaded.unconfirmed : ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND status IN ('sending','pending_confirmation')`,
    [c.id],
  )!.n;
  const meta = preloaded ? preloaded.meta : chatMeta(ctx, c.id);
  const preview = last
    ? last.direction === 'out'
      ? `我：${last.text}`
      : c.chat_type === 'group'
        ? `${last.author_name}：${last.text}`
        : last.text
    : '';
  return {
    id: c.id,
    title: c.title,
    thread: Boolean(meta?.thread_id),
    platformChatUrl: meta?.chat_id.startsWith('oc_')
      ? 'https://applink.feishu.cn/client/chat/open?openChatId=' + encodeURIComponent(meta.chat_id)
      : null,
    chatTitle: meta?.chat_title ?? null,
    channel: conn.provider,
    channelLabel: CHANNEL_LABEL[conn.provider] ?? conn.display_name,
    chatType: c.chat_type,
    chatTypeLabel: CHAT_TYPE_LABEL[c.chat_type],
    avatarUrl: conversationAvatar(ctx, conn, c),
    avatarChar: c.avatar_char,
    avatarColor: c.avatar_color,
    preview,
    lastMessageAt: toBjIsoOrNull(c.last_message_at),
    timeLabel: c.last_message_at ? listTimeLabel(c.last_message_at, now) : '',
    unreadCount: c.unread_count,
    mentionsMe: c.mentions_me === 1,
    needsAttention: c.needs_attention === 1,
    hasUnconfirmedSend: unconfirmed > 0,
    canSendAsSelf: sendPermission(conn, c, meta).canSendAsSelf,
    linkedEventId: c.linked_event_id,
    href: `/messages/${c.id}`,
  };
}

export function registerMessagingRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post('/v1/chat/activity', {
    schema: {
      tags: ['messages'],
      body: z.object({
        conversationId: z.string().min(1).max(100).optional(),
        visibleMessageIds: z.array(z.string().min(1).max(100)).max(30).optional(),
      }).default({}),
      response: { 200: z.object({ queued: z.boolean() }), ...errorResponses },
    },
    handler: async (req) => {
      const { conversationId, visibleMessageIds } = req.body;
      if (req.sessionId && conversationId && visibleMessageIds) prioritizeVisibleMedia(ctx, req.ownerId, conversationId, visibleMessageIds, req.sessionId);
      return { queued: chatActivity(ctx, req.ownerId, conversationId) };
    },
  });

  r.get('/v1/conversations', {
    schema: {
      tags: ['messages'],
      summary: '消息列表（06）。counts 与列表由同一份数据计算，支持按 channel 独立筛选',
      querystring: z.object({
        filter: z.enum(FILTERS).default('attention'),
        channel: z.enum(CHANNELS).optional(),
      }),
      response: {
        200: z.object({
          filter: z.enum(FILTERS),
          channel: z.enum(CHANNELS).optional(),
          items: z.array(ConversationSummarySchema.extend({
            connectionLabel: z.string().optional().describe('多 QQ 账号时显示此会话所属的连接名称'),
          })),
          counts: z.object({
            attention: z.number(),
            all: z.number(),
            unread: z.number(),
            mentions: z.number(),
            direct: z.number(),
            group: z.number(),
          }),
          channelCounts: z.object({
            all: ChannelCountSchema,
            qq: ChannelCountSchema,
            feishu: ChannelCountSchema,
            wechat: ChannelCountSchema,
          }),
          channels: z.array(ChannelStatusSchema).describe('Status strip「微信 ● 正常 · 刚刚」— same source as 46'),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const rows = ctx.db.all<ConversationRow>(`SELECT c.* FROM conversations c JOIN connections s ON s.id=c.connection_id AND s.owner_id=c.owner_id
        WHERE c.owner_id=? AND (s.provider<>'qq' OR s.can_read=1) ORDER BY c.last_message_at DESC`, [req.ownerId]);
      const conns = new Map(
        ctx.db
          .all<ConnectionRow>(`SELECT * FROM connections WHERE owner_id = ? AND category = 'chat' ORDER BY created_at, rowid`, [req.ownerId])
          .map((c) => [c.id, c]),
      );
      const withHistory = new Set(rows.map(c => c.connection_id));
      const qqLabels = new Map([...conns.values()]
        .filter(c => c.provider === 'qq' && !c.is_demo && (c.status !== 'disconnected' || withHistory.has(c.id)))
        .map(c => [c.id, c.display_name]));
      const match: Record<(typeof FILTERS)[number], (c: ConversationRow) => boolean> = {
        attention: (c) => c.needs_attention === 1,
        all: () => true,
        unread: (c) => c.unread_count > 0,
        mentions: (c) => c.mentions_me === 1,
        direct: (c) => c.chat_type === 'direct',
        group: (c) => c.chat_type === 'group',
      };
      const summarizeBucket = (list: ConversationRow[]) => ({
        all: list.length,
        unread: list.reduce((sum, c) => sum + (c.unread_count > 0 ? c.unread_count : 0), 0),
        attention: list.filter(match.attention).length,
        mentions: list.filter(match.mentions).length,
      });
      const byChannel = (ch: (typeof CHANNELS)[number]) => rows.filter(c => conns.get(c.connection_id)?.provider === ch);
      const channelCounts = {
        all: summarizeBucket(rows),
        qq: summarizeBucket(byChannel('qq')),
        feishu: summarizeBucket(byChannel('feishu')),
        wechat: summarizeBucket(byChannel('wechat')),
      };
      const scopedRows = req.query.channel ? byChannel(req.query.channel) : rows;
      const counts = Object.fromEntries(FILTERS.map((f) => [f, scopedRows.filter(match[f]).length])) as Record<(typeof FILTERS)[number], number>;
      const now = ctx.clock.now();
      const matched = scopedRows.filter(match[req.query.filter]);
      const preloaded = preloadConversationSummaries(ctx, matched);
      return {
        filter: req.query.filter,
        ...(req.query.channel ? { channel: req.query.channel } : {}),
        items: matched.map(c => ({
          ...toConversationSummary(ctx, c, conns.get(c.connection_id)!, preloaded.get(c.id)),
          connectionLabel: qqLabels.size > 1 ? qqLabels.get(c.connection_id) : undefined,
        })),
        counts,
        channelCounts,
        channels: [...conns.values()]
          .filter((c) => c.status !== 'disconnected')
          .map((c) => ({
            connectionId: c.id,
            channel: c.provider,
            ...(c.adapter === 'edge' && c.provider === 'qq' && { historyNote: c.note }),
            name: c.display_name,
            status: c.status,
            statusLabel: STATUS_LABEL[c.status],
            accountLabel: c.account_label,
            lastSuccessLabel: agoLabel(c.last_success_at, now),
            lastSuccessAt: toBjIsoOrNull(c.last_success_at),
            coverage: c.adapter === 'feishu-user' ? feishuCoverage(ctx, c.id) : null,
            canSendAsSelf: (c.adapter !== 'feishu-user' || ctx.db.chatStorageReady) && sendPermission(c).canSendAsSelf,
          })),
      };
    },
  });

  r.get('/v1/conversations/:id', {
    schema: {
      tags: ['messages'],
      summary: '会话详情（07/08）：消息、草稿、本人发送权限（与 46 同源）',
      params: IdParams,
      querystring: z.object({
        limit: z.coerce.number().int().min(1).max(200).default(100),
        fromMessageId: z.string().min(1).max(100).optional(),
        afterMessageId: z.string().min(1).max(100).optional(),
        unreadThroughMessageId: z.string().min(1).max(100).optional(),
        unreadFirstArrivalMessageId: z.string().min(1).max(100).optional(),
        beforeMessageId: z.string().min(1).max(100).optional(),
        highlightMessage: z.string().min(1).max(100).optional(),
      }),
      response: {
        200: z.object({
          conversation: ConversationSummarySchema,
          messages: z.array(MessageViewSchema),
          olderCursor: z.string().nullable(),
          newerCursor: z.string().nullable(),
          readThroughMessageId: z.string().nullable().optional(),
          unreadBoundary: z.object({
            firstMessageId: z.string(), throughMessageId: z.string(), firstArrivalMessageId: z.string().optional(),
          }).nullable().optional(),
          resolvedUnreadMessageId: z.string().nullable().optional(),
          draft: DraftSchema,
          permission: SendPermissionSchema,
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const c = getConversationRow(ctx, req.ownerId, req.params.id);
      const conn = getConnectionRow(ctx, req.ownerId, c.connection_id);
      const now = ctx.clock.now();
      const { beforeMessageId, highlightMessage, fromMessageId, afterMessageId, unreadThroughMessageId, unreadFirstArrivalMessageId, limit } = req.query;
      const meta = chatMeta(ctx, c.id);
      const permission = sendPermission(conn, c, meta);
      if (conn.provider === 'qq' && !permission.canRead) throw Errors.notFound('会话');
      const forward = Boolean(fromMessageId || afterMessageId);
      if ((forward && (beforeMessageId || highlightMessage || (fromMessageId && afterMessageId))) ||
          (unreadThroughMessageId && (!fromMessageId || conn.provider !== 'qq')) ||
          (unreadFirstArrivalMessageId && !unreadThroughMessageId)) throw Errors.validation('消息定位参数冲突');
      const anchorId = fromMessageId ?? afterMessageId ?? beforeMessageId ?? highlightMessage;
      let anchor = anchorId ? getMessageRow(ctx, req.ownerId, anchorId) : undefined;
      if (anchor && anchor.conversation_id !== c.id && messageMeta(ctx, anchor.id)?.topic_conversation_id !== c.id) throw Errors.notFound('会话消息');
      if (anchor && unreadThroughMessageId) anchor = resolveQqUnread(ctx, c, anchor, unreadThroughMessageId, unreadFirstArrivalMessageId);
      const membership = conversationMessages(ctx, c.id);
      const operator = fromMessageId ? '>=' : afterMessageId ? '>' : beforeMessageId ? '<' : '<=';
      const range = anchor ? ` AND (sent_at,id) ${operator} (?,?)` : '';
      const order = forward ? 'ASC' : 'DESC';
      const page = anchorId && !anchor ? [] : ctx.db.all<MessageRow>(
        `SELECT * FROM messages WHERE ${membership.where}${range} ORDER BY sent_at ${order},id ${order} LIMIT ?`,
        [...membership.params, ...(anchor ? [anchor.sent_at, anchor.id] : []), limit + 1],
      );
      const msgs = page.slice(0, limit);
      if (!forward) msgs.reverse();
      const first = msgs[0], last = msgs.at(-1);
      const hasMore = page.length > limit;
      // For a positioned page the extra row only proves one direction. Check the opposite edge as well.
      const hasNeighbor = (row: MessageRow, comparison: '<' | '>') => Boolean(ctx.db.get(
        `SELECT 1 FROM messages WHERE ${membership.where} AND (sent_at,id) ${comparison} (?,?) LIMIT 1`,
        [...membership.params, row.sent_at, row.id],
      ));
      const media = messageMediaPage(ctx, conn, msgs, c);
      const cachedFeishuMedia = conn.adapter === 'feishu-user' ? cachedChatMediaItems(ctx, msgs.map((m) => m.id)) : undefined;
      return {
        conversation: toConversationSummary(ctx, c, conn),
        ...(conn.provider === 'qq' && qqOpening(ctx, c)),
        ...(unreadThroughMessageId && { resolvedUnreadMessageId: anchor?.id ?? null }),
        olderCursor: first && (forward ? hasNeighbor(first,'<') : hasMore) ? first.id : null,
        newerCursor: last && (forward ? hasMore : anchor && hasNeighbor(last,'>')) ? last.id : null,
        messages: msgs.map((m) => {
          const info = meta && messageMeta(ctx, m.id);
          return { ...feishuAttachmentView(ctx, conn, m, meta, info, cachedFeishuMedia), ...media.get(m.id), ...toMessageView(
            m,
            now,
            Boolean(meta && m.external_id && c.chat_type === 'group' && permission.canSendAsSelf && !info?.deleted),
            info?.sender_type ?? (m.client_message_id && m.status === 'sent' && meta ? 'user' : null),
          ) };
        }),
        draft: getDraft(ctx, c.id),
        permission,
      };
    },
  });

  r.post('/v1/conversations/:id/read', {
    schema: {
      tags: ['messages'], params: IdParams,
      body: z.object({ throughMessageId: z.string().min(1).max(100).optional() }).nullish(),
      response: { 200: z.object({ unreadCount: z.number().int().nonnegative() }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const c = getConversationRow(ctx, req.ownerId, req.params.id);
        const conn = writableChatConnection(ctx, req.ownerId, c.connection_id);
        if (conn.provider === 'qq' && !conn.can_read) throw Errors.notFound('会话');
        if (req.body?.throughMessageId) {
          if (conn.provider !== 'qq') throw Errors.validation('此来源不支持范围已读');
          const unreadCount = readQqThrough(ctx, c, req.body.throughMessageId);
          ctx.events.record(req.ownerId, 'conversation.read', 'conversation', c.id, {channel:conn.provider});
          return { unreadCount };
        }
        ctx.db.run(`UPDATE ${ctx.db.chatTable('conversations')} SET unread_count = 0, mentions_me = 0, updated_at = ? WHERE id = ?`, [
          Date.now(),
          c.id,
        ]);
        if (chatMeta(ctx, c.id)) {
          const membership = conversationMessages(ctx, c.id);
          const affected = ctx.db.all<{ conversation_id: string }>(
            `SELECT DISTINCT conversation_id FROM messages WHERE ${membership.where}`,
            membership.params,
          );
          ctx.db.run(
            `UPDATE ${ctx.db.chatTable('feishu_message_meta')} SET unread=0 WHERE unread=1 AND message_id IN(SELECT id FROM messages WHERE ${membership.where})`,
            membership.params,
          );
          for (const row of affected) recount(ctx, row.conversation_id);
        }
        ctx.events.record(req.ownerId, 'conversation.read', 'conversation', c.id, {channel:conn.provider});
        return { unreadCount: 0 as const };
      }),
  });

  r.put('/v1/conversations/:id/draft', {
    schema: {
      tags: ['messages'],
      summary: '保存草稿（跨设备）。baseVersion 不一致返回 412 和最新草稿',
      params: IdParams,
      body: z.object({
        text: z.string().max(4000),
        baseVersion: z.number().int().min(0),
        replyToMessageId: z.string().min(1).max(100).nullable().optional(),
      }),
      response: { 200: DraftSchema, ...errorResponses },
    },
    handler: async (req) => saveDraft(ctx, req.ownerId, req.params.id, req.body.text, req.body.baseVersion, req.body.replyToMessageId),
  });

  r.post('/v1/conversations/:id/messages', {
    schema: {
      tags: ['messages'],
      summary: '以本人身份发送（07）。201 新建；200 = 同一 clientMessageId 已存在（返回原消息，不会重复投递）',
      params: IdParams,
      body: SendInputSchema,
      response: { 200: MessageViewSchema, 201: MessageViewSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const { message, created } = sendMessage(ctx, req.ownerId, req.params.id, req.body);
      return reply.status(created ? 201 : 200).send(message);
    },
  });

  r.get('/v1/conversations/:id/messages/:clientMessageId', {
    schema: {
      tags: ['messages'],
      summary: '按草稿发送时使用的 clientMessageId 找回同一条消息',
      params: z.object({ id: z.string(), clientMessageId: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/) }),
      response: { 200: MessageViewSchema, ...errorResponses },
    },
    handler: async (req) => {
      const conv = getConversationRow(ctx, req.ownerId, req.params.id);
      const membership = conversationMessages(ctx, conv.id);
      const row = ctx.db.get<MessageRow>(`SELECT * FROM messages WHERE owner_id=? AND client_message_id=? AND ${membership.where}`, [
        req.ownerId,
        req.params.clientMessageId,
        ...membership.params,
      ]);
      if (!row) throw Errors.notFound('发送记录');
      return toMessageView(row, ctx.clock.now());
    },
  });

  r.get('/v1/messages/:id', {
    schema: {
      tags: ['messages'],
      summary: '单条消息状态（刷新后按原 ID 核对）',
      params: IdParams,
      response: { 200: MessageViewSchema, ...errorResponses },
    },
    handler: async (req) => {
      const m = getMessageRow(ctx, req.ownerId, req.params.id);
      const conn = getConnectionRow(ctx, req.ownerId, m.connection_id);
      if (conn.provider === 'qq' && !conn.can_read) throw Errors.notFound('消息');
      const conv = getConversationRow(ctx, req.ownerId, m.conversation_id);
      return { ...toMessageView(m, ctx.clock.now()), ...messageMedia(ctx, conn, m, conv), ...feishuAttachmentView(ctx, conn, m) };
    },
  });

  r.post('/v1/messages/:id/reconcile', {
    schema: {
      tags: ['messages'],
      summary: '核对原会话（08）：只对 pending_confirmation 生效，不会重发',
      params: IdParams,
      response: { 200: MessageViewSchema, ...errorResponses },
    },
    handler: async (req) => {
      getMessageRow(ctx, req.ownerId, req.params.id);
      await reconcileMessage(ctx, req.params.id);
      return toMessageView(getMessageRow(ctx, req.ownerId, req.params.id), ctx.clock.now());
    },
  });

  r.post('/v1/messages/:id/retry', {
    schema: {
      tags: ['messages'],
      summary: '重试：仅限确定失败的消息，沿用同一 clientMessageId，在原气泡上更新',
      params: IdParams,
      response: { 200: MessageViewSchema, ...errorResponses },
    },
    handler: async (req) => retryMessage(ctx, req.ownerId, req.params.id),
  });
}
