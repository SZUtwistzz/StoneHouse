import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { addDays, bjParts, daysBetween, toBjIso } from '../../platform/time.js';
import { IdParams } from '../shared.js';
import { connectCalends, disconnectCalends, getCalendsStatus, syncCalendsConnection } from './calends.js';
import { signedYuanLabel, yuanLabel } from './routes.js';

interface SubRow {
  override_amount?: number | null;
  override_date?: string | null;
  id: string;
  owner_id: string;
  name: string;
  amount_cents: number;
  cycle: 'monthly' | 'yearly';
  next_renewal_date: string;
  category: string;
  note: string;
  active: number;
  source?: 'manual' | 'calends';
  connection_id?: string | null;
  external_id?: string | null;
  monthly_equivalent_cents?: number | null;
  cycle_label?: string | null;
  original_price_label?: string | null;
  external_url?: string | null;
  synced_at?: number | null;
  version: number;
}

const DateStr = z.iso.date();

function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate(); // clamp 31st → 30th / 28th
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The stored date may be in the past; the next renewal is the first cycle date on/after today. */
export function effectiveRenewal(s: Pick<SubRow, 'next_renewal_date' | 'cycle'>, today: string): string {
  let d = s.next_renewal_date;
  for (let i = 0; i < 600 && d < today; i++) d = addMonths(d, s.cycle === 'monthly' ? 1 : 12);
  return d;
}

const reminderLabel = (days: number | null) => (days == null ? '不提醒' : days === 0 ? '当天提醒' : `提前 ${days} 天提醒`);

export const SubscriptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  amountCents: z.number().int().describe('Known CNY cents per renewal. Zero for free or pending conversion; priceLabel retains the original currency when conversion is pending.'),
  priceLabel: z.string().describe('¥12.00 / 月'),
  monthlyEquivalentCents: z.number().int(),
  monthlyEquivalentLabel: z.string(),
  monthlyShare: z.number().min(0).max(1).nullable().describe('Share of active monthly equivalent cents; null when inactive or the total is zero'),
  cycle: z.enum(['monthly', 'yearly']),
  cycleLabel: z.string(),
  nextRenewalDate: z.string(),
  nextRenewalLabel: z.string().describe('11 月 25 日'),
  today: DateStr.describe('Beijing calendar date used for daysUntilRenewal and the reminder window'),
  daysUntilRenewal: z.number().int(),
  category: z.string(),
  note: z.string(),
  active: z.boolean(),
  reminder: z.object({ offsetDays: z.number().int().nullable(), label: z.string(), version: z.number().int(), dueToday: z.boolean() }),
  source: z.enum(['manual', 'calends']),
  sourceLabel: z.string(),
  editable: z.boolean(),
  corrections: z.object({
    sourceAmountCents: z.number().int(), sourceRenewalDate: DateStr,
    amountOverridden: z.boolean(), dateOverridden: z.boolean(),
  }).nullable(),
  originalPriceLabel: z.string().nullable().optional(),
  externalUrl: z.string().nullable().optional(),
  syncedAt: z.string().nullable().optional(),
  version: z.number().int(),
  href: z.string(),
});
export type SubscriptionView = z.infer<typeof SubscriptionSchema>;

type MonthlyPrice = Pick<SubRow, 'active' | 'amount_cents' | 'cycle' | 'monthly_equivalent_cents' | 'override_amount' | 'cycle_label'>;

function monthlyCents(s: MonthlyPrice): number {
  if (s.override_amount != null) {
    if (!s.active) return 0;
    if (s.cycle_label === '每年' || (!s.cycle_label && s.cycle === 'yearly')) return Math.round(s.override_amount / 12);
    if (['季度', '每季度', '季付', 'quarterly'].includes(s.cycle_label ?? '')) return Math.round(s.override_amount / 3);
    if (['半年', '每半年', '半年付', 'semiannual'].includes(s.cycle_label ?? '')) return Math.round(s.override_amount / 6);
    if (s.cycle_label === '买断') return 0;
    if (s.cycle_label === '每月' || !s.cycle_label) return s.override_amount;
    return s.amount_cents > 0 ? Math.round(s.override_amount * (s.monthly_equivalent_cents ?? 0) / s.amount_cents) : 0;
  }
  if (typeof s.monthly_equivalent_cents === 'number') return s.monthly_equivalent_cents;
  return s.cycle === 'monthly' ? s.amount_cents : Math.round(s.amount_cents / 12);
}

