import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import type { ConnectionRow } from '../connections/repo.js';
import type { ConversationRow, MessageRow } from '../messaging/service.js';
import { edgeHub, type InboundItem } from './service.js';
import {
  AVATAR_LIFETIME_MS,
  chatAvatarFresh,
  chatAvatarId,
  decodeRasterBytes,
  invalidMediaImage,
  storeBlob,
  upsertChatAvatar,
} from './chat-media-store.js';
import type { AvatarJobTarget, AvatarUpload, MediaRef, MediaUpload, Part, ViewPart } from './media-schema.js';
import { MAX_MEDIA_BYTES, QqId } from './media-schema.js';

interface MediaMessage {
  sender_id: string | null;
  verified: number;
  parts: string | null;
}
type Target = z.infer<typeof MediaRef>;
type MediaJob = Target & { imageIndexes?: number[] };
type AvatarJob = z.infer<typeof AvatarJobTarget>;
type Upload = z.infer<typeof MediaUpload>;
type DirectAvatarUpload = z.infer<typeof AvatarUpload>;
const mediaUrl = (id: string) => '/v1/chat/media/' + id;
const queueDelay = 90_000;
const avatarLifetime = AVATAR_LIFETIME_MS;
const maxAttempts = 5;

function meta(ctx: AppContext, id: string) {
  return ctx.db.get<MediaMessage>(
    'SELECT sender_id,parts,verified FROM chat_data.qq_media_messages WHERE message_id=?',
    [id],
  );
}

function allowed(ctx: AppContext, conn: ConnectionRow) {
  return (
    ctx.db.chatStorageReady &&
    conn.provider === 'qq' &&
    conn.adapter === 'edge' &&
    !conn.is_demo &&
    conn.can_read === 1 &&
    conn.status !== 'disconnected' &&
    !JSON.parse(conn.config).qqAccountRole
  );
}

function originalMessage(ctx: AppContext, conn: ConnectionRow, target: Target) {
  return ctx.db.get<MessageRow>(
    `SELECT m.* FROM chat_data.conversations c JOIN chat_data.messages m ON m.conversation_id=c.id
    WHERE c.connection_id=? AND c.owner_id=? AND c.chat_type=? AND c.external_id=?
    AND m.owner_id=c.owner_id AND m.connection_id=c.connection_id AND m.external_id=?`,
    [conn.id, conn.owner_id, target.chatType, target.conversationExternalId, target.messageExternalId],
  );
}

function requireOriginal(ctx: AppContext, conn: ConnectionRow, target: Target) {
  const row = originalMessage(ctx, conn, target);
  if (!row) throw Errors.notFound('原消息');
  return row;
}

function notify(ctx: AppContext, row: MessageRow, mediaKind?: 'image') {
  ctx.events.record(row.owner_id, 'message.status', 'message', row.id, {
    conversationId: row.conversation_id,
    status: row.status,
    reason: 'media',
    ...(mediaKind ? { mediaKind } : {}),
  });
}

export function mediaInputConflict(ctx: AppContext, conn: ConnectionRow, item: InboundItem, account: string) {
  if (!QqId.safeParse(item.conversation.externalId).success) return true;
  if (
    item.senderId &&
    ((item.senderId === account) !== (item.direction === 'out') ||
      (item.direction === 'in' &&
        item.conversation.chatType === 'direct' &&
        item.conversation.externalId !== item.senderId))
  )
    return true;
  const flattened = item.parts
    ?.map((p) => (p.type === 'image' ? '[图片]' : p.text))
    .join('')
    .trim();
  if (item.parts && flattened !== item.text.trim()) return true;
  const prior = originalMessage(ctx, conn, {
    chatType: item.conversation.chatType,
    conversationExternalId: item.conversation.externalId,
    messageExternalId: item.externalId,
  });
  if (!prior) return false;
  const stored = meta(ctx, prior.id);
  return (
    prior.direction !== item.direction ||
    prior.text !== item.text ||
    !!(stored?.sender_id && item.senderId && stored.sender_id !== item.senderId) ||
    !!(stored?.verified && stored.parts && item.parts && stored.parts !== JSON.stringify(item.parts))
  );
}

function initializeParts(ctx: AppContext, id: string, parts: Part[]) {
  for (const part of parts) {
    if (part.type === 'image')
      ctx.db.run(
        `INSERT INTO chat_data.qq_media_images (id,message_id,part_index) VALUES (?,?,?)
      ON CONFLICT(message_id,part_index) DO NOTHING`,
        [newId('img'), id, part.index],
      );
  }
}

