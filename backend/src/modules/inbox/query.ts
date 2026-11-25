import type { AppContext } from '../../context.js';
import { expireFeishuChat } from '../feishu/store.js';
import { expireMail } from '../mail/retention.js';

export function expireInboxSources(ctx: AppContext, ownerId: string): void {
  expireMail(ctx, ownerId);
  expireFeishuChat(ctx);
}

// Bind the workbench clock first so a snoozed reminder becomes pending at the
// same instant on the page, navigation badge, and assistant.
export const inboxAtTime = `(SELECT *, CASE
  WHEN status = 'snoozed' AND snoozed_until <= ? THEN 'pending'
  ELSE status END AS effective_status FROM priority_inbox_items)`;
