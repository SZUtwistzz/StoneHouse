import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { closeSync, constants, lstatSync, openSync, readSync } from 'node:fs';
import type { AppContext } from '../../context.js';

// Open on demand so a removed or remounted disk never retains a stale live handle.
// readOnly rejects writes, never creates a missing DB, and participates in SQLite locking.
export function chatRows<T>(ctx: AppContext, sql: string, args: SQLInputValue[]): T[] | null {
  const path = ctx.readonlyChatPath;
  // Personal reads pre-filter the account set to demo-only when the private
  // volume is absent. Synthetic local deployments legitimately keep chats in main.
  if (!path) return ctx.db.all<T>(sql, args);
  let db: DatabaseSync | undefined;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    // The writer alone may recover journals or enter a different journal mode.
    // Opening a WAL database can initialize shared memory even through a read-only handle.
    if (['-wal', '-shm'].some((suffix) => lstatSync(path + suffix, { throwIfNoEntry: false }))) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const header = Buffer.alloc(20);
      if (readSync(fd, header, 0, 20, 0) !== 20 || header[18] !== 1 || header[19] !== 1) return null;
    } finally {
      closeSync(fd);
    }
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare(sql).all(...args) as T[];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

// Use the same direct/group grant and upstream per-conversation denial used
// by the messaging API. The caller supplies only scoped account flags to SQLite.
export function feishuConversationGrant(id: string, direct: string, group: string) {
  return `EXISTS (SELECT 1 FROM conversations v JOIN feishu_chat_meta x ON x.conversation_id=v.id
    WHERE v.id=${id} AND CASE WHEN v.chat_type='direct' THEN ${direct} ELSE ${group} END
      AND NOT EXISTS (SELECT 1 FROM feishu_scopes s WHERE s.conversation_id=v.id AND s.error='PERMISSION_DENIED'))`;
}