export function replayMedia(ctx: AppContext, conn: ConnectionRow, item: InboundItem) {
  const row = originalMessage(ctx, conn, {
    chatType: item.conversation.chatType,
    conversationExternalId: item.conversation.externalId,
    messageExternalId: item.externalId,
  });
  if (!row || !eligibleLegacy(ctx, conn, row)) return false;
  const before = meta(ctx, row.id);
  rememberMedia(ctx, conn, row.id, item);
  if ((item.parts && !before?.verified) || (item.senderId && !before?.sender_id)) notify(ctx, row);
  return true;
}

export function rememberMedia(ctx: AppContext, conn: ConnectionRow, id: string, item: InboundItem) {
  const prior = meta(ctx, id);
  if (prior && (!item.senderId || prior.sender_id) && (!item.parts || prior.verified)) return;
  const parts = item.parts ?? (!prior ? legacyParts(item.text) : undefined);
  // A legacy marker is only a guess. Replace inferred slots when the platform confirms the original segments.
  if (prior && !prior.verified && item.parts)
    ctx.db.run('DELETE FROM chat_data.qq_media_images WHERE message_id=?', [id]);
  ctx.db.run(
    `INSERT INTO chat_data.qq_media_messages(message_id,connection_id,sender_id,parts,verified,next_attempt)
    VALUES (?,?,?,?,?,0) ON CONFLICT(message_id) DO UPDATE SET sender_id=coalesce(excluded.sender_id,sender_id),
    parts=coalesce(excluded.parts,parts),verified=max(verified,excluded.verified),next_attempt=coalesce(next_attempt,0)`,
    [id, conn.id, item.senderId, parts && JSON.stringify(parts), Boolean(item.parts)],
  );
  if (parts) initializeParts(ctx, id, parts);
  finishIfComplete(ctx, conn.id, id);
}

function avatarId(ctx: AppContext, connId: string, sender: string) {
  return ctx.db.get<{ id: string }>(
    'SELECT id FROM chat_data.qq_media_avatars WHERE connection_id=? AND sender_id=?',
    [connId, sender],
  )?.id;
}

function feishuChatExternalId(externalId: string): string {
  if (!externalId.startsWith('[')) return externalId;
  try {
    const parsed = JSON.parse(externalId);
    if (Array.isArray(parsed) && typeof parsed[0] === 'string' && parsed[0]) return parsed[0];
  } catch { /* fall through */ }
  return externalId;
}

export function conversationAvatar(ctx: AppContext, conn: ConnectionRow, c: ConversationRow) {
  if (!ctx.db.chatStorageReady || conn.is_demo || conn.can_read !== 1 || conn.status === 'disconnected') return;
  if (conn.provider === 'qq') {
    if (!allowed(ctx, conn)) return;
    if (c.chat_type === 'direct') {
      const id = avatarId(ctx, conn.id, c.external_id) ?? chatAvatarId(ctx, conn.id, 'qq:user:' + c.external_id);
      return id && mediaUrl(id) + '?size=thumb';
    }
    if (c.chat_type === 'group') {
      const id = chatAvatarId(ctx, conn.id, 'qq:group:' + c.external_id);
      return id && mediaUrl(id) + '?size=thumb';
    }
    return;
  }
  if (conn.provider === 'feishu') {
    const id = chatAvatarId(ctx, conn.id, 'feishu:chat:' + feishuChatExternalId(c.external_id));
    return id && mediaUrl(id) + '?size=thumb';
  }
  if (conn.provider === 'wechat') {
    const id = chatAvatarId(ctx, conn.id, 'wechat:peer:' + c.external_id);
    return id && mediaUrl(id) + '?size=thumb';
  }
}

function legacyParts(text: string): Part[] | undefined {
  if (!text.includes('[图片]')) return;
  const parts: Part[] = [];
  let index = 0;
  for (const word of text.split(/(\[图片\])/)) {
    if (word === '[图片]') {
      if (index >= 32) return;
      parts.push({ type: 'image', index: index++ });
    } else if (word) parts.push({ type: 'text', text: word });
  }
  return parts;
}

function eligibleLegacy(ctx: AppContext, conn: ConnectionRow, m: MessageRow) {
  const bound = ctx.db.get<{ bound_at: number }>(
    'SELECT bound_at FROM chat_data.qq_recovery_accounts WHERE connection_id=?',
    [conn.id],
  );
  return !!m.external_id && !!bound && m.sent_at >= Math.max(conn.created_at, bound.bound_at);
}

function ensureLegacy(ctx: AppContext, conn: ConnectionRow, row: MessageRow) {
  if (meta(ctx, row.id)) return;
  const parts = legacyParts(row.text);
  if (!parts || !eligibleLegacy(ctx, conn, row)) throw Errors.notFound('原图片');
  ctx.db.run(
    'INSERT INTO chat_data.qq_media_messages(message_id,connection_id,parts,next_attempt) VALUES (?,?,?,0)',
    [row.id, conn.id, JSON.stringify(parts)],
  );
  initializeParts(ctx, row.id, parts);
}

