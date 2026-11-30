import { chatMeta, messageMeta, resolveReply, recount, expireFeishuChat, scheduleChatExpiry, type ChatMeta } from '../feishu/store.js';
import { ViewPart } from '../bridge/media-schema.js';
import { z } from 'zod';
import { chatActivity } from '../feishu/sync.js';
import type { AppContext } from '../../context.js';
import { AuthSourceError } from '../../connectors/types.js';
import { AppError, Errors, type NextAction } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { listTimeLabel, toBjIso, toBjIsoOrNull, hhmm, bjParts } from '../../platform/time.js';
import { IsoTime } from '../shared.js';
import { STATUS_LABEL, connectionHandle, getConnectionRow, isPrivateChat, updateConnectionState, type ConnectionRow } from '../connections/repo.js';

// ---------------------------------------------------------------------------------------------
// Rows & views
// ---------------------------------------------------------------------------------------------

export interface ConversationRow {
  id: string;
  owner_id: string;
  connection_id: string;
  external_id: string;
  title: string;
  chat_type: 'direct' | 'group' | 'bot';
  avatar_char: string;
  avatar_color: string;
  mentions_me: number;
  needs_attention: number;
  unread_count: number;
  last_message_at: number | null;
  linked_event_id: string | null;
}

export interface MessageRow {
  id: string;
  owner_id: string;
  conversation_id: string;
  connection_id: string;
  direction: 'in' | 'out';
  author_name: string;
  text: string;
  sent_at: number;
  external_id: string | null;
  source_key: string | null;
  status: 'sending' | 'sent' | 'pending_confirmation' | 'failed' | null;
  client_message_id: string | null;
  draft_version: number | null;
  failure_code: string | null;
  attempts: number;
  confirmed_at: number | null;
  linked_event_id: string | null;
}

export const CHANNEL_LABEL: Record<string, string> = { wechat: '微信', feishu: '飞书', qq: 'QQ' };
const CHAT_TYPE_LABEL = { direct: '私聊', group: '群聊', bot: '机器人' } as const;
const STATUS_TEXT = { sending: '发送中', sent: '已发送', pending_confirmation: '发送结果待确认', failed: '发送失败' } as const;

const FAILURES: Record<string, { message: string; retryable: boolean; nextAction: NextAction }> = {
  REPLY_TARGET_UNAVAILABLE: { message: '原消息已不可回复', retryable: false, nextAction: { kind: 'refresh' } },
  PLATFORM_REJECTED: { message: '平台未接收这条消息，原文已保留', retryable: true, nextAction: { kind: 'retry' } },
  NOT_DELIVERED: { message: '核对原会话后确认未送达，原文已保留', retryable: true, nextAction: { kind: 'retry' } },
  AUTH_REVOKED: { message: '授权已失效，未发送。重新授权后可重试', retryable: true, nextAction: { kind: 'reauthorize', href: '/connections' } },
  BRIDGE_OFFLINE: { message: '广州节点离线或未响应，消息未发出，原文已保留', retryable: true, nextAction: { kind: 'retry' } },
  RATE_LIMITED: { message: '发送过于频繁，为保护账号已暂停，稍后可重试', retryable: true, nextAction: { kind: 'retry' } },
  RISK_SIGNAL: {
    message: '平台出现风控信号，已关闭本人发送，原文已保留。请在手机上确认账号状态',
    retryable: false,
    nextAction: { kind: 'open_connection', href: '/connections' },
  },
  SEND_NOT_PERMITTED: {
    message: '该来源当前不允许以本人身份发送，未发送',
    retryable: true,
    nextAction: { kind: 'open_connection', href: '/connections' },
  },
  SEND_SCOPE_NOT_ALLOWED: {
    message: '当前会话类型未获准以本人身份发送，未发送，原文已保留',
    retryable: false,
    nextAction: { kind: 'open_connection', href: '/connections' },
  },
};

export const MessageViewSchema = z.object({
  feishuAttachments: z.array(z.object({ kind:z.enum(['image','file']), name:z.string(), downloadUrl:z.string().optional() })).optional(),
  id: z.string(),
  conversationId: z.string(),
  direction: z.enum(['in', 'out']),
  mine: z.boolean().describe('true for messages sent by the owner — always render on the right'),
  authorName: z.string(),
  text: z.string(),
  parts: z.array(ViewPart).optional(),
  authorAvatarUrl: z.string().optional(),
  sentAt: IsoTime,
  timeLabel: z.string(),
  status: z.enum(['sending', 'sent', 'pending_confirmation', 'failed']).nullable().describe('Outbound only'),
  statusLabel: z.string().nullable(),
  clientMessageId: z.string().nullable(),
  draftVersion: z.number().int().nullable(),
  failure: z.object({ code: z.string(), message: z.string(), retryable: z.boolean(), nextAction: z.unknown() }).nullable(),
  canRetry: z.boolean().describe('Only after a definite failure'),
  canReconcile: z.boolean().describe('Outcome unknown: offer「核对原会话」, never「重发」'),
  confirmedAt: IsoTime.nullable().describe('Platform receipt time'),
  sourceKey: z.string().nullable(),
  linkedEventId: z.string().nullable(),
  canReplyInThread: z.boolean().optional(),
  authorType: z.string().nullable().optional(),
  href: z.string().describe('Deep link that scrolls to and highlights this bubble'),
});
export type MessageView = z.infer<typeof MessageViewSchema>;

