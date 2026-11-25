import type { AppContext } from '../../context.js';
import { CalendsError, normalizeCalendsUrl, type CalendsSubscriptionRow } from '../../connectors/calends/client.js';
import { AppError } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts, toBjIso } from '../../platform/time.js';
import type { ConnectionRow } from '../connections/repo.js';
import { updateConnectionState } from '../connections/repo.js';
import { enqueueSync } from '../connections/routes.js';
import { yuanLabel } from './routes.js';

export const CALENDS_PROVIDER = 'calends';
export const CALENDS_ADAPTER = 'calends-mcp';
const CALENDS_EXTERNAL_ACCOUNT_ID = 'default';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface CalendsConfig {
  baseUrl: string;
  endpointUrl: string;
  currencyOut: string;
}

export interface CalendsStatusView {
  connected: boolean;
  connectionId: string | null;
  status: ConnectionRow['status'] | 'not_connected';
  baseUrl: string | null;
  hostLabel: string | null;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  syncedCount: number;
  activeCount: number;
}

const ACTIVE_STATUSES = new Set(['active', 'trial', 'ending', 'upcoming']);

const STATUS_CN: Record<string, string> = {
  trial: '试用中',
  ending: '即将到期',
  paused: '已暂停',
  ended: '已结束',
  terminated: '已终止',
  upcoming: '即将开始',
  lifetime: '买断',
};

function parseConfig(raw: string): CalendsConfig | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CalendsConfig>;
    if (typeof parsed.baseUrl === 'string' && typeof parsed.endpointUrl === 'string') {
      return { baseUrl: parsed.baseUrl, endpointUrl: parsed.endpointUrl, currencyOut: parsed.currencyOut || 'CNY' };
    }
  } catch {
    // ignore
  }
  return null;
}

function getCalendsConnection(ctx: AppContext, ownerId: string, connectionId?: string): ConnectionRow | undefined {
  if (connectionId) {
    return ctx.db.get<ConnectionRow>(
      `SELECT * FROM connections WHERE id = ? AND owner_id = ? AND provider = ?`,
      [connectionId, ownerId, CALENDS_PROVIDER],
    );
  }
  return ctx.db.get<ConnectionRow>(
    `SELECT * FROM connections WHERE owner_id = ? AND provider = ? AND external_account_id = ?`,
    [ownerId, CALENDS_PROVIDER, CALENDS_EXTERNAL_ACCOUNT_ID],
  );
}

function normalizeCycle(rawCycle: string | null | undefined): { cycle: 'monthly' | 'yearly'; cycleLabel: string } {
  const s = (rawCycle ?? '').trim();
  const lower = s.toLowerCase();
  if (!s || lower === 'monthly' || lower === 'month' || s === '每月' || s === '月付') {
    return { cycle: 'monthly', cycleLabel: '每月' };
  }
  if (lower === 'yearly' || lower === 'annual' || lower === 'year' || s === '每年' || s === '年付') {
    return { cycle: 'yearly', cycleLabel: '每年' };
  }
  if (lower.includes('year') || s.includes('年')) {
    return { cycle: 'yearly', cycleLabel: s.slice(0, 24) };
  }
  if (lower === 'lifetime' || s === '买断' || s === '终身') {
    return { cycle: 'yearly', cycleLabel: '买断' };
  }
  return { cycle: 'monthly', cycleLabel: s.slice(0, 24) };
}

