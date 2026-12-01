import type { AppContext } from '../../context.js';
import type { MailHeader } from '../../connectors/mail/types.js';
import { sha256 } from '../../platform/crypto.js';
import { newId } from '../../platform/ids.js';
import type { ConnectionRow } from '../connections/repo.js';
import { upsertInboxItem } from '../inbox/projection.js';

export const MAIL_WINDOW = 30 * 86_400_000;

export interface MailRow {
  id: string;
  owner_id: string;
  connection_id: string;
  external_id: string;
  thread_external_id: string;
  source_key: string;
  from_name: string;
  from_email: string;
  subject: string;
  preview: string;
  body: string;
  body_state: 'cached' | 'unopened' | 'removed';
  received_at: number;
  unread: number;
  membership_rev: number;
  attachments: string;
  linked_assignment_id: string | null;
}

export function mailById(ctx: AppContext, ownerId: string, id: string) {
  return ctx.db.get<MailRow>('SELECT * FROM mail_messages WHERE id = ? AND owner_id = ?', [id, ownerId]);
}

export function indexMail(ctx: AppContext, m: Pick<MailRow, 'owner_id' | 'id' | 'subject' | 'from_name' | 'from_email' | 'preview' | 'body'>) {
  ctx.search.upsert(m.owner_id, 'email', m.id, m.subject, [m.from_name, m.from_email, m.preview, m.body].join('\n'));
}

export function saveHeader(ctx: AppContext, conn: ConnectionRow, h: MailHeader) {
  const key = `mail:${conn.provider}:${conn.id}:${h.externalId}`;
  const existing = ctx.db.get<Pick<MailRow, 'id' | 'body_state' | 'from_name' | 'from_email' | 'subject' | 'preview'>>(
    'SELECT id, body_state, from_name, from_email, subject, preview FROM mail_messages WHERE source_key = ?', [key]);
  const hash = sha256(key);
  const marker = existing && existing.body_state !== 'removed' ? undefined : ctx.db.get<{
    mail_id: string; local_read: number; membership_rev: number;
  }>('SELECT mail_id, local_read, membership_rev FROM removed_mail_keys WHERE source_hash = ? AND expires_at >= ?', [hash, ctx.clock.now()]);
  const id = existing?.id ?? marker?.mail_id ?? newId('mail');
  const attachments = JSON.stringify(h.attachments);
  const updated = ctx.db.run(`INSERT INTO mail_messages (id, owner_id, connection_id, external_id, thread_external_id, source_key,
      from_name, from_email, subject, preview, body, received_at, unread, attachments, body_state, local_read, membership_rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'unopened', ?, ?)
      ON CONFLICT(connection_id, external_id) DO UPDATE SET thread_external_id = excluded.thread_external_id,
        from_name = excluded.from_name, from_email = excluded.from_email, subject = excluded.subject,
        preview = excluded.preview, received_at = excluded.received_at,
        unread = CASE WHEN local_read THEN 0 ELSE excluded.unread END,
        attachments = CASE WHEN body_state = 'cached' THEN attachments ELSE excluded.attachments END,
        body_state = CASE WHEN body_state = 'removed' THEN 'unopened' ELSE body_state END
        WHERE body_state = 'removed' OR thread_external_id <> excluded.thread_external_id OR from_name <> excluded.from_name
          OR from_email <> excluded.from_email OR subject <> excluded.subject OR preview <> excluded.preview
          OR received_at <> excluded.received_at OR (local_read = 0 AND unread <> excluded.unread)
          OR (body_state <> 'cached' AND attachments <> excluded.attachments)`,
    [id, conn.owner_id, conn.id, h.externalId, h.threadExternalId ?? h.externalId, key, h.fromName, h.fromEmail, h.subject, h.preview,
      h.receivedAt, h.unread && !marker?.local_read, attachments, marker?.local_read ?? 0, marker?.membership_rev ?? 0]);
  if (!updated.changes) return false;
  if (!existing || existing.body_state === 'removed' || existing.subject !== h.subject || existing.preview !== h.preview ||
    existing.from_name !== h.fromName || existing.from_email !== h.fromEmail) {
    indexMail(ctx, mailById(ctx, conn.owner_id, id)!);
  }
  if (marker) ctx.db.run('DELETE FROM removed_mail_keys WHERE source_hash = ?', [hash]);
  if (!existing && !marker) ctx.events.record(conn.owner_id, 'mail.received', 'email', id);
  if (!existing && !marker && h.unread && h.receivedAt > conn.created_at) {
    upsertInboxItem(ctx, conn.owner_id, { type: 'email', id }, {
      title: h.subject, subtitle: `${h.fromName} · ${conn.display_name}`, bodyPreview: h.preview, receivedAt: h.receivedAt,
      attachmentLabel: h.attachments.length ? `${h.attachments.length} 个附件` : null,
    });
  }
  return true;
}