type MessageMediaView = { parts?: z.infer<typeof ViewPart>[]; authorAvatarUrl?: string };
type ImageSlot = {
  message_id: string; id: string; part_index: number; hash: string | null; unavailable: number;
  width: number | null; height: number | null;
};

export function messageMediaPage(ctx: AppContext, conn: ConnectionRow, rows: MessageRow[], conv?: ConversationRow) {
  const result = new Map<string, MessageMediaView>();
  if (!rows.length || !allowed(ctx, conn)) return result;
  const ids = JSON.stringify(rows.map(row => row.id));
  const metadata = ctx.db.all<{ message_id: string; parts: string | null; avatar: string | null }>(
    `SELECT q.message_id,q.parts,a.id AS avatar FROM chat_data.qq_media_messages q
     LEFT JOIN chat_data.qq_media_avatars a ON a.connection_id=q.connection_id AND a.sender_id=q.sender_id
     WHERE q.connection_id=? AND q.message_id IN (SELECT value FROM json_each(?))`, [conn.id, ids],
  );
  const byMessage = new Map(metadata.map(m => [m.message_id, m]));
  const slots = ctx.db.all<ImageSlot>(
    `SELECT i.message_id,i.id,i.part_index,i.hash,i.unavailable,d.width,d.height FROM chat_data.qq_media_images i
     LEFT JOIN chat_data.qq_media_dimensions d ON d.hash=i.hash
     WHERE i.message_id IN (SELECT value FROM json_each(?))`, [ids],
  );
  const images = new Map<string, Map<number, ImageSlot>>();
  for (const slot of slots) {
    let indexes = images.get(slot.message_id);
    if (!indexes) images.set(slot.message_id, (indexes = new Map()));
    indexes.set(slot.part_index, slot);
  }
  const needsLegacy = rows.some(row => !byMessage.get(row.id)?.parts && row.text.includes('[图片]'));
  const bound = needsLegacy && ctx.db.get<{ bound_at: number }>(
    'SELECT bound_at FROM chat_data.qq_recovery_accounts WHERE connection_id=?', [conn.id],
  );
  let directFallback: string | undefined | null = null;
  let selfFallback: string | undefined | null = null;
  for (const row of rows) {
    const stored = byMessage.get(row.id);
    const layout: Part[] | undefined = stored?.parts ? JSON.parse(stored.parts)
      : bound && row.external_id && row.sent_at >= Math.max(conn.created_at, bound.bound_at) ? legacyParts(row.text) : undefined;
    const parts = layout?.map((p): z.infer<typeof ViewPart> => {
      if (p.type === 'text') return p;
      const slot = images.get(row.id)?.get(p.index);
      if (!slot?.hash) return { ...p, status: !slot || slot.unavailable ? 'unavailable' : 'pending' };
      return { ...p, status: 'ready', url: mediaUrl(slot.id), thumbnailUrl: mediaUrl(slot.id) + '?size=thumb',
        width: slot.width ?? undefined, height: slot.height ?? undefined };
    });
    let authorAvatarUrl = stored?.avatar ? mediaUrl(stored.avatar) + '?size=thumb' : undefined;
    if (!authorAvatarUrl) {
      if (row.direction === 'out') {
        if (selfFallback === null) {
          const id = chatAvatarId(ctx, conn.id, 'qq:self');
          selfFallback = id ? mediaUrl(id) + '?size=thumb' : undefined;
        }
        authorAvatarUrl = selfFallback;
      } else if (conv?.chat_type === 'direct') {
        if (directFallback === null) directFallback = conversationAvatar(ctx, conn, conv);
        authorAvatarUrl = directFallback;
      }
    }
    result.set(row.id, { parts, authorAvatarUrl });
  }
  return result;
}

export function messageMedia(ctx: AppContext, conn: ConnectionRow, row: MessageRow, conv?: ConversationRow): MessageMediaView {
  return messageMediaPage(ctx, conn, [row], conv).get(row.id) ?? {};
}

// Viewport interest expires independently on each device. Only opaque workbench message IDs live here.
type Viewport = { connectionId: string; ids: string[]; expires: number };
const visibleMedia = new WeakMap<AppContext, Map<string, Viewport>>();