/** `13:58` today, otherwise `昨天 19:40` / `11 月 17 日 09:00`. */
export function messageTimeLabel(ms: number, now: number): string {
  const day = listTimeLabel(ms, now);
  const time = hhmm(bjParts(ms).minuteOfDay);
  return day === time ? time : `${day} ${time}`;
}

export function toMessageView(m: MessageRow, now: number, canReplyInThread = false, authorType: string | null = null): MessageView {
  const f = m.failure_code
    ? (FAILURES[m.failure_code] ?? { message: '发送失败', retryable: true, nextAction: { kind: 'retry' as const } })
    : null;
  return {
    id: m.id,
    conversationId: m.conversation_id,
    direction: m.direction,
    mine: m.direction === 'out',
    authorName: m.author_name,
    text: m.text,
    sentAt: toBjIso(m.sent_at),
    timeLabel: messageTimeLabel(m.sent_at, now),
    status: m.status,
    statusLabel: m.status ? STATUS_TEXT[m.status] : null,
    clientMessageId: m.client_message_id,
    draftVersion: m.draft_version,
    failure:
      m.status === 'failed' && f && m.failure_code
        ? { code: m.failure_code, message: f.message, retryable: f.retryable, nextAction: f.nextAction }
        : null,
    canRetry: m.status === 'failed' && (f?.retryable ?? false),
    canReconcile: m.status === 'pending_confirmation',
    confirmedAt: toBjIsoOrNull(m.confirmed_at),
    sourceKey: m.source_key,
    linkedEventId: m.linked_event_id,
    canReplyInThread,
    authorType,
    href: `/messages/${m.conversation_id}?highlightMessage=${m.id}`,
  };
}

export const SendPermissionSchema = z.object({
  canRead: z.boolean(),
  canSendAsSelf: z.boolean().describe('Effective: connection healthy AND owner allows sending'),
  connectionId: z.string(),
  connectionName: z.string(),
  accountLabel: z.string().nullable(),
  connectionStatus: z.string(),
  connectionStatusLabel: z.string(),
  reason: z.string().nullable().describe('Why sending is unavailable; keep the draft and link to 46'),
  nextAction: z.unknown().nullable(),
});

function edgeAllowedSendKindsFor(conn: Pick<ConnectionRow, 'adapter' | 'can_send_as_self' | 'config'>): ('direct' | 'group')[] {
  if (conn.adapter !== 'edge' || conn.can_send_as_self !== 1) return [];
  const cfg = JSON.parse(conn.config || '{}') as { allowedSendKinds?: unknown; qqAccountRole?: string };
  if (cfg.qqAccountRole === 'main_read_only') return [];
  if (!Array.isArray(cfg.allowedSendKinds)) return ['direct'];
  return [...new Set(cfg.allowedSendKinds.filter((k): k is 'direct' | 'group' => k === 'direct' || k === 'group'))];
}

export function sendPermission(conn: ConnectionRow, conv?: ConversationRow, meta?: ChatMeta): z.infer<typeof SendPermissionSchema> {
  let reason: string | null = null;
  let nextAction: NextAction | null = null;
  if (conn.status === 'disconnected') {
    reason = `${conn.display_name}尚未连接`;
    nextAction = { kind: 'open_connection', href: `/connections?focus=${conn.id}` };
  } else if (conn.status === 'needs_reauth') {
    reason = `${conn.display_name}授权待更新，暂不能以本人身份发送`;
    nextAction = { kind: 'reauthorize', href: `/connections?focus=${conn.id}` };
  } else if (conn.can_send_as_self !== 1) {
    reason = `${conn.display_name}当前为只读，不能以本人身份回复`;
    nextAction = { kind: 'open_connection', href: `/connections?focus=${conn.id}` };
  } else if (conn.status !== 'ok') {
    reason = `${conn.display_name}状态为「${STATUS_LABEL[conn.status]}」，暂不能发送`;
    nextAction = { kind: 'open_connection', href: `/connections?focus=${conn.id}` };
  }
  let canRead = conn.can_read === 1;
  if (conv && conn.adapter === 'edge' && reason === null) {
    const allowed = edgeAllowedSendKindsFor(conn);
    if (conv.chat_type === 'bot' || !allowed.includes(conv.chat_type)) {
      reason = `${conn.display_name}当前未获准在${CHAT_TYPE_LABEL[conv.chat_type]}以本人身份回复`;
      nextAction = { kind: 'open_connection', href: `/connections?focus=${conn.id}` };
    }
  }
  if (conv && conn.adapter === 'feishu-user') {
    const cfg = JSON.parse(conn.config) as { directRead?: boolean; groupRead?: boolean };
    const readGranted = conv.chat_type === 'direct' ? cfg.directRead : cfg.groupRead;
    canRead = Boolean(canRead && readGranted && meta && meta.read_error !== 'PERMISSION_DENIED');
    if (conn.status === 'ok' && meta?.read_error === 'PERMISSION_DENIED') {
      reason = '飞书未授予此会话的访问权限';
      nextAction = { kind: 'open_connection', href: '/connections?focus=' + conn.id };
    } else if (!reason) {
      if (!meta || !readGranted) reason = '此会话的读取权限待确认';
      if (meta && !meta.audience_confirmed) reason = '会话类型待飞书历史记录核对';
      if (meta?.thread_id && !meta.reply_root_id) reason = '尚未取得话题原消息，暂不能发送';
      if (reason) nextAction = { kind: 'open_connection', href: '/connections?focus=' + conn.id };
    }
  }
  return {
    canRead,
    canSendAsSelf: reason === null,
    connectionId: conn.id,
    connectionName: conn.display_name,
    accountLabel: conn.account_label,
    connectionStatus: conn.status,
    connectionStatusLabel: STATUS_LABEL[conn.status],
    reason,
    nextAction,
  };
}

