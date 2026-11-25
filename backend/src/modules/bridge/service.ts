import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId, randomToken } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { agoLabel, parseJson } from '../shared.js';
import { ConnectionViewSchema, toConnectionView, updateConnectionState, type ConnectionRow } from '../connections/repo.js';
import { retractPendingMention, upsertInboxItem } from '../inbox/projection.js';
import { applyDelivered, ingestInbound, messageSourceKey, type ConversationRow, type MessageRow } from '../messaging/service.js';
import { InboundParts, QqId } from './media-schema.js';
import { mediaInputConflict, rememberMedia, replayMedia } from './media.js';
import { EdgeHub } from './hub.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

export const EDGE_ADAPTER = 'edge';
export const EDGE_CHANNELS = ['qq', 'wechat'] as const;
export type EdgeChannel = (typeof EDGE_CHANNELS)[number];
export const EDGE_CHANNEL_NAME: Record<EdgeChannel, string> = { qq: 'QQ', wechat: '微信' };
export const EDGE_SEND_SCOPES = ['direct', 'group'] as const;
export type EdgeSendScope = (typeof EDGE_SEND_SCOPES)[number];
export const QqAccountRoleSchema = z.literal('main_read_only').optional();
type QqAccountRole = z.infer<typeof QqAccountRoleSchema>;

/** No poll for this long ⇒ the edge is offline: cached messages stay readable, sending stops. */
export const EDGE_OFFLINE_AFTER_MS = 90_000;
/**
 * pickupMs: a command not picked up within this window is cancelled — it never reached the edge.
 * sendWaitMs / lookupWaitMs: how long the sending job waits for the edge's answer.
 * Mutable only so tests can shorten the waits.
 */
export const edgeTiming = { pickupMs: 8_000, sendWaitMs: 12_000, lookupWaitMs: 10_000 };
export const POLL_MAX_WAIT_MS = 25_000;
/** Inbound echoes of our own sends are matched to pending bubbles created this recently. */
const ECHO_MATCH_WINDOW_MS = 2 * 60_000;

const CHANNEL_NOTE: Record<EdgeChannel, string> = {
  qq: '广州转发程序在内存中暂存消息，新加坡聊天卷保存副本。NapCat 使用非官方接口，QQ 可能要求验证或限制账号。',
  wechat: '经广州节点与 iPad 协议服务商以你的微信登录；服务商可接触登录态与消息内容。非官方接口，存在风控风险。',
};

const AVATAR_COLORS = ['#C2410C', '#0F766E', '#4D7C0F', '#1D4ED8', '#7C3AED', '#B45309', '#BE185D', '#475569'];

// ---------------------------------------------------------------------------------------------
// Rows, config and the in-process hub
// ---------------------------------------------------------------------------------------------

export interface EdgeRow {
  id: string;
  owner_id: string;
  name: string;
  token_hash: string | null;
  token_created_at: number | null;
  token_creation_key: string | null;
  revoked_at: number | null;
  last_poll_at: number | null;
  last_inbound_at: number | null;
  agent_version: string | null;
  created_at: number;
  updated_at: number;
  version: number;
}

export type ChannelState = 'connecting' | 'online' | 'logged_out' | 'risk';

export interface EdgeConnectionConfig {
  edgeId: string;
  channel: EdgeChannel;
  qqAccountRole?: QqAccountRole;
  /** Sending as self cannot be enabled before this time (主号保护：先只读观察). */
  observationEndsAt: number;
  /** Approved conversation scopes when can_send_as_self=1 (e.g. ['direct'] or ['direct','group']). */
  allowedSendKinds?: EdgeSendScope[];
  channelState?: ChannelState;
  channelDetail?: string | null;
  riskAt?: number;
  privateRepliesApprovedAt?: number;
  qqLastInterruptionAt?: number;
  qqHistoryGaps?: Partial<Record<Exclude<QqGap, 'restart' | 'identity'>, number>>;
}

interface CommandRow {
  id: string;
  owner_id: string;
  edge_id: string;
  connection_id: string;
  message_id: string | null;
  kind: 'send' | 'lookup';
  payload: string;
  status: 'pending' | 'picked' | 'done' | 'cancelled' | 'expired';
  result: string | null;
  created_at: number;
  expires_at: number;
  picked_at: number | null;
  finished_at: number | null;
}

const hubs = new WeakMap<AppContext, EdgeHub>();
export function edgeHub(ctx: AppContext): EdgeHub {
  let hub = hubs.get(ctx);
  if (!hub) hubs.set(ctx, (hub = new EdgeHub()));
  return hub;
}

export function edgeConfig(conn: Pick<ConnectionRow, 'config'>): EdgeConnectionConfig {
  return parseJson<EdgeConnectionConfig>(conn.config, {} as EdgeConnectionConfig);
}

export function normalizeEdgeSendKinds(kinds?: readonly string[]): EdgeSendScope[] {
  if (!Array.isArray(kinds)) return [];
  const out = new Set<EdgeSendScope>();
  for (const k of kinds) {
    if (k === 'direct' || k === 'group') out.add(k);
  }
  return [...out];
}

export function edgeAllowedSendKinds(conn: Pick<ConnectionRow, 'adapter' | 'can_send_as_self' | 'config'>): EdgeSendScope[] {
  if (conn.adapter !== EDGE_ADAPTER || conn.can_send_as_self !== 1) return [];
  const cfg = edgeConfig(conn);
  if (cfg.qqAccountRole === 'main_read_only') return [];
  if (!Array.isArray(cfg.allowedSendKinds)) return ['direct'];
  return normalizeEdgeSendKinds(cfg.allowedSendKinds);
}

export function edgeReplyScopeLabel(canSendAsSelf: boolean, allowedSendKinds: readonly EdgeSendScope[]): string {
  if (!canSendAsSelf || allowedSendKinds.length === 0) return '观察期结束后可开启本人回复（仅已有会话）';
  const hasDirect = allowedSendKinds.includes('direct');
  const hasGroup = allowedSendKinds.includes('group');
  if (hasDirect && hasGroup) return '私聊与群聊（仅已有会话）';
  if (hasDirect) return '仅私聊（仅已有会话）';
  return '仅群聊（仅已有会话）';
}

export function isEdgeAlive(edge: Pick<EdgeRow, 'last_poll_at' | 'revoked_at'>, now = Date.now()): boolean {
  return !edge.revoked_at && edge.last_poll_at !== null && now - edge.last_poll_at < EDGE_OFFLINE_AFTER_MS;
}

