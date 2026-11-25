import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import type { MailRow } from './store.js';

export const MAIL_WINDOW = 30 * 86_400_000;

// Called inside the sync or retention transaction. Only tasks keep a minimal pointer to the original.
export function removeMail(ctx: AppContext, m: Pick<MailRow, 'id' | 'source_key' | 'owner_id'>) {
  // The envelope and text can be discarded immediately. The opaque marker lets a move back
  // into Inbox restore the same local read state without creating another notification.
  const cutoff = ctx.clock.now() - MAIL_WINDOW;
  ctx.db.run(`INSERT OR REPLACE INTO removed_mail_keys (source_hash, connection_id, mail_id, local_read, membership_rev, expires_at)
    SELECT ?, connection_id, id, local_read, membership_rev + 1, received_at + ?
    FROM mail_messages WHERE id = ? AND received_at >= ?`, [sha256(m.source_key), MAIL_WINDOW, m.id, cutoff]);
  ctx.search.remove(m.owner_id, 'email', m.id);
  ctx.db.run('DELETE FROM inbox_items WHERE owner_id = ? AND source_key = ?', [m.owner_id, m.source_key]);
  // Inbox action receipts also contain the old snippet. A retry now resolves the missing inbox item.
  ctx.db.run(`DELETE FROM idempotency_keys WHERE owner_id = ? AND route IN ('/v1/inbox/:id/snooze','/v1/inbox/:id/done')
    AND json_valid(response_body) AND json_extract(response_body, '$.source.mailId') = ?`, [m.owner_id, m.id]);
  if (ctx.db.get('SELECT 1 FROM tasks WHERE owner_id = ? AND source_key = ?', [m.owner_id, m.source_key])) {
    ctx.db.run(`UPDATE mail_messages SET preview = '', body = '', attachments = '[]', unread = 0,
      body_state = 'removed', membership_rev = membership_rev + 1 WHERE id = ?`, [m.id]);
  } else {
    ctx.db.run('DELETE FROM mail_messages WHERE id = ?', [m.id]);
  }
  ctx.events.record(m.owner_id, 'mail.removed', 'email', m.id);
}

export function expireMail(ctx: AppContext, ownerId?: string) {
  const cutoff = ctx.clock.now() - MAIL_WINDOW;
  const from = `FROM mail_messages m JOIN connections c ON c.id = m.connection_id
    WHERE c.is_demo = 0 AND m.body_state <> 'removed' AND m.received_at < ? ${ownerId ? 'AND m.owner_id = ?' : ''}`;
  const params = ownerId ? [cutoff, ownerId] : [cutoff];
  // Most reads have nothing to expire and do not need a write transaction.
  if (!ctx.db.get('SELECT 1 ' + from + ' LIMIT 1', params)) return;
  ctx.db.tx(() => {
    const rows = ctx.db.all<Pick<MailRow, 'id' | 'source_key' | 'owner_id'>>(
      'SELECT m.id, m.source_key, m.owner_id ' + from, params);
    for (const row of rows) removeMail(ctx, row);
  });
}
