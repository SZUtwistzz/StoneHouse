import type { AppContext } from '../../context.js';
import { MailContentTooLargeError } from '../../connectors/mail/content.js';
import { MailProviderError, type MailCredentials, type MailContent } from '../../connectors/mail/types.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { enqueueSync } from '../connections/routes.js';
import { getConnectionRow, updateConnectionState, type ConnectionRow } from '../connections/repo.js';
import { indexMail, mailById, saveHeader, type MailRow } from './store.js';
import { expireMail, MAIL_WINDOW, removeMail, withdrawExpiredMail } from './retention.js';

const INTERVAL = 5 * 60_000;
type SyncState = { cursor: string | null; revision: number };

function active(c: ConnectionRow): boolean {
  return c.category === 'email' && !c.is_demo && !!c.credentials_enc && !!c.can_read && (c.status === 'ok' || c.status === 'error');
}

function authorized(ctx: AppContext, conn: ConnectionRow) {
  const current = getConnectionRow(ctx, conn.owner_id, conn.id);
  return active(current) && current.credentials_enc === conn.credentials_enc;
}

function credentials(ctx: AppContext, conn: ConnectionRow): MailCredentials {
  return JSON.parse(ctx.secrets.open(conn.credentials_enc!)) as MailCredentials;
}

const state = (ctx: AppContext, id: string) =>
  ctx.db.get<SyncState>('SELECT cursor, revision FROM mail_sync_state WHERE connection_id = ?', [id]);

function failConnection(ctx: AppContext, conn: ConnectionRow, err: unknown) {
  const auth = err instanceof MailProviderError && err.kind === 'auth';
  const code = auth ? 'MAIL_REAUTH_REQUIRED' : 'MAIL_UNAVAILABLE';
  updateConnectionState(ctx, conn, { status: auth ? 'needs_reauth' : 'error', last_error_code: code }, 'mail_failed');
  return code;
}

export async function syncMailConnection(ctx: AppContext, ownerId: string, connectionId: string, trigger: string) {
  const conn = getConnectionRow(ctx, ownerId, connectionId);
  const gateway = ctx.mail;
  if (!gateway || !active(conn)) return;
  const runId = newId('sync');
  const started = ctx.clock.now();
  const ticket = ctx.db.tx(() => {
    ctx.db.run(`INSERT INTO sync_runs (id, owner_id, connection_id, trigger, status, started_at)
      VALUES (?, ?, ?, ?, 'running', ?)`, [runId, ownerId, connectionId, trigger, started]);
    return ctx.db.get<SyncState>(`INSERT INTO mail_sync_state (connection_id, revision, last_attempt_at)
      VALUES (?, 1, ?) ON CONFLICT(connection_id) DO UPDATE SET revision = revision + 1,
      last_attempt_at = excluded.last_attempt_at RETURNING revision, cursor`, [connectionId, started])!;
  });
  const current = () => authorized(ctx, conn) && state(ctx, connectionId)?.revision === ticket.revision;
  const finish = (code: string | null, count = 0) => {
    const status = code ? 'failed' : 'ok';
    ctx.db.run('UPDATE sync_runs SET status = ?, finished_at = ?, scopes_total = 1, scopes_ok = ?, changes = ?, error_code = ? WHERE id = ?',
      [status, ctx.clock.now(), !code, count, code, runId]);
    ctx.events.record(ownerId, 'sync.completed', 'connection', connectionId, { syncRunId: runId, status, changes: count, errorCode: code });
  };
  try {
    const changes = await ctx.mailReads.run(conn.id, signal =>
      gateway.sync(credentials(ctx, conn), ticket.cursor, started - MAIL_WINDOW, signal));
    ctx.db.tx(() => {
      if (!current()) return finish('MAIL_SYNC_SUPERSEDED');
      const cutoff = ctx.clock.now() - MAIL_WINDOW;
      const headers = new Map(changes.messages.map(h => [h.externalId, h]));
      const removed = new Set(changes.removed);
      withdrawExpiredMail(ctx,ownerId,connectionId,changes.removed);
      const rows = ctx.db.all<Pick<MailRow, 'id' | 'owner_id' | 'external_id' | 'source_key' | 'received_at'>>(
        `SELECT id, owner_id, external_id, source_key, received_at FROM mail_messages WHERE connection_id = ? AND body_state <> 'removed'`, [connectionId]);
      let count = 0;
      for (const row of rows) {
        if (removed.has(row.external_id) || (changes.snapshot && !headers.has(row.external_id)) ||
          (headers.get(row.external_id)?.receivedAt ?? row.received_at) < cutoff) {
          removeMail(ctx, row, !removed.has(row.external_id) && (headers.get(row.external_id)?.receivedAt ?? row.received_at) < cutoff);
          count++;
        }
      }
      for (const h of headers.values()) {
        if (h.receivedAt >= cutoff && !removed.has(h.externalId) && saveHeader(ctx, conn, h)) {
          count++;
        }
      }
      ctx.db.run('UPDATE mail_sync_state SET cursor = ? WHERE connection_id = ?', [changes.cursor, connectionId]);
      updateConnectionState(ctx, conn, { status: 'ok', last_success_at: ctx.clock.now(), last_error_code: null }, 'mail_synced');
      finish(null, count);
    });
  } catch (err) {
    ctx.db.tx(() => finish(current() ? failConnection(ctx, conn, err) : 'MAIL_SYNC_SUPERSEDED'));
  }
}