export function getEdge(ctx: AppContext, ownerId: string, id: string): EdgeRow {
  const row = ctx.db.get<EdgeRow>('SELECT * FROM chat_edges WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('国内节点');
  return row;
}

export function edgeForConnection(ctx: AppContext, conn: Pick<ConnectionRow, 'config' | 'owner_id'>): EdgeRow | undefined {
  const { edgeId } = edgeConfig(conn);
  if (!edgeId) return undefined;
  return ctx.db.get<EdgeRow>('SELECT * FROM chat_edges WHERE id = ? AND owner_id = ?', [edgeId, conn.owner_id]);
}

export function edgeConnections(ctx: AppContext, edge: Pick<EdgeRow, 'id' | 'owner_id'>): ConnectionRow[] {
  return ctx.db.all<ConnectionRow>(
    `SELECT * FROM connections WHERE owner_id = ? AND adapter = ? AND json_extract(config, '$.edgeId') = ? ORDER BY created_at, rowid`,
    [edge.owner_id, EDGE_ADAPTER, edge.id],
  );
}

function requireChatStorage(ctx: AppContext): void {
  if (!ctx.db.chatStorageReady) {
    throw new AppError(503, 'CHAT_STORAGE_UNAVAILABLE', '聊天存储未挂载，不能接入真实 QQ / 微信', { nextAction: { kind: 'none' } });
  }
}

// ---------------------------------------------------------------------------------------------
// Owner-facing: create, rotate token, revoke, view
// ---------------------------------------------------------------------------------------------

export const EdgeViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  online: z.boolean().describe('最近 90 秒内有轮询'),
  statusLabel: z.string().describe('在线 · 刚刚 / 离线 · 3 分钟前 / 尚未连接 / 已停用'),
  lastSeenAt: z.string().nullable(),
  lastSeenLabel: z.string().nullable(),
  hasToken: z.boolean(),
  tokenCreatedAt: z.string().nullable(),
  revoked: z.boolean(),
  agentVersion: z.string().nullable(),
  connections: z.array(
    ConnectionViewSchema.extend({
      channel: z.enum(EDGE_CHANNELS),
      qqAccountRole: QqAccountRoleSchema,
      channelState: z.enum(['connecting', 'online', 'logged_out', 'risk']).nullable(),
      channelDetail: z.string().nullable(),
      observationEndsAt: z.string().describe('之前不能开启本人发送'),
      allowedSendKinds: z.array(z.enum(EDGE_SEND_SCOPES)).optional(),
    }),
  ),
  version: z.number().int(),
});
export type EdgeView = z.infer<typeof EdgeViewSchema>;

export function toEdgeView(ctx: AppContext, edge: EdgeRow): EdgeView {
  const now = Date.now();
  const online = isEdgeAlive(edge, now);
  const seen = agoLabel(edge.last_poll_at, now);
  return {
    id: edge.id,
    name: edge.name,
    online,
    statusLabel: edge.revoked_at ? '已停用' : online ? `在线 · ${seen}` : edge.last_poll_at ? `离线 · ${seen}` : '尚未连接',
    lastSeenAt: toBjIsoOrNull(edge.last_poll_at),
    lastSeenLabel: seen,
    hasToken: !!edge.token_hash,
    tokenCreatedAt: toBjIsoOrNull(edge.token_created_at),
    revoked: !!edge.revoked_at,
    agentVersion: edge.agent_version,
    connections: edgeConnections(ctx, edge).map((c) => {
      const cfg = edgeConfig(c);
      return {
        ...toConnectionView(ctx, c),
        channel: cfg.channel,
        qqAccountRole: cfg.qqAccountRole,
        channelState: cfg.channelState ?? null,
        channelDetail: cfg.channelDetail ?? null,
        observationEndsAt: toBjIso(cfg.observationEndsAt),
        allowedSendKinds: edgeAllowedSendKinds(c),
      };
    }),
    version: edge.version,
  };
}

export const CreateEdgeSchema = z.object({
  name: z.string().trim().min(1).max(40).default('广州节点'),
  channels: z.array(z.enum(EDGE_CHANNELS)).min(1).max(2),
  qqAccountRole: QqAccountRoleSchema,
  observationDays: z.number().int().min(0).max(30).default(7).describe('只读观察期，到期前不能开启本人发送'),
}).refine(input => !input.qqAccountRole || (input.channels.length === 1 && input.channels[0] === 'qq'),
  { message: '大号只读节点仅可绑定一个 QQ 渠道', path: ['channels'] });