function mapCalendsRow(row: CalendsSubscriptionRow, baseUrl: string, today: string): {
  externalId: string;
  name: string;
  amountCents: number;
  monthlyEquivalentCents: number;
  cycle: 'monthly' | 'yearly';
  cycleLabel: string;
  nextRenewalDate: string;
  category: string;
  note: string;
  active: number;
  originalPriceLabel: string | null;
  externalUrl: string;
} {
  const active = ACTIVE_STATUSES.has(row.status) ? 1 : 0;
  const { cycle, cycleLabel } = normalizeCycle(row.cycle);
  const share = typeof row.my_share_factor === 'number' && Number.isFinite(row.my_share_factor) && row.my_share_factor > 0 ? row.my_share_factor : 1;

  const convertedPrice = row.price?.converted;
  const rawPrice = row.price?.amount;
  const currency = (row.price?.currency ?? 'CNY').toUpperCase();
  const effectivePriceYuan =
    typeof convertedPrice === 'number' && Number.isFinite(convertedPrice) && convertedPrice > 0
      ? convertedPrice * share
      : currency === 'CNY' && typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0
        ? rawPrice * share
        : 0;

  const convertedMonthly = row.monthly?.converted;
  const rawMonthly = row.monthly?.amount;
  const effectiveMonthlyYuan =
    typeof convertedMonthly === 'number' && Number.isFinite(convertedMonthly) && convertedMonthly >= 0
      ? convertedMonthly * share
      : currency === 'CNY' && typeof rawMonthly === 'number' && Number.isFinite(rawMonthly) && rawMonthly >= 0
        ? rawMonthly * share
        : cycle === 'yearly'
          ? effectivePriceYuan / 12
          : effectivePriceYuan;

  const rawAmountCents = Math.round(effectivePriceYuan * 100);
  const monthlyEquivalentCents = active ? Math.max(0, Math.round(effectiveMonthlyYuan * 100)) : 0;
  // SQLite CHECK (amount_cents > 0) requires at least 1 cent; free/unconverted items keep monthlyEquivalentCents = 0.
  const amountCents = rawAmountCents > 0 ? Math.min(rawAmountCents, 10_000_000) : Math.max(1, Math.min(monthlyEquivalentCents, 10_000_000));

  let originalPriceLabel: string | null = null;
  if (rawAmountCents <= 0) {
    originalPriceLabel =
      typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0 && currency !== 'CNY'
        ? `${currency} ${rawPrice.toFixed(2)} / ${cycleLabel}（待汇率折算）`
        : `免费 / ¥0.00`;
  } else if (currency !== 'CNY' && typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0) {
    originalPriceLabel = `${currency} ${rawPrice.toFixed(2)} / ${cycleLabel} · 折合 ${yuanLabel(rawAmountCents)}`;
  } else if (cycleLabel !== '每月' && cycleLabel !== '每年') {
    originalPriceLabel = `${yuanLabel(rawAmountCents)} / ${cycleLabel}`;
  }

  const candidateDate = [row.next_charge, row.cancel_by, row.service_expires, row.end, row.start].find(
    (d): d is string => typeof d === 'string' && DATE_RE.test(d),
  );
  const nextRenewalDate = candidateDate ?? today;

  const noteParts: string[] = [];
  if (STATUS_CN[row.status]) noteParts.push(`状态：${STATUS_CN[row.status]}`);
  if (row.cancel_by && DATE_RE.test(row.cancel_by)) noteParts.push(`取消截止：${row.cancel_by}`);
  if (row.method) noteParts.push(`支付：${row.method}`);
  if (row.region) noteParts.push(`地区：${row.region}`);
  if (row.account) noteParts.push(`账号：${row.account}`);

  return {
    externalId: row.id.trim(),
    name: row.name.trim().slice(0, 60),
    amountCents,
    monthlyEquivalentCents,
    cycle,
    cycleLabel,
    nextRenewalDate,
    category: (row.category ?? '').trim().slice(0, 30),
    note: noteParts.join(' · ').slice(0, 500),
    active,
    originalPriceLabel,
    externalUrl: `${baseUrl}/`,
  };
}

