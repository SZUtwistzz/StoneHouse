import type { AppContext } from '../../context.js';
import { isRawFeishuSenderId, type FeishuChat, type FeishuMessage } from '../../connectors/feishu/client.js';
import type { Db } from '../../platform/db/db.js';
import { newId } from '../../platform/ids.js';
import { AppError } from '../../platform/errors.js';
import { toBjIsoOrNull } from '../../platform/time.js';
import type { MessageRow } from '../messaging/service.js';
import { retractPendingMention, upsertInboxItem } from '../inbox/projection.js';
import { ensureSharedChatMediaTables } from '../bridge/store.js';

export const CHAT_RETENTION = 30 * 86_400_000;

export function setupFeishuChatStore(db: Db): void {
  if (!db.chatStorageReady) return;
  ensureSharedChatMediaTables(db);
  const t = (name: string) => db.chatTable(name);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${t('feishu_chat_meta')} (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL, thread_id TEXT, reply_root_id TEXT, chat_title TEXT NOT NULL,
      draft_reply_id TEXT, seen_at INTEGER NOT NULL,audience_confirmed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ${t('feishu_message_meta')} (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0, mention INTEGER NOT NULL DEFAULT 0, sender_type TEXT,
      topic_conversation_id TEXT, reply_local_id TEXT, reply_external_id TEXT, auth_epoch INTEGER
    );
    CREATE INDEX IF NOT EXISTS ${t('feishu_message_topic')} ON feishu_message_meta(topic_conversation_id) WHERE topic_conversation_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ${t('feishu_scopes')} (
      connection_id TEXT NOT NULL, kind TEXT NOT NULL, external_id TEXT NOT NULL, conversation_id TEXT,
      cursor_at INTEGER, window_start INTEGER, window_end INTEGER, page_token TEXT,
      next_due INTEGER NOT NULL DEFAULT 0, last_attempt INTEGER NOT NULL DEFAULT 0, last_success INTEGER,
      window_truncated INTEGER NOT NULL DEFAULT 0, error TEXT, failures INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(connection_id,kind,external_id)
    );
    -- Former list cursors used a different provider sort and cannot be continued safely.
    DELETE FROM ${t('feishu_scopes')} WHERE kind='list';
    CREATE INDEX IF NOT EXISTS ${t('feishu_sent_at')} ON messages(sent_at);
    CREATE INDEX IF NOT EXISTS ${t('feishu_draft_age')} ON drafts(updated_at);
    CREATE INDEX IF NOT EXISTS ${t('feishu_label_age')} ON feishu_chat_meta(seen_at) WHERE seen_at>0;
    CREATE TABLE IF NOT EXISTS ${t('feishu_message_gaps')} (
      connection_id TEXT NOT NULL, kind TEXT NOT NULL, external_id TEXT NOT NULL, next_due INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(connection_id,kind,external_id)
    );
    CREATE INDEX IF NOT EXISTS ${t('feishu_gap_due')} ON feishu_message_gaps(connection_id,kind,next_due);
    CREATE TABLE IF NOT EXISTS ${t('feishu_gap_overflow')} (
      connection_id TEXT NOT NULL, kind TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(connection_id,kind)
    );
    CREATE INDEX IF NOT EXISTS ${t('feishu_gap_expiry')} ON feishu_message_gaps(expires_at);
    CREATE TABLE IF NOT EXISTS ${t('feishu_activity')} (
      connection_id TEXT PRIMARY KEY, initial_before INTEGER NOT NULL, last_queued INTEGER NOT NULL DEFAULT 0,
      focused_id TEXT, backoff_until INTEGER NOT NULL DEFAULT 0, epoch INTEGER
    )
  `);
  if (!db.get("SELECT 1 FROM pragma_table_info('feishu_message_meta','chat_data') WHERE name='attachments_json'")) {
    db.exec(`ALTER TABLE ${t('feishu_message_meta')} ADD COLUMN attachments_json TEXT`);
  }
  if (!db.get("SELECT 1 FROM pragma_table_info('feishu_chat_meta','chat_data') WHERE name='audience_confirmed'")) {
    db.exec(`ALTER TABLE ${t('feishu_chat_meta')} ADD COLUMN audience_confirmed INTEGER NOT NULL DEFAULT 0`);
  }
  if (!db.get("SELECT 1 FROM pragma_table_info('feishu_scopes','chat_data') WHERE name='window_truncated'")) {
    db.exec(`ALTER TABLE ${t('feishu_scopes')} ADD COLUMN window_truncated INTEGER NOT NULL DEFAULT 0`);
  }
}

export interface ChatMeta {
  conversation_id: string;
  read_error: string | null;
  audience_confirmed: number;
  chat_id: string;
  thread_id: string | null;
  reply_root_id: string | null;
  chat_title: string;
  draft_reply_id: string | null;
}
export interface MessageMeta {
  attachments_json: string | null;
  message_id: string;
  revision: number;
  deleted: number;
  unread: number;
  mention: number;
  sender_type: string | null;
  topic_conversation_id: string | null;
  reply_local_id: string | null;
  reply_external_id: string | null;
  auth_epoch: number | null;
}
export function chatMeta(ctx: AppContext, conversationId: string) {
  if (!ctx.db.chatStorageReady) return undefined;
  return ctx.db.get<ChatMeta>(
    `SELECT x.*,s.error read_error FROM ${ctx.db.chatTable('feishu_chat_meta')} x LEFT JOIN ${ctx.db.chatTable('feishu_scopes')} s ON s.conversation_id=x.conversation_id WHERE x.conversation_id=?`,
    [conversationId],
  );
}
export function messageMeta(ctx: AppContext, id: string) {
  if (!ctx.db.chatStorageReady) return undefined;
  return ctx.db.get<MessageMeta>(`SELECT * FROM ${ctx.db.chatTable('feishu_message_meta')} WHERE message_id=?`, [id]);
}

/** Discovery records the conversation even when an account cannot read its history. */
export function rememberChat(
  ctx: AppContext,
  ownerId: string,
  connectionId: string,
  chat: FeishuChat,
  threadId?: string,
  rootId?: string,
  verifiedAudience = true,
): string {
  if (!ctx.db.chatStorageReady) throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '聊天存储暂不可用');
  const { db } = ctx;
  const now = ctx.clock.now();
  const ext = threadId ? JSON.stringify([chat.id, threadId]) : chat.id;
  const chatTitle = chat.title || (chat.kind === 'direct' ? '飞书单聊 ' : '飞书群聊 ') + chat.id.slice(-8);
  const title = threadId ? chatTitle + ' · 话题 ' + threadId.slice(-8) : chatTitle;
  const r = db.get<{ id: string; title: string; chat_type: string }>(
    'SELECT id,title,chat_type FROM conversations WHERE connection_id=? AND external_id=?',
    [connectionId, ext],
  );
  const id = r?.id ?? newId('conv');
  if (!r) {
    db.run(
      `INSERT INTO ${db.chatTable('conversations')}(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [id, ownerId, connectionId, ext, title, chat.kind === 'direct' ? 'direct' : 'group', [...title][0] ?? '飞', '#8b6e60', now, now],
    );
  } else if (r.title !== title || (verifiedAudience && r.chat_type !== chat.kind)) {
    db.run(`UPDATE ${db.chatTable('conversations')} SET title=?,chat_type=?,avatar_char=?,updated_at=? WHERE id=?`, [
      title,
      verifiedAudience ? chat.kind : r.chat_type,
      [...title][0] ?? '飞',
      now,
      id,
    ]);
  }
  db.run(
    `INSERT INTO ${db.chatTable('feishu_chat_meta')}(conversation_id,chat_id,thread_id,reply_root_id,chat_title,seen_at,audience_confirmed)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET chat_title=excluded.chat_title, seen_at=excluded.seen_at,
    audience_confirmed=MAX(audience_confirmed,excluded.audience_confirmed),reply_root_id=COALESCE(reply_root_id,excluded.reply_root_id)`,
    [id, chat.id, threadId, rootId, chatTitle, now, verifiedAudience],
  );
  db.run(`INSERT OR IGNORE INTO ${db.chatTable('feishu_scopes')}(connection_id,kind,external_id,conversation_id) VALUES(?,?,?,?)`, [
    connectionId,
    threadId ? 'thread' : 'chat',
    threadId ?? chat.id,
    id,
  ]);
  scheduleChatExpiry(ctx, now);
  if (!r || r.title !== title) ctx.events.record(ownerId, 'conversation.updated', 'conversation', id);
  return id;
}