export function createEdge(ctx: AppContext, ownerId: string, input: z.infer<typeof CreateEdgeSchema>): EdgeRow {
  requireChatStorage(ctx);
  return ctx.db.tx(() => {
    const channels = [...new Set(input.channels)];
    for (const channel of channels) {
      const taken = ctx.db.get<{ id: string }>(
        `SELECT id FROM connections WHERE owner_id = ? AND adapter = ? AND provider = ? AND status <> 'disconnected'
           AND json_extract(config, '$.qqAccountRole') IS ?`,
        [ownerId, EDGE_ADAPTER, channel, input.qqAccountRole ?? null],
      );
      if (taken) {
        throw new AppError(409, 'EDGE_CHANNEL_EXISTS', `${EDGE_CHANNEL_NAME[channel]}已由另一个国内节点接入，请先停用旧节点`, {
          nextAction: { kind: 'open_connection', href: `/connections?focus=${taken.id}` },
        });
      }
    }
    const now = Date.now();
    const edgeId = newId('edge', now);
    ctx.db.run(`INSERT INTO chat_edges (id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`, [
      edgeId,
      ownerId,
      input.name,
      now,
      now,
    ]);
    for (const channel of channels) {
      const config: EdgeConnectionConfig = { edgeId, channel, qqAccountRole: input.qqAccountRole, observationEndsAt: now + input.observationDays * 86_400_000 };
      const id = newId('conn', now);
      ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter, status,
           can_read, can_send_as_self, read_scope, reply_scope, note, config, is_demo, created_at, updated_at)
         VALUES (?, ?, ?, 'chat', ?, NULL, ?, ?, 'unverified', 1, 0, ?, ?, ?, ?, 0, ?, ?)`,
        [
          id,
          ownerId,
          channel,
          input.qqAccountRole ? 'QQ 大号' : EDGE_CHANNEL_NAME[channel],
          `edge:${edgeId}:${channel}`,
          EDGE_ADAPTER,
          input.qqAccountRole ? '私聊、各群直接 @ 大号、指定群全部消息' : '私聊与群聊（经广州节点）',
          input.qqAccountRole ? '仅接收消息' : edgeReplyScopeLabel(false, []),
          CHANNEL_NOTE[channel],
          JSON.stringify(config),
          now,
          now,
        ],
      );
      ctx.events.record(ownerId, 'connection.updated', 'connection', id, { reason: 'edge_created' });
    }
    ctx.events.record(ownerId, 'edge.updated', 'edge', edgeId, { reason: 'created' });
    return getEdge(ctx, ownerId, edgeId);
  });
}

/**
 * Issues a new edge token, replacing the previous one. The plaintext is returned exactly once:
 * a replay of the same Idempotency-Key gets the edge id only, and the generic receipt cache
 * never stores the token.
 */
export function rotateEdgeToken(ctx: AppContext, ownerId: string, edgeId: string, idemKey: string): { edge: EdgeRow; token: string | null } {
  return ctx.db.tx(() => {
    const edge = getEdge(ctx, ownerId, edgeId);
    if (edge.revoked_at) throw new AppError(409, 'EDGE_REVOKED', '国内节点已停用，请新建节点', { nextAction: { kind: 'none' } });
    if (edge.token_creation_key === idemKey) return { edge, token: null };
    const token = `she_${randomToken(32)}`;
    const now = Date.now();
    ctx.db.run(
      `UPDATE chat_edges SET token_hash = ?, token_created_at = ?, token_creation_key = ?, version = version + 1, updated_at = ? WHERE id = ?`,
      [sha256(token), now, idemKey, now, edge.id],
    );
    ctx.db.run('UPDATE idempotency_keys SET status_code = 200, response_body = ?, completed_at = ? WHERE owner_id = ? AND key = ?', [
      JSON.stringify({ edgeId: edge.id, token: null }),
      now,
      ownerId,
      idemKey,
    ]);
    ctx.events.record(ownerId, 'edge.updated', 'edge', edge.id, { reason: 'token_rotated' });
    return { edge: getEdge(ctx, ownerId, edge.id), token };
  });
}

/** 一键停用：令牌立即失效，未取走的指令作废，两个渠道断开且不能再发送。 */
export function revokeEdge(ctx: AppContext, ownerId: string, edgeId: string): EdgeRow {
  const edge = ctx.db.tx(() => {
    const edge = getEdge(ctx, ownerId, edgeId);
    const now = Date.now();
    if (!edge.revoked_at) {
      ctx.db.run(`UPDATE chat_edges SET revoked_at = ?, token_hash = NULL, version = version + 1, updated_at = ? WHERE id = ?`, [now, now, edge.id]);
      ctx.db.run(
        `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'cancelled', payload = '{}', finished_at = ? WHERE edge_id = ? AND status = 'pending'`,
        [now, edge.id],
      );
      for (const c of edgeConnections(ctx, edge)) {
        const cfg = { ...edgeConfig(c), allowedSendKinds: [] as EdgeSendScope[] };
        updateConnectionState(
          ctx,
          c,
          { status: 'disconnected', can_send_as_self: 0, last_error_code: 'EDGE_REVOKED', config: JSON.stringify(cfg) },
          'edge_revoked',
        );
      }
      ctx.events.record(ownerId, 'edge.updated', 'edge', edge.id, { reason: 'revoked' });
    }
    return getEdge(ctx, ownerId, edge.id);
  });
  edgeHub(ctx).notifyEdge(edge.id);
  return edge;
}

/** Owner turns sending on/off. Enabling requires an online channel and a finished observation period. */
export function assertEdgeSendAllowed(ctx: AppContext, conn: ConnectionRow): void {
  checkEdgeSending(ctx, conn, 'normal');
}

function checkEdgeSending(ctx: AppContext, conn: ConnectionRow, approval: 'normal' | 'operator-private-qq'): void {
  requireChatStorage(ctx);
  const cfg = edgeConfig(conn);
  if (cfg.qqAccountRole === 'main_read_only') throw new AppError(403, 'CHANNEL_READ_ONLY', 'QQ 大号连接仅支持接收消息');
  const edge = edgeForConnection(ctx, conn);
  if (!edge || edge.revoked_at) throw new AppError(409, 'EDGE_REVOKED', '国内节点已停用', { nextAction: { kind: 'none' } });
  if (approval === 'normal' && Date.now() < cfg.observationEndsAt) {
    throw new AppError(409, 'EDGE_OBSERVATION_PERIOD', `主号保护：${toBjIso(cfg.observationEndsAt).slice(0, 10)} 前只读观察，之后才能开启本人发送`, {
      nextAction: { kind: 'none' },
      details: { observationEndsAt: toBjIso(cfg.observationEndsAt) },
    });
  }
  if (conn.status !== 'ok' || cfg.channelState !== 'online' || !isEdgeAlive(edge)) {
    throw new AppError(409, 'EDGE_CHANNEL_NOT_ONLINE', `${conn.display_name}当前未在线，不能开启本人发送`, {
      nextAction: { kind: 'open_connection', href: `/connections?focus=${conn.id}` },
    });
  }
}

/** Host-admin CLI only. Binds approval to a real, previously pinned secondary account. */
export function approveSecondaryQqPrivateReplies(ctx: AppContext, ownerId: string, accountId: string): void {
  requireChatStorage(ctx);
  QqAccountIdSchema.parse(accountId);
  ctx.db.tx(() => {
    const matches = ctx.db.all<ConnectionRow>(
      `SELECT c.* FROM connections c JOIN chat_data.qq_recovery_accounts q ON q.connection_id=c.id
       WHERE c.owner_id=? AND c.provider='qq' AND c.adapter='edge' AND c.category='chat'
         AND c.is_demo=0 AND c.can_read=1 AND c.status<>'disconnected'
         AND json_extract(c.config,'$.qqAccountRole') IS NULL AND q.account_hash=?`, [ownerId, sha256(accountId)]);
    if (matches.length !== 1) throw new Error('未能核实唯一的已绑定 QQ 小号。');
    const conn = matches[0]!;
    const cfg = edgeConfig(conn);
    if (cfg.riskAt) throw new Error('小号有风控记录，需要先单独复核。');
    checkEdgeSending(ctx, conn, 'operator-private-qq');
    if (cfg.privateRepliesApprovedAt) {
      if (conn.can_send_as_self && cfg.allowedSendKinds?.length === 1 && cfg.allowedSendKinds[0] === 'direct') return;
      throw new Error('原一次性授权已使用，保留当前权限。');
    }
    const kinds: EdgeSendScope[] = ['direct'];
    const config = { ...cfg, privateRepliesApprovedAt: Date.now(), allowedSendKinds: kinds, sendEnabled: true };
    updateConnectionState(ctx, conn, { config: JSON.stringify(config), can_send_as_self: 1 },
      'owner_approved_secondary_qq_private_replies');
    ctx.db.run('UPDATE connections SET reply_scope=? WHERE id=?', [edgeReplyScopeLabel(true, kinds), conn.id]);
  });
}

// ---------------------------------------------------------------------------------------------
// Edge authentication, liveness and channel state
// ---------------------------------------------------------------------------------------------

const edgeLimiter = new RateLimiter(1200, 60_000);

export function authEdge(ctx: AppContext, req: FastifyRequest): EdgeRow {
  const h = req.headers.authorization;
  const token = h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
  if (!token || !token.startsWith('she_')) throw Errors.unauthenticated();
  const edge = ctx.db.get<EdgeRow>('SELECT * FROM chat_edges WHERE token_hash = ? AND revoked_at IS NULL', [sha256(token)]);
  if (!edge) throw Errors.unauthenticated();
  const wait = edgeLimiter.check(edge.id);
  if (wait) throw Errors.rateLimited(wait);
  return edge;
}

/** Records a poll. Channels that were marked offline only because the edge was silent come back. */
export function touchEdge(ctx: AppContext, edge: EdgeRow, agentVersion?: string): void {
  ctx.db.tx(() => {
    const now = Date.now();
    ctx.db.run('UPDATE chat_edges SET last_poll_at = ?, agent_version = COALESCE(?, agent_version) WHERE id = ?', [now, agentVersion ?? null, edge.id]);
    if (isEdgeAlive(edge, now)) return;
    for (const c of edgeConnections(ctx, edge)) {
      if (c.last_error_code === 'EDGE_OFFLINE') applyChannelState(ctx, c, edgeConfig(c).channelState ?? 'connecting', null, true);
    }
    ctx.events.record(edge.owner_id, 'edge.updated', 'edge', edge.id, { reason: 'online' });
  });
}

/** Marks channels of silent edges as offline. Runs every minute. */
export function sweepEdges(ctx: AppContext, now = Date.now()): number {
  return ctx.db.tx(() => {
    const silent = ctx.db.all<EdgeRow>(
      'SELECT * FROM chat_edges WHERE revoked_at IS NULL AND last_poll_at IS NOT NULL AND last_poll_at < ?',
      [now - EDGE_OFFLINE_AFTER_MS],
    );
    let changed = 0;
    for (const edge of silent) {
      for (const c of edgeConnections(ctx, edge)) {
        if (c.status === 'disconnected' || c.last_error_code === 'EDGE_OFFLINE') continue;
        updateConnectionState(ctx, c, { status: 'error', last_error_code: 'EDGE_OFFLINE' }, 'edge_offline');
        if (c.provider === 'qq') recordQqGap(ctx, c, 'restart', edge.last_poll_at ?? now);
        changed++;
      }
    }
    return changed;
  });
}

export const ChannelStatusInputSchema = z.object({
  channel: z.enum(EDGE_CHANNELS),
  state: z.enum(['connecting', 'online', 'logged_out', 'risk']).describe(
    'risk = 被踢下线、要求验证或发送被平台拒绝：工作台立即关闭本人发送，需要你确认后手动重开',
  ),
  accountLabel: z.string().trim().max(60).optional(),
  detail: z.string().trim().max(200).optional(),
});

function applyChannelState(ctx: AppContext, conn: ConnectionRow, state: ChannelState, detail: string | null, force = false, accountLabel?: string): void {
  const cfg = edgeConfig(conn);
  const next: EdgeConnectionConfig = { ...cfg, channelState: state, channelDetail: detail };
  const patch: Parameters<typeof updateConnectionState>[2] = { config: JSON.stringify(next) };
  if (state === 'online') Object.assign(patch, { status: 'ok', last_error_code: null, last_verified_at: Date.now() });
  if (state === 'connecting') Object.assign(patch, { status: 'unverified', last_error_code: null });
  if (state === 'logged_out') Object.assign(patch, { status: 'needs_reauth', last_error_code: 'EDGE_LOGGED_OUT' });
  if (state === 'risk') {
    next.riskAt = Date.now();
    next.allowedSendKinds = [];
    patch.config = JSON.stringify(next);
    Object.assign(patch, { status: 'error', last_error_code: 'RISK_SIGNAL', can_send_as_self: 0 });
  }
  const unchanged = cfg.channelState === state && (cfg.channelDetail ?? null) === detail && !force && (!accountLabel || accountLabel === conn.account_label);
  if (unchanged) return;
  updateConnectionState(ctx, conn, patch, `edge_${state}`);
  if (accountLabel && accountLabel !== conn.account_label) {
    ctx.db.run('UPDATE connections SET account_label = ? WHERE id = ?', [accountLabel, conn.id]);
  }
  if (state === 'risk') ctx.log.warn({ connectionId: conn.id, code: 'RISK_SIGNAL' }, 'edge reported a platform risk signal; sending disabled');
}

export function reportEdgeStatus(ctx: AppContext, edge: EdgeRow, channels: z.infer<typeof ChannelStatusInputSchema>[]): void {
  ctx.db.tx(() => {
    const byChannel = new Map(edgeConnections(ctx, edge).map((c) => [edgeConfig(c).channel, c]));
    for (const s of channels) {
      const conn = byChannel.get(s.channel);
      if (!conn || conn.status === 'disconnected') continue;
      applyChannelState(ctx, conn, s.state, s.detail ?? null, false, s.accountLabel);
      if (s.channel === 'qq' && s.state !== 'online') {
        const identity = s.detail === '请核对已授权的 QQ 账号绑定' || s.detail === '请核对已授权的 QQ 小号绑定';
        recordQqGap(ctx, conn, identity ? 'identity' : 'restart', Date.now());
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Inbound messages from the edge
// ---------------------------------------------------------------------------------------------

const ConversationRefSchema = z.object({
  externalId: z.string().trim().min(1).max(200).describe('QQ 号 / 群号；微信 wxid / 群 chatroom id'),
  title: z.string().trim().min(1).max(100),
  chatType: z.enum(['direct', 'group']),
});

export const InboundItemSchema = z.object({
  channel: z.enum(EDGE_CHANNELS),
  conversation: ConversationRefSchema,
  externalId: z.string().trim().min(1).max(200).describe('平台消息 ID；重复推送按它去重'),
  direction: z.enum(['in', 'out']).describe('out = 本人发出（手机上发的，或工作台代发后的回声）'),
  authorName: z.string().trim().min(1).max(100),
  parts: InboundParts.optional(),
  senderId: QqId.optional(),
  text: z.string().max(8000).describe('图片、语音等非文本消息由节点转成「[图片]」之类的占位'),
  sentAt: z.string().datetime({ offset: true }),
  mentionsMe: z.boolean().optional(),
  directMention: z.boolean().optional().describe('节点确认本条消息的结构化提及目标包含已绑定本人；仅 @ 全体不计'),
  historyBackfill: z.literal(true).optional().describe('QQ 断线后从平台历史补录，保留原有未读与提醒'),
  recallOf: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('撤回通知：被撤回消息的平台 ID。工作台把原消息替换为「某某撤回了一条消息」并移出搜索；找不到原消息时忽略（计为重复）'),
});
export type InboundItem = z.infer<typeof InboundItemSchema>;

export const QqAccountIdSchema = QqId;
export const QqGapSchema = z.enum(['restart', 'window', 'overflow', 'rejected', 'scope', 'identity']);
type QqGap = z.infer<typeof QqGapSchema>;
const gapDetails: Record<QqGap, string> = {
  restart: '断线前未登记的会话，以及首次登记消息之前的历史，可能缺失。',
  window: '最近历史窗口未覆盖上次确认的位置，部分消息可能缺失。',
  overflow: '断线队列已满，部分消息可能缺失。',
  rejected: '部分消息未能入库，可能存在缺口。',
  scope: '已登记会话超过本轮补读上限，部分会话可能缺少消息。',
  identity: '尚未核对原 QQ 账号，收信和历史补读已暂停。',
};
function recordQqGap(ctx: AppContext, conn: ConnectionRow, gap: QqGap, interruptionAt?: number): void {
  const current = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id=?', [conn.id])!;
  const config = edgeConfig(current);
  const prior = config.qqHistoryGaps ?? {};
  if (gap !== 'restart' && gap !== 'identity' && !prior[gap]) prior[gap] = Date.now();
  const details = Object.entries(prior).map(([cause, at]) =>
    toBjIso(at).slice(0, 16).replace('T', ' ') + ' ' + gapDetails[cause as QqGap]);
  if (interruptionAt) config.qqLastInterruptionAt = interruptionAt;
  if (config.qqLastInterruptionAt) details.push('最近一次连接中断约在北京时间 ' +
    toBjIso(config.qqLastInterruptionAt).slice(0, 16).replace('T', ' ') + '。');
  if (gap === 'identity') details.push(gapDetails.identity);
  const note = [CHANNEL_NOTE.qq, ...details, gapDetails.restart, '请在手机 QQ 打开相应私聊或群聊核对原文。'].join(' ');
  if (note !== current.note) {
    updateConnectionState(ctx, current, { note, config: JSON.stringify({ ...config, qqHistoryGaps: prior }) }, 'qq_history_partial');
  }
}

export const QqRecoverySchema = z.object({
  qqAccountRole: QqAccountRoleSchema,
  scopes: z.array(z.object({
    externalId: z.string(), chatType: z.enum(['direct', 'group']), sentAt: z.number().int(), messageId: z.string(),
  })), truncated: z.boolean(),
});

function boundAccount(ctx: AppContext, connectionId: string) {
  return ctx.db.get<{account_hash: string; bound_at: number}>(
    'SELECT account_hash,bound_at FROM chat_data.qq_recovery_accounts WHERE connection_id=?', [connectionId]);
}

function readableQqConnection(ctx: AppContext, edge: EdgeRow) {
  requireChatStorage(ctx);
  const conn = edgeConnections(ctx, edge).find(c => c.provider === 'qq' && c.can_read && c.status !== 'disconnected');
  if (!conn) throw new AppError(403, 'CHANNEL_DISABLED', 'QQ 只读连接未启用');
  return conn;
}

export function verifyQqBinding(ctx: AppContext, edge: EdgeRow, accountId: string) {
  const conn = readableQqConnection(ctx, edge);
  if (boundAccount(ctx, conn.id)?.account_hash !== sha256(accountId)) {
    throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '请在节点核对已绑定的 QQ 账号');
  }
  return { verified: true as const };
}

export function mediaConnection(ctx: AppContext, edge: EdgeRow, accountId: string) {
  const conn = readableQqConnection(ctx, edge);
  checkQqReceiverRole(conn, undefined);
  if (conn.is_demo || boundAccount(ctx, conn.id)?.account_hash !== sha256(accountId)) {
    throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '请核对原 QQ 小号绑定');
  }
  return conn;
}

function checkQqReceiverRole(conn: ConnectionRow, role: QqAccountRole): void {
  if (edgeConfig(conn).qqAccountRole !== role) {
    throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', 'QQ 接收器与绑定的账号用途不一致');
  }
}

export function qqRecovery(ctx: AppContext, edge: EdgeRow, accountId: string, gap: QqGap, role?: QqAccountRole): z.infer<typeof QqRecoverySchema> {
  return ctx.db.tx(() => {
    const conn = readableQqConnection(ctx, edge);
    checkQqReceiverRole(conn, role);
    const hash = sha256(accountId);
    const bound = boundAccount(ctx, conn.id);
    if (bound && hash !== bound.account_hash) throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '请在节点核对原 QQ 账号');
    if (!bound) {
      const sibling = ctx.db.get(
        `SELECT 1 FROM chat_data.qq_recovery_accounts a JOIN connections c ON c.id=a.connection_id
         WHERE c.owner_id=? AND c.provider='qq' AND c.status<>'disconnected' AND a.account_hash=? AND c.id<>?`,
        [conn.owner_id, hash, conn.id]);
      if (sibling) throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '此 QQ 账号已绑定其他连接');
      ctx.db.run('INSERT INTO chat_data.qq_recovery_accounts VALUES (?,?,?)', [conn.id, hash, Date.now()]);
    }
    const scopes = ctx.db.all<z.infer<typeof QqRecoverySchema>['scopes'][number]>(
      `SELECT external_id AS externalId, chat_type AS chatType, sent_at AS sentAt, message_id AS messageId
       FROM chat_data.qq_recovery_cursors WHERE connection_id=? ORDER BY sent_at DESC, external_id, chat_type LIMIT 33`, [conn.id]);
    const truncated = scopes.length > 32;
    recordQqGap(ctx, conn, truncated && gap === 'restart' ? 'scope' : gap);
    return { scopes: scopes.slice(0, 32), truncated, qqAccountRole: role };
  });
}

export const InboundResultSchema = z.object({
  accepted: z.number().int(),
  duplicates: z.number().int(),
  matchedSends: z.number().int().describe('本人回声与工作台待确认消息合并的条数'),
  rejected: z.array(z.object({ index: z.number().int(), code: z.string() })),
});

function avatarColor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

function upsertConversation(ctx: AppContext, conn: ConnectionRow, ref: z.infer<typeof ConversationRefSchema>): ConversationRow {
  const existing = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE connection_id = ? AND external_id = ?', [conn.id, ref.externalId]);
  const now = Date.now();
  if (existing) {
    const fallback = conn.provider === 'qq' && (ref.title === ref.externalId || ref.title === `QQ 群 ${ref.externalId}`);
    if (existing.title !== ref.title && !fallback) {
      ctx.db.run(`UPDATE ${ctx.db.chatTable('conversations')} SET title = ?, avatar_char = ?, updated_at = ? WHERE id = ?`, [
        ref.title,
        [...ref.title][0] ?? '?',
        now,
        existing.id,
      ]);
    }
    return ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [existing.id])!;
  }
  const id = newId('conv', now);
  ctx.db.run(
    `INSERT INTO ${ctx.db.chatTable('conversations')} (id, owner_id, connection_id, external_id, title, chat_type, avatar_char, avatar_color, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, conn.owner_id, conn.id, ref.externalId, ref.title, ref.chatType, [...ref.title][0] ?? '?', avatarColor(`${conn.id}:${ref.externalId}`), now, now],
  );
  return ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', [id])!;
}

function acknowledgePhoneReply(ctx: AppContext, conv: ConversationRow, id: string, sentAt: number) {
  const messages = ctx.db.chatTable('messages');
  ctx.db.run(
    `UPDATE ${ctx.db.chatTable('conversations')} SET last_message_at=MAX(COALESCE(last_message_at,0),?),
      unread_count=0,mentions_me=0,needs_attention=0,updated_at=?
      WHERE id=? AND COALESCE(last_message_at,0)<=? AND NOT EXISTS (
        SELECT 1 FROM ${messages} WHERE conversation_id=? AND direction='in' AND sent_at=?
          AND rowid>(SELECT rowid FROM ${messages} WHERE id=?)
      )`, [sentAt, Date.now(), conv.id, sentAt, conv.id, sentAt, id],
  );
}

/** An own message seen on the platform: proof for a pending send, or a reply written on the phone. */
function ingestOwnMessage(ctx: AppContext, conn: ConnectionRow, conv: ConversationRow, item: InboundItem): 'duplicate' | 'matched' | 'created' {
  const key = messageSourceKey(conn.provider, conn.id, conv.external_id, item.externalId);
  const prior = ctx.db.get<{id:string; direction:string; sent_at:number}>('SELECT id,direction,sent_at FROM messages WHERE source_key=?', [key]);
  if (prior) {
    // A recovered phone reply becomes proof of a live reply only when its original push arrives.
    if (conn.provider === 'qq' && !item.historyBackfill && prior.direction === 'out' &&
        ctx.db.run(`DELETE FROM ${ctx.db.chatTable('qq_message_reads')} WHERE message_id=?`, [prior.id]).changes) {
      acknowledgePhoneReply(ctx, conv, prior.id, prior.sent_at);
    }
    return 'duplicate';
  }
  const at = Date.parse(item.sentAt);
  // Text alone is weak evidence: the owner may type the same words on the phone. Only a bubble
  // whose send command the edge actually took can be confirmed this way, and only if it is the
  // single such candidate; anything else stays pending for the receipt or the lookup.
  const candidates = ctx.db.all<MessageRow>(
    `SELECT m.* FROM messages m WHERE m.conversation_id = ? AND m.direction = 'out' AND m.client_message_id IS NOT NULL
       AND m.status IN ('sending','pending_confirmation') AND m.text = ? AND m.created_at >= ? AND m.created_at <= ?
       AND EXISTS (SELECT 1 FROM ${ctx.db.chatTable('edge_commands')} c WHERE c.message_id = m.id AND c.kind = 'send' AND c.status IN ('picked','done'))
     ORDER BY m.created_at LIMIT 2`,
    [conv.id, item.text, Date.now() - ECHO_MATCH_WINDOW_MS, at + 999],
  );
  if (candidates.length === 1) {
    applyDelivered(ctx, candidates[0]!.id, item.externalId, at);
    return 'matched';
  }
  const id = newId('msg');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO ${ctx.db.chatTable('messages')} (id, owner_id, conversation_id, connection_id, direction, author_name, text, sent_at, external_id, source_key, status, confirmed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'out', '我', ?, ?, ?, ?, 'sent', ?, ?, ?)`,
    [id, conn.owner_id, conv.id, conn.id, item.text, at, item.externalId, key, at, now, now],
  );
  if (conn.provider === 'qq' && item.historyBackfill) {
    ctx.db.run(`INSERT INTO ${ctx.db.chatTable('qq_message_reads')} (message_id,conversation_id,pending,eligible,mention) VALUES(?,?,0,0,0)`,
      [id,conv.id]);
    ctx.db.run(`UPDATE ${ctx.db.chatTable('conversations')} SET last_message_at=MAX(COALESCE(last_message_at,0),?),updated_at=? WHERE id=?`,
      [at, now, conv.id]);
  } else {
    acknowledgePhoneReply(ctx, conv, id, at);
  }
  ctx.search.upsert(conn.owner_id, 'message', id, `${conv.title} · 我`, item.text);
  ctx.events.record(conn.owner_id, 'message.received', 'message', id, { conversationId: conv.id, direction: 'out' });
  return 'created';
}

/**
 * 平台撤回通知。原文不再展示、不再可搜，气泡保留占位，时间线不跳。
 * 只改同一连接、同一会话、同一平台消息 ID 的那一条；重复通知或原消息不在工作台时不做任何改动。
 */
function applyRecall(ctx: AppContext, conn: ConnectionRow, item: InboundItem): 'accepted' | 'duplicates' {
  const conv = ctx.db.get<ConversationRow>('SELECT * FROM conversations WHERE connection_id = ? AND external_id = ?', [conn.id, item.conversation.externalId]);
  if (!conv || conv.chat_type !== item.conversation.chatType) return 'duplicates';
  const key = messageSourceKey(conn.provider, conn.id, conv.external_id, item.recallOf!);
  const target = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE source_key = ?', [key]);
  if (!target) return 'duplicates';
  retractPendingMention(ctx, conn.owner_id, key);
  const label = target.direction === 'out' ? '你撤回了一条消息' : `${target.author_name} 撤回了一条消息`;
  if (target.text === label) return 'duplicates';
  ctx.db.run(`UPDATE ${ctx.db.chatTable('messages')} SET text = ?, updated_at = ? WHERE id = ?`, [label, Date.now(), target.id]);
  ctx.search.remove(conn.owner_id, 'message', target.id);
  ctx.events.record(conn.owner_id, 'message.status', 'message', target.id, { conversationId: conv.id, status: target.status, reason: 'recalled' });
  return 'accepted';
}

export function ingestEdgeBatch(ctx: AppContext, edge: EdgeRow, items: InboundItem[], qqAccountId?: string, role?: QqAccountRole, mediaReplayOnly = false): z.infer<typeof InboundResultSchema> {
  requireChatStorage(ctx);
  const result = { accepted: 0, duplicates: 0, matchedSends: 0, rejected: [] as { index: number; code: string }[] };
  ctx.db.tx(() => {
    const byChannel = new Map(edgeConnections(ctx, edge).map((c) => [edgeConfig(c).channel, c]));
    const qq = byChannel.get('qq');
    const qqBatch = qq && items.some(item => item.channel === 'qq') ? qq : undefined;
    if (qqBatch) checkQqReceiverRole(qqBatch, role);
    const account = qqBatch ? boundAccount(ctx, qqBatch.id) : undefined;
    if (role && (!account || !qqAccountId)) {
      throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '请先核对大号身份并完成只读绑定');
    }
    if (account && !qqAccountId) {
      // The original receiver acknowledges its whole RAM queue on any HTTP 2xx.
      throw new AppError(409, 'QQ_ACCOUNT_MISMATCH', '请切换到与工作台配套的已绑定接收器', { retryable: true });
    }
    const verified = !!qqAccountId && account?.account_hash === sha256(qqAccountId);
    const inboxSince = ctx.db.get<{ applied_at: number }>("SELECT applied_at FROM schema_migrations WHERE id='015_priority_inbox'")!.applied_at;
    items.forEach((item, index) => {
      const conn = byChannel.get(item.channel);
      if (!conn) return void result.rejected.push({ index, code: 'CHANNEL_NOT_CONFIGURED' });
      if (conn.status === 'disconnected' || !conn.can_read) return void result.rejected.push({ index, code: 'CHANNEL_DISABLED' });
      const hasMedia = item.parts !== undefined || item.senderId !== undefined;
      if (hasMedia && (item.channel !== 'qq' || !verified || role || conn.is_demo || item.recallOf ||
          mediaInputConflict(ctx, conn, item, qqAccountId!))) {
        return void result.rejected.push({index, code:'QQ_MEDIA_MISMATCH'});
      }
      if (mediaReplayOnly) {
        if (hasMedia && verified && replayMedia(ctx, conn, item)) result.duplicates++;
        else result.rejected.push({index, code:'QQ_MEDIA_MISMATCH'});
        return;
      }
      if (item.channel === 'qq') {
        if ((account || qqAccountId) && !verified) return void result.rejected.push({ index, code: 'QQ_ACCOUNT_MISMATCH' });
        if (verified) {
          if (Date.parse(item.sentAt) < Math.max(conn.created_at, account!.bound_at)) return void result.rejected.push({ index, code: 'BEFORE_CONNECTION' });
          const existing = ctx.db.get<{chat_type: string}>('SELECT chat_type FROM conversations WHERE connection_id=? AND external_id=?',
            [conn.id, item.conversation.externalId]);
          if (existing && existing.chat_type !== item.conversation.chatType) return void result.rejected.push({ index, code: 'AMBIGUOUS_CHAT_ID' });
          // The cursor and message commit together. Duplicate replays cannot move it backwards.
          ctx.db.run(`INSERT INTO chat_data.qq_recovery_cursors (connection_id,external_id,chat_type,sent_at,message_id) VALUES (?,?,?,?,?)
            ON CONFLICT(connection_id,external_id,chat_type) DO UPDATE SET sent_at=excluded.sent_at,message_id=excluded.message_id
            WHERE excluded.sent_at > qq_recovery_cursors.sent_at`,
            [conn.id,item.conversation.externalId,item.conversation.chatType,Date.parse(item.sentAt),item.externalId]);
        }
      }
      if (item.recallOf) {
        result[applyRecall(ctx, conn, item)]++;
        return;
      }
      const conv = upsertConversation(ctx, conn, item.conversation);
      if (item.direction === 'out') {
        const outcome = ingestOwnMessage(ctx, conn, conv, item);
        if (hasMedia) {
          const message = ctx.db.get<{id:string}>('SELECT id FROM messages WHERE source_key=?',
            [messageSourceKey(conn.provider,conn.id,conv.external_id,item.externalId)])!;
          rememberMedia(ctx, conn, message.id, item);
        }
        if (outcome === 'duplicate') result.duplicates++;
        else if (outcome === 'matched') result.matchedSends++;
        else result.accepted++;
        return;
      }
      const sentAt = Date.parse(item.sentAt);
      const historyBackfill = conn.provider === 'qq' && (item.historyBackfill === true || (verified && (conv.last_message_at ?? 0) > sentAt));
      const { messageId, created } = ingestInbound(ctx, edge.owner_id, conn.id, {
        conversationExternalId: conv.external_id,
        externalId: item.externalId,
        authorName: item.authorName,
        text: item.text,
        sentAt,
        historyBackfill,
        mentionsMe: item.mentionsMe,
      });
      if (hasMedia) rememberMedia(ctx, conn, messageId, item);
      const directMention = item.directMention === true && (item.channel !== 'qq' || verified);
      if (created && directMention && sentAt > inboxSince && (!historyBackfill || (!item.historyBackfill && conv.needs_attention === 1))) {
        const channelName = EDGE_CHANNEL_NAME[edgeConfig(conn).channel] ?? conn.display_name;
        const chatKindLabel = conv.chat_type === 'group' ? '群聊' : '私聊';
        upsertInboxItem(
          ctx,
          edge.owner_id,
          { type: 'message', id: messageId },
          {
            title: `${channelName}${chatKindLabel} · @我 新消息`,
            subtitle: `消息 · ${conn.display_name}`,
            bodyPreview: '打开原会话查看。',
            receivedAt: sentAt,
          },
        );
      }
      if (created) result.accepted++;
      else result.duplicates++;
    });
    if (!mediaReplayOnly && verified && qq && result.rejected.some(r => items[r.index]?.channel === 'qq')) recordQqGap(ctx, qq, 'rejected');
    const now = Date.now();
    ctx.db.run('UPDATE chat_edges SET last_inbound_at = ? WHERE id = ?', [now, edge.id]);
    for (const conn of byChannel.values()) {
      // Keep the status strip fresh without an event per batch.
      if (items.some((i) => i.channel === edgeConfig(conn).channel) && (!conn.last_success_at || now - conn.last_success_at > 60_000)) {
        updateConnectionState(ctx, conn, { last_success_at: now }, 'edge_inbound');
      }
    }
  });
  return result;
}

export interface QqObservationSummary {
  connectionId: string;
  edgeId: string;
  status: ConnectionRow['status'];
  channelState: ChannelState | null;
  canRead: boolean;
  canSendAsSelf: boolean;
  edgeOnline: boolean;
  agentVersion: string | null;
  observationStartsAt: string;
  observationEndsAt: string;
  boundAt: string | null;
  asOf: string;
  totalHours: number;
  elapsedMs: number;
  remainingMs: number;
  elapsedHours: number;
  remainingHours: number;
  passedInitial24h: boolean;
  observationCompleted: boolean;
  lastPollAt: string | null;
  lastInboundAt: string | null;
  lastVerifiedAt: string | null;
  lastSuccessAt: string | null;
  lastInterruptionAt: string | null;
  historyGaps: Partial<Record<Exclude<QqGap, 'restart' | 'identity'>, string>>;
  cursorCount: number;
  note: string;
}

/**
 * Read-only summary of the active QQ edge connection's observation period, elapsed / remaining
 * hours (distinguishing the first 24 hours from the remaining window), visible online timestamps,
 * and recorded interruptions / history gaps.
 */
export function summarizeQqObservation(ctx: AppContext, ownerId: string, now = Date.now()): QqObservationSummary | null {
  const conn = ctx.db.get<ConnectionRow>(
    `SELECT * FROM connections WHERE owner_id = ? AND adapter = ? AND provider = 'qq' AND status <> 'disconnected' ORDER BY created_at DESC LIMIT 1`,
    [ownerId, EDGE_ADAPTER],
  );
  if (!conn) return null;
  const cfg = edgeConfig(conn);
  const edge = edgeForConnection(ctx, conn);
  if (!edge) return null;
  const bound = ctx.db.chatStorageReady ? boundAccount(ctx, conn.id) : undefined;
  const cursorCount = ctx.db.chatStorageReady
    ? (ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chat_data.qq_recovery_cursors WHERE connection_id = ?', [conn.id])?.n ?? 0)
    : 0;
  const startMs = conn.created_at;
  const endMs = cfg.observationEndsAt;
  const totalMs = Math.max(0, endMs - startMs);
  const elapsedMs = Math.max(0, Math.min(now - startMs, totalMs));
  const remainingMs = Math.max(0, endMs - now);
  const historyGaps = Object.fromEntries(
    Object.entries(cfg.qqHistoryGaps ?? {}).map(([cause, at]) => [cause, toBjIso(at!)]),
  ) as Partial<Record<Exclude<QqGap, 'restart' | 'identity'>, string>>;
  return {
    connectionId: conn.id,
    edgeId: edge.id,
    status: conn.status,
    channelState: cfg.channelState ?? null,
    canRead: conn.can_read === 1,
    canSendAsSelf: conn.can_send_as_self === 1,
    edgeOnline: isEdgeAlive(edge, now),
    agentVersion: edge.agent_version,
    observationStartsAt: toBjIso(startMs),
    observationEndsAt: toBjIso(endMs),
    boundAt: toBjIsoOrNull(bound?.bound_at ?? null),
    asOf: toBjIso(now),
    totalHours: Number((totalMs / 3_600_000).toFixed(2)),
    elapsedMs,
    remainingMs,
    elapsedHours: Number((elapsedMs / 3_600_000).toFixed(2)),
    remainingHours: Number((remainingMs / 3_600_000).toFixed(2)),
    passedInitial24h: now - startMs >= 24 * 3_600_000,
    observationCompleted: now >= endMs,
    lastPollAt: toBjIsoOrNull(edge.last_poll_at),
    lastInboundAt: toBjIsoOrNull(edge.last_inbound_at),
    lastVerifiedAt: toBjIsoOrNull(conn.last_verified_at),
    lastSuccessAt: toBjIsoOrNull(conn.last_success_at),
    lastInterruptionAt: toBjIsoOrNull(cfg.qqLastInterruptionAt ?? null),
    historyGaps,
    cursorCount,
    note: conn.note,
  };
}

// ---------------------------------------------------------------------------------------------
// Commands: the workbench asks the edge to send or to look a message up
// ---------------------------------------------------------------------------------------------

export const SendCommandPayloadSchema = z.object({
  conversationExternalId: z.string(),
  chatType: z.enum(['direct', 'group']).describe('QQ 区分 send_private_msg / send_group_msg'),
  clientMessageId: z.string(),
  text: z.string(),
});
export const LookupCommandPayloadSchema = z.object({
  conversationExternalId: z.string(),
  chatType: z.enum(['direct', 'group']),
  clientMessageId: z.string(),
  text: z.string(),
  sentAfter: z.string().describe('只查这个时间之后本人发出的消息'),
});

export const CommandViewSchema = z.object({
  id: z.string(),
  kind: z.enum(['send', 'lookup']),
  channel: z.enum(EDGE_CHANNELS),
  payload: z.union([SendCommandPayloadSchema, LookupCommandPayloadSchema]),
  expiresAt: z.string().describe('指令已被取走；节点应尽快执行，执行结果按指令 ID 回报'),
});

export const SendResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('accepted'), externalMessageId: z.string().min(1).max(200), at: z.string().datetime({ offset: true }) }),
  z.object({
    outcome: z.literal('rejected'),
    code: z.string().min(1).max(60),
    message: z.string().max(200).default('平台拒绝了这条消息'),
    retryable: z.boolean().default(true),
    riskSignal: z.boolean().default(false).describe('平台以风控为由拒绝：工作台会立即关闭该渠道的本人发送'),
  }),
]);
export const LookupResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('delivered'), externalMessageId: z.string().min(1).max(200), at: z.string().datetime({ offset: true }) }),
  z.object({ outcome: z.literal('not_delivered') }),
  z.object({ outcome: z.literal('unknown') }),
]);
export type SendResult = z.infer<typeof SendResultSchema>;
export type LookupResult = z.infer<typeof LookupResultSchema>;

export function enqueueCommand(
  ctx: AppContext,
  edge: EdgeRow,
  conn: Pick<ConnectionRow, 'id' | 'owner_id'>,
  kind: 'send' | 'lookup',
  messageId: string | null,
  payload: object,
): string {
  const id = newId('cmd');
  const now = Date.now();
  ctx.db.tx(() => {
    ctx.db.run(
      `INSERT INTO ${ctx.db.chatTable('edge_commands')} (id, owner_id, edge_id, connection_id, message_id, kind, payload, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [id, conn.owner_id, edge.id, conn.id, messageId, kind, JSON.stringify(payload), now, now + edgeTiming.pickupMs],
    );
    ctx.db.afterCommit(() => edgeHub(ctx).notifyEdge(edge.id));
  });
  return id;
}