function assertCanSend(conn: ConnectionRow, conv?: ConversationRow, meta?: ChatMeta): void {
  const p = sendPermission(conn, conv, meta);
  if (p.canSendAsSelf) return;
  const scopeBlocked =
    conn.adapter === 'edge' &&
    conn.status === 'ok' &&
    conn.can_send_as_self === 1 &&
    conv !== undefined &&
    (conv.chat_type === 'bot' || !edgeAllowedSendKindsFor(conn).includes(conv.chat_type));
  const code =
    conn.status === 'needs_reauth'
      ? 'CHANNEL_NEEDS_REAUTH'
      : conn.status === 'disconnected'
        ? 'CHANNEL_DISCONNECTED'
        : scopeBlocked
          ? 'SEND_SCOPE_NOT_ALLOWED'
          : 'CHANNEL_READ_ONLY';
  throw new AppError(code === 'CHANNEL_READ_ONLY' || code === 'SEND_SCOPE_NOT_ALLOWED' ? 403 : 409, code, `${p.reason}。草稿已保留`, {
    nextAction: (p.nextAction as NextAction | null) ?? { kind: 'open_connection', href: '/connections' },
    details: { connectionId: conn.id, ...(scopeBlocked && conv ? { chatType: conv.chat_type, allowedSendKinds: edgeAllowedSendKindsFor(conn) } : {}) },
  });
}

export function getConversationRow(ctx: AppContext, ownerId: string, id: string): ConversationRow {
  expireFeishuChat(ctx);
  const row = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('会话');
  return row;
}

/** Even a legacy real-connection pointer must never make a private write fall back to main. */
export function writableChatConnection(ctx: AppContext, ownerId: string, connectionId: string) {
  const conn = getConnectionRow(ctx, ownerId, connectionId);
  if (isPrivateChat(conn) && !ctx.db.chatStorageReady) throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '聊天存储暂不可用');
  return conn;
}

export function getMessageRow(ctx: AppContext, ownerId: string, id: string): MessageRow {
  expireFeishuChat(ctx);
  const row = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('消息');
  return row;
}

export function messageSourceKey(provider: string, connectionId: string, conversationExternalId: string, messageExternalId: string): string {
  return `msg:${provider}:${connectionId}:${conversationExternalId}:${messageExternalId}`;
}

// ---------------------------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------------------------

export interface InboundMessage {
  conversationExternalId: string;
  externalId: string;
  authorName: string;
  text: string;
  sentAt: number;
  mentionsMe?: boolean;
  historyBackfill?: boolean;
  linkedEventId?: string;
}

/** Idempotent on source_key: replays from a connector never duplicate messages. Must run in a tx. */
export function ingestInbound(
  ctx: AppContext,
  ownerId: string,
  connectionId: string,
  m: InboundMessage,
): { messageId: string; created: boolean } {
  const conn = writableChatConnection(ctx, ownerId, connectionId);
  if (conn.adapter === 'feishu-user') throw new AppError(403, 'FEISHU_SOURCE_ONLY', '真实飞书消息由授权来源同步');
  const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE connection_id = ? AND external_id = ?', [
    connectionId,
    m.conversationExternalId,
  ]);
  if (!conv) throw Errors.notFound('会话');
  const key = messageSourceKey(conn.provider, connectionId, m.conversationExternalId, m.externalId);
  const existing = ctx.db.get<{ id: string }>('SELECT id FROM messages WHERE source_key = ?', [key]);
  if (existing) return { messageId: existing.id, created: false };
  const id = newId('msg');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO ${ctx.db.chatTable('messages')} (id, owner_id, conversation_id, connection_id, direction, author_name, text, sent_at, external_id, source_key, linked_event_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, conv.id, connectionId, m.authorName, m.text, m.sentAt, m.externalId, key, m.linkedEventId ?? null, now, now],
  );
  const unread = !m.historyBackfill;
  if (conn.provider === 'qq') {
    ctx.db.run(`INSERT INTO ${ctx.db.chatTable('qq_message_reads')} (message_id,conversation_id,pending,eligible,mention)
      VALUES (?,?,?,?,?)`, [id, conv.id, unread, unread, !!m.mentionsMe]);
  }
  ctx.db.run(
    `UPDATE ${ctx.db.chatTable('conversations')} SET last_message_at = MAX(COALESCE(last_message_at, 0), ?), unread_count = unread_count + ?,
       mentions_me = MAX(mentions_me, ?), needs_attention = MAX(needs_attention, ?), updated_at = ? WHERE id = ?`,
    [m.sentAt, unread, unread && !!m.mentionsMe, unread, now, conv.id],
  );
  ctx.search.upsert(ownerId, 'message', id, `${conv.title} · ${m.authorName}`, m.text);
  ctx.events.record(ownerId, 'message.received', 'message', id, {
    conversationId: conv.id, connectionId, direction: 'in', chatType: conv.chat_type,
    sentAt: m.sentAt, newIncoming: !m.historyBackfill,
  });
  return { messageId: id, created: true };
}

