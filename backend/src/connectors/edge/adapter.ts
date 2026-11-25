import type { AppContext } from '../../context.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso } from '../../platform/time.js';
import {
  DeliveryUnknownError,
  type ChatAdapter,
  type ChatLookupResult,
  type ChatSendRequest,
  type ChatSendResult,
  type ConnectionHandle,
  type VerifyResult,
} from '../types.js';
import {
  cancelIfPending,
  commandResult,
  edgeHub,
  edgeTiming,
  enqueueCommand,
  isEdgeAlive,
  type EdgeRow,
  type LookupResult,
  type SendResult,
} from '../../modules/bridge/service.js';

/** 主号保护：每个渠道每 3 秒最多 1 条、每小时最多 60 条。 */
const perBurst = new RateLimiter(1, 3_000);
const perHour = new RateLimiter(60, 60 * 60_000);

/**
 * QQ (NapCat) and 微信 (iPad protocol) through the Guangzhou edge. The edge long-polls the
 * workbench for commands; this adapter turns one send into exactly one command and never
 * re-issues it. When the edge took the command but did not answer, the outcome is unknown and
 * the existing reconcile flow asks the edge to look the message up in the original conversation.
 */
export class EdgeChatAdapter implements ChatAdapter {
  readonly kind = 'chat' as const;
  constructor(private readonly ctx: AppContext) {}

  private edge(conn: ConnectionHandle): EdgeRow | undefined {
    const edgeId = (conn.config as { edgeId?: string }).edgeId;
    if (!edgeId) return undefined;
    return this.ctx.db.get<EdgeRow>('SELECT * FROM chat_edges WHERE id = ? AND owner_id = ?', [edgeId, conn.ownerId]);
  }

  private chatType(conn: ConnectionHandle, externalConversationId: string): 'direct' | 'group' {
    const row = this.ctx.db.get<{ chat_type: string }>('SELECT chat_type FROM conversations WHERE connection_id = ? AND external_id = ?', [
      conn.id,
      externalConversationId,
    ]);
    return row?.chat_type === 'group' ? 'group' : 'direct';
  }

  private messageId(conn: ConnectionHandle, clientMessageId: string): string | null {
    return (
      this.ctx.db.get<{ id: string }>('SELECT id FROM messages WHERE connection_id = ? AND client_message_id = ?', [conn.id, clientMessageId])?.id ?? null
    );
  }

  async verify(conn: ConnectionHandle): Promise<VerifyResult> {
    const edge = this.edge(conn);
    const state = (conn.config as { channelState?: string }).channelState;
    if (!edge || edge.revoked_at) return { ok: false, errorCode: 'AUTH_REVOKED' };
    if (!isEdgeAlive(edge)) return { ok: false, errorCode: 'UNREACHABLE' };
    if (state === 'logged_out') return { ok: false, errorCode: 'AUTH_EXPIRED' };
    return { ok: state === 'online', canRead: true, canSendAsSelf: state === 'online' };
  }

  async send(conn: ConnectionHandle, req: ChatSendRequest): Promise<ChatSendResult> {
    const edge = this.edge(conn);
    if (!edge || !isEdgeAlive(edge)) {
      return { outcome: 'rejected', code: 'BRIDGE_OFFLINE', message: '广州节点离线，消息未发出', retryable: true };
    }
    if (perBurst.check(conn.id) || perHour.check(conn.id)) {
      return { outcome: 'rejected', code: 'RATE_LIMITED', message: '发送过于频繁，为保护账号已暂停', retryable: true };
    }
    const commandId = enqueueCommand(this.ctx, edge, { id: conn.id, owner_id: conn.ownerId }, 'send', this.messageId(conn, req.clientMessageId), {
      conversationExternalId: req.externalConversationId,
      chatType: this.chatType(conn, req.externalConversationId),
      clientMessageId: req.clientMessageId,
      text: req.text,
    });
    const result =
      (await edgeHub(this.ctx).waitForResult<SendResult>(commandId, edgeTiming.sendWaitMs)) ?? commandResult<SendResult>(this.ctx, commandId);
    if (result) return toSendResult(result);
    if (cancelIfPending(this.ctx, commandId)) {
      // The edge never took the command: nothing left the workbench.
      return { outcome: 'rejected', code: 'BRIDGE_OFFLINE', message: '广州节点未响应，消息未发出', retryable: true };
    }
    const late = commandResult<SendResult>(this.ctx, commandId);
    if (late) return toSendResult(late);
    throw new DeliveryUnknownError('edge took the send command but did not answer');
  }

  async lookupDelivery(
    conn: ConnectionHandle,
    req: { externalConversationId: string; clientMessageId: string; text: string; sentAfter: number },
  ): Promise<ChatLookupResult> {
    const edge = this.edge(conn);
    if (!edge || !isEdgeAlive(edge)) return { outcome: 'unknown' };
    const commandId = enqueueCommand(this.ctx, edge, { id: conn.id, owner_id: conn.ownerId }, 'lookup', this.messageId(conn, req.clientMessageId), {
      conversationExternalId: req.externalConversationId,
      chatType: this.chatType(conn, req.externalConversationId),
      clientMessageId: req.clientMessageId,
      text: req.text,
      sentAfter: toBjIso(req.sentAfter),
    });
    const result =
      (await edgeHub(this.ctx).waitForResult<LookupResult>(commandId, edgeTiming.lookupWaitMs)) ?? commandResult<LookupResult>(this.ctx, commandId);
    if (!result) {
      cancelIfPending(this.ctx, commandId);
      return { outcome: 'unknown' };
    }
    if (result.outcome === 'delivered') return { outcome: 'delivered', externalMessageId: result.externalMessageId, deliveredAt: Date.parse(result.at) };
    return result;
  }
}

function toSendResult(r: SendResult): ChatSendResult {
  if (r.outcome === 'accepted') return { outcome: 'accepted', externalMessageId: r.externalMessageId, acceptedAt: Date.parse(r.at) };
  const code = r.riskSignal ? 'RISK_SIGNAL' : r.code === 'SEND_SCOPE_NOT_ALLOWED' ? 'SEND_SCOPE_NOT_ALLOWED' : 'PLATFORM_REJECTED';
  return { outcome: 'rejected', code, message: r.message, retryable: r.retryable };
}