function activeMonthlyTotal(rows: MonthlyPrice[]): number {
  return rows.reduce((total, row) => total + (row.active === 1 ? monthlyCents(row) : 0), 0);
}

// Existing Calends rows preserve the source price in this label when CNY is unavailable.
function pendingConversion(label: string | null | undefined): boolean {
  return label?.endsWith('（待汇率折算）') === true;
}

function renderSubscription(s: SubRow, today: string, monthlyTotal: number, offset: number | null, reminderVersion: number): SubscriptionView {
  const source: 'manual' | 'calends' = s.source === 'calends' ? 'calends' : 'manual';
  const next = s.override_date ?? (source === 'calends' ? s.next_renewal_date : effectiveRenewal(s, today));
  const until = daysBetween(today, next);
  const cycleLabel = s.cycle_label && s.cycle_label.trim() ? s.cycle_label : s.cycle === 'monthly' ? '每月' : '每年';
  const monthlyEquivalentCents = monthlyCents(s);
  const original = source === 'calends' ? s.original_price_label : null;
  const useOriginalPrice = s.override_amount == null && original && (original.startsWith('免费') || pendingConversion(original));
  const sourceAmount = original && (original.startsWith('免费') || pendingConversion(original)) ? 0 : s.amount_cents;
  const amountCents = s.override_amount ?? sourceAmount;
  const priceLabel = useOriginalPrice ? original : `${yuanLabel(amountCents)} / ${cycleLabel === '每月' ? '月' : cycleLabel === '每年' ? '年' : cycleLabel}`;
  return {
    id: s.id,
    name: s.name,
    amountCents,
    priceLabel,
    monthlyEquivalentCents,
    monthlyEquivalentLabel: yuanLabel(monthlyEquivalentCents),
    monthlyShare: s.active === 1 && monthlyTotal > 0 ? monthlyEquivalentCents / monthlyTotal : null,
    cycle: s.cycle,
    cycleLabel,
    nextRenewalDate: next,
    nextRenewalLabel: `${Number(next.slice(5, 7))} 月 ${Number(next.slice(8))} 日`,
    today,
    daysUntilRenewal: until,
    category: s.category,
    note: s.note,
    active: s.active === 1,
    reminder: { offsetDays: offset, label: reminderLabel(offset), version: reminderVersion, dueToday: s.active === 1 && offset != null && until >= 0 && until <= offset },
    source,
    sourceLabel: source === 'calends' ? 'Calends 同步' : '手工记录',
    editable: source === 'manual',
    corrections: source === 'calends' ? { sourceAmountCents: sourceAmount, sourceRenewalDate: s.next_renewal_date,
      amountOverridden: s.override_amount != null, dateOverridden: s.override_date != null } : null,
    originalPriceLabel: s.override_amount == null ? s.original_price_label ?? null : null,
    externalUrl: s.external_url ?? null,
    syncedAt: s.synced_at ? toBjIso(s.synced_at) : null,
    version: s.version,
    href: `/subscriptions/${s.id}`,
  };
}

export function subscriptionView(ctx: AppContext, s: SubRow, listTotal?: number): SubscriptionView {
  const overrides = ctx.db.get<{ override_amount: number | null; override_date: string | null }>(
    'SELECT amount_cents AS override_amount,next_renewal_date AS override_date FROM subscription_overrides WHERE subscription_id=?', [s.id],
  );
  const monthlyTotal = listTotal ?? activeMonthlyTotal(ctx.db.all<MonthlyPrice>(
    `SELECT s.*, o.amount_cents AS override_amount FROM subscriptions s LEFT JOIN subscription_overrides o ON o.subscription_id=s.id
     WHERE s.owner_id=? AND s.active=1`, [s.owner_id],
  ));
  const today = bjParts(ctx.clock.now()).date;
  const rem = ctx.db.get<{ offset_days: number | null; version: number }>('SELECT offset_days, version FROM subscription_reminders WHERE subscription_id = ?', [s.id]);
  return renderSubscription({ ...s, ...overrides }, today, monthlyTotal, rem?.offset_days ?? null, rem?.version ?? 0);
}