export function prioritizeVisibleMedia(ctx: AppContext, ownerId: string, conversationId: string, ids: string[], sessionId: string) {
  let views = visibleMedia.get(ctx);
  if (!views) visibleMedia.set(ctx, (views = new Map()));
  views.delete(sessionId);
  if (!ids.length || !ctx.db.chatStorageReady) return false;
  const conn = ctx.db.get<ConnectionRow>(
    `SELECT c.* FROM connections c JOIN chat_data.conversations v ON v.connection_id=c.id AND v.owner_id=c.owner_id
     WHERE c.owner_id=? AND v.id=?`, [ownerId, conversationId],
  );
  if (!conn || !allowed(ctx, conn)) return false;
  const unqueued = ctx.db.all<MessageRow>(
    `SELECT m.* FROM chat_data.messages m WHERE m.conversation_id=? AND m.connection_id=? AND m.owner_id=?
     AND m.id IN (SELECT value FROM json_each(?)) AND instr(m.text,'[图片]')>0
     AND NOT EXISTS (SELECT 1 FROM chat_data.qq_media_messages q WHERE q.message_id=m.id)`,
    [conversationId, conn.id, ownerId, JSON.stringify(ids)],
  );
  if (unqueued.length) {
    ctx.db.tx(() => {
      for (const row of unqueued) {
        if (eligibleLegacy(ctx, conn, row) && legacyParts(row.text)) ensureLegacy(ctx, conn, row);
      }
    });
  }
  const pending = ctx.db.all<{ id: string }>(
    `SELECT m.id FROM chat_data.messages m WHERE m.conversation_id=? AND m.connection_id=? AND m.owner_id=?
     AND m.id IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM chat_data.qq_media_images i
     WHERE i.message_id=m.id AND i.hash IS NULL AND i.unavailable=0)`,
    [conversationId, conn.id, ownerId, JSON.stringify(ids)],
  );
  if (!pending.length) return false;
  for (const [id, view] of views) if (view.expires <= Date.now()) views.delete(id);
  views.set(sessionId, { connectionId: conn.id, ids: pending.map(row => row.id), expires: Date.now() + 15_000 });
  edgeHub(ctx).notifyEdge('media/' + conn.id);
  return true;
}

function finishIfComplete(ctx: AppContext, connId: string, messageId: string) {
  ctx.db.run(
    `UPDATE chat_data.qq_media_messages AS m SET next_attempt=NULL WHERE connection_id=? AND message_id=?
    AND ((sender_id IS NULL AND (verified=1 OR parts IS NOT NULL)) OR EXISTS (SELECT 1 FROM chat_data.qq_media_avatars a WHERE a.connection_id=m.connection_id AND a.sender_id=m.sender_id AND a.checked_at>?))
    AND NOT EXISTS (SELECT 1 FROM chat_data.qq_media_images i WHERE i.message_id=m.message_id AND i.hash IS NULL AND i.unavailable=0)`,
    [connId, messageId, Date.now() - avatarLifetime],
  );
}

function markMissing(ctx: AppContext, row: MessageRow) {
  ctx.db.run('UPDATE chat_data.qq_media_messages SET next_attempt=NULL WHERE message_id=?', [row.id]);
  if (
    ctx.db.run(
      'UPDATE chat_data.qq_media_images SET unavailable=1 WHERE message_id=? AND hash IS NULL AND unavailable=0',
      [row.id],
    ).changes
  )
    notify(ctx, row, 'image');
}

export function unavailable(ctx: AppContext, conn: ConnectionRow, target: Target) {
  ctx.db.tx(() => {
    const row = requireOriginal(ctx, conn, target);
    ensureLegacy(ctx, conn, row);
    markMissing(ctx, row);
  });
  return { ok: true as const };
}