// ---------------------------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------------------------

export const DraftSchema = z.object({
  text: z.string(),
  version: z.number().int(),
  updatedAt: IsoTime.nullable(),
  replyToMessageId: z.string().nullable().optional(),
});

export function getDraft(ctx: AppContext, conversationId: string): z.infer<typeof DraftSchema> {
  expireFeishuChat(ctx);
  const d = ctx.db.get<{ text: string; version: number; updated_at: number }>(
    'SELECT text, version, updated_at FROM drafts WHERE conversation_id = ?',
    [conversationId],
  );
  return d
    ? {
        text: d.text,
        version: d.version,
        updatedAt: toBjIso(d.updated_at),
        replyToMessageId: chatMeta(ctx, conversationId)?.draft_reply_id ?? null,
      }
    : { text: '', version: 0, updatedAt: null };
}

/** Saves a draft. `baseVersion` must equal the current version (another device may have edited it). */
export function saveDraft(
  ctx: AppContext,
  ownerId: string,
  conversationId: string,
  text: string,
  baseVersion: number,
  replyToMessageId?: string | null,
) {
  return ctx.db.tx(() => {
    const conv = getConversationRow(ctx, ownerId, conversationId);
    writableChatConnection(ctx, ownerId, conv.connection_id);
    const cur = getDraft(ctx, conversationId);
    if (replyToMessageId) resolveReply(ctx, ownerId, conversationId, replyToMessageId);
    if (cur.version !== baseVersion) throw Errors.versionConflict(cur);
    const now = ctx.clock.now();
    scheduleChatExpiry(ctx, now);
    ctx.db.run(
      `INSERT INTO ${ctx.db.chatTable('drafts')} (conversation_id, owner_id, text, version, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET text = excluded.text, version = excluded.version, updated_at = excluded.updated_at`,
      [conversationId, ownerId, text, baseVersion + 1, now],
    );
    if (replyToMessageId !== undefined && ctx.db.chatStorageReady)
      ctx.db.run(`UPDATE ${ctx.db.chatTable('feishu_chat_meta')} SET draft_reply_id=? WHERE conversation_id=?`, [
        replyToMessageId,
        conversationId,
      ]);
    ctx.events.record(ownerId, 'draft.updated', 'conversation', conversationId, { version: baseVersion + 1 });
    return getDraft(ctx, conversationId);
  });
}

/** Clears the draft only if it is still the version this message was sent from. */
function clearDraftIfVersion(ctx: AppContext, ownerId: string, conversationId: string, sentFromVersion: number | null): void {
  if (sentFromVersion == null) return;
  const r = ctx.db.run(
    `UPDATE ${ctx.db.chatTable('drafts')} SET text = '', version = version + 1, updated_at = ? WHERE conversation_id = ? AND version = ? AND text <> ''`,
    [Date.now(), conversationId, sentFromVersion],
  );
  if (r.changes) {
    if (ctx.db.chatStorageReady)
      ctx.db.run(`UPDATE ${ctx.db.chatTable('feishu_chat_meta')} SET draft_reply_id=NULL WHERE conversation_id=?`, [conversationId]);
    ctx.events.record(ownerId, 'draft.updated', 'conversation', conversationId, { reason: 'sent' });
  }
}

// ---------------------------------------------------------------------------------------------
// Sending — state machine
//
//   POST ─▶ sending ──send()──▶ sent                       (platform receipt)
//                     ├───────▶ failed (retryable)         (platform definitively refused / not permitted)
//                     └───────▶ pending_confirmation ──lookup()──▶ sent | failed | (stays, manual check)
//   failed ──retry (same clientMessageId)──▶ sending
//
// Invariants (asserted by tests): one clientMessageId ⇒ one row; a message whose outcome is
// unknown is never re-sent without a lookup proving it was not delivered.
// ---------------------------------------------------------------------------------------------

export const DISPATCH_JOB = 'message.dispatch';
export const RECONCILE_JOB = 'message.reconcile';
const RECONCILE_BACKOFF_MS = [2_000, 10_000, 30_000, 120_000, 600_000];