function getSub(ctx: AppContext, ownerId: string, id: string): SubRow {
  const s = ctx.db.get<SubRow>('SELECT * FROM subscriptions WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!s) throw Errors.notFound('订阅');
  return s;
}

export function listSubscriptions(ctx: AppContext, ownerId: string): SubscriptionView[] {
  const rows = ctx.db.all<SubRow & { offset_days: number | null; reminder_version: number | null }>(
    `SELECT s.*, o.amount_cents AS override_amount, o.next_renewal_date AS override_date, r.offset_days, r.version AS reminder_version FROM subscriptions s
       LEFT JOIN subscription_overrides o ON o.subscription_id=s.id
       LEFT JOIN subscription_reminders r ON r.subscription_id = s.id
      WHERE s.owner_id = ?`, [ownerId],
  );
  const monthlyTotal = activeMonthlyTotal(rows);
  const today = bjParts(ctx.clock.now()).date;
  return rows.map((s) => renderSubscription(s, today, monthlyTotal, s.offset_days, s.reminder_version ?? 0))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.nextRenewalDate.localeCompare(b.nextRenewalDate));
}

export const SubscriptionCorrection = z.strictObject({
  amountCents: z.number().int().min(1).max(10_000_000).nullable().optional(),
  nextRenewalDate: DateStr.nullable().optional(),
}).refine(v => v.amountCents !== undefined || v.nextRenewalDate !== undefined, '请选择要更正的金额或续费日期');

export function correctSubscription(ctx: AppContext, ownerId: string, id: string, patch: z.infer<typeof SubscriptionCorrection>, version: number) {
  const sub = getSub(ctx, ownerId, id);
  if (sub.version !== version) throw Errors.versionConflict(subscriptionView(ctx, sub));
  if (sub.source === 'calends') {
    ctx.db.run('INSERT OR IGNORE INTO subscription_overrides(subscription_id) VALUES (?)', [id]);
    if (patch.amountCents !== undefined)
      ctx.db.run('UPDATE subscription_overrides SET amount_cents=? WHERE subscription_id=?', [patch.amountCents, id]);
    if (patch.nextRenewalDate !== undefined)
      ctx.db.run('UPDATE subscription_overrides SET next_renewal_date=? WHERE subscription_id=?', [patch.nextRenewalDate, id]);
    ctx.db.run('DELETE FROM subscription_overrides WHERE subscription_id=? AND amount_cents IS NULL AND next_renewal_date IS NULL', [id]);
  } else {
    if (patch.amountCents === null || patch.nextRenewalDate === null) throw Errors.validation('手工订阅没有可恢复的来源');
    ctx.db.run('UPDATE subscriptions SET amount_cents=COALESCE(?,amount_cents), next_renewal_date=COALESCE(?,next_renewal_date) WHERE id=?', [patch.amountCents, patch.nextRenewalDate, id]);
  }
  ctx.db.run('UPDATE subscriptions SET version=version+1,updated_at=? WHERE id=?', [ctx.clock.now(), id]);
  ctx.events.record(ownerId, 'subscription.updated', 'subscription', id);
  return subscriptionView(ctx, getSub(ctx, ownerId, id));
}

export function insertSubscription(ctx: AppContext, ownerId: string, s: { name: string; amountCents: number; cycle: 'monthly' | 'yearly'; nextRenewalDate: string; category: string; note: string; active?: boolean; reminderDays: number | null }): string {
  const id = newId('sub');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO subscriptions (id, owner_id, name, amount_cents, cycle, next_renewal_date, category, note, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, s.name, s.amountCents, s.cycle, s.nextRenewalDate, s.category, s.note, s.active ?? true, now, now],
  );
  ctx.db.run('INSERT INTO subscription_reminders (subscription_id, owner_id, offset_days, updated_at) VALUES (?, ?, ?, ?)', [id, ownerId, s.reminderDays, now]);
  return id;
}

const InputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  amountCents: z.number().int().min(1).max(10_000_000),
  cycle: z.enum(['monthly', 'yearly']),
  nextRenewalDate: DateStr,
  category: z.string().max(30).default(''),
  note: z.string().max(500).default(''),
  active: z.boolean().default(true),
});

const MAX_CHARGE_SPAN_DAYS = 400;

const ChargeSchema = z.object({
  subscriptionId: z.string(),
  name: z.string(),
  category: z.string(),
  date: DateStr,
  daysUntil: z.number().int().describe('Beijing calendar days from today to date'),
  dateLabel: z.string().describe('11 月 25 日'),
  amountCents: z.number().int().describe('Known CNY cents for one renewal; pending conversion contributes zero and amountLabel shows the source price'),
  amountLabel: z.string().describe('¥12.00'),
  status: z.enum(['past', 'today', 'upcoming']),
  estimated: z.boolean().describe('true when the date is derived from the cycle; false for the recorded next renewal date'),
  href: z.string(),
});