export function mediaJobs(ctx: AppContext, conn: ConnectionRow, visibleOnly = false, accountId?: string) {
  const now = Date.now();
  const views = Array.from(visibleMedia.get(ctx)?.values() ?? []);
  const ids = JSON.stringify([...new Set(views.filter(v => v.connectionId === conn.id && v.expires > now)
    .flatMap(v => v.ids))].slice(-120));
  if (visibleOnly && ids === '[]') return { jobs: [], visible: [] };
  return ctx.db.tx(() => {
    const visible = ids === '[]' ? [] : ctx.db.all<Target>(
      `SELECT c.chat_type AS chatType,c.external_id AS conversationExternalId,m.external_id AS messageExternalId
       FROM chat_data.messages m JOIN chat_data.conversations c ON c.id=m.conversation_id
       WHERE m.id IN (SELECT value FROM json_each(?)) AND m.owner_id=? AND m.connection_id=?
       AND c.owner_id=m.owner_id AND c.connection_id=m.connection_id AND EXISTS (
         SELECT 1 FROM chat_data.qq_media_images i WHERE i.message_id=m.id AND i.hash IS NULL AND i.unavailable=0)`,
      [ids, conn.owner_id, conn.id],
    );
    // Only scan the newest 512 messages within seven days. Explicit retries can reach older bound rows.
    const recent = visibleOnly ? [] : ctx.db.all<MessageRow & { peer: string; chat_type: string; image: number }>(
      `WITH recent AS (
        SELECT m.*, c.external_id AS peer, c.chat_type, instr(m.text,'[图片]')>0 AS image
        FROM (SELECT * FROM chat_data.messages WHERE connection_id=? AND sent_at>=?
          ORDER BY sent_at DESC LIMIT 512) m
        JOIN chat_data.conversations c ON c.id=m.conversation_id AND c.connection_id=m.connection_id AND c.owner_id=m.owner_id
        WHERE m.external_id IS NOT NULL AND m.text<>(m.author_name || ' 撤回了一条消息') AND m.text<>'你撤回了一条消息'
      ), ranked AS (
        SELECT *,row_number() OVER(PARTITION BY conversation_id,direction,image ORDER BY sent_at DESC,id DESC) AS recency FROM recent
      )
      SELECT * FROM ranked m WHERE (m.image=1 OR (m.direction='in' AND
        ((m.chat_type='direct' AND m.recency=1 AND NOT EXISTS (SELECT 1 FROM chat_data.qq_media_avatars a
           WHERE a.connection_id=m.connection_id AND a.sender_id=m.peer AND a.checked_at>?))
         OR (m.chat_type='group' AND m.recency<=3))))
        AND NOT EXISTS (SELECT 1 FROM chat_data.qq_media_messages q WHERE q.message_id=m.id)
        ORDER BY m.image DESC,m.sent_at DESC LIMIT 8`,
      [conn.id, now - 7 * 86_400_000, now - avatarLifetime],
    );
    for (const row of recent) {
      if (!eligibleLegacy(ctx, conn, row) || !QqId.safeParse(row.peer).success) continue;
      if (row.image) {
        if (legacyParts(row.text)) ensureLegacy(ctx, conn, row);
      } else {
        // Sender remains unknown until the edge verifies the exact retained platform message.
        ctx.db.run(
          'INSERT INTO chat_data.qq_media_messages(message_id,connection_id,next_attempt) VALUES(?,?,0)',
          [row.id, conn.id],
        );
      }
    }
    if (!visibleOnly && recent.length < 8) {
      // Backfill older [图片] messages (beyond the newest 512 rows, up to 30 days) incrementally.
      const olderImages = ctx.db.all<MessageRow & { peer: string }>(
        `SELECT m.*, c.external_id AS peer FROM chat_data.messages m
         JOIN chat_data.conversations c ON c.id=m.conversation_id AND c.connection_id=m.connection_id AND c.owner_id=m.owner_id
         WHERE m.connection_id=? AND m.owner_id=? AND m.sent_at>=? AND m.external_id IS NOT NULL
         AND instr(m.text,'[图片]')>0
         AND m.text<>(m.author_name || ' 撤回了一条消息') AND m.text<>'你撤回了一条消息'
         AND NOT EXISTS (SELECT 1 FROM chat_data.qq_media_messages q WHERE q.message_id=m.id)
         ORDER BY m.sent_at DESC LIMIT ?`,
        [conn.id, conn.owner_id, now - 30 * 86_400_000, 8 - recent.length],
      );
      for (const row of olderImages) {
        if (!eligibleLegacy(ctx, conn, row) || !QqId.safeParse(row.peer).success) continue;
        if (legacyParts(row.text)) ensureLegacy(ctx, conn, row);
      }
    }
    type Candidate = MessageRow & Target & { attempts: number; verified: number; parts: string | null };
    const candidates = `SELECT m.*,c.chat_type AS chatType,c.external_id AS conversationExternalId,
      m.external_id AS messageExternalId,q.attempts,q.verified,q.parts
      FROM chat_data.qq_media_messages q JOIN chat_data.messages m ON m.id=q.message_id JOIN chat_data.conversations c ON c.id=m.conversation_id
      WHERE q.connection_id=? AND q.next_attempt<=? AND m.owner_id=? AND m.connection_id=q.connection_id
      AND c.owner_id=m.owner_id AND c.connection_id=m.connection_id`;
    const params = [conn.id, now, conn.owner_id];
    const work = ctx.db.all<Candidate>(
      candidates + (visibleOnly ? ' AND m.id IN (SELECT value FROM json_each(?))' : '') +
      ` ORDER BY EXISTS (SELECT 1 FROM chat_data.qq_media_images i WHERE i.message_id=m.id AND i.hash IS NULL AND i.unavailable=0) DESC,
        q.next_attempt,m.sent_at DESC LIMIT 8`,
      [...params, ...(visibleOnly ? [ids] : [])],
    );
    if (!visibleOnly && work.length === 8) {
      // Give an old image or avatar a lease even while fresh messages keep arriving.
      const oldest = ctx.db.get<Candidate>(candidates + ' ORDER BY m.sent_at,m.id LIMIT 1', params);
      if (oldest && !work.some(row => row.id === oldest.id)) work[7] = oldest;
    }
    const jobs: MediaJob[] = [];
    for (const row of work) {
      finishIfComplete(ctx, conn.id, row.id);
      if (
        !ctx.db.get('SELECT 1 FROM chat_data.qq_media_messages WHERE message_id=? AND next_attempt IS NOT NULL', [
          row.id,
        ])
      )
        continue;
      if (row.attempts >= maxAttempts) {
        markMissing(ctx, row);
        continue;
      }
      ctx.db.run('UPDATE chat_data.qq_media_messages SET attempts=attempts+1,next_attempt=? WHERE message_id=?', [
        now + queueDelay * 2 ** row.attempts,
        row.id,
      ]);
      const imageIndexes =
        row.verified || row.parts === null
          ? ctx.db
              .all<{ part_index: number }>(
                `SELECT part_index FROM chat_data.qq_media_images
          WHERE message_id=? AND hash IS NULL AND unavailable=0 ORDER BY part_index`,
                [row.id],
              )
              .map((slot) => slot.part_index)
          : undefined;
      jobs.push({
        imageIndexes,
        chatType: row.chatType,
        conversationExternalId: row.conversationExternalId,
        messageExternalId: row.messageExternalId,
      });
    }
    const avatars: AvatarJob[] = [];
    if (!visibleOnly) {
      const seenAvatars = new Set<string>();
      const pushAvatar = (kind: 'group' | 'user' | 'self', targetId: string) => {
        if (avatars.length >= 16 || !QqId.safeParse(targetId).success) return;
        const key = `${kind}:${targetId}`;
        if (seenAvatars.has(key)) return;
        seenAvatars.add(key);
        avatars.push({ kind, targetId });
      };
      if (accountId && !chatAvatarFresh(ctx, conn.id, 'qq:self', now)) {
        pushAvatar('self', accountId);
      }
      const staleGroups = ctx.db.all<{ external_id: string }>(
        `SELECT c.external_id FROM chat_data.conversations c
         WHERE c.connection_id=? AND c.owner_id=? AND c.chat_type='group'
         AND NOT EXISTS (
           SELECT 1 FROM chat_data.chat_avatars a
           WHERE a.connection_id=c.connection_id AND a.entity_key=('qq:group:' || c.external_id) AND a.checked_at>?
         )
         ORDER BY c.last_message_at DESC LIMIT 8`,
        [conn.id, conn.owner_id, now - avatarLifetime],
      );
      for (const row of staleGroups) pushAvatar('group', row.external_id);
      const staleDirects = ctx.db.all<{ external_id: string }>(
        `SELECT c.external_id FROM chat_data.conversations c
         WHERE c.connection_id=? AND c.owner_id=? AND c.chat_type='direct'
         AND NOT EXISTS (
           SELECT 1 FROM chat_data.qq_media_avatars a
           WHERE a.connection_id=c.connection_id AND a.sender_id=c.external_id AND a.checked_at>?
         )
         ORDER BY c.last_message_at DESC LIMIT 8`,
        [conn.id, conn.owner_id, now - avatarLifetime],
      );
      for (const row of staleDirects) pushAvatar('user', row.external_id);
      const staleSenders = ctx.db.all<{ sender_id: string }>(
        `SELECT DISTINCT q.sender_id FROM chat_data.qq_media_messages q
         WHERE q.connection_id=? AND q.sender_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM chat_data.qq_media_avatars a
           WHERE a.connection_id=q.connection_id AND a.sender_id=q.sender_id AND a.checked_at>?
         )
         LIMIT 8`,
        [conn.id, now - avatarLifetime],
      );
      for (const row of staleSenders) pushAvatar('user', row.sender_id);
    }
    return { jobs, visible, ...(avatars.length ? { avatars } : {}) };
  });
}

