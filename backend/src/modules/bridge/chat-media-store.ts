import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { AppError } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { MAX_MEDIA_BYTES } from './media-schema.js';

export const AVATAR_LIFETIME_MS = 24 * 3600_000;
export const MEDIA_STORAGE_BUDGET = 1024 ** 3;

export interface DecodedRaster {
  full: Buffer;
  thumb: Buffer;
  dimensions?: { width: number; height: number };
  hash: string;
}

export function invalidMediaImage() {
  return new AppError(422, 'QQ_MEDIA_INVALID', '图片格式或大小不支持');
}

export async function decodeRasterBytes(bytes: Buffer, kind: 'image' | 'avatar'): Promise<DecodedRaster> {
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) throw invalidMediaImage();
  const magic = bytes.toString('ascii', 0, 4);
  if (
    !(
      bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
      magic === 'GIF8' ||
      (magic === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    )
  )
    throw invalidMediaImage();
  const { default: sharp } = await import('sharp');
  try {
    // Use failOn:'error' rather than 'warning' so real-world QQ/Feishu JPEGs/PNGs with benign EXIF/ICC/trailing warnings decode cleanly.
    const raster = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'error', pages: 1 });
    const metadata = await raster.metadata();
    if (
      !metadata.format ||
      !['jpeg', 'png', 'gif', 'webp'].includes(metadata.format) ||
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > 32_000_000
    )
      throw invalidMediaImage();
    const limit = kind === 'avatar' ? 160 : 8192;
    const full = await raster
      .rotate()
      .resize({ width: limit, height: limit, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer();
    if (full.length > MAX_MEDIA_BYTES) throw invalidMediaImage();
    const thumbnail =
      kind === 'image'
        ? await sharp(full)
            .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer({ resolveWithObject: true })
        : undefined;
    return {
      full,
      thumb: thumbnail?.data ?? full,
      dimensions: thumbnail ? { width: thumbnail.info.width, height: thumbnail.info.height } : undefined,
      hash: createHash('sha256').update(full).digest('hex'),
    };
  } catch {
    throw invalidMediaImage();
  }
}

export function storeBlob(ctx: AppContext, decoded: DecodedRaster) {
  if (!ctx.db.get('SELECT 1 FROM chat_data.qq_media_blobs WHERE hash=?', [decoded.hash])) {
    const used = ctx.db.get<{ n: number }>('SELECT coalesce(sum(size),0) AS n FROM chat_data.qq_media_blobs')!.n;
    if (used + decoded.full.length + decoded.thumb.length > MEDIA_STORAGE_BUDGET)
      throw new AppError(507, 'QQ_MEDIA_FULL', '聊天图片空间已满');
    ctx.db.run('INSERT INTO chat_data.qq_media_blobs VALUES (?,?,?,?)', [
      decoded.hash,
      decoded.full,
      decoded.thumb,
      decoded.full.length + decoded.thumb.length,
    ]);
  }
  if (decoded.dimensions) {
    ctx.db.run('INSERT OR IGNORE INTO chat_data.qq_media_dimensions(hash,width,height) VALUES (?,?,?)', [
      decoded.hash,
      decoded.dimensions.width,
      decoded.dimensions.height,
    ]);
  }
}

export function chatAvatarId(ctx: AppContext, connId: string, entityKey: string) {
  return ctx.db.get<{ id: string }>(
    'SELECT id FROM chat_data.chat_avatars WHERE connection_id=? AND entity_key=?',
    [connId, entityKey],
  )?.id;
}

export function chatAvatarFresh(ctx: AppContext, connId: string, entityKey: string, now = Date.now()) {
  if (!ctx.db.chatStorageReady) return false;
  return Boolean(
    ctx.db.get(
      'SELECT 1 FROM chat_data.chat_avatars WHERE connection_id=? AND entity_key=? AND checked_at>?',
      [connId, entityKey, now - AVATAR_LIFETIME_MS],
    ),
  );
}

export function upsertChatAvatar(
  ctx: AppContext,
  connectionId: string,
  entityKey: string,
  decoded: DecodedRaster,
  now = Date.now(),
) {
  storeBlob(ctx, decoded);
  const changes = ctx.db.run(
    `INSERT INTO chat_data.chat_avatars(id,connection_id,entity_key,hash,checked_at) VALUES (?,?,?,?,?)
     ON CONFLICT(connection_id,entity_key) DO UPDATE SET id=excluded.id,hash=excluded.hash,checked_at=excluded.checked_at WHERE hash<>excluded.hash`,
    [newId('avatar'), connectionId, entityKey, decoded.hash, now],
  ).changes;
  if (!changes) {
    ctx.db.run('UPDATE chat_data.chat_avatars SET checked_at=? WHERE connection_id=? AND entity_key=?', [
      now,
      connectionId,
      entityKey,
    ]);
  }
  return { changed: changes > 0, id: chatAvatarId(ctx, connectionId, entityKey)! };
}

export function upsertChatMediaItem(
  ctx: AppContext,
  connectionId: string,
  messageId: string,
  partIndex: number,
  decoded: DecodedRaster,
  now = Date.now(),
) {
  storeBlob(ctx, decoded);
  const existing = ctx.db.get<{ id: string }>(
    'SELECT id FROM chat_data.chat_media_items WHERE message_id=? AND part_index=?',
    [messageId, partIndex],
  );
  const id = existing?.id ?? newId('cimg');
  ctx.db.run(
    `INSERT INTO chat_data.chat_media_items(id,message_id,connection_id,part_index,hash,unavailable,created_at) VALUES (?,?,?,?,?,0,?)
     ON CONFLICT(message_id,part_index) DO UPDATE SET hash=excluded.hash,unavailable=0`,
    [id, messageId, connectionId, partIndex, decoded.hash, now],
  );
  return { id, width: decoded.dimensions?.width, height: decoded.dimensions?.height };
}

export function cachedChatMediaItems(ctx: AppContext, messageIds: string[]) {
  const result = new Map<string, Map<number, { id: string; width?: number; height?: number }>>();
  if (!messageIds.length || !ctx.db.chatStorageReady) return result;
  const rows = ctx.db.all<{
    message_id: string;
    part_index: number;
    id: string;
    width: number | null;
    height: number | null;
  }>(
    `SELECT i.message_id, i.part_index, i.id, d.width, d.height
     FROM chat_data.chat_media_items i
     LEFT JOIN chat_data.qq_media_dimensions d ON d.hash=i.hash
     WHERE i.hash IS NOT NULL AND i.message_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(messageIds)],
  );
  for (const row of rows) {
    let byIndex = result.get(row.message_id);
    if (!byIndex) result.set(row.message_id, (byIndex = new Map()));
    byIndex.set(row.part_index, { id: row.id, width: row.width ?? undefined, height: row.height ?? undefined });
  }
  return result;
}