export const SendInputSchema = z.object({
  clientMessageId: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{8,128}$/)
    .describe('Generated once per logical send and reused for every retry/refresh of that send'),
  text: z.string().trim().min(1).max(4000),
  replyToMessageId: z.string().min(1).max(100).nullable().optional(),
  draftVersion: z.number().int().min(0).describe('Version of the draft the text came from'),
});

export function sendMessage(ctx: AppContext, ownerId: string, conversationId: string, input: z.infer<typeof SendInputSchema>) {
  return ctx.db.tx(() => {
    const conv = getConversationRow(ctx, ownerId, conversationId);
    const conn = writableChatConnection(ctx, ownerId, conv.connection_id);
    const existing = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND client_message_id = ?', [
      conv.id,
      input.clientMessageId,
    ]);
    if (existing) {
      if (
        existing.text !== input.text ||
        (input.replyToMessageId !== undefined && input.replyToMessageId !== (messageMeta(ctx, existing.id)?.reply_local_id ?? null))
      ) {
        throw new AppError(409, 'CLIENT_MESSAGE_ID_REUSED', '同一个 clientMessageId 对应了不同的内容', { nextAction: { kind: 'fix_input' } });
      }
      return { message: toMessageView(existing, ctx.clock.now()), created: false };
    }
    const meta = chatMeta(ctx, conv.id);
    assertCanSend(conn, conv, meta);
    if (conn.adapter === 'feishu-user' && !meta) throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '会话来源暂不可用');
    const draft = getDraft(ctx, conv.id);
    if (
      conn.adapter === 'feishu-user' &&
      (draft.version !== input.draftVersion ||
        draft.text.trim() !== input.text ||
        (draft.replyToMessageId ?? null) !== (input.replyToMessageId ?? null))
    )
      throw Errors.versionConflict(draft);
    const replyId = input.replyToMessageId;
    const original = resolveReply(ctx, ownerId, conv.id, replyId) ?? meta?.reply_root_id;
    if (meta?.thread_id && !original) throw new AppError(409, 'REPLY_TARGET_UNAVAILABLE', '尚未取得话题原消息，暂不能回复');
    const unconfirmed = ctx.db.get<MessageRow>(
      `SELECT * FROM messages WHERE conversation_id = ? AND direction = 'out' AND status IN ('sending','pending_confirmation') AND draft_version = ?`,
      [conv.id, input.draftVersion],
    );
    if (unconfirmed) {
      throw new AppError(409, 'PREVIOUS_SEND_UNCONFIRMED', '这份草稿的上一次发送结果还在核对，确认失败后才能重发', {
        nextAction: { kind: 'reconcile', href: `/v1/messages/${unconfirmed.id}/reconcile` },
        details: { messageId: unconfirmed.id },
      });
    }
    const id = newId('msg');
    const now = ctx.clock.now();
    ctx.db.run(
      `INSERT INTO ${ctx.db.chatTable('messages')} (id, owner_id, conversation_id, connection_id, direction, author_name, text, sent_at, status, client_message_id, draft_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'out', '我', ?, ?, 'sending', ?, ?, ?, ?)`,
      [id, ownerId, conv.id, conv.connection_id, input.text, now, input.clientMessageId, input.draftVersion, Date.now(), Date.now()],
    );
    ctx.db.run(`UPDATE ${ctx.db.chatTable('conversations')} SET last_message_at = ?, updated_at = ? WHERE id = ?`, [now, Date.now(), conv.id]);
    if (meta) scheduleChatExpiry(ctx, now);
    if (meta)
      ctx.db.run(
        `INSERT INTO ${ctx.db.chatTable('feishu_message_meta')}(message_id,reply_local_id,reply_external_id,auth_epoch)
        SELECT ?,?,?,feishu_auth_epoch FROM connections WHERE id=?`,
        [id, replyId, original, conn.id],
      );
    ctx.jobs.enqueue(DISPATCH_JOB, { messageId: id }, { ownerId, dedupeKey: `dispatch:${id}`, maxAttempts: 3 });
    ctx.events.record(ownerId, 'message.status', 'message', id, { conversationId: conv.id, status: 'sending' });
    ctx.log.info({ messageId: id, conversationId: conv.id, connectionId: conn.id, textLength: input.text.length }, 'send accepted');
    return { message: toMessageView(getMessageRow(ctx, ownerId, id), now), created: true };
  });
}

function transition(
  ctx: AppContext,
  m: MessageRow,
  to: MessageRow['status'],
  patch: { failure_code?: string | null; external_id?: string; source_key?: string; confirmed_at?: number } = {},
): void {
  ctx.db.run(
    `UPDATE ${ctx.db.chatTable('messages')} SET status = @to, failure_code = @failure, external_id = COALESCE(@ext, external_id), source_key = COALESCE(@key, source_key),
       confirmed_at = COALESCE(@confirmed, confirmed_at), updated_at = @now WHERE id = @id`,
    {
      to,
      failure: patch.failure_code ?? null,
      ext: patch.external_id,
      key: patch.source_key,
      confirmed: patch.confirmed_at,
      now: Date.now(),
      id: m.id,
    },
  );
  ctx.log.info({ messageId: m.id, from: m.status, to, failureCode: patch.failure_code ?? null }, 'message status');
  ctx.events.record(m.owner_id, 'message.status', 'message', m.id, { conversationId: m.conversation_id, status: to });
}