export function retryMedia(ctx: AppContext, conn: ConnectionRow, row: MessageRow, index: number) {
  if (!allowed(ctx, conn)) throw new AppError(403, 'CHANNEL_DISABLED', '暂时无法读取此图片');
  let queued = false;
  ctx.db.tx(() => {
    ensureLegacy(ctx, conn, row);
    const slot = ctx.db.get<{ hash: string | null; unavailable: number }>(
      'SELECT hash,unavailable FROM chat_data.qq_media_images WHERE message_id=? AND part_index=?',
      [row.id, index],
    );
    if (!slot) throw Errors.notFound('原图片');
    if (slot.hash) return;
    if (slot.unavailable) {
      ctx.db.run('UPDATE chat_data.qq_media_images SET unavailable=0 WHERE message_id=? AND part_index=?', [
        row.id,
        index,
      ]);
      ctx.db.run('UPDATE chat_data.qq_media_messages SET attempts=0,next_attempt=0 WHERE message_id=?', [row.id]);
      notify(ctx, row, 'image');
      queued = true;
    }
  });
  if (queued) edgeHub(ctx).notifyEdge('media/' + conn.id);
  return { ok: true as const };
}

function uploadScope(ctx: AppContext, conn: ConnectionRow, input: Upload) {
  const row = requireOriginal(ctx, conn, input);
  const info = meta(ctx, row.id);
  if (!info || (input.kind === 'image' && !info.verified)) throw Errors.notFound('已核对的原消息');
  if (input.kind === 'avatar') {
    if (input.index !== 0 || !info.sender_id) throw Errors.notFound('消息头像');
  } else if (
    !ctx.db.get('SELECT 1 FROM chat_data.qq_media_images WHERE message_id=? AND part_index=?', [
      row.id,
      input.index,
    ])
  )
    throw Errors.notFound('原图片');
  return { row, info };
}

