import { setupQqUnreadStore } from '../messaging/qq-unread.js';
import type { Migration } from '../../platform/db/db.js';
import type { Db } from '../../platform/db/db.js';

/**
 * 国内边缘节点（edge）把 QQ（NapCat）与微信（iPad 协议服务商）接到工作台。
 *
 * - `chat_edges` 只存节点身份、令牌哈希和存活时间，不含聊天内容，放在系统库。
 * - `edge_commands` 携带待发送的正文，挂载私有聊天卷后写在 chat_data，完成后清空正文。
 */
export const edgeMigration: Migration = {
  id: '013_chat_edges',
  sql: `
CREATE TABLE chat_edges (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  token_hash         TEXT UNIQUE,
  token_created_at   INTEGER,
  token_creation_key TEXT,
  revoked_at         INTEGER,
  last_poll_at       INTEGER,
  last_inbound_at    INTEGER,
  agent_version      TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX chat_edges_owner ON chat_edges(owner_id, created_at);
${commandsDdl('main')}
`,
};

function commandsDdl(schema: 'main' | 'chat_data'): string {
  return `
CREATE TABLE IF NOT EXISTS ${schema}.edge_commands (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  edge_id       TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  message_id    TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('send','lookup')),
  payload       TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending','picked','done','cancelled','expired')),
  result        TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  picked_at     INTEGER,
  finished_at   INTEGER
);
CREATE INDEX IF NOT EXISTS ${schema}.edge_commands_pending ON edge_commands(edge_id, status, created_at);`;
}

