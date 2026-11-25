import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import type { ConnectionRow } from '../connections/repo.js';
import type { ConversationRow, MessageRow } from '../messaging/service.js';
import { edgeHub, type InboundItem } from './service.js';
import type { MediaRef, MediaUpload, Part, ViewPart } from './media-schema.js';
import { MAX_MEDIA_BYTES, QqId } from './media-schema.js';

interface MediaMessage {
  sender_id: string | null;
  verified: number;
  parts: string | null;
}
type Target = z.infer<typeof MediaRef>;
type MediaJob = Target & { imageIndexes?: number[] };
type Upload = z.infer<typeof MediaUpload>;
const mediaUrl = (id: string) => '/v1/chat/media/' + id;
const queueDelay = 90_000;
const avatarLifetime = 24 * 3600_000;
const maxAttempts = 5;
const storageBudget = 1024 ** 3;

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

export function conversationAvatar(ctx: AppContext, conn: ConnectionRow, c: ConversationRow) {
  if (!allowed(ctx, conn) || c.chat_type !== 'direct') return;
  const id = avatarId(ctx, conn.id, c.external_id);
  return id && mediaUrl(id) + '?size=thumb';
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

export function messageMediaPage(ctx: AppContext, conn: ConnectionRow, rows: MessageRow[]) {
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
    result.set(row.id, { parts, authorAvatarUrl: stored?.avatar ? mediaUrl(stored.avatar) + '?size=thumb' : undefined });
  }
  return result;
}

export function messageMedia(ctx: AppContext, conn: ConnectionRow, row: MessageRow): MessageMediaView {
  return messageMediaPage(ctx, conn, [row]).get(row.id) ?? {};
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

export function mediaJobs(ctx: AppContext, conn: ConnectionRow, visibleOnly = false) {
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
    return { jobs, visible };
  });
}

export function retryMedia(ctx: AppContext, conn: ConnectionRow, row: MessageRow, index: number) {
  if (!allowed(ctx, conn)) throw new AppError(403, 'CHANNEL_DISABLED', '暂时无法读取此图片');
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
    }
  });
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

function invalidImage() {
  return new AppError(422, 'QQ_MEDIA_INVALID', '图片格式或大小不支持');
}

async function decode(input: Upload) {
  const bytes = Buffer.from(input.data, 'base64');
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES || bytes.toString('base64') !== input.data)
    throw invalidImage();
  const magic = bytes.toString('ascii', 0, 4);
  if (
    !(
      bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
      magic === 'GIF8' ||
      (magic === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    )
  )
    throw invalidImage();
  const { default: sharp } = await import('sharp');
  try {
    const raster = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'warning', pages: 1 });
    const metadata = await raster.metadata();
    if (!['jpeg', 'png', 'gif', 'webp'].includes(metadata.format) || metadata.width * metadata.height > 32_000_000)
      throw invalidImage();
    const limit = input.kind === 'avatar' ? 160 : 8192;
    const full = await raster
      .rotate()
      .resize({ width: limit, height: limit, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer();
    if (full.length > MAX_MEDIA_BYTES) throw invalidImage();
    const thumbnail = input.kind === 'image' ? await sharp(full)
      .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true }) : undefined;
    return { full, thumb: thumbnail?.data ?? full, dimensions: thumbnail?.info, hash: createHash('sha256').update(full).digest('hex') };
  } catch {
    throw invalidImage();
  }
}

let decoding = 0;
export async function uploadMedia(ctx: AppContext, getConnection: () => ConnectionRow, input: Upload) {
  uploadScope(ctx, getConnection(), input);
  if (decoding >= 2) throw Errors.rateLimited(3);
  decoding++;
  try {
    const { full, thumb, dimensions, hash } = await decode(input);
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
      if (!ctx.db.get('SELECT 1 FROM chat_data.qq_media_blobs WHERE hash=?', [hash])) {
        const used = ctx.db.get<{ n: number }>(
          'SELECT coalesce(sum(size),0) AS n FROM chat_data.qq_media_blobs',
        )!.n;
        if (used + full.length + thumb.length > storageBudget)
          throw new AppError(507, 'QQ_MEDIA_FULL', '聊天图片空间已满');
        ctx.db.run('INSERT INTO chat_data.qq_media_blobs VALUES (?,?,?,?)', [
          hash,
          full,
          thumb,
          full.length + thumb.length,
        ]);
      }
      if (dimensions) ctx.db.run(
        'INSERT OR IGNORE INTO chat_data.qq_media_dimensions(hash,width,height) VALUES (?,?,?)',
        [hash, dimensions.width, dimensions.height],
      );
      const changes =
        input.kind === 'image'
          ? ctx.db.run(
              'UPDATE chat_data.qq_media_images SET hash=?,unavailable=0 WHERE message_id=? AND part_index=?',
              [hash, row.id, input.index],
            ).changes
          : ctx.db.run(
              `INSERT INTO chat_data.qq_media_avatars(id,connection_id,sender_id,hash,checked_at) VALUES (?,?,?,?,?)
          ON CONFLICT(connection_id,sender_id) DO UPDATE SET id=excluded.id,hash=excluded.hash,checked_at=excluded.checked_at WHERE hash<>excluded.hash`,
              [newId('avatar'), conn.id, info.sender_id, hash, Date.now()],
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

export function readMedia(ctx: AppContext, ownerId: string, id: string, thumb: boolean) {
  if (!ctx.db.chatStorageReady) throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '聊天存储暂不可用');
  const ref = ctx.db.get<{ hash: string; connection_id: string }>(
    `SELECT i.hash,m.connection_id FROM chat_data.qq_media_images i
    JOIN chat_data.messages m ON m.id=i.message_id WHERE i.id=? AND m.owner_id=? AND i.hash IS NOT NULL
    UNION ALL SELECT a.hash,a.connection_id FROM chat_data.qq_media_avatars a JOIN connections c ON c.id=a.connection_id
    WHERE a.id=? AND c.owner_id=? LIMIT 1`,
    [id, ownerId, id, ownerId],
  );
  if (!ref) throw Errors.notFound('图片');
  const conn = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id=? AND owner_id=?', [
    ref.connection_id,
    ownerId,
  ]);
  if (
    !conn ||
    !allowed(ctx, conn) ||
    !ctx.db.get('SELECT 1 FROM chat_data.qq_recovery_accounts WHERE connection_id=?', [conn.id])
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