/**
 * Atomically hands every live pending command to the edge. A command is handed out at most once:
 * if the poll response is lost, the command is never executed and the sender learns that by lookup.
 */
export function pickCommands(ctx: AppContext, edge: EdgeRow): z.infer<typeof CommandViewSchema>[] {
  const now = Date.now();
  const rejectedNow: { id: string; result: SendResult }[] = [];
  const { picked, connById } = ctx.db.tx(() => {
    ctx.db.run(
      `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'expired', payload = '{}', finished_at = ? WHERE edge_id = ? AND status = 'pending' AND expires_at <= ?`,
      [now, edge.id, now],
    );
    const rows = ctx.db.all<CommandRow>(
      `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'picked', picked_at = ? WHERE edge_id = ? AND status = 'pending' AND expires_at > ?
       RETURNING *`,
      [now, edge.id, now],
    );
    const connMap = new Map(edgeConnections(ctx, edge).map((c) => [c.id, c]));
    const allowedRows: CommandRow[] = [];
    for (const r of rows) {
      if (r.kind === 'send') {
        const conn = connMap.get(r.connection_id);
        const payload = JSON.parse(r.payload) as z.infer<typeof SendCommandPayloadSchema>;
        const allowed = conn && conn.status === 'ok' && edgeAllowedSendKinds(conn).includes(payload.chatType);
        if (!allowed) {
          const result: SendResult = {
            outcome: 'rejected',
            code: 'SEND_SCOPE_NOT_ALLOWED',
            message: '当前会话类型未获准以本人身份发送，未发送',
            retryable: false,
            riskSignal: false,
          };
          ctx.db.run(
            `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'done', result = ?, payload = '{}', finished_at = ? WHERE id = ?`,
            [JSON.stringify(result), now, r.id],
          );
          rejectedNow.push({ id: r.id, result });
          continue;
        }
      }
      allowedRows.push(r);
    }
    return { picked: allowedRows, connById: connMap };
  });
  for (const item of rejectedNow) edgeHub(ctx).deliverResult(item.id, item.result);
  return picked
    .sort((a, b) => a.created_at - b.created_at)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      channel: edgeConfig(connById.get(r.connection_id)!).channel,
      payload: JSON.parse(r.payload) as z.infer<typeof SendCommandPayloadSchema>,
      expiresAt: toBjIso(r.expires_at + edgeTiming.sendWaitMs),
    }));
}

