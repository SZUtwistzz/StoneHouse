import type { Db } from '../../platform/db/db.js';
import { newId } from '../../platform/ids.js';
import {
  AuthSourceError,
  DeliveryUnknownError,
  type ChatAdapter,
  type ChatLookupResult,
  type ChatSendRequest,
  type ChatSendResult,
  type ConnectionHandle,
} from '../types.js';

/**
 * One-shot faults consumed in order by the next send/lookup calls on a connection:
 * - `reject`               platform refuses before delivering (definitely not sent)
 * - `timeout`              call times out and the message never arrived
 * - `receipt_lost`         message delivered, but our call times out (outcome unknown to us)
 * - `lookup_unavailable`   the next delivery lookup cannot tell (stays pending_confirmation)
 * - `auth_revoked`         the platform says our authorisation is gone
 */
export type MockChatFault = 'reject' | 'timeout' | 'receipt_lost' | 'lookup_unavailable' | 'auth_revoked';

/**
 * Mock chat platform for 微信 / QQ / 飞书 until real access is decided. Like a real platform it
 * does NOT deduplicate: sending the same client id twice delivers twice. That is deliberate —
 * tests prove Stone House itself never double-sends.
 */
export class MockChatAdapter implements ChatAdapter {
  readonly kind = 'chat' as const;
  constructor(private readonly db: Db) {}

  private popFault(connectionId: string, allowed: MockChatFault[]): MockChatFault | null {
    const row = this.db.get<{ config: string }>('SELECT config FROM connections WHERE id = ?', [connectionId]);
    const cfg = JSON.parse(row?.config ?? '{}') as { faults?: MockChatFault[] };
    const faults = cfg.faults ?? [];
    const idx = faults.findIndex((f) => allowed.includes(f));
    if (idx < 0) return null;
    const [fault] = faults.splice(idx, 1);
    this.db.run('UPDATE connections SET config = ? WHERE id = ?', [JSON.stringify({ ...cfg, faults }), connectionId]);
    return fault!;
  }

  async verify() {
    return { ok: true, canRead: true, canSendAsSelf: true };
  }

  private deliver(conn: ConnectionHandle, req: ChatSendRequest): string {
    const id = newId('mockmsg');
    this.db.run(
      `INSERT INTO mock_chat_deliveries (id, connection_id, external_conversation_id, client_message_id, text, delivered_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, conn.id, req.externalConversationId, req.clientMessageId, req.text, Date.now()],
    );
    return id;
  }

  async send(conn: ConnectionHandle, req: ChatSendRequest): Promise<ChatSendResult> {
    await new Promise((r) => setTimeout(r, 5));
    const fault = this.popFault(conn.id, ['reject', 'timeout', 'receipt_lost', 'auth_revoked']);
    if (fault === 'auth_revoked') throw new AuthSourceError('mock: authorisation revoked', 'AUTH_REVOKED');
    if (fault === 'reject') return { outcome: 'rejected', code: 'PLATFORM_REJECTED', message: '平台拒绝了这条消息', retryable: true };
    if (fault === 'timeout') throw new DeliveryUnknownError('mock: request timed out');
    const externalMessageId = this.deliver(conn, req);
    if (fault === 'receipt_lost') throw new DeliveryUnknownError('mock: delivered but receipt lost');
    return { outcome: 'accepted', externalMessageId, acceptedAt: Date.now() };
  }

  async lookupDelivery(conn: ConnectionHandle, req: { externalConversationId: string; clientMessageId: string }): Promise<ChatLookupResult> {
    if (this.popFault(conn.id, ['lookup_unavailable'])) return { outcome: 'unknown' };
    const row = this.db.get<{ id: string; delivered_at: number }>(
      `SELECT id, delivered_at FROM mock_chat_deliveries WHERE connection_id = ? AND external_conversation_id = ? AND client_message_id = ?
       ORDER BY delivered_at LIMIT 1`,
      [conn.id, req.externalConversationId, req.clientMessageId],
    );
    return row ? { outcome: 'delivered', externalMessageId: row.id, deliveredAt: row.delivered_at } : { outcome: 'not_delivered' };
  }
}