function applyCalendsSubscriptions(
  ctx: AppContext,
  ownerId: string,
  connectionId: string,
  baseUrl: string,
  rows: CalendsSubscriptionRow[],
  syncedAt: number,
): { syncedCount: number; activeCount: number } {
  const today = bjParts(ctx.clock.now()).date;
  // Personal subscriptions only; exclude proxy (paid on behalf of someone else).
  const personalRows = rows.filter((r) => r.kind !== 'proxy');
  const seenExternalIds = new Set<string>();
  let activeCount = 0;

  ctx.db.tx(() => {
    for (const raw of personalRows) {
      const mapped = mapCalendsRow(raw, baseUrl, today);
      seenExternalIds.add(mapped.externalId);
      if (mapped.active === 1) activeCount++;

      const existing = ctx.db.get<{ id: string }>(
        `SELECT id FROM subscriptions WHERE owner_id = ? AND connection_id = ? AND external_id = ?`,
        [ownerId, connectionId, mapped.externalId],
      );

      if (existing) {
        // Update subscription facts from Calends; NEVER touch subscription_reminders!
        ctx.db.run(
          `UPDATE subscriptions
           SET name = ?, amount_cents = ?, cycle = ?, next_renewal_date = ?, category = ?, note = ?, active = ?,
               source = 'calends', monthly_equivalent_cents = ?, cycle_label = ?, original_price_label = ?,
               external_url = ?, synced_at = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND owner_id = ?`,
          [
            mapped.name,
            mapped.amountCents,
            mapped.cycle,
            mapped.nextRenewalDate,
            mapped.category,
            mapped.note,
            mapped.active,
            mapped.monthlyEquivalentCents,
            mapped.cycleLabel,
            mapped.originalPriceLabel,
            mapped.externalUrl,
            syncedAt,
            syncedAt,
            existing.id,
            ownerId,
          ],
        );
      } else {
        const id = newId('sub');
        ctx.db.run(
          `INSERT INTO subscriptions (
             id, owner_id, name, amount_cents, cycle, next_renewal_date, category, note, active,
             source, connection_id, external_id, monthly_equivalent_cents, cycle_label, original_price_label,
             external_url, synced_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'calends', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            ownerId,
            mapped.name,
            mapped.amountCents,
            mapped.cycle,
            mapped.nextRenewalDate,
            mapped.category,
            mapped.note,
            mapped.active,
            connectionId,
            mapped.externalId,
            mapped.monthlyEquivalentCents,
            mapped.cycleLabel,
            mapped.originalPriceLabel,
            mapped.externalUrl,
            syncedAt,
            syncedAt,
            syncedAt,
          ],
        );
        ctx.db.run(
          `INSERT INTO subscription_reminders (subscription_id, owner_id, offset_days, updated_at) VALUES (?, ?, ?, ?)`,
          [id, ownerId, 3, syncedAt],
        );
      }
    }

    // Deactivate previously synced Calends subscriptions that disappeared upstream. Never touch manual rows.
    const existingCalends = ctx.db.all<{ id: string; external_id: string | null }>(
      `SELECT id, external_id FROM subscriptions WHERE owner_id = ? AND connection_id = ? AND source = 'calends' AND active = 1`,
      [ownerId, connectionId],
    );
    for (const row of existingCalends) {
      if (row.external_id && !seenExternalIds.has(row.external_id)) {
        ctx.db.run(
          `UPDATE subscriptions SET active = 0, monthly_equivalent_cents = 0, synced_at = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [syncedAt, syncedAt, row.id],
        );
      }
    }
  });

  return { syncedCount: seenExternalIds.size, activeCount };
}