/** Cancels a command the edge has not taken yet. True ⇒ it definitely never reached the edge. */
export function cancelIfPending(ctx: AppContext, commandId: string): boolean {
  return (
    ctx.db.run(
      `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'cancelled', payload = '{}', finished_at = ? WHERE id = ? AND status = 'pending'`,
      [Date.now(), commandId],
    ).changes > 0
  );
}

export function commandResult<T>(ctx: AppContext, commandId: string): T | undefined {
  const row = ctx.db.get<{ status: string; result: string | null }>(`SELECT status, result FROM ${ctx.db.chatTable('edge_commands')} WHERE id = ?`, [commandId]);
  return row?.status === 'done' && row.result ? (JSON.parse(row.result) as T) : undefined;
}

/** The edge reports what happened. Idempotent for an identical repeat. */
export function completeCommand(ctx: AppContext, edge: EdgeRow, commandId: string, body: unknown): { ok: true } {
  const outcome = ctx.db.tx(() => {
    const cmd = ctx.db.get<CommandRow>(`SELECT * FROM ${ctx.db.chatTable('edge_commands')} WHERE id = ? AND edge_id = ?`, [commandId, edge.id]);
    if (!cmd) throw Errors.notFound('指令');
    const parsed = (cmd.kind === 'send' ? SendResultSchema : LookupResultSchema).safeParse(body);
    if (!parsed.success) throw Errors.validation(parsed.error.issues);
    const result = parsed.data;
    if (cmd.status === 'done') {
      if (cmd.result !== JSON.stringify(result)) throw new AppError(409, 'COMMAND_RESULT_CONFLICT', '这条指令已回报过不同的结果');
      return null;
    }
    if (cmd.status !== 'picked') throw new AppError(409, 'COMMAND_NOT_ACTIVE', '这条指令未被取走或已作废', { nextAction: { kind: 'none' } });
    ctx.db.run(
      `UPDATE ${ctx.db.chatTable('edge_commands')} SET status = 'done', result = ?, payload = '{}', finished_at = ? WHERE id = ?`,
      [JSON.stringify(result), Date.now(), cmd.id],
    );
    if (result.outcome === 'rejected' && result.riskSignal) {
      const conn = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ?', [cmd.connection_id]);
      if (conn) applyChannelState(ctx, conn, 'risk', result.message, true);
    }
    return { cmd, result };
  });
  if (!outcome) return { ok: true };
  const waiting = edgeHub(ctx).deliverResult(outcome.cmd.id, outcome.result);
  // Late receipt: the sending job already gave up and left the message pending_confirmation.
  if (!waiting && outcome.cmd.message_id && (outcome.result.outcome === 'accepted' || outcome.result.outcome === 'delivered')) {
    const m = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [outcome.cmd.message_id]);
    if (m && (m.status === 'pending_confirmation' || m.status === 'sending')) {
      applyDelivered(ctx, m.id, outcome.result.externalMessageId, Date.parse(outcome.result.at));
    }
  }
  return { ok: true };
}