export function maintainMail(ctx: AppContext) {
  expireMail(ctx);
  ctx.db.run('DELETE FROM removed_mail_keys WHERE expires_at < ?', [ctx.clock.now()]);
  if (!ctx.mail) return;
  ctx.db.tx(() => {
    const due = ctx.db.all<ConnectionRow>(`SELECT c.* FROM connections c LEFT JOIN mail_sync_state s ON s.connection_id = c.id
      WHERE c.category = 'email' AND c.is_demo = 0 AND c.can_read = 1 AND c.credentials_enc IS NOT NULL
      AND c.status IN ('ok','error') AND (s.last_attempt_at IS NULL OR s.last_attempt_at <= ?)`, [ctx.clock.now() - INTERVAL]);
    for (const row of due) enqueueSync(ctx, row, 'scheduled');
  });
}

const removedError = () => new AppError(410, 'MAIL_REMOVED', '这封邮件已离开收件箱或超过 30 天，正文缓存已清理');
const authError = (id: string) => new AppError(409, 'MAIL_REAUTH_REQUIRED', '请先连接邮箱，再读取正文', {
  nextAction: { kind: 'open_connection', href: `/connections?focus=${id}` },
});

export async function readMailBody(ctx: AppContext, ownerId: string, id: string): Promise<MailContent> {
  expireMail(ctx, ownerId);
  const original = mailById(ctx, ownerId, id);
  if (!original) throw Errors.notFound('邮件');
  if (original.body_state === 'removed') throw removedError();
  if (original.body_state === 'cached') return { body: original.body, attachments: JSON.parse(original.attachments) };
  const gateway = ctx.assistantMailReader ?? ctx.mail;
  const conn = getConnectionRow(ctx, ownerId, original.connection_id);
  if (!gateway || !active(conn)) throw authError(conn.id);
  const revision = state(ctx, conn.id)?.revision;
  const recheck = () => {
    const m = mailById(ctx, ownerId, id);
    if (!m || m.body_state === 'removed' || m.membership_rev !== original.membership_rev) throw removedError();
    if (!authorized(ctx, conn)) throw authError(conn.id);
    return m;
  };
  let content: MailContent;
  try {
    content = await ctx.mailReads.run(conn.id, signal =>
      gateway.readBody(credentials(ctx, conn), original.external_id, signal));
  } catch (err) {
    expireMail(ctx, ownerId);
    const result = ctx.db.tx(() => {
      const m = recheck();
      if (err instanceof MailProviderError && err.kind === 'gone') {
        // Fence any scan started before membership was disproved. A fresh snapshot reconciles a concurrent move back to Inbox.
        removeMail(ctx, m);
        ctx.db.run('UPDATE mail_sync_state SET revision = revision + 1, cursor = NULL, last_attempt_at = 0 WHERE connection_id = ?', [conn.id]);
        return removedError();
      }
      if (m.body_state === 'cached') return { body: m.body, attachments: JSON.parse(m.attachments) };
      if (err instanceof MailProviderError && err.kind === 'auth') {
        if (state(ctx, conn.id)?.revision === revision) failConnection(ctx, conn, err);
        return authError(conn.id);
      }
      if (err instanceof MailContentTooLargeError) {
        return new AppError(413, 'MAIL_BODY_TOO_LARGE', '这封邮件超过本地正文读取上限，请在原邮箱查看。');
      }
      return new AppError(503, 'MAIL_BODY_UNAVAILABLE', '暂时无法读取正文，请稍后重试', { retryable: true });
    });
    if (result instanceof AppError) throw result;
    return result;
  }
  // Commit expiry cleanup even if the late body itself must be rejected.
  expireMail(ctx, ownerId);
  return ctx.db.tx(() => {
    const m = recheck();
    if (m.body_state === 'cached') return { body: m.body, attachments: JSON.parse(m.attachments) };
    ctx.db.run(`UPDATE mail_messages SET body = ?, attachments = ?, body_state = 'cached' WHERE id = ?`,
      [content.body, JSON.stringify(content.attachments), id]);
    indexMail(ctx, { ...m, body: content.body });
    ctx.events.record(ownerId, 'mail.updated', 'email', id);
    return content;
  });
}
