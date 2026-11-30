import type { AppContext } from '../../context.js';
import { checkHardBlockedIntent } from '../ai/tools.js';
import { protectedText } from './pi-privacy.js';

interface WatchAnchor {
  type: string;
  connection_id: string;
  conversation_id: string | null;
  message_id: string | null;
  mail_id: string | null;
  seq: number;
  created_at: number;
  instruction: string;
}
interface Activity {
  incoming: number;
  latest: number | null;
}
export interface SourceActivity {
  kind: 'message' | 'email';
  available: boolean;
  incoming: number;
  latest: number | null;
}

// The owner chooses a source by delegating an existing source-linked workbench task.
// The model never supplies a conversation, sender, account, thread or even a lookup argument.
export function sourceActivity(ctx: AppContext, ownerId: string, taskId: string): SourceActivity | null {
  const anchor = ctx.db.get<WatchAnchor>(
    `SELECT t.source->>'type' AS type,t.source->>'connectionId' AS connection_id,
      t.source->>'conversationId' AS conversation_id,t.source->>'messageId' AS message_id,t.source->>'mailId' AS mail_id,a.instruction,d.seq,d.created_at
    FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id
    JOIN domain_events d ON d.owner_id=a.owner_id AND d.entity_id=a.task_id AND d.entity_type='task' AND d.type='assistant.delegated'
    WHERE a.owner_id=? AND a.task_id=? AND a.origin='user' AND a.revision_instruction IS NULL AND t.source->>'type' IN ('message','email')
    ORDER BY d.seq DESC LIMIT 1`,
    [ownerId, taskId],
  );
  if (!anchor) return null;
  const instruction = anchor.instruction;
  if (
    checkHardBlockedIntent(instruction) ||
    protectedText(ctx, ownerId, instruction) ||
    !/(提醒|通知|告诉我|通知我|notify|alert|let me know)/i.test(instruction) ||
    !/(回复|回覆|回信|新消息|新訊息|新邮件|新郵件|repl(?:y|ies)|new message|response)/i.test(instruction)
  )
    return null;
  const kind = anchor.type === 'email' ? 'email' : 'message';
  const unavailable: SourceActivity = { kind, available: false, incoming: 0, latest: null };
  if (kind === 'message') {
    const canRead = ctx.db.get(
      "SELECT 1 FROM connections WHERE owner_id=? AND id=? AND category='chat' AND can_read=1 AND status='ok'",
      [ownerId, anchor.connection_id],
    );
    if (!canRead || !anchor.conversation_id || !anchor.message_id) return unavailable;
    const anyParticipant = /(任何人|任意|有人|任何新消息|anyone|any new message)/i.test(instruction);
    // Direction and conversation kind are attested at ingestion on the mounted chat volume.
    // Legacy events without this receipt, edited/deleted records and history imports are excluded.
    const stats = ctx.db.get<Activity>(
      `SELECT COUNT(DISTINCT e.entity_id) AS incoming,
        MAX(CAST(e.payload->>'sentAt' AS INTEGER)) AS latest
      FROM domain_events e WHERE e.owner_id=? AND e.seq>? AND e.type='message.received' AND e.entity_type='message'
      AND e.payload->>'connectionId'=? AND e.payload->>'conversationId'=? AND e.entity_id<>?
      AND e.payload->>'direction'='in' AND e.payload->>'newIncoming'=1 AND json_type(e.payload,'$.sentAt')='integer'
      AND CAST(e.payload->>'sentAt' AS INTEGER)>=? AND (e.payload->>'chatType'='direct' OR (? AND e.payload->>'chatType'='group'))`,
      [
        ownerId,
        anchor.seq,
        anchor.connection_id,
        anchor.conversation_id,
        anchor.message_id,
        anchor.created_at,
        anyParticipant,
      ],
    )!;
    return { kind, available: true, ...stats };
  }
  // Gmail supplies authoritative thread IDs. Plain IMAP imports have only per-message IDs.
  const original = ctx.db.get<{ thread_external_id: string }>(
    `SELECT m.thread_external_id FROM mail_messages m
    JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
    WHERE m.owner_id=? AND m.connection_id=? AND m.id=? AND m.body_state<>'removed'
    AND c.provider='gmail' AND c.can_read=1 AND c.status='ok' AND m.thread_external_id<>''
    AND instr(c.external_account_id,'@')>1 AND instr(m.from_email,'@')>1 AND lower(m.from_email)<>lower(c.external_account_id)`,
    [ownerId, anchor.connection_id, anchor.mail_id],
  );
  if (!original) return unavailable;
  const stats = ctx.db.get<Activity>(
    `SELECT COUNT(DISTINCT m.id) AS incoming,MAX(m.received_at) AS latest
    FROM domain_events e JOIN mail_messages m ON m.id=e.entity_id AND m.owner_id=e.owner_id
    JOIN mail_messages original ON original.id=? AND original.owner_id=m.owner_id AND original.connection_id=m.connection_id
    JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
    WHERE e.owner_id=? AND e.seq>? AND e.type='mail.received' AND e.entity_type='email' AND m.connection_id=?
    AND m.thread_external_id=? AND m.id<>original.id AND m.received_at>=? AND m.body_state<>'removed'
    AND lower(m.from_email)=lower(original.from_email) AND lower(m.from_email)<>lower(c.external_account_id)`,
    [anchor.mail_id, ownerId, anchor.seq, anchor.connection_id, original.thread_external_id, anchor.created_at],
  )!;
  return { kind, available: true, ...stats };
}