/** Applies proof of delivery (send receipt, lookup, or a late push receipt). Idempotent. */
export function applyDelivered(ctx: AppContext, messageId: string, externalId: string, at: number): void {
  ctx.db.tx(() => {
    const m = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!m || m.status === 'sent') return;
    const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [m.conversation_id])!;
    const conn = writableChatConnection(ctx, m.owner_id, m.connection_id);
    const target = chatMeta(ctx, conv.id);
    const key = messageSourceKey(conn.provider, conn.id, target?.chat_id ?? conv.external_id, externalId);
    // An independently polled user echo may arrive before the send HTTP response.
    // Merge only the exact account/chat/provider id, retaining the user's pending bubble and draft version.
    const echo = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE source_key=? AND id<>?', [key, m.id]);
    let confirmedText = m.text;
    let recalled = false;
    if (echo) {
      if (echo.direction !== 'out' || echo.client_message_id) throw new Error('CHAT_RECEIPT_ID_CONFLICT');
      const meta = messageMeta(ctx, echo.id);
      confirmedText = echo.text;
      recalled = Boolean(meta?.deleted);
      if (meta) {
        const messages = ctx.db.chatTable('feishu_message_meta');
        ctx.db.run(`UPDATE ${messages} SET revision=?,deleted=?,sender_type=?,topic_conversation_id=? WHERE message_id=?`, [
          meta.revision,
          meta.deleted,
          meta.sender_type,
          meta.topic_conversation_id,
          m.id,
        ]);
        ctx.db.run(`UPDATE ${messages} SET reply_local_id=? WHERE reply_local_id=?`, [m.id, echo.id]);
        ctx.db.run(`UPDATE ${ctx.db.chatTable('feishu_chat_meta')} SET draft_reply_id=? WHERE draft_reply_id=?`, [m.id, echo.id]);
      }
      ctx.search.remove(m.owner_id, 'message', echo.id);
      ctx.db.run(`DELETE FROM ${ctx.db.chatTable('messages')} WHERE id=?`, [echo.id]);
      ctx.db.run(`UPDATE ${ctx.db.chatTable('messages')} SET text=?,sent_at=? WHERE id=?`, [echo.text, echo.sent_at, m.id]);
      if (meta?.topic_conversation_id) recount(ctx, meta.topic_conversation_id);
    } else if (target) {
      scheduleChatExpiry(ctx, at);
      ctx.db.run(`UPDATE ${ctx.db.chatTable('messages')} SET sent_at=? WHERE id=?`, [at, m.id]);
    }
    transition(ctx, m, 'sent', {
      external_id: externalId,
      source_key: key,
      confirmed_at: at,
    });
    clearDraftIfVersion(ctx, m.owner_id, m.conversation_id, m.draft_version);
    if (!recalled) ctx.search.upsert(m.owner_id, 'message', m.id, `${conv.title} · 我`, confirmedText);
  });
}

function getMessageStatus(ctx: AppContext, id: string) {
  return ctx.db.get<Pick<MessageRow, 'status'>>('SELECT status FROM messages WHERE id=?', [id])?.status;
}

function startAttempt(ctx: AppContext, m: MessageRow, kind: 'send' | 'lookup'): string {
  const id = newId('att');
  ctx.db.run(`INSERT INTO ${ctx.db.chatTable('send_attempts')} (id, owner_id, message_id, kind, started_at) VALUES (?, ?, ?, ?, ?)`, [
    id,
    m.owner_id,
    m.id,
    kind,
    Date.now(),
  ]);
  if (kind === 'send') ctx.db.run(`UPDATE ${ctx.db.chatTable('messages')} SET attempts = attempts + 1 WHERE id = ?`, [m.id]);
  return id;
}

function finishAttempt(ctx: AppContext, attemptId: string, outcome: string, detail?: string): void {
  ctx.db.run(`UPDATE ${ctx.db.chatTable('send_attempts')} SET finished_at = ?, outcome = ?, detail = ? WHERE id = ?`, [
    Date.now(),
    outcome,
    detail ?? null,
    attemptId,
  ]);
}

function scheduleReconcile(ctx: AppContext, m: MessageRow, delayMs: number): void {
  ctx.jobs.enqueue(
    RECONCILE_JOB,
    { messageId: m.id },
    { ownerId: m.owner_id, runAt: Date.now() + delayMs, dedupeKey: `reconcile:${m.id}`, maxAttempts: 3 },
  );
}