async function decodeBase64(data: string, kind: 'image' | 'avatar') {
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES || bytes.toString('base64') !== data)
    throw invalidMediaImage();
  return decodeRasterBytes(bytes, kind);
}

let decoding = 0;
export async function uploadMedia(ctx: AppContext, getConnection: () => ConnectionRow, input: Upload) {
  uploadScope(ctx, getConnection(), input);
  if (decoding >= 2) throw Errors.rateLimited(3);
  decoding++;
  try {
    const decoded = await decodeBase64(input.data, input.kind);
    ctx.db.tx(() => {
      // The edge token, source message and read grant can change while libvips decodes.
      const conn = getConnection();
      const { row, info } = uploadScope(ctx, conn, input);
      if (
        input.kind === 'image' &&
        ctx.db.get(
          'SELECT 1 FROM chat_data.qq_media_images WHERE message_id=? AND part_index=? AND hash IS NOT NULL',
          [row.id, input.index],
        )
      )
        return;
      storeBlob(ctx, decoded);
      const changes =
        input.kind === 'image'
          ? ctx.db.run(
              'UPDATE chat_data.qq_media_images SET hash=?,unavailable=0 WHERE message_id=? AND part_index=?',
              [decoded.hash, row.id, input.index],
            ).changes
          : ctx.db.run(
              `INSERT INTO chat_data.qq_media_avatars(id,connection_id,sender_id,hash,checked_at) VALUES (?,?,?,?,?)
          ON CONFLICT(connection_id,sender_id) DO UPDATE SET id=excluded.id,hash=excluded.hash,checked_at=excluded.checked_at WHERE hash<>excluded.hash`,
              [newId('avatar'), conn.id, info.sender_id, decoded.hash, Date.now()],
            ).changes;
      if (input.kind === 'avatar' && !changes) {
        ctx.db.run('UPDATE chat_data.qq_media_avatars SET checked_at=? WHERE connection_id=? AND sender_id=?', [
          Date.now(),
          conn.id,
          info.sender_id,
        ]);
      }
      finishIfComplete(ctx, conn.id, row.id);
      if (changes) notify(ctx, row, input.kind === 'image' ? 'image' : undefined);
    });
  } finally {
    decoding--;
  }
  return { ok: true as const };
}

function avatarUploadScope(ctx: AppContext, conn: ConnectionRow, input: DirectAvatarUpload) {
  if (!allowed(ctx, conn)) throw Errors.notFound('头像目标');
  if (input.kind === 'self') {
    if (input.targetId !== input.accountId) throw Errors.notFound('自身头像');
    return { conversationId: null as string | null };
  }
  if (input.kind === 'group') {
    const conv = ctx.db.get<{ id: string }>(
      "SELECT id FROM chat_data.conversations WHERE connection_id=? AND owner_id=? AND chat_type='group' AND external_id=?",
      [conn.id, conn.owner_id, input.targetId],
    );
    if (!conv) throw Errors.notFound('群会话');
    return { conversationId: conv.id };
  }
  const direct = ctx.db.get<{ id: string }>(
    "SELECT id FROM chat_data.conversations WHERE connection_id=? AND owner_id=? AND chat_type='direct' AND external_id=?",
    [conn.id, conn.owner_id, input.targetId],
  );
  const sender = direct || ctx.db.get<{ id: string }>(
    'SELECT message_id AS id FROM chat_data.qq_media_messages WHERE connection_id=? AND sender_id=? LIMIT 1',
    [conn.id, input.targetId],
  );
  if (!sender) throw Errors.notFound('联系人头像');
  return { conversationId: direct?.id ?? null };
}

