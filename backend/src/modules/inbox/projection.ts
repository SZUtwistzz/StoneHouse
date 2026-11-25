import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { resolveSource } from '../tasks/sources.js';

/**
 * Adds a triage item for an original record. Idempotent per original. If a task already exists for
 * the same original (e.g. converted from the conversation), it is linked so converting here returns it.
 * Run in a tx.
 */
export function upsertInboxItem(
  ctx: AppContext,
  ownerId: string,
  src: { type: 'message' | 'email'; id: string },
  item: { title: string; subtitle: string; bodyPreview: string; attachmentLabel?: string | null; receivedAt: number },
): string {
  const s = resolveSource(ctx, ownerId, src);
  const existing = ctx.db.get<{ id: string }>('SELECT id FROM inbox_items WHERE owner_id = ? AND source_key = ?', [ownerId, s.key]);
  if (existing) {
    // A later edit can explicitly mention the owner on a pre-upgrade message.
    // Keep the projection id (and any personal action or linked task).
    const promoted = ctx.db.run(
      `UPDATE inbox_items SET priority_eligible = 1, title = ?, subtitle = ?, body_preview = ?, received_at = ?, version = version + 1
       WHERE id = ? AND status = 'pending' AND priority_eligible IS NOT 1`,
      [item.title, item.subtitle, item.bodyPreview, item.receivedAt, existing.id],
    );
    if (promoted.changes) ctx.events.record(ownerId, 'inbox.updated', 'inbox_item', existing.id);
    return existing.id;
  }
  const id = newId('inb');
  const task = ctx.db.get<{ id: string }>('SELECT id FROM tasks WHERE owner_id = ? AND source_key = ?', [ownerId, s.key]);
  ctx.db.run(
    `INSERT INTO inbox_items (id, owner_id, source_key, source, title, subtitle, body_preview, attachment_label, received_at, status, task_id, priority_eligible)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [id, ownerId, s.key, JSON.stringify(s.ref), item.title, item.subtitle, item.bodyPreview, item.attachmentLabel ?? null, item.receivedAt,
      'pending', task?.id ?? null],
  );
  ctx.events.record(ownerId, 'inbox.added', 'inbox_item', id);
  return id;
}

export function retractPendingMention(ctx: AppContext, ownerId: string, key: string) {
  const item = ctx.db.get<{ id: string }>(
    "DELETE FROM inbox_items WHERE owner_id=? AND source_key=? AND status='pending' RETURNING id",
    [ownerId, key],
  );
  if (item) ctx.events.record(ownerId, 'inbox.updated', 'inbox_item', item.id);
}