export async function dispatchMessage(ctx: AppContext, messageId: string): Promise<void> {
  expireFeishuChat(ctx);
  const prepared = ctx.db.tx(() => {
    const m = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!m || m.status !== 'sending') return null;
    const conn = writableChatConnection(ctx, m.owner_id, m.connection_id);
    const inFlight = ctx.db.get<{ id: string; finished_at: number | null }>(
      `SELECT id,finished_at FROM ${ctx.db.chatTable('send_attempts')}
      WHERE message_id = ? AND kind = 'send' AND (finished_at IS NULL OR outcome='accepted') ORDER BY rowid DESC LIMIT 1`,
      [m.id],
    );
    if (inFlight) {
      // Older workers could persist 'accepted' just before crashing without recording the receipt.
      // Preserve an accepted attempt, and reconcile both cases without another platform send.
      if (inFlight.finished_at === null) finishAttempt(ctx, inFlight.id, 'interrupted');
      transition(ctx, m, 'pending_confirmation');
      scheduleReconcile(ctx, m, 0);
      return null;
    }
    const target = chatMeta(ctx, m.conversation_id);
    const msgMeta = messageMeta(ctx, m.id);
    const epoch =
      conn.adapter === 'feishu-user' &&
      ctx.db.get<{ feishu_auth_epoch: number }>('SELECT feishu_auth_epoch FROM connections WHERE id=?', [conn.id])?.feishu_auth_epoch;
    const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [m.conversation_id])!;
    if (!sendPermission(conn, conv, target).canSendAsSelf || (conn.adapter === 'feishu-user' && (!target || msgMeta?.auth_epoch !== epoch))) {
      // Permission changed after the user pressed send; nothing has left the building.
      const scopeBlocked =
        conn.adapter === 'edge' &&
        conn.status === 'ok' &&
        conn.can_send_as_self === 1 &&
        (conv.chat_type === 'bot' || !edgeAllowedSendKindsFor(conn).includes(conv.chat_type));
      transition(ctx, m, 'failed', {
        failure_code: conn.status === 'needs_reauth' ? 'AUTH_REVOKED' : scopeBlocked ? 'SEND_SCOPE_NOT_ALLOWED' : 'SEND_NOT_PERMITTED',
      });
      return null;
    }
    if (
      msgMeta?.reply_local_id &&
      (!ctx.db.get('SELECT id FROM messages WHERE id=?', [msgMeta.reply_local_id]) || messageMeta(ctx, msgMeta.reply_local_id)?.deleted)
    ) {
      transition(ctx, m, 'failed', { failure_code: 'REPLY_TARGET_UNAVAILABLE' });
      return null;
    }
    return { m, conn, conv, target, msgMeta, attemptId: startAttempt(ctx, m, 'send') };
  });
  if (!prepared) return;
  const { m, conn, conv, target, msgMeta, attemptId } = prepared;
  const started = Date.now();
  const log = ctx.log.child({ messageId: m.id, connectionId: conn.id, attemptId });

  try {
    const result = await ctx.adapters.chat(conn.adapter).send(connectionHandle(ctx, conn), {
      externalConversationId: target?.chat_id ?? conv.external_id,
      threadRootId: msgMeta?.reply_external_id ?? undefined,
      expectedThreadId: target?.thread_id ?? undefined,
      clientMessageId: m.client_message_id!,
      text: m.text,
    });
    if (result.outcome === 'accepted') {
      ctx.db.tx(() => {
        finishAttempt(ctx, attemptId, 'accepted');
        applyDelivered(ctx, m.id, result.externalMessageId, result.acceptedAt);
      });
    } else {
      ctx.db.tx(() => {
        finishAttempt(ctx, attemptId, 'rejected', result.code);
        // Known local reasons (edge offline, rate limit, risk signal) keep their own wording.
        let code = result.code in FAILURES && result.code !== 'REPLY_TARGET_UNAVAILABLE' ? result.code : 'PLATFORM_REJECTED';
        if (result.code === 'FEISHU_RATE_LIMIT') code = 'RATE_LIMITED';
        else if (result.code === 'FEISHU_AUTH_CHANGED') {
          const latestConn = getConnectionRow(ctx, m.owner_id, m.connection_id);
          code = latestConn.status === 'needs_reauth' ? 'AUTH_REVOKED' : 'SEND_NOT_PERMITTED';
        } else if (result.code === 'FEISHU_PERMISSION') {
          const latestConn = getConnectionRow(ctx, m.owner_id, m.connection_id);
          if (latestConn.can_send_as_self !== 1) code = 'SEND_NOT_PERMITTED';
        }
        if (getMessageStatus(ctx, m.id) === 'sending') transition(ctx, m, 'failed', { failure_code: code });
      });
    }
    log.info({ outcome: result.outcome, durationMs: Date.now() - started }, 'send finished');
  } catch (err) {
    if (err instanceof AuthSourceError) {
      // The platform refused to authorise the call: not delivered.
      ctx.db.tx(() => {
        finishAttempt(ctx, attemptId, 'auth', err.code);
        if (getMessageStatus(ctx, m.id) === 'sending') transition(ctx, m, 'failed', { failure_code: 'AUTH_REVOKED' });
        const current = ctx.db.get<{ version: number }>('SELECT version FROM connections WHERE id=?', [conn.id]);
        if (current?.version === conn.version)
          updateConnectionState(ctx, conn, { status: 'needs_reauth', last_error_code: err.code }, 'send_auth_failed');
      });
      log.warn({ durationMs: Date.now() - started }, 'send refused: authorisation');
      return;
    }
    // Timeout, lost receipt, or anything unexpected: the outcome is unknown. Check before any resend.
    ctx.db.tx(() => {
      finishAttempt(ctx, attemptId, 'unknown', 'DELIVERY_UNKNOWN');
      if (getMessageStatus(ctx, m.id) === 'sending') {
        transition(ctx, m, 'pending_confirmation');
        scheduleReconcile(ctx, m, RECONCILE_BACKOFF_MS[0]!);
      }
    });
    log.warn({ durationMs: Date.now() - started, code: 'DELIVERY_UNKNOWN' }, 'send outcome unknown');
  }
}