/** A group-originated reply keeps its local bubble id when Feishu assigns it a topic. */
export function conversationMessages(ctx: AppContext, id: string) {
  if (!chatMeta(ctx, id)?.thread_id) return { where: 'conversation_id=?', params: [id] };
  return {
    where: `(conversation_id=? OR id IN(SELECT message_id FROM ${ctx.db.chatTable('feishu_message_meta')} WHERE topic_conversation_id=?))`,
    params: [id, id],
  };
}
export function recount(ctx: AppContext, id: string) {
  const { db } = ctx;
  const membership = conversationMessages(ctx, id);
  const counts = db.get<{ unread: number; mention: number }>(
    `SELECT COALESCE(SUM(x.unread),0) unread,COALESCE(MAX(x.unread*x.mention),0) mention
    FROM messages m JOIN ${db.chatTable('feishu_message_meta')} x ON x.message_id=m.id WHERE m.conversation_id=?`,
    [id],
  )!;
  db.run(
    `UPDATE ${db.chatTable('conversations')} SET unread_count=?,mentions_me=?,needs_attention=?,last_message_at=(SELECT MAX(sent_at) FROM messages WHERE ${membership.where}) WHERE id=?`,
    [counts.unread, counts.mention, counts.unread > 0, ...membership.params, id],
  );
}