export function getCalendsStatus(ctx: AppContext, ownerId: string): CalendsStatusView {
  const conn = getCalendsConnection(ctx, ownerId);
  if (!conn) {
    return {
      connected: false,
      connectionId: null,
      status: 'not_connected',
      baseUrl: null,
      hostLabel: null,
      lastSuccessAt: null,
      lastErrorCode: null,
      syncedCount: 0,
      activeCount: 0,
    };
  }
  const cfg = parseConfig(conn.config);
  const counts = ctx.db.get<{ total: number; active: number }>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS active
     FROM subscriptions WHERE owner_id = ? AND connection_id = ? AND source = 'calends'`,
    [ownerId, conn.id],
  );
  return {
    connected: conn.status === 'ok' || conn.status === 'error' || conn.status === 'needs_reauth',
    connectionId: conn.id,
    status: conn.status,
    baseUrl: cfg?.baseUrl ?? null,
    hostLabel: conn.account_label ?? null,
    lastSuccessAt: conn.last_success_at ? toBjIso(conn.last_success_at) : null,
    lastErrorCode: conn.last_error_code ?? null,
    syncedCount: counts?.total ?? 0,
    activeCount: counts?.active ?? 0,
  };
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof CalendsError) return new AppError(err.statusCode, err.code, err.message);
  return new AppError(502, 'CALENDS_UNREACHABLE', '连接 Calends 失败');
}

export async function connectCalends(
  ctx: AppContext,
  ownerId: string,
  input: { url: string; token: string },
): Promise<CalendsStatusView> {
  const token = input.token.trim();
  if (!token) throw new AppError(400, 'CALENDS_TOKEN_REQUIRED', '请填写 Calends 只读令牌');

  let normalized: ReturnType<typeof normalizeCalendsUrl>;
  let rows: CalendsSubscriptionRow[];
  try {
    normalized = normalizeCalendsUrl(input.url);
    await ctx.calends.verify(normalized.endpointUrl, token);
    rows = await ctx.calends.listSubscriptions(normalized.endpointUrl, token, 'CNY');
  } catch (err) {
    throw toAppError(err);
  }

  const now = ctx.clock.now();
  const cfg: CalendsConfig = {
    baseUrl: normalized.baseUrl,
    endpointUrl: normalized.endpointUrl,
    currencyOut: 'CNY',
  };
  const sealed = ctx.secrets.seal(JSON.stringify({ token }));
  const existing = getCalendsConnection(ctx, ownerId);
  const connectionId = existing?.id ?? newId('conn');

  ctx.db.tx(() => {
    if (existing) {
      ctx.db.run(
        `UPDATE connections
         SET display_name = 'Calends', account_label = ?, adapter = ?, status = 'ok',
             can_read = 1, can_send_as_self = 0, reply_scope = '仅在 Calends 修改',
             note = '通过 Calends 无状态 MCP 只读接口同步个人订阅',
             credentials_enc = ?, config = ?, is_demo = 0, last_verified_at = ?,
             last_error_code = NULL, version = version + 1, updated_at = ?
         WHERE id = ? AND owner_id = ?`,
        [normalized.hostLabel, CALENDS_ADAPTER, sealed, JSON.stringify(cfg), now, now, connectionId, ownerId],
      );
    } else {
      ctx.db.run(
        `INSERT INTO connections (
           id, owner_id, provider, category, display_name, account_label, external_account_id,
           adapter, status, can_read, can_send_as_self, read_scope, reply_scope, note,
           last_verified_at, credentials_enc, config, is_demo, created_at, updated_at
         ) VALUES (?, ?, ?, 'life', 'Calends', ?, ?, ?, 'ok', 1, 0, '只读订阅账本', '仅在 Calends 修改',
                   '通过 Calends 无状态 MCP 只读接口同步个人订阅', ?, ?, ?, 0, ?, ?)`,
        [
          connectionId,
          ownerId,
          CALENDS_PROVIDER,
          normalized.hostLabel,
          CALENDS_EXTERNAL_ACCOUNT_ID,
          CALENDS_ADAPTER,
          now,
          sealed,
          JSON.stringify(cfg),
          now,
          now,
        ],
      );
    }
  });

  const { activeCount } = applyCalendsSubscriptions(ctx, ownerId, connectionId, cfg.baseUrl, rows, now);
  ctx.db.run(
    `UPDATE connections SET status = 'ok', read_scope = ?, last_success_at = ?, last_error_code = NULL, updated_at = ? WHERE id = ?`,
    [`只读订阅（${activeCount} 项有效）`, now, now, connectionId],
  );
  ctx.events.record(ownerId, 'sync.completed', 'connection', connectionId, { provider: CALENDS_PROVIDER, activeCount });
  return getCalendsStatus(ctx, ownerId);
}

export async function syncCalendsConnection(
  ctx: AppContext,
  ownerId: string,
  connectionId?: string,
  _trigger = 'manual',
): Promise<CalendsStatusView> {
  const conn = getCalendsConnection(ctx, ownerId, connectionId);
  if (!conn || conn.status === 'disconnected' || !conn.credentials_enc) {
    throw new AppError(409, 'CALENDS_NOT_CONNECTED', '请先连接 Calends 订阅账本');
  }
  const cfg = parseConfig(conn.config);
  if (!cfg) {
    throw new AppError(409, 'CALENDS_NOT_CONNECTED', 'Calends 连接配置不完整，请重新连接');
  }

  let token: string;
  try {
    const opened = JSON.parse(ctx.secrets.open(conn.credentials_enc)) as { token?: string };
    if (!opened.token) throw new Error('missing token');
    token = opened.token;
  } catch {
    updateConnectionState(ctx, conn, { status: 'needs_reauth', last_error_code: 'CALENDS_AUTH_FAILED' }, 'calends_auth_failed');
    throw new AppError(401, 'CALENDS_AUTH_FAILED', 'Calends 令牌无法解密，请重新填入只读令牌');
  }

  let rows: CalendsSubscriptionRow[];
  try {
    rows = await ctx.calends.listSubscriptions(cfg.endpointUrl, token, cfg.currencyOut);
  } catch (err) {
    const appErr = toAppError(err);
    if (appErr.code === 'CALENDS_AUTH_FAILED') {
      updateConnectionState(ctx, conn, { status: 'needs_reauth', last_error_code: appErr.code }, 'calends_auth_failed');
    } else {
      // Preserve last_success_at and cached subscriptions on transient failure.
      updateConnectionState(ctx, conn, { status: 'error', last_error_code: appErr.code }, 'calends_sync_failed');
    }
    throw appErr;
  }

  const now = ctx.clock.now();
  const { activeCount } = applyCalendsSubscriptions(ctx, ownerId, conn.id, cfg.baseUrl, rows, now);
  ctx.db.run(
    `UPDATE connections SET status = 'ok', read_scope = ?, last_success_at = ?, last_error_code = NULL, updated_at = ? WHERE id = ?`,
    [`只读订阅（${activeCount} 项有效）`, now, now, conn.id],
  );
  ctx.events.record(ownerId, 'sync.completed', 'connection', conn.id, { provider: CALENDS_PROVIDER, activeCount });
  return getCalendsStatus(ctx, ownerId);
}

export function disconnectCalends(ctx: AppContext, ownerId: string, keepCached = false): CalendsStatusView {
  const conn = getCalendsConnection(ctx, ownerId);
  if (!conn) return getCalendsStatus(ctx, ownerId);
  const now = ctx.clock.now();
  ctx.db.tx(() => {
    ctx.db.run(
      `UPDATE connections
       SET status = 'disconnected', credentials_enc = NULL, can_read = 0, last_error_code = NULL,
           version = version + 1, updated_at = ?
       WHERE id = ? AND owner_id = ?`,
      [now, conn.id, ownerId],
    );
    if (!keepCached) {
      ctx.db.run(`DELETE FROM subscriptions WHERE owner_id = ? AND connection_id = ? AND source = 'calends'`, [ownerId, conn.id]);
    }
    ctx.events.record(ownerId, 'connection.disconnected', 'connection', conn.id, { provider: CALENDS_PROVIDER, keepCached });
  });
  return getCalendsStatus(ctx, ownerId);
}

const CALENDS_SYNC_INTERVAL_MS = 6 * 60 * 60_000;

export function maintainCalends(ctx: AppContext): void {
  const now = ctx.clock.now();
  const rows = ctx.db.all<ConnectionRow>(
    `SELECT * FROM connections WHERE provider = ? AND is_demo = 0 AND status IN ('ok', 'error') AND credentials_enc IS NOT NULL`,
    [CALENDS_PROVIDER],
  );
  for (const row of rows) {
    const last = row.last_success_at ?? row.updated_at;
    if (now - last >= CALENDS_SYNC_INTERVAL_MS) {
      enqueueSync(ctx, row, 'scheduled');
    }
  }
}