/** Checks the original conversation. Returns true when the outcome became known. */
export async function reconcileMessage(ctx: AppContext, messageId: string): Promise<boolean> {
  expireFeishuChat(ctx);
  const prepared = ctx.db.tx(() => {
    const m = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!m || m.status !== 'pending_confirmation') return null;
    const conn = writableChatConnection(ctx, m.owner_id, m.connection_id);
    const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [m.conversation_id])!;
    return { m, conn, conv, attemptId: startAttempt(ctx, m, 'lookup') };
  });
  if (!prepared) return true;
  const { m, conn, conv, attemptId } = prepared;
  let result;
  try {
    // Refresh the original chat for manual verification. Feishu does not return our UUID
    // in history, so even an identical self-authored message cannot establish delivery.
    if (conn.adapter === 'feishu-user') chatActivity(ctx, m.owner_id, conv.id);
    result = await ctx.adapters.chat(conn.adapter).lookupDelivery(connectionHandle(ctx, conn), {
      externalConversationId: chatMeta(ctx, conv.id)?.chat_id ?? conv.external_id,
      clientMessageId: m.client_message_id!,
      text: m.text,
      sentAfter: m.sent_at - 60_000,
    });
  } catch {
    result = { outcome: 'unknown' as const };
  }
  if (result.outcome === 'delivered') {
    const receipt = result;
    ctx.db.tx(() => {
      finishAttempt(ctx, attemptId, 'delivered');
      applyDelivered(ctx, m.id, receipt.externalMessageId, receipt.deliveredAt);
    });
    return true;
  }
  if (result.outcome === 'not_delivered') {
    ctx.db.tx(() => {
      finishAttempt(ctx, attemptId, 'not_delivered');
      const fresh = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [m.id])!;
      if (fresh?.status === 'pending_confirmation') transition(ctx, fresh, 'failed', { failure_code: 'NOT_DELIVERED' });
    });
    return true;
  }
  finishAttempt(ctx, attemptId, 'unknown');
  return false;
}

export function retryMessage(ctx: AppContext, ownerId: string, messageId: string) {
  return ctx.db.tx(() => {
    const m = getMessageRow(ctx, ownerId, messageId);
    if (m.status !== 'failed' || m.failure_code === 'REPLY_TARGET_UNAVAILABLE') {
      throw new AppError(
        409,
        'RETRY_NOT_ALLOWED',
        m.status === 'pending_confirmation' ? '发送结果还在核对，确认失败后才能重试' : '这条消息不需要重试',
        {
          nextAction: m.status === 'pending_confirmation' ? { kind: 'reconcile', href: `/v1/messages/${m.id}/reconcile` } : { kind: 'refresh' },
        },
      );
    }
    const conn = writableChatConnection(ctx, ownerId, m.connection_id);
    assertCanSend(conn, getConversationRow(ctx, ownerId, m.conversation_id), chatMeta(ctx, m.conversation_id));
    if (conn.adapter === 'feishu-user')
      ctx.db.run(
        `UPDATE ${ctx.db.chatTable('feishu_message_meta')} SET auth_epoch=(SELECT feishu_auth_epoch FROM connections WHERE id=?) WHERE message_id=?`,
        [conn.id, m.id],
      );
    transition(ctx, m, 'sending');
    ctx.jobs.enqueue(DISPATCH_JOB, { messageId: m.id }, { ownerId, dedupeKey: `dispatch:${m.id}`, maxAttempts: 3 });
    return toMessageView(getMessageRow(ctx, ownerId, m.id), ctx.clock.now());
  });
}

export function registerMessagingJobs(ctx: AppContext): void {
  ctx.jobs.register<{ messageId: string }>(DISPATCH_JOB, async (job) => dispatchMessage(ctx, job.payload.messageId));
  ctx.jobs.register<{ messageId: string }>(RECONCILE_JOB, async (job) => {
    const { messageId } = job.payload;
    if (await reconcileMessage(ctx, messageId)) return;
    const lookups = ctx.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${ctx.db.chatTable('send_attempts')} WHERE message_id = ? AND kind = 'lookup'
         AND rowid > COALESCE((SELECT MAX(rowid) FROM ${ctx.db.chatTable('send_attempts')} WHERE message_id = ? AND kind = 'send'), 0)`,
      [messageId, messageId],
    )!.n;
    const delay = RECONCILE_BACKOFF_MS[lookups];
    if (delay !== undefined) return { rescheduleAt: Date.now() + delay };
  });
}

export { CHAT_TYPE_LABEL };