export function ingestFeishuMessage(
  ctx: AppContext,
  ownerId: string,
  connectionId: string,
  selfId: string,
  m: FeishuMessage,
  initialBefore: number,
): void {
  const now = ctx.clock.now();
  if (!ctx.db.chatStorageReady || !m.id || !m.chatId || !Number.isFinite(m.createdAt) || m.createdAt <= now - CHAT_RETENTION) return;
  const { db } = ctx;
  const key = `msg:feishu:${connectionId}:${m.chatId}:${m.id}`;
  const existing = db.get<MessageRow>('SELECT * FROM messages WHERE source_key=?', [key]);
  const prev = existing && messageMeta(ctx, existing.id);
  const mine = m.senderId === selfId && (!m.senderType || m.senderType === 'user');
  const author = mine ? '我' : m.senderName || '飞书成员';
  const fillOldAttachments = prev && prev.attachments_json == null && m.updatedAt === prev.revision && m.attachments?.length;
  const fillAuthorName =
    existing && !m.deleted && !mine && isRawFeishuSenderId(existing.author_name) && !isRawFeishuSenderId(author);
  const unchanged =
    prev && (prev.deleted || (!m.deleted && m.updatedAt <= prev.revision && !fillOldAttachments && !fillAuthorName));
  const isRoot = !m.parentId && (!m.rootId || m.rootId === m.id);
  if (unchanged && (!m.threadId || (prev.topic_conversation_id && (!isRoot || existing?.conversation_id !== prev.topic_conversation_id))))
    return;
  const parent = db.get<{ id: string; title: string; chat_type: string }>(
    'SELECT id,title,chat_type FROM conversations WHERE connection_id=? AND external_id=?',
    [connectionId, m.chatId],
  );
  if (!parent) throw new Error('FEISHU_CHAT_UNDISCOVERED');
  if (
    parent.chat_type === 'direct' &&
    !mine &&
    !isRawFeishuSenderId(m.senderName) &&
    (/^飞书单聊(?: |$)/.test(parent.title) || isRawFeishuSenderId(parent.title))
  ) {
    parent.title = m.senderName;
    db.run(`UPDATE ${db.chatTable('conversations')} SET title=?,avatar_char=?,updated_at=? WHERE id=?`, [
      parent.title,
      [...parent.title][0] ?? '飞',
      now,
      parent.id,
    ]);
    db.run(`UPDATE ${db.chatTable('feishu_chat_meta')} SET chat_title=? WHERE conversation_id=?`, [parent.title, parent.id]);
    ctx.events.record(ownerId, 'conversation.updated', 'conversation', parent.id);
  }
  const topic = m.threadId
    ? rememberChat(
        ctx,
        ownerId,
        connectionId,
        { id: m.chatId, title: parent.title, kind: parent.chat_type === 'direct' ? 'direct' : 'group' },
        m.threadId,
        m.rootId ?? (!m.parentId ? m.id : undefined),
        Boolean(chatMeta(ctx, parent.id)?.audience_confirmed),
      )
    : db.get<{ conversation_id: string }>(
        `SELECT x.conversation_id FROM ${db.chatTable('feishu_chat_meta')} x JOIN conversations c ON c.id=x.conversation_id
        WHERE c.connection_id=? AND x.chat_id=? AND x.reply_root_id=? AND x.thread_id IS NOT NULL`,
        [connectionId, m.chatId, m.id],
      )?.conversation_id;
  const conv = isRoot ? parent.id : (existing?.conversation_id ?? topic ?? parent.id);
  if (topic && m.rootId && m.rootId !== m.id) {
    // A reply can announce the thread before the root gains its own thread_id.
    db.run(
      `UPDATE ${db.chatTable('feishu_message_meta')} SET topic_conversation_id=? WHERE topic_conversation_id IS NULL AND
        message_id IN (SELECT id FROM messages WHERE connection_id=? AND conversation_id=? AND external_id=?)`,
      [topic, connectionId, parent.id, m.rootId],
    );
  }
  if (unchanged && existing) {
    db.run(`UPDATE ${db.chatTable('feishu_message_meta')} SET topic_conversation_id=COALESCE(?,topic_conversation_id) WHERE message_id=?`, [
      topic,
      existing.id,
    ]);
    if (conv !== existing.conversation_id) db.run(`UPDATE ${db.chatTable('messages')} SET conversation_id=? WHERE id=?`, [conv, existing.id]);
    recount(ctx, conv);
    if (topic && topic !== conv) recount(ctx, topic);
    ctx.events.record(ownerId, 'message.received', 'message', existing.id, { conversationId: conv });
    return;
  }
  const id = existing?.id ?? newId('msg');
  const text = m.deleted ? '消息已撤回' : m.text;
  const direction = mine ? 'out' : 'in';
  const unread = m.deleted || mine ? 0 : existing ? (prev?.unread ?? 0) : Number(m.createdAt > initialBefore);
  const mention = m.deleted ? 0 : Number(m.mentions.includes(selfId));
  if (existing) {
    db.run(`UPDATE ${db.chatTable('messages')} SET conversation_id=?,text=?,author_name=?,sent_at=?,updated_at=? WHERE id=?`, [
      conv,
      text,
      author,
      m.createdAt,
      now,
      id,
    ]);
  } else {
    db.run(
      `INSERT INTO ${db.chatTable('messages')}(id,owner_id,conversation_id,connection_id,direction,author_name,text,sent_at,external_id,source_key,status,confirmed_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        ownerId,
        conv,
        connectionId,
        direction,
        author,
        text,
        m.createdAt,
        m.id,
        key,
        mine ? 'sent' : null,
        mine ? m.createdAt : null,
        now,
        now,
      ],
    );
  }
  db.run(
    `INSERT INTO ${db.chatTable('feishu_message_meta')}(message_id,revision,deleted,unread,mention,sender_type,topic_conversation_id,attachments_json) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(message_id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,unread=excluded.unread,mention=excluded.mention,sender_type=excluded.sender_type,attachments_json=excluded.attachments_json,topic_conversation_id=COALESCE(excluded.topic_conversation_id,topic_conversation_id)`,
    [id, m.updatedAt, m.deleted, unread, mention, m.senderType, topic ?? null, JSON.stringify(m.deleted ? [] : m.attachments ?? [])],
  );
  if (prev?.mention && !mention) retractPendingMention(ctx, ownerId, key);
  if (mention && !prev?.mention && !mine && m.senderId && existing?.direction !== 'out') {
    // A first observation proves creation time only. A previously observed unmentioned
    // revision lets us attribute the new mention to an edit after rollout or rebind.
    const mentionedAt = prev ? m.updatedAt : m.createdAt;
    const eligible = mentionedAt > initialBefore && db.get(
      `SELECT 1 FROM connections c JOIN schema_migrations s ON s.id='015_priority_inbox'
       WHERE c.id=? AND c.owner_id=? AND c.adapter='feishu-user' AND c.is_demo=0 AND c.status='ok' AND c.can_read=1
       AND CASE WHEN ?='group' THEN json_extract(c.config,'$.groupRead') ELSE json_extract(c.config,'$.directRead') END
       AND max(s.applied_at, coalesce(json_extract(c.config,'$.inboxSince'),0)) < ?`,
      [connectionId, ownerId, parent.chat_type, mentionedAt],
    );
    if (eligible) {
      upsertInboxItem(ctx, ownerId, { type: 'message', id }, {
        title: '飞书消息 · @我', subtitle: '消息 · 飞书', bodyPreview: '打开原会话查看。', receivedAt: mentionedAt,
      });
    }
  }
  if (m.deleted) ctx.search.remove(ownerId, 'message', id);
  else ctx.search.upsert(ownerId, 'message', id, parent.title + ' · ' + author, text);
  const storedConv = conv;
  db.run(`UPDATE ${db.chatTable('feishu_chat_meta')} SET seen_at=MAX(seen_at,?) WHERE conversation_id=?`, [m.createdAt, storedConv]);
  scheduleChatExpiry(ctx, m.createdAt);
  recount(ctx, storedConv);
  if (topic && topic !== conv) recount(ctx, topic);
  ctx.events.record(ownerId, 'message.received', 'message', id, {
    conversationId: storedConv,
    connectionId,
    direction,
    chatType: parent.chat_type,
    sentAt: m.createdAt,
    newIncoming: !existing && !m.deleted && !!selfId && !!m.senderId && m.senderId !== selfId
      && (!m.senderType || m.senderType === 'user') && m.createdAt > initialBefore,
  });
}

/** A quote is always resolved against the authenticated owner's local provider record. */
export function resolveReply(ctx: AppContext, ownerId: string, convId: string, replyId: string | null | undefined) {
  if (!replyId) return null;
  const membership = conversationMessages(ctx, convId);
  const target = ctx.db.get<MessageRow>(`SELECT * FROM messages WHERE id=? AND owner_id=? AND ${membership.where}`, [
    replyId,
    ownerId,
    ...membership.params,
  ]);
  const group = ctx.db.get("SELECT 1 FROM conversations WHERE id=? AND chat_type='group'", [convId]);
  if (!group || !target?.external_id || !chatMeta(ctx, convId) || messageMeta(ctx, replyId)?.deleted)
    throw new AppError(409, 'REPLY_TARGET_UNAVAILABLE', '这条原消息已不可回复');
  return target.external_id;
}

export function feishuCoverage(ctx: AppContext, connectionId: string) {
  if (!ctx.db.chatStorageReady) return null;
  const rows = ctx.db.all<{
    kind: string;
    external_id: string;
    conversation_id: string | null;
    title: string | null;
    last_success: number | null;
    error: string | null;
  }>(
    `SELECT s.*,c.title FROM ${ctx.db.chatTable('feishu_scopes')} s LEFT JOIN conversations c ON c.id=s.conversation_id
     WHERE s.connection_id=? ORDER BY s.kind,s.external_id`,
    [connectionId],
  );
  if (!rows.length) return null;
  const kept = rows.filter((row) => row.last_success !== null && !row.error).length;
  const labels: Record<string, string> = {
    p2p_retry: '单聊消息补取',
    group_retry: '群聊消息补取',
    p2p_recent: '单聊增量',
    group_recent: '群聊增量',
    list_sweep: '全部会话列表',
    list_recent: '最近活跃会话',
    p2p: '单聊消息搜索',
    group: '群聊消息搜索',
    audit: '历史消息核对',
  };
  return {
    total: rows.length,
    ok: kept,
    label: `${kept}/${rows.length} 个范围已同步`,
    failed: rows
      .filter((row) => row.error)
      .map((row) => ({
        scopeKey: row.conversation_id ?? row.kind,
        label: row.title ?? labels[row.kind] ?? '会话历史',
        lastSuccessAt: toBjIsoOrNull(row.last_success),
        lastErrorCode: row.error,
      })),
  };
}

/** Index-ordered probes see writes committed by another worker as well as local writes. */
function nextChatExpiry(ctx: AppContext): number {
  const { db } = ctx;
  if (!db.chatStorageReady) return Infinity;
  const metadata = db.chatTable('feishu_chat_meta');
  const row = db.get<{ stamp: number | null }>(`SELECT min(stamp) stamp FROM (
    SELECT (SELECT m.sent_at FROM messages m JOIN ${metadata} x ON x.conversation_id=m.conversation_id ORDER BY m.sent_at LIMIT 1) stamp
    UNION ALL SELECT (SELECT d.updated_at FROM drafts d JOIN ${metadata} x ON x.conversation_id=d.conversation_id
      WHERE d.text<>'' OR x.draft_reply_id IS NOT NULL ORDER BY d.updated_at LIMIT 1)
    UNION ALL SELECT MIN(expires_at)-${CHAT_RETENTION} FROM ${db.chatTable('feishu_message_gaps')}
    UNION ALL SELECT MIN(expires_at)-${CHAT_RETENTION} FROM ${db.chatTable('feishu_gap_overflow')}
    UNION ALL SELECT (SELECT seen_at FROM ${metadata} WHERE seen_at>0 ORDER BY seen_at LIMIT 1))`);
  return row?.stamp == null ? Infinity : row.stamp + CHAT_RETENTION;
}

const expiryWorkers = new WeakMap<AppContext, (deadline: number) => void>();
export function scheduleChatExpiry(ctx: AppContext, stamp: number) {
  const arm = expiryWorkers.get(ctx);
  if (arm) ctx.db.afterCommit(() => arm(stamp + CHAT_RETENTION));
}

export function startChatRetention(ctx: AppContext): () => void {
  let timer: NodeJS.Timeout | undefined;
  let scheduled = Infinity;
  function arm(deadline: number) {
    if (deadline >= scheduled) return;
    if (timer) clearTimeout(timer);
    scheduled = deadline;
    timer = setTimeout(
      () => {
        scheduled = Infinity;
        try {
          expireFeishuChat(ctx);
          arm(nextChatExpiry(ctx));
        } catch {
          ctx.log.warn('private chat expiry deferred');
          arm(ctx.clock.now() + 1000);
        }
      },
      Math.max(1, Math.min(deadline - ctx.clock.now(), 2_147_483_647)),
    );
    timer.unref();
  }
  expiryWorkers.set(ctx, arm);
  expireFeishuChat(ctx);
  arm(nextChatExpiry(ctx));
  return () => {
    expiryWorkers.delete(ctx);
    if (timer) clearTimeout(timer);
  };
}

export function expireFeishuChat(ctx: AppContext): void {
  if (!ctx.db.chatStorageReady) return;
  const { db } = ctx;
  const next = nextChatExpiry(ctx);
  if (next > ctx.clock.now()) {
    expiryWorkers.get(ctx)?.(next);
    return;
  }
  const cutoff = ctx.clock.now() - CHAT_RETENTION;
  db.tx(() => {
    db.run(`DELETE FROM ${db.chatTable('feishu_message_gaps')} WHERE expires_at<=?`, [ctx.clock.now()]);
    db.run(`DELETE FROM ${db.chatTable('feishu_gap_overflow')} WHERE expires_at<=?`, [ctx.clock.now()]);
    const expired = db.all<{ id: string; owner_id: string; source_key: string | null; conversation_id: string; topic_conversation_id: string | null }>(
      `SELECT m.id,m.owner_id,m.source_key,m.conversation_id,x.topic_conversation_id FROM messages m
      LEFT JOIN ${db.chatTable('feishu_message_meta')} x ON x.message_id=m.id JOIN ${db.chatTable('feishu_chat_meta')} c ON c.conversation_id=m.conversation_id WHERE m.sent_at<=?`,
      [cutoff],
    );
    for (const m of expired) {
      if (m.source_key) retractPendingMention(ctx, m.owner_id, m.source_key);
      ctx.search.remove(m.owner_id, 'message', m.id);
      db.run(`DELETE FROM ${db.chatTable('messages')} WHERE id=?`, [m.id]);
    }
    for (const id of new Set(
      expired.flatMap((m) => (m.topic_conversation_id ? [m.conversation_id, m.topic_conversation_id] : [m.conversation_id])),
    ))
      recount(ctx, id);
    // A younger draft keeps its intended target if the underlying original expires.
    // resolveReply then requires the owner to explicitly choose a different destination.
    const drafts = db.all<{ conversation_id: string; owner_id: string }>(
      `SELECT d.conversation_id,d.owner_id FROM drafts d
      JOIN ${db.chatTable('feishu_chat_meta')} x ON x.conversation_id=d.conversation_id
      WHERE d.updated_at<=? AND (d.text<>'' OR x.draft_reply_id IS NOT NULL)`,
      [cutoff],
    );
    for (const d of drafts) {
      db.run(`UPDATE ${db.chatTable('drafts')} SET text='',version=version+1,updated_at=? WHERE conversation_id=?`, [
        ctx.clock.now(),
        d.conversation_id,
      ]);
      db.run(`UPDATE ${db.chatTable('feishu_chat_meta')} SET draft_reply_id=NULL WHERE conversation_id=?`, [d.conversation_id]);
      ctx.events.record(d.owner_id, 'draft.updated', 'conversation', d.conversation_id, { reason: 'expired' });
    }
    for (const m of new Map(expired.map((row) => [row.conversation_id, row])).values()) {
      ctx.events.record(m.owner_id, 'message.status', 'message', m.id, { conversationId: m.conversation_id, status: 'expired' });
    }
    // A former direct contact's display name can come from chat search. Remove stale
    // labels too, retaining only non-content identifiers and monotonic draft versions.
    const stale = db.all<{ id: string; connection_id: string; chat_type: string; chat_id: string }>(
      `SELECT c.id,c.connection_id,c.chat_type,x.chat_id FROM conversations c
      JOIN ${db.chatTable('feishu_chat_meta')} x ON x.conversation_id=c.id WHERE x.seen_at>0 AND x.seen_at<=?
       `,
      [cutoff],
    );
    for (const c of stale) {
      const title = c.chat_type === 'direct' ? '飞书单聊' : '飞书群聊';
      db.run(`UPDATE ${db.chatTable('conversations')} SET title=?,avatar_char='飞' WHERE id=?`, [title, c.id]);
      db.run(`UPDATE ${db.chatTable('feishu_chat_meta')} SET chat_title=?,seen_at=0 WHERE conversation_id=?`, [title, c.id]);
      db.run(`DELETE FROM ${db.chatTable('chat_avatars')} WHERE connection_id=? AND entity_key=?`, [
        c.connection_id,
        'feishu:chat:' + c.chat_id,
      ]);
    }
  });
}
