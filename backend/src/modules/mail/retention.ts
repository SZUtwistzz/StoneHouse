import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { MAIL_WINDOW, type MailRow } from './store.js';
import { generationFor, mailAccountGeneration } from '../ai/source-access.js';

export { MAIL_WINDOW };

// Called inside the sync or retention transaction. Only tasks keep a minimal pointer to the original.
export function removeMail(ctx: AppContext, m: Pick<MailRow, 'id' | 'source_key' | 'owner_id'>, expired = false) {
  // Cache expiry is not withdrawal. Retain only opaque keys and the exact
  // grant generation, so a new authorization cannot revive this derivative.
  const state = expired ? ctx.db.get<{connection_id:string;external_id:string;membership_rev:number;mail_auth_epoch:number}>(
    'SELECT m.connection_id,m.external_id,m.membership_rev,c.mail_auth_epoch FROM mail_messages m JOIN connections c ON c.id=m.connection_id WHERE m.owner_id=? AND m.id=?',
    [m.owner_id,m.id],
  ) : undefined;
  const ref = {ownerId:m.owner_id,kind:'email' as const,id:m.id,accountId:state?.connection_id};
  const generation = state ? generationFor(ctx,ref,state.mail_auth_epoch+':'+state.membership_rev) : undefined;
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
  if (state) ctx.db.run(
    'INSERT OR REPLACE INTO housebot_expired_mail VALUES(?,?,?,?,?,?)',
    [m.owner_id,m.id,state.connection_id,sha256(state.external_id),generation,mailAccountGeneration(ctx,m.owner_id,state.connection_id,state.mail_auth_epoch)],
  );
  ctx.events.record(m.owner_id, 'mail.removed', 'email', m.id, expired ? { reason:'expired' } : {});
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
    for (const row of rows) removeMail(ctx, row, true);
  });
}

export function withdrawExpiredMail(ctx: AppContext, ownerId: string, accountId: string, removed: string[]) {
  for (const externalId of removed) {
    const rows = ctx.db.all<{source_id:string}>(
      'DELETE FROM housebot_expired_mail WHERE owner_id=? AND account_id=? AND provider_id_hash=? RETURNING source_id',
      [ownerId,accountId,sha256(externalId)],
    );
    for (const row of rows) ctx.events.record(ownerId,'mail.removed','email',row.source_id);
  }
}