const ChargeTotalSchema = z.object({ cents: z.number().int(), label: z.string(), count: z.number().int() });

export const SubscriptionChargesSchema = z.object({
  from: DateStr,
  to: DateStr,
  today: DateStr,
  items: z.array(ChargeSchema).describe('Sorted by date, then amount descending'),
  total: ChargeTotalSchema,
  previousPeriod: z.object({
    from: DateStr,
    to: DateStr,
    total: ChargeTotalSchema,
    delta: z.object({ cents: z.number().int(), label: z.string() }),
  }).describe('A full calendar month compares with the previous calendar month. Otherwise compare with the equally long inclusive period ending the day before from. Delta is current minus previous, signed (+¥12.00 / −¥3.00 / ¥0.00).'),
  past: ChargeTotalSchema.describe('date < today'),
  upcoming: ChargeTotalSchema.describe('date >= today'),
  days: z.array(z.object({ date: DateStr, cents: z.number().int(), label: z.string(), cumulativeCents: z.number().int() })).describe('Every day in [from, to], for cumulative charts'),
  months: z.array(z.object({ month: z.string(), monthLabel: z.string(), cents: z.number().int(), label: z.string(), count: z.number().int(), upcomingCents: z.number().int() })),
  note: z.string(),
});

/**
 * Renewal schedule of active subscriptions inside [from, to]. Past dates are derived from the cycle
 * (Stone House never charges and has no payment records); non-standard Calends cycles (e.g. 每季度, 买断)
 * contribute only their recorded next renewal date.
 */
export function subscriptionCharges(ctx: AppContext, ownerId: string, from: string, to: string): z.infer<typeof SubscriptionChargesSchema> {
  const today = bjParts(ctx.clock.now()).date;
  const previousTo = addDays(from, -1);
  const fullMonth = from.endsWith('-01') && to === addDays(addMonths(from, 1), -1);
  const previousFrom = fullMonth ? addMonths(from, -1) : addDays(previousTo, -daysBetween(from, to));
  let previousCents = 0;
  let previousCount = 0;
  let hasPendingConversion = false;
  const items: Array<z.infer<typeof ChargeSchema>> = [];
  for (const s of listSubscriptions(ctx, ownerId)) {
    if (!s.active) continue;
    const anchor = s.nextRenewalDate;
    const projectable = s.cycleLabel === '每月' || s.cycleLabel === '每年';
    const step = s.cycle === 'monthly' ? 1 : 12;
    const dates: string[] = [];
    if (projectable) {
      // Walk back to the first cycle date >= previousFrom, then forward to `to`. Always derive from the anchor to avoid clamp drift.
      let k = 0;
      while (k > -600 && addMonths(anchor, (k - 1) * step) >= previousFrom) k--;
      for (; k < 600; k++) {
        const d = addMonths(anchor, k * step);
        if (d > to) break;
        // Earlier cycles can estimate history. The recorded next charge rules out any intervening future charge.
        if (d >= previousFrom && (d < today || d >= anchor)) dates.push(d);
      }
    } else if (anchor >= previousFrom && anchor <= to) dates.push(anchor);
    const pendingFx = s.source === 'calends' && pendingConversion(s.originalPriceLabel);
    if (pendingFx && dates.length > 0) hasPendingConversion = true;
    for (const date of dates) {
      if (date < from) {
        previousCents += s.amountCents;
        previousCount++;
        continue;
      }
      items.push({
        subscriptionId: s.id,
        name: s.name,
        category: s.category,
        date,
        daysUntil: daysBetween(today, date),
        dateLabel: `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`,
        amountCents: s.amountCents,
        amountLabel: pendingFx ? s.priceLabel : yuanLabel(s.amountCents),
        status: date < today ? 'past' : date === today ? 'today' : 'upcoming',
        estimated: date !== anchor,
        href: s.href,
      });
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || b.amountCents - a.amountCents || a.name.localeCompare(b.name));
  const total = (list: typeof items) => {
    const cents = list.reduce((n, c) => n + c.amountCents, 0);
    return { cents, label: yuanLabel(cents), count: list.length };
  };
  const byDay = new Map<string, number>();
  for (const c of items) byDay.set(c.date, (byDay.get(c.date) ?? 0) + c.amountCents);
  const days = [];
  let running = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const cents = byDay.get(d) ?? 0;
    running += cents;
    days.push({ date: d, cents, label: yuanLabel(cents), cumulativeCents: running });
  }
  const months = new Map<string, typeof items>();
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(`${m}-01`, 1).slice(0, 7)) months.set(m, []);
  for (const c of items) months.get(c.date.slice(0, 7))!.push(c);
  const currentTotal = total(items);
  const delta = currentTotal.cents - previousCents;
  return {
    from,
    to,
    today,
    items,
    total: currentTotal,
    previousPeriod: {
      from: previousFrom,
      to: previousTo,
      total: { cents: previousCents, label: yuanLabel(previousCents), count: previousCount },
      delta: { cents: delta, label: signedYuanLabel(delta) },
    },
    past: total(items.filter((c) => c.status === 'past')),
    upcoming: total(items.filter((c) => c.status !== 'past')),
    days,
    months: [...months].map(([month, list]) => ({
      month,
      monthLabel: `${Number(month.slice(5))} 月`,
      ...(({ cents, label, count }) => ({ cents, label, count }))(total(list)),
      upcomingCents: list.filter((c) => c.status !== 'past').reduce((n, c) => n + c.amountCents, 0),
    })),
    note: '按订阅周期推算的续费日；Stone House 不会扣款。' + (hasPendingConversion ? '待汇率折算的续费仅计入笔数，人民币合计与差额仅含已知金额。' : ''),
  };
}