export function ensureSharedChatMediaTables(db: Db): void {
  if (!db.chatStorageReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_data.qq_media_blobs (
      hash TEXT PRIMARY KEY, bytes BLOB NOT NULL, thumb BLOB NOT NULL, size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_data.qq_media_dimensions (
      hash TEXT PRIMARY KEY REFERENCES qq_media_blobs(hash) ON DELETE CASCADE,
      width INTEGER NOT NULL, height INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_data.chat_avatars (
      id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, entity_key TEXT NOT NULL,
      hash TEXT NOT NULL REFERENCES qq_media_blobs(hash),
      checked_at INTEGER NOT NULL DEFAULT 0, UNIQUE(connection_id,entity_key)
    );
    CREATE TABLE IF NOT EXISTS chat_data.chat_media_items (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      connection_id TEXT NOT NULL, part_index INTEGER NOT NULL,
      hash TEXT REFERENCES qq_media_blobs(hash), unavailable INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 0, UNIQUE(message_id,part_index)
    );
    CREATE INDEX IF NOT EXISTS chat_data.chat_avatars_by_hash ON chat_avatars(hash);
    CREATE INDEX IF NOT EXISTS chat_data.chat_media_items_by_hash ON chat_media_items(hash);
  `);
}

/** Called after the private chat volume is attached. */
export function setupEdgeChatStore(db: Db): void {
  if (!db.chatStorageReady) return;
  setupQqUnreadStore(db);
  ensureSharedChatMediaTables(db);
  db.exec(commandsDdl('chat_data'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_data.qq_recovery_accounts (
      connection_id TEXT PRIMARY KEY, account_hash TEXT NOT NULL, bound_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_data.qq_recovery_cursors (
      connection_id TEXT NOT NULL, external_id TEXT NOT NULL, chat_type TEXT NOT NULL,
      sent_at INTEGER NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY (connection_id,external_id,chat_type)
    );
    CREATE TABLE IF NOT EXISTS chat_data.qq_media_messages (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      connection_id TEXT NOT NULL, sender_id TEXT, parts TEXT,
      verified INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS chat_data.qq_media_queue ON qq_media_messages(connection_id,next_attempt);
    CREATE INDEX IF NOT EXISTS chat_data.qq_recent_messages ON messages(connection_id,sent_at DESC);
    CREATE TABLE IF NOT EXISTS chat_data.qq_media_images (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES qq_media_messages(message_id) ON DELETE CASCADE,
      part_index INTEGER NOT NULL, hash TEXT REFERENCES qq_media_blobs(hash), unavailable INTEGER NOT NULL DEFAULT 0,
      UNIQUE(message_id,part_index)
    );
    CREATE TABLE IF NOT EXISTS chat_data.qq_media_avatars (
      id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, sender_id TEXT NOT NULL, hash TEXT NOT NULL REFERENCES qq_media_blobs(hash),
      checked_at INTEGER NOT NULL DEFAULT 0, UNIQUE(connection_id,sender_id)
    );
    CREATE INDEX IF NOT EXISTS chat_data.qq_images_by_hash ON qq_media_images(hash);
    CREATE INDEX IF NOT EXISTS chat_data.qq_avatars_by_hash ON qq_media_avatars(hash);
    DROP TRIGGER IF EXISTS chat_data.qq_image_cleanup;
    CREATE TRIGGER chat_data.qq_image_cleanup AFTER DELETE ON qq_media_images WHEN OLD.hash IS NOT NULL
    BEGIN DELETE FROM qq_media_blobs WHERE hash=OLD.hash
      AND NOT EXISTS (SELECT 1 FROM qq_media_images WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM qq_media_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_media_items WHERE hash=OLD.hash); END;
    DROP TRIGGER IF EXISTS chat_data.qq_avatar_cleanup;
    CREATE TRIGGER chat_data.qq_avatar_cleanup AFTER UPDATE OF hash ON qq_media_avatars WHEN OLD.hash<>NEW.hash
    BEGIN DELETE FROM qq_media_blobs WHERE hash=OLD.hash
      AND NOT EXISTS (SELECT 1 FROM qq_media_images WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM qq_media_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_media_items WHERE hash=OLD.hash); END;
    DROP TRIGGER IF EXISTS chat_data.chat_avatar_cleanup_upd;
    CREATE TRIGGER chat_data.chat_avatar_cleanup_upd AFTER UPDATE OF hash ON chat_avatars WHEN OLD.hash<>NEW.hash
    BEGIN DELETE FROM qq_media_blobs WHERE hash=OLD.hash
      AND NOT EXISTS (SELECT 1 FROM qq_media_images WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM qq_media_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_media_items WHERE hash=OLD.hash); END;
    DROP TRIGGER IF EXISTS chat_data.chat_avatar_cleanup_del;
    CREATE TRIGGER chat_data.chat_avatar_cleanup_del AFTER DELETE ON chat_avatars WHEN OLD.hash IS NOT NULL
    BEGIN DELETE FROM qq_media_blobs WHERE hash=OLD.hash
      AND NOT EXISTS (SELECT 1 FROM qq_media_images WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM qq_media_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_media_items WHERE hash=OLD.hash); END;
    DROP TRIGGER IF EXISTS chat_data.chat_media_item_cleanup_del;
    CREATE TRIGGER chat_data.chat_media_item_cleanup_del AFTER DELETE ON chat_media_items WHEN OLD.hash IS NOT NULL
    BEGIN DELETE FROM qq_media_blobs WHERE hash=OLD.hash
      AND NOT EXISTS (SELECT 1 FROM qq_media_images WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM qq_media_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_avatars WHERE hash=OLD.hash)
      AND NOT EXISTS (SELECT 1 FROM chat_media_items WHERE hash=OLD.hash); END;
    CREATE TRIGGER IF NOT EXISTS chat_data.qq_media_on_edit AFTER UPDATE OF text ON messages WHEN OLD.text<>NEW.text
    BEGIN DELETE FROM qq_media_messages WHERE message_id=OLD.id; END;
    CREATE INDEX IF NOT EXISTS chat_data.qq_recent_cursors ON qq_recovery_cursors(connection_id,sent_at DESC);
  `);
}
