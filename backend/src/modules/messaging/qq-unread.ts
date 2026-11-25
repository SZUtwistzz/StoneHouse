import type { AppContext } from '../../context.js';
import type { Db } from '../../platform/db/db.js';
import { Errors } from '../../platform/errors.js';
import type { ConversationRow, MessageRow } from './service.js';

/** Extra tables keep the original messages and conversations layouts readable by older binaries. */
export function setupQqUnreadStore(db: Db) {
  const schema = db.chatStorageReady ? 'chat_data' : 'main';
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${schema}.qq_message_reads (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      pending INTEGER NOT NULL, eligible INTEGER NOT NULL, mention INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ${schema}.qq_pending_reads ON qq_message_reads(conversation_id, pending);
    CREATE INDEX IF NOT EXISTS ${schema}.messages_by_arrival ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS ${schema}.messages_by_time_id ON messages(conversation_id,sent_at,id);
    CREATE TRIGGER IF NOT EXISTS ${schema}.qq_clear_pending AFTER UPDATE OF unread_count ON conversations
      WHEN NEW.unread_count=0 AND OLD.unread_count>0
      BEGIN UPDATE qq_message_reads SET pending=0 WHERE conversation_id=NEW.id AND pending=1; END;
    CREATE TRIGGER IF NOT EXISTS ${schema}.qq_recall_unread AFTER UPDATE OF text ON messages
      WHEN OLD.text<>NEW.text AND NEW.text IN ('你撤回了一条消息',NEW.author_name || ' 撤回了一条消息')
        AND EXISTS (SELECT 1 FROM qq_message_reads WHERE message_id=NEW.id)
      BEGIN
        UPDATE conversations SET
          mentions_me=CASE WHEN unread_count=(SELECT COUNT(*) FROM qq_message_reads WHERE conversation_id=NEW.conversation_id AND pending=1)
            THEN EXISTS(SELECT 1 FROM qq_message_reads WHERE conversation_id=NEW.conversation_id AND pending=1 AND mention=1 AND message_id<>NEW.id)
            ELSE mentions_me END,
          unread_count=MAX(0,unread_count-1)
          WHERE id=NEW.conversation_id AND EXISTS(SELECT 1 FROM qq_message_reads WHERE message_id=NEW.id AND pending=1);
        UPDATE qq_message_reads SET eligible=0,pending=0 WHERE message_id=NEW.id;
      END;
  `);
}

function arrival(ctx: AppContext, c: ConversationRow, id: string) {
  const row = ctx.db.get<{ arrival: number }>(
    `SELECT rowid AS arrival FROM ${ctx.db.chatTable('messages')} WHERE id=? AND conversation_id=? AND owner_id=? AND connection_id=?`,
    [id, c.id, c.owner_id, c.connection_id],
  );
  if (!row) throw Errors.notFound('会话消息');
  return row.arrival;
}

export function qqOpening(ctx: AppContext, c: ConversationRow) {
  if (!c.unread_count) return { unreadBoundary: null, readThroughMessageId: null };
  const messages = ctx.db.chatTable('messages');
  const reads = ctx.db.chatTable('qq_message_reads');
  const latest = ctx.db.get<{id:string}>(`SELECT id FROM ${messages} WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1`, [c.id]);
  const readThroughMessageId = latest?.id ?? null;
  const known = ctx.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${reads} WHERE conversation_id=? AND pending=1`, [c.id])!.n;
  // Older binaries recorded only a count. Never infer which old messages were live inbound.
  if (!readThroughMessageId || known !== c.unread_count) return { unreadBoundary: null, readThroughMessageId };
  const earliest = (order: string) => ctx.db.get<{id:string}>(
    `SELECT m.id FROM ${reads} r JOIN ${messages} m ON m.id=r.message_id
      WHERE r.conversation_id=? AND r.pending=1 ORDER BY ${order} LIMIT 1`, [c.id],
  )!.id;
  const firstMessageId = earliest('m.sent_at,m.id');
  const firstArrivalMessageId = earliest('m.rowid');
  return {
    readThroughMessageId,
    unreadBoundary: { firstMessageId, throughMessageId: readThroughMessageId,
      ...(firstArrivalMessageId !== firstMessageId && { firstArrivalMessageId }) },
  };
}

export function resolveQqUnread(ctx: AppContext, c: ConversationRow, first: MessageRow, throughId: string, firstArrivalId?: string) {
  const floor = arrival(ctx, c, firstArrivalId ?? first.id);
  const ceiling = arrival(ctx, c, throughId);
  return ctx.db.get<MessageRow>(
    `SELECT m.* FROM ${ctx.db.chatTable('messages')} m JOIN ${ctx.db.chatTable('qq_message_reads')} r ON r.message_id=m.id
      WHERE m.conversation_id=? AND r.eligible=1 AND m.rowid BETWEEN ? AND ? AND (m.sent_at,m.id)>=(?,?)
      ORDER BY m.sent_at,m.id LIMIT 1`,
    [c.id, floor, ceiling, first.sent_at, first.id],
  );
}

/** A receipt's ceiling follows local insertion order even if the platform delivers two messages in the same second. */
export function readQqThrough(ctx: AppContext, c: ConversationRow, id: string) {
  const ceiling = arrival(ctx, c, id);
  const reads = ctx.db.chatTable('qq_message_reads');
  const messages = ctx.db.chatTable('messages');
  const pending = `FROM ${reads} WHERE conversation_id=? AND pending=1`;
  const known = ctx.db.get<{n:number}>(`SELECT COUNT(*) n ${pending}`, [c.id])!.n;
  let legacy = Math.max(0, c.unread_count - known);
  if (legacy && !ctx.db.get(`SELECT 1 FROM ${messages} m WHERE m.conversation_id=? AND m.rowid>? AND m.direction='in'
    AND NOT EXISTS(SELECT 1 FROM ${reads} r WHERE r.message_id=m.id) LIMIT 1`, [c.id, ceiling])) legacy = 0;
  ctx.db.run(`UPDATE ${reads} AS r SET pending=0 WHERE conversation_id=? AND pending=1
    AND EXISTS (SELECT 1 FROM ${messages} m WHERE m.id=r.message_id AND m.rowid<=?)`, [c.id, ceiling]);
  const remaining = ctx.db.get<{n:number; mentions:number}>(`SELECT COUNT(*) n,COALESCE(MAX(mention),0) mentions ${pending}`, [c.id])!;
  const unreadCount = legacy + remaining.n;
  ctx.db.run(`UPDATE ${ctx.db.chatTable('conversations')} SET unread_count=?,mentions_me=?,updated_at=? WHERE id=?`,
    [unreadCount, remaining.mentions || (legacy ? c.mentions_me : 0), Date.now(), c.id]);
  return unreadCount;
}