const CalendsStatusSchema = z.object({
  connected: z.boolean(),
  connectionId: z.string().nullable(),
  status: z.enum(['ok', 'needs_reauth', 'unverified', 'disconnected', 'error', 'not_connected']),
  baseUrl: z.string().nullable(),
  hostLabel: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastErrorCode: z.string().nullable(),
  syncedCount: z.number().int(),
  activeCount: z.number().int(),
});

export function registerSubscriptionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/subscriptions/calends', {
    schema: {
      tags: ['subscriptions'],
      summary: 'Calends MCP 只读同步状态',
      response: { 200: CalendsStatusSchema, ...errorResponses },
    },
    handler: async (req) => getCalendsStatus(ctx, req.ownerId),
  });

  r.post('/v1/subscriptions/calends/connect', {
    schema: {
      tags: ['subscriptions'],
      summary: '连接自托管 Calends（无状态 MCP 只读令牌）并执行首轮同步',
      body: z.object({
        url: z.string().trim().min(1).max(300),
        token: z.string().trim().min(1).max(300),
      }),
      response: { 200: CalendsStatusSchema, ...errorResponses },
    },
    handler: async (req) => connectCalends(ctx, req.ownerId, req.body),
  });

  r.post('/v1/subscriptions/calends/sync', {
    schema: {
      tags: ['subscriptions'],
      summary: '立即从 Calends 只读同步最新订阅',
      response: { 200: CalendsStatusSchema, ...errorResponses },
    },
    handler: async (req) => syncCalendsConnection(ctx, req.ownerId, undefined, 'manual'),
  });

  r.post('/v1/subscriptions/calends/disconnect', {
    schema: {
      tags: ['subscriptions'],
      summary: '断开 Calends 连接并清除加密令牌',
      body: z.object({ keepCached: z.boolean().default(false) }).optional(),
      response: { 200: CalendsStatusSchema, ...errorResponses },
    },
    handler: async (req) => disconnectCalends(ctx, req.ownerId, req.body?.keepCached ?? false),
  });

  r.get('/v1/subscriptions', {
    schema: {
      tags: ['subscriptions'],
      summary: '订阅（34）：按下次续费日排序；Stone House 不会扣款',
      response: {
        200: z.object({ items: z.array(SubscriptionSchema), monthlyTotalCents: z.number().int(), monthlyTotalLabel: z.string(), upcoming: z.array(SubscriptionSchema).describe('renewing within 7 days') }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const items = listSubscriptions(ctx, req.ownerId);
      const total = items.filter((s) => s.active).reduce((n, s) => n + s.monthlyEquivalentCents, 0);
      return { items, monthlyTotalCents: total, monthlyTotalLabel: `${yuanLabel(total)} / 月`, upcoming: items.filter((s) => s.active && s.daysUntilRenewal <= 7) };
    },
  });

  r.get('/v1/subscriptions/charges', {
    schema: {
      tags: ['subscriptions'],
      summary: '续费日程：区间内每个进行中订阅的续费日（含按周期推算的过去日期），用于时间线、月历与累计图。区间最长 400 天',
      querystring: z.object({ from: DateStr.optional(), to: DateStr.optional() }),
      response: { 200: SubscriptionChargesSchema, ...errorResponses },
    },
    handler: async (req) => {
      const today = bjParts(ctx.clock.now()).date;
      const from = req.query.from ?? `${today.slice(0, 7)}-01`;
      const to = req.query.to ?? addDays(addMonths(`${from.slice(0, 7)}-01`, 1), -1);
      if (to < from) throw new AppError(400, 'INVALID_RANGE', '结束日期不能早于开始日期', { nextAction: { kind: 'fix_input' } });
      if (daysBetween(from, to) > MAX_CHARGE_SPAN_DAYS) throw new AppError(400, 'RANGE_TOO_LONG', `区间最长 ${MAX_CHARGE_SPAN_DAYS} 天`, { nextAction: { kind: 'fix_input' } });
      return subscriptionCharges(ctx, req.ownerId, from, to);
    },
  });

  r.get('/v1/subscriptions/:id', {
    schema: { tags: ['subscriptions'], summary: '订阅详情与续费提醒（35）', params: IdParams, response: { 200: SubscriptionSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const v = subscriptionView(ctx, getSub(ctx, req.ownerId, req.params.id));
      setEtag(reply, v.version);
      return v;
    },
  });

  r.post('/v1/subscriptions', {
    schema: { tags: ['subscriptions'], summary: '添加订阅', body: InputSchema.extend({ reminderDays: z.number().int().min(0).max(60).nullable().default(3) }), response: { 201: SubscriptionSchema, ...errorResponses } },
    handler: async (req, reply) =>
      reply.status(201).send(
        ctx.db.tx(() => {
          const id = insertSubscription(ctx, req.ownerId, req.body);
          ctx.events.record(req.ownerId, 'subscription.created', 'subscription', id);
          return subscriptionView(ctx, getSub(ctx, req.ownerId, id));
        }),
      ),
  });

  r.put('/v1/subscriptions/:id', {
    schema: { tags: ['subscriptions'], summary: '编辑订阅（金额、周期、下次续费日）。If-Match', params: IdParams, body: InputSchema, response: { 200: SubscriptionSchema, ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const s = getSub(ctx, req.ownerId, req.params.id);
        if (s.source === 'calends') {
          throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', '该订阅来自 Calends 只读同步，请在 Calends 修改（续费提醒可在工作台独立编辑）');
        }
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== s.version) throw Errors.versionConflict(subscriptionView(ctx, s));
        const b = req.body;
        ctx.db.run(
          `UPDATE subscriptions SET name = ?, amount_cents = ?, cycle = ?, next_renewal_date = ?, category = ?, note = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [b.name, b.amountCents, b.cycle, b.nextRenewalDate, b.category, b.note, b.active, Date.now(), s.id],
        );
        ctx.events.record(req.ownerId, 'subscription.updated', 'subscription', s.id);
        return subscriptionView(ctx, getSub(ctx, req.ownerId, s.id));
      }),
  });

  r.put('/v1/subscriptions/:id/reminder', {
    schema: {
      tags: ['subscriptions'],
      summary: '保存续费提醒（35）：只更新提醒记录，不改订阅、不产生账单。If-Match = reminder.version',
      params: IdParams,
      body: z.object({ offsetDays: z.number().int().min(0).max(60).nullable() }),
      response: { 200: SubscriptionSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const s = getSub(ctx, req.ownerId, req.params.id);
        const cur = ctx.db.get<{ version: number }>('SELECT version FROM subscription_reminders WHERE subscription_id = ?', [s.id]);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== (cur?.version ?? 0)) throw Errors.versionConflict(subscriptionView(ctx, s));
        ctx.db.run(
          `INSERT INTO subscription_reminders (subscription_id, owner_id, offset_days, version, updated_at) VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(subscription_id) DO UPDATE SET offset_days = excluded.offset_days, version = version + 1, updated_at = excluded.updated_at`,
          [s.id, req.ownerId, req.body.offsetDays, Date.now()],
        );
        ctx.events.record(req.ownerId, 'subscription.reminder_updated', 'subscription', s.id);
        return subscriptionView(ctx, s);
      }),
  });

  r.delete('/v1/subscriptions/:id', {
    schema: { tags: ['subscriptions'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const s = getSub(ctx, req.ownerId, req.params.id);
        if (s.source === 'calends') {
          throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', '该订阅来自 Calends 只读同步，请在 Calends 删除或断开 Calends 连接');
        }
        ctx.db.run('DELETE FROM subscriptions WHERE id = ?', [req.params.id]);
        ctx.events.record(req.ownerId, 'subscription.deleted', 'subscription', req.params.id);
        return { ok: true as const };
      }),
  });
}

