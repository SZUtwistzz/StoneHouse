import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { expireMail } from '../mail/retention.js';
import { getAssignmentRow } from '../campus/assignments.js';
import { getConnectionRow, isPrivateChat } from '../connections/repo.js';
import { CHANNEL_LABEL, getMessageRow, type ConversationRow } from '../messaging/service.js';

/**
 * A pointer back to the original record. Resolved on the server from ids the client sends,
 * so the dedupe key cannot be forged and inbox / conversation / mail all agree on it.
 */
export const SourceRefSchema = z.object({
  type: z.enum(['message', 'email', 'assignment']),
  connectionId: z.string(),
  connectionName: z.string(),
  conversationId: z.string().nullable(),
  messageId: z.string().nullable(),
  mailId: z.string().nullable(),
  assignmentId: z.string().nullable(),
  label: z.string().describe('设计评审 · @你 新版首页稿看一下'),
  href: z.string().describe('Deep link to the exact original (bubble / mail / assignment)'),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const SourceInputSchema = z.object({
  type: z.enum(['message', 'email', 'assignment', 'inbox']),
  id: z.string().min(1).max(64),
});

const excerpt = (s: string, n = 24) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

export interface ResolvedSource {
  key: string;
  ref: SourceRef;
  defaultTitle: string;
  defaultDueAt: number | null;
}

export function resolveSource(ctx: AppContext, ownerId: string, input: z.infer<typeof SourceInputSchema>): ResolvedSource {
  switch (input.type) {
    case 'message': {
      const m = getMessageRow(ctx, ownerId, input.id);
      const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [m.conversation_id])!;
      const conn = getConnectionRow(ctx, ownerId, m.connection_id);
      // Private chat text stays on the chat volume; the task (system disk) keeps only a neutral label.
      const privateChat = isPrivateChat(conn);
      const channel = CHANNEL_LABEL[conn.provider] ?? conn.display_name;
      return {
        // Outbound messages without a platform id yet fall back to the local id (still per-message).
        key: m.source_key ?? `msg:local:${m.id}`,
        ref: {
          type: 'message',
          connectionId: conn.id,
          connectionName: conn.display_name,
          conversationId: conv.id,
          messageId: m.id,
          mailId: null,
          assignmentId: null,
          label: privateChat ? `${channel}原消息` : `${conv.title} · ${excerpt(m.text)}`,
          href: `/messages/${conv.id}?highlightMessage=${m.id}`,
        },
        defaultTitle: privateChat ? `处理${channel}消息` : excerpt(m.text.replace(/^@\S+\s*/, ''), 30),
        defaultDueAt: null,
      };
    }
    case 'email': {
      expireMail(ctx, ownerId);
      const mail = ctx.db.get<{ id: string; connection_id: string; source_key: string; subject: string }>(
        'SELECT id, connection_id, source_key, subject FROM mail_messages WHERE id = ? AND owner_id = ?',
        [input.id, ownerId],
      );
      if (!mail) throw Errors.notFound('邮件');
      const conn = getConnectionRow(ctx, ownerId, mail.connection_id);
      return {
        key: mail.source_key,
        ref: {
          type: 'email',
          connectionId: conn.id,
          connectionName: conn.display_name,
          conversationId: null,
          messageId: null,
          mailId: mail.id,
          assignmentId: null,
          label: `${mail.subject} · ${conn.display_name}`,
          href: `/email/${mail.id}`,
        },
        defaultTitle: mail.subject,
        defaultDueAt: null,
      };
    }
    case 'assignment': {
      const a = getAssignmentRow(ctx, ownerId, input.id);
      const conn = getConnectionRow(ctx, ownerId, a.connection_id);
      return {
        key: `asg:${a.connection_id}:${a.external_id}`,
        ref: {
          type: 'assignment',
          connectionId: conn.id,
          connectionName: conn.display_name,
          conversationId: null,
          messageId: null,
          mailId: null,
          assignmentId: a.id,
          label: `${a.title} · ${a.course_name}`,
          href: `/assignments/${a.id}`,
        },
        defaultTitle: a.title,
        defaultDueAt: a.deadline_at,
      };
    }
    case 'inbox': {
      const item = ctx.db.get<{ source: string }>('SELECT source FROM priority_inbox_items WHERE id = ? AND owner_id = ?', [input.id, ownerId]);
      if (!item) throw Errors.notFound('收件箱条目');
      const ref = JSON.parse(item.source) as SourceRef;
      const id = ref.messageId ?? ref.mailId ?? ref.assignmentId;
      if (!id) throw new AppError(409, 'SOURCE_UNAVAILABLE', '这条通知的原文已不可用');
      return resolveSource(ctx, ownerId, { type: ref.type, id });
    }
  }
}