export async function uploadQqAvatar(ctx: AppContext, getConnection: () => ConnectionRow, input: DirectAvatarUpload) {
  avatarUploadScope(ctx, getConnection(), input);
  if (decoding >= 2) throw Errors.rateLimited(3);
  decoding++;
  try {
    const decoded = await decodeBase64(input.data, 'avatar');
    ctx.db.tx(() => {
      const conn = getConnection();
      const scope = avatarUploadScope(ctx, conn, input);
      const now = Date.now();
      let changed = false;
      if (input.kind === 'group') {
        changed = upsertChatAvatar(ctx, conn.id, 'qq:group:' + input.targetId, decoded, now).changed;
      } else {
        storeBlob(ctx, decoded);
        const changes = ctx.db.run(
          `INSERT INTO chat_data.qq_media_avatars(id,connection_id,sender_id,hash,checked_at) VALUES (?,?,?,?,?)
           ON CONFLICT(connection_id,sender_id) DO UPDATE SET id=excluded.id,hash=excluded.hash,checked_at=excluded.checked_at WHERE hash<>excluded.hash`,
          [newId('avatar'), conn.id, input.targetId, decoded.hash, now],
        ).changes;
        if (!changes) {
          ctx.db.run('UPDATE chat_data.qq_media_avatars SET checked_at=? WHERE connection_id=? AND sender_id=?', [
            now,
            conn.id,
            input.targetId,
          ]);
        }
        changed = changes > 0;
        if (input.kind === 'self') {
          const selfRes = upsertChatAvatar(ctx, conn.id, 'qq:self', decoded, now);
          changed = changed || selfRes.changed;
        }
      }
      if (changed) {
        ctx.events.record(conn.owner_id, 'conversation.updated', 'conversation', scope.conversationId ?? conn.id, {
          reason: 'avatar',
        });
      }
    });
  } finally {
    decoding--;
  }
  return { ok: true as const };
}

export function readMedia(ctx: AppContext, ownerId: string, id: string, thumb: boolean) {
  if (!ctx.db.chatStorageReady) throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '聊天存储暂不可用');
  let ref = ctx.db.get<{ hash: string; connection_id: string }>(
    `SELECT ca.hash,ca.connection_id FROM chat_data.chat_avatars ca JOIN connections c ON c.id=ca.connection_id
    WHERE ca.id=? AND c.owner_id=?
    UNION ALL SELECT cm.hash,m.connection_id FROM chat_data.chat_media_items cm
    JOIN chat_data.messages m ON m.id=cm.message_id WHERE cm.id=? AND m.owner_id=? AND cm.hash IS NOT NULL
    LIMIT 1`,
    [id, ownerId, id, ownerId],
  );
  if (!ref && ctx.db.get("SELECT 1 FROM chat_data.sqlite_master WHERE type='table' AND name='qq_media_images'")) {
    ref = ctx.db.get<{ hash: string; connection_id: string }>(
      `SELECT i.hash,m.connection_id FROM chat_data.qq_media_images i
      JOIN chat_data.messages m ON m.id=i.message_id WHERE i.id=? AND m.owner_id=? AND i.hash IS NOT NULL
      UNION ALL SELECT a.hash,a.connection_id FROM chat_data.qq_media_avatars a JOIN connections c ON c.id=a.connection_id
      WHERE a.id=? AND c.owner_id=?
      LIMIT 1`,
      [id, ownerId, id, ownerId],
    );
  }
  if (!ref) throw Errors.notFound('图片');
  const conn = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id=? AND owner_id=?', [
    ref.connection_id,
    ownerId,
  ]);
  if (!conn || conn.is_demo || conn.can_read !== 1 || conn.status === 'disconnected') {
    throw new AppError(403, 'CHANNEL_DISABLED', '暂时无法读取此图片');
  }
  if (
    conn.provider === 'qq' &&
    (!allowed(ctx, conn) ||
      !ctx.db.get('SELECT 1 FROM chat_data.qq_recovery_accounts WHERE connection_id=?', [conn.id]))
  ) {
    throw new AppError(403, 'CHANNEL_DISABLED', '暂时无法读取此图片');
  }
  const blob = ctx.db.get<{ data: Uint8Array }>(
    'SELECT ' + (thumb ? 'thumb' : 'bytes') + ' AS data FROM chat_data.qq_media_blobs WHERE hash=?',
    [ref.hash],
  );
  if (!blob) throw Errors.notFound('图片');
  return Buffer.from(blob.data);
}
