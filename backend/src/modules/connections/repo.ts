import { feishuCoverage } from '../feishu/store.js';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { ConnectionHandle } from '../../connectors/types.js';
import { Errors } from '../../platform/errors.js';
import { toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, agoLabel, parseJson } from '../shared.js';

export interface ConnectionRow {
  id: string;
  owner_id: string;
  provider: string;
  category: 'chat' | 'email' | 'campus' | 'code' | 'life' | 'homelab';
  display_name: string;
  account_label: string | null;
  external_account_id: string;
  adapter: string;
  status: 'ok' | 'needs_reauth' | 'unverified' | 'disconnected' | 'error';
  can_read: number;
  can_send_as_self: number;
  read_scope: string;
  reply_scope: string;
  note: string;
  last_success_at: number | null;
  last_verified_at: number | null;
  last_error_code: string | null;
  credentials_enc: string | null;
  config: string;
  is_demo: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export const STATUS_LABEL: Record<ConnectionRow['status'], string> = {
  ok: '正常',
  needs_reauth: '授权待更新',
  unverified: '待验证',
  disconnected: '未连接',
  error: '异常',
};

export const CoverageSchema = z.object({
  total: z.number().int(),
  ok: z.number().int(),
  label: z.string().describe('e.g. 5/6 门课已同步'),
  failed: z.array(
    z.object({
      scopeKey: z.string(),
      label: z.string(),
      lastSuccessAt: IsoTime.nullable(),
      lastErrorCode: z.string().nullable(),
    }),
  ),
});

export const ConnectionViewSchema = z.object({
  id: z.string(),
  provider: z.string(),
  category: z.enum(['chat', 'email', 'campus', 'code', 'life', 'homelab']),
  displayName: z.string(),
  accountLabel: z.string().nullable(),
  status: z.enum(['ok', 'needs_reauth', 'unverified', 'disconnected', 'error']),
  statusLabel: z.string(),
  canRead: z.boolean(),
  canSendAsSelf: z.boolean(),
  readScope: z.string(),
  replyScope: z.string(),
  note: z.string(),
  lastSuccessAt: IsoTime.nullable(),
  lastSuccessLabel: z.string().nullable(),
  lastVerifiedAt: IsoTime.nullable(),
  lastErrorCode: z.string().nullable(),
  demo: z.boolean(),
  coverage: CoverageSchema.nullable(),
  version: z.number().int(),
});
export type ConnectionView = z.infer<typeof ConnectionViewSchema>;

/** Real personal chat accounts whose content must live on the private chat volume. */
export function isPrivateChat(row: Pick<ConnectionRow, 'adapter' | 'is_demo'>): boolean {
  return (row.adapter === 'feishu-user' || row.adapter === 'edge') && !row.is_demo;
}

export function getConnectionRow(ctx: AppContext, ownerId: string, id: string): ConnectionRow {
  const row = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('连接');
  return row;
}

export function findConnectionByProvider(ctx: AppContext, ownerId: string, provider: string): ConnectionRow | undefined {
  return ctx.db.get<ConnectionRow>(`SELECT * FROM connections WHERE owner_id = ? AND provider = ?
     ORDER BY CASE WHEN id=(SELECT connection_id FROM szu_profile WHERE owner_id=connections.owner_id) THEN 0 ELSE 1 END, created_at LIMIT 1`, [
    ownerId,
    provider,
  ]);
}

export function coverageFor(ctx: AppContext, connectionId: string, unit: string): z.infer<typeof CoverageSchema> | null {
  const scopes = ctx.db.all<{ scope_key: string; scope_label: string; status: string; last_success_at: number | null; last_error_code: string | null }>(
    'SELECT scope_key, scope_label, status, last_success_at, last_error_code FROM sync_scopes WHERE connection_id = ? ORDER BY scope_label',
    [connectionId],
  );
  if (!scopes.length) return null;
  const ok = scopes.filter((s) => s.status === 'ok').length;
  return {
    total: scopes.length,
    ok,
    label: `${ok}/${scopes.length} ${unit}已同步`,
    failed: scopes
      .filter((s) => s.status === 'failed')
      .map((s) => ({
        scopeKey: s.scope_key,
        label: s.scope_label,
        lastSuccessAt: toBjIsoOrNull(s.last_success_at),
        lastErrorCode: s.last_error_code,
      })),
  };
}

export function toConnectionView(ctx: AppContext, row: ConnectionRow): ConnectionView {
  const now = ctx.clock.now();
  const realChat = row.adapter === 'feishu-user' && !row.is_demo;
  const edge = row.adapter === 'edge' && !row.is_demo;
  const available = edge ? ctx.db.chatStorageReady : !realChat || (ctx.db.chatStorageReady && row.status === 'ok' && !!row.credentials_enc);
  return {
    id: row.id,
    provider: row.provider,
    category: row.category,
    displayName: row.display_name,
    accountLabel: row.account_label,
    status: row.status,
    statusLabel: STATUS_LABEL[row.status],
    canRead: available && row.can_read === 1,
    canSendAsSelf: available && row.can_send_as_self === 1 && (!edge || row.status === 'ok'),
    readScope: row.read_scope,
    replyScope: row.reply_scope,
    note: row.note,
    lastSuccessAt: toBjIsoOrNull(row.last_success_at),
    lastSuccessLabel: agoLabel(row.last_success_at, now),
    lastVerifiedAt: toBjIsoOrNull(row.last_verified_at),
    lastErrorCode: row.last_error_code,
    demo: row.is_demo === 1,
    coverage: realChat ? feishuCoverage(ctx, row.id) : row.category === 'campus' ? coverageFor(ctx, row.id, '门课') : null,
    version: row.version,
  };
}

/** Materialises credentials only for the duration of an adapter call. */
export function connectionHandle(ctx: AppContext, row: ConnectionRow): ConnectionHandle {
  return {
    id: row.id,
    ownerId: row.owner_id,
    provider: row.provider,
    adapter: row.adapter,
    externalAccountId: row.external_account_id,
    config: parseJson<Record<string, unknown>>(row.config, {}),
    credentials: row.credentials_enc ? ctx.secrets.open(row.credentials_enc) : null,
  };
}

export function updateConnectionState(
  ctx: AppContext,
  row: ConnectionRow,
  patch: Partial<Pick<ConnectionRow, 'status' | 'can_read' | 'can_send_as_self' | 'last_success_at' | 'last_verified_at' | 'last_error_code' | 'config' | 'note' | 'read_scope'>>,
  reason: string,
): void {
  const sets = Object.keys(patch).map((k) => `${k} = @${k}`);
  ctx.db.run(`UPDATE connections SET ${sets.join(', ')}, version = version + 1, updated_at = @now WHERE id = @id`, {
    ...patch,
    now: Date.now(),
    id: row.id,
  });
  ctx.events.record(row.owner_id, 'connection.updated', 'connection', row.id, { reason, fields: Object.keys(patch) });
}
