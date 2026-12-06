import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, ErrorEnvelopeSchema, Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { bjParts, dateTimeLabel, toBjIso } from '../../platform/time.js';
import { IdParams, IsoTime } from '../shared.js';
import { registerSearchResolver } from '../search/routes.js';
import { createHash } from 'node:crypto';
import { BILL_MISMATCH_LABEL, BillParseError, BillSizeError, parseBillBuffer, type BillReconciliation, type OffsetRefund, type ParsedBillRow } from './csv.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, classify, isCategoryOf, matchKey, type CategoryOrigin } from './classify.js';
import {
  bjDate, coveringPeriod, dayCount, parsePeriod, periodBuckets, periodDates, periodLabel, periodOf, periodRange, periodShortLabel,
  shiftDay, shiftPeriod, spanLabel, type Period, type PeriodKind,
} from './periods.js';
import { parseQuickEntry } from './quick-parse.js';

export { EXPENSE_CATEGORIES, INCOME_CATEGORIES };

/** 1800 → "18.00" */
export const yuan = (cents: number) => `${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
export const yuanLabel = (cents: number) => `¥${yuan(cents)}`;

interface TxRow {
  id: string;
  owner_id: string;
  type: 'expense' | 'income';
  amount_cents: number;
  category: string;
  title: string;
  occurred_at: number;
  account: string;
  note: string;
  source: 'manual' | 'alipay' | 'wechatpay';
  external_ref: string | null;
  counterparty: string;
  raw_category: string;
  category_origin: CategoryOrigin;
  version: number;
}

const SOURCE_LABEL = { manual: '手动记录', alipay: '支付宝账单导入', wechatpay: '微信支付账单导入' } as const;

const TxSchema = z.object({
  id: z.string(),
  type: z.enum(['expense', 'income']),
  typeLabel: z.string(),
  amountCents: z.number().int().describe('Always positive; sign comes from type'),
  amountLabel: z.string().describe('−18.00 / +50.00 (U+2212 minus)'),
  amountYuanLabel: z.string().describe('−¥18.00'),
  category: z.string(),
  title: z.string(),
  occurredAt: IsoTime,
  date: z.string(),
  timeLabel: z.string().describe('11 月 19 日 12:10'),
  account: z.string(),
  note: z.string(),
  source: z.enum(['manual', 'alipay', 'wechatpay']),
  sourceLabel: z.string(),
  counterparty: z.string().describe('交易对方（导入账单）；手动记录为空'),
  categoryOrigin: z.enum(['rule', 'bill', 'learned', 'user']).describe('user = 本人选定或改过；其余为自动归类'),
  version: z.number().int(),
  href: z.string(),
});

function txView(t: TxRow): z.infer<typeof TxSchema> {
  const sign = t.type === 'expense' ? '−' : '+';
  return {
    id: t.id,
    type: t.type,
    typeLabel: t.type === 'expense' ? '支出' : '收入',
    amountCents: t.amount_cents,
    amountLabel: `${sign}${yuan(t.amount_cents)}`,
    amountYuanLabel: `${sign}${yuanLabel(t.amount_cents)}`,
    category: t.category,
    title: t.title,
    occurredAt: toBjIso(t.occurred_at),
    date: bjParts(t.occurred_at).date,
    timeLabel: dateTimeLabel(t.occurred_at),
    account: t.account,
    note: t.note,
    source: t.source,
    sourceLabel: SOURCE_LABEL[t.source],
    counterparty: t.counterparty ?? '',
    categoryOrigin: t.category_origin ?? 'rule',
    version: t.version,
    href: `/ledger/${t.id}`,
  };
}

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** [start, end) of a Beijing calendar month in epoch ms — the only correct way to bucket by month. */
export function monthRange(month: string): [number, number] {
  return periodRange({ kind: 'month', key: month });
}

/** "2026-11" shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Every calendar date from `from` to `to`, inclusive. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = shiftDay(d, 1)) out.push(d);
  return out;
}

function expenseByDay(rows: TxRow[]): Map<string, number> {
  const byDay = new Map<string, number>();
  for (const t of rows) if (t.type === 'expense') {
    const d = bjParts(t.occurred_at).date;
    byDay.set(d, (byDay.get(d) ?? 0) + t.amount_cents);
  }
  return byDay;
}

/** Daily expense with running total for every date of the period (Beijing time). */
function dailyExpense(rows: TxRow[], p: Period) {
  const byDay = expenseByDay(rows);
  const { from, to } = periodDates(p);
  let running = 0;
  return datesBetween(from, to).map((date) => {
    const expenseCents = byDay.get(date) ?? 0;
    running += expenseCents;
    return { date, expenseCents, expenseLabel: yuanLabel(expenseCents), cumulativeCents: running };
  });
}

export const signedYuanLabel = (cents: number) => (cents === 0 ? '¥0.00' : `${cents > 0 ? '+' : '−'}${yuanLabel(cents)}`);

const MoneySchema = z.object({ cents: z.number().int(), label: z.string() });
const DailySchema = z.array(z.object({ date: z.string(), expenseCents: z.number().int(), expenseLabel: z.string(), cumulativeCents: z.number().int() }));

function getTx(ctx: AppContext, ownerId: string, id: string): TxRow {
  const t = ctx.db.get<TxRow>('SELECT * FROM transactions WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!t) throw Errors.notFound('账单');
  return t;
}

function rangeRows(ctx: AppContext, ownerId: string, [a, b]: [number, number]): TxRow[] {
  return ctx.db.all<TxRow>('SELECT * FROM transactions WHERE owner_id = ? AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at DESC, id DESC', [ownerId, a, b]);
}

function monthRows(ctx: AppContext, ownerId: string, month: string): TxRow[] {
  return rangeRows(ctx, ownerId, monthRange(month));
}

const sumExpense = (rows: TxRow[]) => rows.reduce((n, t) => n + (t.type === 'expense' ? t.amount_cents : 0), 0);

type NewTx = Omit<TxRow, 'id' | 'owner_id' | 'version' | 'counterparty' | 'raw_category' | 'category_origin'>
  & { import_id?: string | null; counterparty?: string; raw_category?: string; category_origin?: CategoryOrigin };

export function insertTransaction(ctx: AppContext, ownerId: string, t: NewTx): string {
  const id = newId('tx');
  const now = Date.now();
  const origin = t.category_origin ?? (t.source === 'manual' ? 'user' : 'rule');
  ctx.db.run(
    `INSERT INTO transactions (id, owner_id, type, amount_cents, category, title, occurred_at, account, note, source, external_ref, import_id, counterparty, raw_category, category_origin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, t.type, t.amount_cents, t.category, t.title, t.occurred_at, t.account, t.note, t.source, t.external_ref, t.import_id ?? null, t.counterparty ?? '', t.raw_category ?? '', origin, now, now],
  );
  ctx.search.upsert(ownerId, 'transaction', id, t.title, `${t.category} ${t.note} ${t.account}`);
  return id;
}

registerSearchResolver('transaction', (ctx, ownerId, id) => {
  const v = txView(getTx(ctx, ownerId, id));
  return { type: 'transaction', id, title: v.title, subtitle: `${v.category} · ${v.timeLabel}`, meta: v.amountYuanLabel, href: v.href };
});

// ---------------- periods ----------------
const PeriodQuery = {
  period: z.enum(['month', 'quarter', 'year']).optional().describe('统计粒度；与 anchor 一起使用。缺省时按 month 参数或本月'),
  anchor: z.string().optional().describe('month: 2026-11 · quarter: 2026-Q4 · year: 2026；缺省为今天所在周期'),
  month: Month.optional().describe('旧参数，等同 period=month&anchor=YYYY-MM'),
};

const PeriodViewSchema = z.object({
  kind: z.enum(['month', 'quarter', 'year']),
  key: z.string(),
  label: z.string().describe('2026 年 11 月 / 2026 年第 4 季度 / 2026 年'),
  shortLabel: z.string().describe('11 月 / 第 4 季度 / 2026 年'),
  from: z.string(),
  to: z.string(),
  current: z.boolean().describe('今天落在这个周期内'),
  previous: z.object({ key: z.string(), label: z.string() }),
  next: z.object({ key: z.string(), label: z.string() }).nullable().describe('下一个周期；在未来时为 null'),
});

function resolvePeriod(q: { period?: PeriodKind; anchor?: string; month?: string }, today: string): Period {
  if (q.period) {
    if (!q.anchor) return periodOf(q.period, today);
    const p = parsePeriod(q.period, q.anchor);
    if (!p) throw new AppError(400, 'INVALID_PERIOD', '周期格式不对', { nextAction: { kind: 'fix_input' } });
    return p;
  }
  return { kind: 'month', key: q.month ?? today.slice(0, 7) };
}

function periodView(p: Period, today: string) {
  const { from, to } = periodDates(p);
  const prev = shiftPeriod(p, -1);
  const next = shiftPeriod(p, 1);
  return {
    kind: p.kind, key: p.key, label: periodLabel(p), shortLabel: periodShortLabel(p), from, to,
    current: from <= today && today <= to,
    previous: { key: prev.key, label: periodLabel(prev) },
    next: periodDates(next).from <= today ? { key: next.key, label: periodLabel(next) } : null,
  };
}

/** Month-shaped legacy fields for callers that predate periods. */
const legacyMonth = (p: Period) => (p.kind === 'month' ? p.key : periodDates(p).to.slice(0, 7));
const legacyMonthLabel = (p: Period) => (p.kind === 'month' ? `${Number(p.key.slice(5))} 月` : periodLabel(p));

// ---------------- category memory ----------------
function loadLearned(ctx: AppContext, ownerId: string): Map<string, string> {
  const rows = ctx.db.all<{ match_key: string; type: string; category: string }>('SELECT match_key, type, category FROM ledger_category_rules WHERE owner_id = ?', [ownerId]);
  return new Map(rows.map((r) => [`${r.type}:${r.match_key}`, r.category]));
}

function rememberCategory(ctx: AppContext, ownerId: string, t: { type: 'expense' | 'income'; counterparty: string; title: string; category: string }) {
  const key = matchKey(t.counterparty, t.title);
  if (!key) return;
  ctx.db.run(
    `INSERT INTO ledger_category_rules (owner_id, match_key, type, category, label, hits, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(owner_id, match_key, type) DO UPDATE SET category = excluded.category, label = excluded.label,
       hits = CASE WHEN category = excluded.category THEN hits + 1 ELSE 1 END, updated_at = excluded.updated_at`,
    [ownerId, key, t.type, t.category, (t.counterparty || t.title).slice(0, 60), Date.now()],
  );
}

/** Auto-categorised rows of the same merchant whose category differs from `category`. */
function similarRows(ctx: AppContext, ownerId: string, t: TxRow, category: string): TxRow[] {
  const key = matchKey(t.counterparty, t.title);
  return ctx.db.all<TxRow>(
    `SELECT * FROM transactions WHERE owner_id = ? AND type = ? AND id <> ? AND category <> ? AND category_origin <> 'user' AND (counterparty = ? OR title = ?)`,
    [ownerId, t.type, t.id, category, t.counterparty, t.title],
  ).filter((r) => matchKey(r.counterparty, r.title) === key);
}

function setCategory(ctx: AppContext, ownerId: string, t: TxRow, category: string, origin: CategoryOrigin) {
  ctx.db.run('UPDATE transactions SET category = ?, category_origin = ?, version = version + 1, updated_at = ? WHERE id = ?', [category, origin, Date.now(), t.id]);
  ctx.search.upsert(ownerId, 'transaction', t.id, t.title, `${category} ${t.note} ${t.account}`);
}

interface ReclassifyGroup { key: string; label: string; type: 'expense' | 'income'; from: string; to: string; ids: string[]; cents: number }

/** What the current rules would change among auto-categorised rows. Refunds keep 退款. */
function reclassifyPlan(ctx: AppContext, ownerId: string): ReclassifyGroup[] {
  const learned = loadLearned(ctx, ownerId);
  const rows = ctx.db.all<TxRow>(`SELECT * FROM transactions WHERE owner_id = ? AND category_origin <> 'user' AND NOT (type = 'income' AND category = '退款') ORDER BY occurred_at DESC, id`, [ownerId]);
  const groups = new Map<string, ReclassifyGroup>();
  for (const t of rows) {
    const next = classify({ type: t.type, source: t.source, title: t.title, counterparty: t.counterparty, rawCategory: t.raw_category }, learned);
    if (next.category === t.category) continue;
    const mk = matchKey(t.counterparty, t.title);
    const gk = `${t.type}:${mk}:${t.category}>${next.category}`;
    const g = groups.get(gk) ?? { key: createHash('sha256').update(gk).digest('base64url').slice(0, 16), label: (t.counterparty || t.title).slice(0, 60), type: t.type, from: t.category, to: next.category, ids: [], cents: 0 };
    g.ids.push(t.id);
    g.cents += t.amount_cents;
    groups.set(gk, g);
  }
  return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || b.cents - a.cents);
}

const planToken = (plan: ReclassifyGroup[]) =>
  createHash('sha256').update(JSON.stringify(plan.map((g) => [g.key, g.to, [...g.ids].sort()]))).digest('base64url').slice(0, 24);

const TxInputSchema = z
  .object({
    type: z.enum(['expense', 'income']),
    amountCents: z.number().int().min(1).max(100_000_000),
    category: z.string().min(1).max(20),
    title: z.string().trim().min(1).max(60),
    occurredAt: z.string().datetime({ offset: true }),
    account: z.string().max(40).default(''),
    note: z.string().max(500).default(''),
  })
  .refine((v) => isCategoryOf(v.type, v.category), {
    message: 'category does not match type',
    path: ['category'],
  });

const MAX_BILL_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_BILL_BYTES / 3);
const billTooLarge = (message: string) => new AppError(413, 'BILL_TOO_LARGE', message, { nextAction: { kind: 'fix_input' } });
const uploadLimitMessage = '单份账单上限为 10 MiB，请缩小导出账期后重试';

function decodeUpload(encoded: string): Buffer {
  if (!encoded.length) throw new BillParseError('账单文件为空');
  if (encoded.length > MAX_BASE64_LENGTH) throw billTooLarge(uploadLimitMessage);
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const data = encoded.slice(0, encoded.length - padding);
  if (encoded.length % 4 || /[^A-Za-z0-9+/]/.test(data) ||
    (padding === 2 && !/[AQgw]$/.test(data)) || (padding === 1 && !/[AEIMQUYcgkosw048]$/.test(data))) {
    throw new BillParseError('账单内容不是有效的 Base64，请重新选择原文件');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_BILL_BYTES) throw billTooLarge(uploadLimitMessage);
  return bytes;
}

function billErrorSchema<T extends string>(code: T) {
  return ErrorEnvelopeSchema.extend({
    error: ErrorEnvelopeSchema.shape.error.extend({
      code: z.literal(code), retryable: z.literal(false),
      nextAction: z.object({ kind: z.literal('fix_input') }),
    }),
  });
}

interface ImportRow {
  id: string;
  owner_id: string;
  source: 'alipay' | 'wechatpay';
  file_name: string;
  rows: string;
  status: 'previewed' | 'confirmed' | 'discarded';
  applied: string | null;
  created_at: number;
}

const ReconciliationSummarySchema = z.object({
  totalCount: z.number().int().nullable(),
  expenseCount: z.number().int().nullable(),
  expenseCents: z.number().int().nullable(),
  incomeCount: z.number().int().nullable(),
  incomeCents: z.number().int().nullable(),
  neutralCount: z.number().int().nullable(),
  neutralCents: z.number().int().nullable(),
});

const BillReconciliationSchema = z.object({
  hasOfficialSummary: z.boolean(),
  matched: z.boolean(),
  mode: z.enum(['settled', 'all_rows', 'unavailable', 'mismatch']),
  official: ReconciliationSummarySchema,
  parsed: z.object({
    totalCount: z.number().int(),
    importedCount: z.number().int(),
    skippedCount: z.number().int(),
    expenseCount: z.number().int(),
    expenseCents: z.number().int(),
    incomeCount: z.number().int(),
    incomeCents: z.number().int(),
    allExpenseCount: z.number().int(),
    allExpenseCents: z.number().int(),
    allIncomeCount: z.number().int(),
    allIncomeCents: z.number().int(),
    neutralCount: z.number().int(),
    neutralCents: z.number().int(),
  }),
  diff: z.object({
    totalCount: z.number().int(),
    expenseCents: z.number().int(),
    incomeCents: z.number().int(),
    neutralCents: z.number().int(),
  }),
  summaryLabel: z.string(),
  discrepancies: z.array(z.string()),
});

const ImportViewSchema = z.object({
  id: z.string(),
  source: z.enum(['alipay', 'wechatpay']),
  sourceLabel: z.string(),
  fileName: z.string(),
  status: z.enum(['previewed', 'confirmed', 'discarded']),
  totalRows: z.number().int(),
  newCount: z.number().int().describe('previewed: would be added now; confirmed: actually added'),
  duplicateCount: z.number().int().describe('本文件内或本人同平台账本中重复的交易。确认回执记录实际重复数。'),
  skipped: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  expenseCents: z.number().int().describe('本批新增支出（分），预览为预计值，确认为实际值'),
  expenseLabel: z.string(),
  incomeCents: z.number().int().describe('本批新增收入（分），已重复的交易不计入'),
  incomeLabel: z.string(),
  reconciliation: BillReconciliationSchema.optional().describe('整份文件的官方汇总与解析结果。缺官方汇总或旧预览缺此字段时，由本人核对后确认。'),
  sample: z.array(z.object({ occurredAt: IsoTime, title: z.string(), category: z.string(), amountLabel: z.string(), duplicate: z.boolean() })),
  coverage: z.object({
    from: z.string(), to: z.string(),
    label: z.string().describe('2026 年 7–9 月 / 2026 年 11 月 3–25 日'),
    months: z.array(z.object({ month: z.string(), label: z.string(), count: z.number().int(), expenseCents: z.number().int(), expenseLabel: z.string() })),
  }).nullable().describe('文件里账单的起止日期（北京时间）与按月分布；没有可导入的行时为 null'),
  suggestedView: z.object({ period: z.enum(['month', 'quarter', 'year']), anchor: z.string(), label: z.string() }).nullable()
    .describe('能装下整份文件的最小周期，导入后跳到这里'),
});

function coverageOf(rows: ParsedBillRow[]) {
  if (!rows.length) return { coverage: null, suggestedView: null };
  const dates = rows.map((r) => bjDate(r.occurredAt)).sort();
  const from = dates[0]!;
  const to = dates.at(-1)!;
  const byMonth = new Map<string, { count: number; expenseCents: number }>();
  for (const r of rows) {
    const m = bjDate(r.occurredAt).slice(0, 7);
    const v = byMonth.get(m) ?? { count: 0, expenseCents: 0 };
    v.count++;
    if (r.type === 'expense') v.expenseCents += r.amountCents;
    byMonth.set(m, v);
  }
  const [fy, fm] = [from.slice(0, 4), Number(from.slice(5, 7))];
  const [ty, tm] = [to.slice(0, 4), Number(to.slice(5, 7))];
  const label = from.slice(0, 7) === to.slice(0, 7)
    ? `${fy} 年 ${fm} 月 ${Number(from.slice(8))}–${Number(to.slice(8))} 日`
    : fy === ty ? `${fy} 年 ${fm}–${tm} 月` : `${fy} 年 ${fm} 月–${ty} 年 ${tm} 月`;
  const view = coveringPeriod(from, to);
  return {
    coverage: {
      from, to, label,
      months: [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({
        month, label: `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`, count: v.count, expenseCents: v.expenseCents, expenseLabel: yuanLabel(v.expenseCents),
      })),
    },
    suggestedView: { period: view.kind, anchor: view.key, label: periodLabel(view) },
  };
}

/** The owner's merchant memory beats whatever the parser guessed, except for refunds. */
function withMemory(row: ParsedBillRow, learned: ReadonlyMap<string, string>): { category: string; origin: CategoryOrigin } {
  if (row.type === 'income' && row.category === '退款') return { category: row.category, origin: 'bill' };
  const hit = learned.get(`${row.type}:${matchKey(row.counterparty === '/' ? '' : row.counterparty, row.title)}`);
  if (hit && isCategoryOf(row.type, hit)) return { category: hit, origin: 'learned' };
  return { category: row.category, origin: row.categoryOrigin ?? 'rule' };
}

interface AppliedImport {
  inserted: number;
  duplicates: number;
  expenseCents?: number;
  incomeCents?: number;
  sampleDuplicates?: boolean[];
}

interface StoredImport {
  offsetRefunds?: OffsetRefund[];
  rows: ParsedBillRow[];
  skipped: Array<{ reason: string; count: number }>;
  reconciliation?: BillReconciliation;
}

// Some Alipay exports reuse a payment number for several partial refunds. Resolve
// those keys against the original imported facts, including keys assigned by older versions.
function resolveOrderRefunds(ctx: AppContext, imp: ImportRow, rows: ParsedBillRow[]) {
  if (imp.source !== 'alipay') return;
  const refunds = rows.filter(row => row.type === 'income' && row.externalRef.includes('#refund'));
  if (!refunds.length) return;
  const keys = refunds.map(row => {
    const base = row.externalRef.replace(/@\d+(?::\d+)?$/, '');
    return [base, `${base}@${row.occurredAt}`, `${base}@${row.occurredAt}:${row.amountCents}`] as const;
  });
  const existing = ctx.db.all<{ ref: string; signature: string }>(`
    WITH matches AS MATERIALIZED (
      SELECT external_ref, import_id FROM transactions
      WHERE owner_id=? AND source='alipay' AND external_ref IN (SELECT value FROM json_each(?))
    )
    SELECT m.external_ref AS ref,
           (d.value->>'occurredAt') || ':' || (d.value->>'amountCents') AS signature
    FROM ledger_imports i, json_each(i.rows, '$.rows') d
    JOIN matches m ON m.import_id=i.id AND m.external_ref=(d.value->>'externalRef')
    WHERE i.id IN (SELECT import_id FROM matches)`, [imp.owner_id, JSON.stringify([...new Set(keys.flat())])]);
  const signatures = new Map(existing.map(entry => [entry.ref, entry.signature]));
  refunds.forEach((row, index) => {
    const candidates = keys[index]!;
    const signature = `${row.occurredAt}:${row.amountCents}`;
    const previous = candidates.find(ref => signatures.get(ref) === signature);
    row.externalRef = previous ?? (signatures.has(candidates[0]) ? candidates[2] : candidates[0]);
    signatures.set(row.externalRef, signature);
  });
}

// A short export can contain just one leg of a same-month full refund. Preserve
// a prior offset, or book the missing leg if the other was already posted.
function prepareImport(ctx: AppContext, imp: ImportRow, parsed: StoredImport): string[] {
  const offsets = parsed.offsetRefunds ?? [];
  resolveOrderRefunds(ctx, imp, [...parsed.rows, ...offsets.map(pair => pair.row)]);
  const identity = (row: ParsedBillRow) => imp.source === 'alipay' && row.externalRef.includes('#refund')
    ? JSON.stringify([row.externalRef.replace(/@\d+(?::\d+)?$/, ''), row.occurredAt, row.amountCents])
    : row.externalRef;
  const priorOffsets = new Set(ctx.db.all<{ ref: string }>(`
    SELECT DISTINCT j.value AS ref FROM ledger_imports i, json_each(i.applied, '$.offsetRefs') j
    WHERE i.owner_id=? AND i.source=? AND i.status='confirmed'
      AND j.value IN (SELECT value FROM json_each(?))`,
    [imp.owner_id, imp.source, JSON.stringify(parsed.rows.map(identity))]).map(r => r.ref));
  if (!offsets.length && !priorOffsets.size) return [];

  const posted = new Set(ctx.db.all<{ external_ref: string }>(`
    SELECT external_ref FROM transactions WHERE owner_id=? AND source=?
      AND external_ref IN (SELECT value FROM json_each(?))`,
    [imp.owner_id, imp.source, JSON.stringify(offsets.map(p => p.row.externalRef))]).map(r => r.external_ref));
  const openGroups = new Set(offsets.filter(p => posted.has(p.row.externalRef)).map(p => p.group));
  const skipped = new Map(parsed.skipped.map(s => [s.reason, s.count]));
  const offsetRefs = new Set<string>();
  const rows: ParsedBillRow[] = [];
  let offsetIndex = 0;
  for (let i = 0; i <= parsed.rows.length; i++) {
    while (offsetIndex < offsets.length && offsets[offsetIndex]!.beforeRow === i) {
      const pair = offsets[offsetIndex++]!;
      if (openGroups.has(pair.group)) {
        rows.push(pair.row);
        skipped.set(pair.reason, skipped.get(pair.reason)! - 1);
      } else {
        offsetRefs.add(identity(pair.row));
      }
    }
    const row = parsed.rows[i];
    if (!row) continue;
    if (priorOffsets.has(identity(row))) {
      const reason = '已全额退款（配对冲销）';
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
    } else rows.push(row);
  }
  parsed.rows = rows;
  parsed.skipped = [...skipped].filter(([, count]) => count > 0).map(([reason, count]) => ({ reason, count }));
  delete parsed.offsetRefunds;
  return [...offsetRefs];
}

function importView(ctx: AppContext, imp: ImportRow) {
  const parsed = JSON.parse(imp.rows) as StoredImport;
  if (imp.status !== 'confirmed') prepareImport(ctx, imp, parsed);
  const existsInDb = (r: ParsedBillRow) => !!ctx.db.get('SELECT 1 FROM transactions WHERE owner_id = ? AND source = ? AND external_ref = ? AND (import_id IS NULL OR import_id <> ?)', [imp.owner_id, imp.source, r.externalRef, imp.id]);
  const applied = imp.applied ? (JSON.parse(imp.applied) as AppliedImport) : null;
  const seen = new Set<string>();
  const dupIdx = new Set<number>();
  const fresh: ParsedBillRow[] = [];
  if (!applied?.sampleDuplicates) {
    parsed.rows.forEach((r, idx) => {
      if (seen.has(r.externalRef) || existsInDb(r)) {
        dupIdx.add(idx);
      } else {
        seen.add(r.externalRef);
        fresh.push(r);
      }
    });
  }
  const freshExpenseCents = fresh.filter((r) => r.type === 'expense').reduce((n, r) => n + r.amountCents, 0);
  const freshIncomeCents = fresh.filter((r) => r.type === 'income').reduce((n, r) => n + r.amountCents, 0);
  const expenseCents = applied?.expenseCents ?? freshExpenseCents;
  const incomeCents = applied?.incomeCents ?? freshIncomeCents;
  const learned = imp.status === 'confirmed' ? new Map<string, string>() : loadLearned(ctx, imp.owner_id);
  return {
    ...coverageOf(parsed.rows),
    id: imp.id,
    source: imp.source,
    sourceLabel: imp.source === 'alipay' ? '支付宝' : '微信支付',
    fileName: imp.file_name,
    status: imp.status,
    totalRows: parsed.rows.length,
    newCount: applied ? applied.inserted : fresh.length,
    duplicateCount: applied ? applied.duplicates : dupIdx.size,
    skipped: parsed.skipped,
    expenseCents,
    expenseLabel: yuanLabel(expenseCents),
    incomeCents,
    incomeLabel: yuanLabel(incomeCents),
    ...(parsed.reconciliation ? { reconciliation: parsed.reconciliation } : {}),
    sample: parsed.rows.slice(0, 20).map((r, idx) => ({
      occurredAt: toBjIso(r.occurredAt),
      title: r.title,
      category: withMemory(r, learned).category,
      amountLabel: `${r.type === 'expense' ? '−' : '+'}${yuan(r.amountCents)}`,
      duplicate: applied?.sampleDuplicates?.[idx] ?? dupIdx.has(idx),
    })),
  };
}

/** Accounts the owner actually uses, most frequent first. */
function recentAccounts(ctx: AppContext, ownerId: string): string[] {
  return ctx.db.all<{ account: string }>(
    `SELECT account FROM transactions WHERE owner_id = ? AND account <> '' GROUP BY account ORDER BY COUNT(*) DESC, MAX(occurred_at) DESC LIMIT 8`,
    [ownerId],
  ).map((r) => r.account);
}

export function registerLedgerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const today = () => bjParts(ctx.clock.now()).date;
  const currentMonth = () => today().slice(0, 7);

  r.get('/v1/ledger/categories', {
    schema: { tags: ['ledger'], response: { 200: z.object({ expense: z.array(z.string()), income: z.array(z.string()) }) } },
    handler: async () => ({ expense: [...EXPENSE_CATEGORIES], income: [...INCOME_CATEGORIES] }),
  });

  r.get('/v1/ledger/transactions', {
    schema: {
      tags: ['ledger'],
      summary: '账单明细（30）：按北京时间的月 / 季 / 年筛选，按日分组，新的在前；季、年数据较多时用 cursor 分页',
      querystring: z.object({
        ...PeriodQuery,
        category: z.string().optional(),
        type: z.enum(['expense', 'income']).optional(),
        cursor: z.string().max(64).optional().describe('上一页返回的 nextCursor'),
        limit: z.coerce.number().int().min(1).max(1000).default(400),
      }),
      response: {
        200: z.object({
          month: z.string().describe('旧字段：月视图为该月；季、年视图为最后一个月'),
          monthLabel: z.string(),
          period: PeriodViewSchema,
          days: z.array(z.object({
            date: z.string(), dateLabel: z.string(),
            expenseCents: z.number().int().describe('当天符合筛选的全部支出（不受分页影响）'), expenseLabel: z.string(),
            items: z.array(TxSchema),
          })),
          totalCount: z.number().int(),
          nextCursor: z.string().nullable(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const now = today();
      const p = resolvePeriod(req.query, now);
      const rows = rangeRows(ctx, req.ownerId, periodRange(p)).filter((t) => (!req.query.category || t.category === req.query.category) && (!req.query.type || t.type === req.query.type));
      const dayTotals = expenseByDay(rows);
      const offset = req.query.cursor && /^\d+$/.test(req.query.cursor) ? Number(req.query.cursor) : 0;
      const page = rows.slice(offset, offset + req.query.limit);
      const days = new Map<string, TxRow[]>();
      for (const t of page) {
        const d = bjParts(t.occurred_at).date;
        days.set(d, [...(days.get(d) ?? []), t]);
      }
      return {
        month: legacyMonth(p),
        monthLabel: legacyMonthLabel(p),
        period: periodView(p, now),
        days: [...days].map(([date, items]) => {
          const exp = dayTotals.get(date) ?? 0;
          return { date, dateLabel: `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`, expenseCents: exp, expenseLabel: yuanLabel(exp), items: items.map(txView) };
        }),
        totalCount: rows.length,
        nextCursor: offset + req.query.limit < rows.length ? String(offset + req.query.limit) : null,
      };
    },
  });

  r.get('/v1/ledger/summary', {
    schema: {
      tags: ['ledger'],
      summary: '财务概览（31）：一个周期（月 / 季 / 年）的支出、分类、柱状分桶与同期对比。分类之和恒等于总额',
      querystring: z.object(PeriodQuery),
      response: {
        200: z.object({
          month: z.string().describe('旧字段：月视图为该月；季、年视图为最后一个月'),
          monthLabel: z.string(),
          period: PeriodViewSchema,
          expense: z.object({ cents: z.number().int(), label: z.string() }),
          income: z.object({ cents: z.number().int(), label: z.string() }),
          categories: z.array(z.object({ category: z.string(), cents: z.number().int(), label: z.string(), ratio: z.number().describe('0..1 for the segmented bar') })),
          transactionCount: z.number().int(),
          note: z.string(),
          asOf: z.string().describe('Today (Beijing date); buckets after it have not happened yet'),
          bucketUnit: z.enum(['day', 'week', 'month']).describe('月 → 按日；季 → 按周（周一开始，首尾按季度截断）；年 → 按月'),
          buckets: z.array(z.object({
            key: z.string(), label: z.string(), short: z.string().describe('坐标轴短标签'), from: z.string(), to: z.string(),
            expenseCents: z.number().int(), expenseLabel: z.string(),
            future: z.boolean(), current: z.boolean().describe('包含今天'),
          })),
          average: z.object({ cents: z.number().int(), label: z.string(), per: z.string().describe('日 / 周 / 月'), count: z.number().int() })
            .describe('截至今天（已结束的周期为整期）的每桶平均支出'),
          comparison: z.object({
            previous: z.object({ key: z.string(), label: z.string(), shortLabel: z.string().describe('10 月 / 第 3 季度 / 2025 年；跨年时带年份') }),
            toDate: z.boolean().describe('true = 本期还没结束，两边都只算到第 N 天'),
            spanLabel: z.string().nullable().describe('本期已过去的区间，如「1–25 日」；整期对比时为 null'),
            current: MoneySchema,
            previousSamePoint: MoneySchema.describe('上一周期相同天数内的支出'),
            previousTotal: MoneySchema.describe('上一周期全部支出'),
            delta: MoneySchema.describe('current − previousSamePoint；label 带符号'),
          }),
          daily: DailySchema.describe('旧字段：周期内每一天的支出与累计'),
          previousMonth: z.object({
            month: z.string(),
            monthLabel: z.string(),
            expense: MoneySchema,
            delta: MoneySchema.describe('旧字段：本期 − 上期全部；新界面请用 comparison'),
            daily: DailySchema,
          }),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const now = today();
      const p = resolvePeriod(req.query, now);
      const prev = shiftPeriod(p, -1);
      const rows = rangeRows(ctx, req.ownerId, periodRange(p));
      const prevRows = rangeRows(ctx, req.ownerId, periodRange(prev));
      const { from, to } = periodDates(p);
      const prevDates = periodDates(prev);
      const exp = rows.filter((t) => t.type === 'expense');
      const total = sumExpense(rows);
      const prevTotal = sumExpense(prevRows);
      const byCat = new Map<string, number>();
      for (const t of exp) byCat.set(t.category, (byCat.get(t.category) ?? 0) + t.amount_cents);
      const income = rows.filter((t) => t.type === 'income').reduce((n, t) => n + t.amount_cents, 0);

      // Same-point comparison: an unfinished period is compared with the same number of days of the previous one.
      const toDate = from <= now && now < to;
      const through = toDate ? now : to;
      const elapsed = from > now ? 0 : dayCount(from, through);
      const prevThrough = elapsed === 0 ? null : (() => { const d = shiftDay(prevDates.from, elapsed - 1); return d > prevDates.to ? prevDates.to : d; })();
      const byDay = expenseByDay(rows);
      const prevByDay = expenseByDay(prevRows);
      const sumDays = (m: Map<string, number>, a: string, b: string | null) => (b === null ? 0 : [...m].reduce((n, [d, c]) => (d >= a && d <= b ? n + c : n), 0));
      const current = sumDays(byDay, from, elapsed ? through : null);
      const previousSamePoint = toDate ? sumDays(prevByDay, prevDates.from, prevThrough) : prevTotal;

      const buckets = periodBuckets(p).map((b) => {
        const cents = sumDays(byDay, b.from, b.to);
        return { ...b, expenseCents: cents, expenseLabel: yuanLabel(cents), future: b.from > now, current: b.from <= now && now <= b.to };
      });
      const past = buckets.filter((b) => !b.future);
      const avg = past.length ? Math.round(past.reduce((n, b) => n + b.expenseCents, 0) / past.length) : 0;
      const prevMonthShape = legacyMonth(prev);
      return {
        month: legacyMonth(p),
        monthLabel: legacyMonthLabel(p),
        period: periodView(p, now),
        expense: { cents: total, label: yuanLabel(total) },
        income: { cents: income, label: yuanLabel(income) },
        categories: [...byCat]
          .sort((a, b) => b[1] - a[1])
          .map(([category, cents]) => ({ category, cents, label: `${category} ${yuanLabel(cents)}`, ratio: total ? cents / total : 0 })),
        transactionCount: rows.length,
        note: '仅为个人记账汇总，不构成理财建议。',
        asOf: now,
        bucketUnit: p.kind === 'month' ? 'day' as const : p.kind === 'quarter' ? 'week' as const : 'month' as const,
        buckets,
        average: { cents: avg, label: yuanLabel(avg), per: p.kind === 'month' ? '日' : p.kind === 'quarter' ? '周' : '月', count: past.length },
        comparison: {
          previous: { key: prev.key, label: periodLabel(prev), shortLabel: periodShortLabel(prev, p) },
          toDate,
          spanLabel: toDate ? spanLabel(p, from, through) : null,
          current: { cents: current, label: yuanLabel(current) },
          previousSamePoint: { cents: previousSamePoint, label: yuanLabel(previousSamePoint) },
          previousTotal: { cents: prevTotal, label: yuanLabel(prevTotal) },
          delta: { cents: current - previousSamePoint, label: signedYuanLabel(current - previousSamePoint) },
        },
        daily: dailyExpense(rows, p),
        previousMonth: {
          month: prevMonthShape,
          monthLabel: p.kind === 'month' ? `${Number(prev.key.slice(5))} 月` : periodLabel(prev),
          expense: { cents: prevTotal, label: yuanLabel(prevTotal) },
          delta: { cents: total - prevTotal, label: signedYuanLabel(total - prevTotal) },
          daily: dailyExpense(prevRows, prev),
        },
      };
    },
  });

  r.get('/v1/ledger/trend', {
    schema: {
      tags: ['ledger'],
      summary: '月度趋势：截至 `to`（默认本月）的连续 N 个月支出 / 收入与分类，按北京时间切月',
      querystring: z.object({ months: z.coerce.number().int().min(1).max(24).default(12), to: Month.optional() }),
      response: {
        200: z.object({
          from: z.string(),
          to: z.string(),
          months: z.array(z.object({
            month: z.string(),
            monthLabel: z.string().describe('11 月；跨年的 1 月写作 2027 年 1 月'),
            expense: MoneySchema,
            income: MoneySchema,
            transactionCount: z.number().int(),
            categories: z.array(z.object({ category: z.string(), cents: z.number().int(), label: z.string() })).describe('expense only, largest first'),
          })),
          categories: z.array(z.object({ category: z.string(), cents: z.number().int(), label: z.string() })).describe('expense totals across the range, largest first'),
          expense: MoneySchema,
          averageExpense: MoneySchema.describe('range expense ÷ months, rounded to the cent'),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const to = req.query.to ?? currentMonth();
      const list = Array.from({ length: req.query.months }, (_, i) => shiftMonth(to, i - req.query.months + 1));
      const all = new Map<string, number>();
      const months = list.map((month) => {
        const rows = monthRows(ctx, req.ownerId, month);
        const byCat = new Map<string, number>();
        let expense = 0;
        let income = 0;
        for (const t of rows) {
          if (t.type === 'income') { income += t.amount_cents; continue; }
          expense += t.amount_cents;
          byCat.set(t.category, (byCat.get(t.category) ?? 0) + t.amount_cents);
          all.set(t.category, (all.get(t.category) ?? 0) + t.amount_cents);
        }
        return {
          month,
          monthLabel: month.slice(5) === '01' ? `${month.slice(0, 4)} 年 1 月` : `${Number(month.slice(5))} 月`,
          expense: { cents: expense, label: yuanLabel(expense) },
          income: { cents: income, label: yuanLabel(income) },
          transactionCount: rows.length,
          categories: [...byCat].sort((a, b) => b[1] - a[1]).map(([category, cents]) => ({ category, cents, label: yuanLabel(cents) })),
        };
      });
      const totalExpense = months.reduce((n, m) => n + m.expense.cents, 0);
      const avg = Math.round(totalExpense / months.length);
      return {
        from: list[0]!,
        to,
        months,
        categories: [...all].sort((a, b) => b[1] - a[1]).map(([category, cents]) => ({ category, cents, label: yuanLabel(cents) })),
        expense: { cents: totalExpense, label: yuanLabel(totalExpense) },
        averageExpense: { cents: avg, label: yuanLabel(avg) },
      };
    },
  });

  r.get('/v1/ledger/transactions/:id', {
    schema: { tags: ['ledger'], summary: '单笔账单（32）', params: IdParams, response: { 200: TxSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const v = txView(getTx(ctx, req.ownerId, req.params.id));
      setEtag(reply, v.version);
      return v;
    },
  });

  r.post('/v1/ledger/transactions', {
    schema: { tags: ['ledger'], summary: '记一笔（33）。金额单位为分', body: TxInputSchema, response: { 201: TxSchema, ...errorResponses } },
    handler: async (req, reply) =>
      reply.status(201).send(
        ctx.db.tx(() => {
          const b = req.body;
          const id = insertTransaction(ctx, req.ownerId, {
            type: b.type, amount_cents: b.amountCents, category: b.category, title: b.title, occurred_at: Date.parse(b.occurredAt), account: b.account, note: b.note, source: 'manual', external_ref: null,
            category_origin: 'user',
          });
          rememberCategory(ctx, req.ownerId, { type: b.type, counterparty: '', title: b.title, category: b.category });
          ctx.events.record(req.ownerId, 'ledger.created', 'transaction', id);
          return txView(getTx(ctx, req.ownerId, id));
        }),
      ),
  });

  const SimilarSchema = z.object({
    label: z.string().describe('交易对方或标题'),
    category: z.string(),
    count: z.number().int().describe('同一商户、自动归类且分类不同的其他记录数'),
  }).nullable();

  r.put('/v1/ledger/transactions/:id', {
    schema: {
      tags: ['ledger'],
      summary: '编辑账单（33）。If-Match。改了分类时记住这个商户，并告诉调用方还有几笔同商户记录可以一起改',
      params: IdParams, body: TxInputSchema,
      response: { 200: TxSchema.extend({ similar: SimilarSchema }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const cur = getTx(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== cur.version) throw Errors.versionConflict(txView(cur));
        const b = req.body;
        const recategorised = b.category !== cur.category || b.type !== cur.type;
        ctx.db.run(
          `UPDATE transactions SET type = ?, amount_cents = ?, category = ?, title = ?, occurred_at = ?, account = ?, note = ?, category_origin = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [b.type, b.amountCents, b.category, b.title, Date.parse(b.occurredAt), b.account, b.note, recategorised ? 'user' : cur.category_origin, Date.now(), cur.id],
        );
        ctx.search.upsert(req.ownerId, 'transaction', cur.id, b.title, `${b.category} ${b.note} ${b.account}`);
        ctx.events.record(req.ownerId, 'ledger.updated', 'transaction', cur.id);
        const next = getTx(ctx, req.ownerId, cur.id);
        let similar: z.infer<typeof SimilarSchema> = null;
        if (recategorised) {
          rememberCategory(ctx, req.ownerId, { type: next.type, counterparty: next.counterparty, title: next.title, category: next.category });
          const count = similarRows(ctx, req.ownerId, next, next.category).length;
          if (count) similar = { label: (next.counterparty || next.title).slice(0, 60), category: next.category, count };
        }
        return { ...txView(next), similar };
      }),
  });

  r.post('/v1/ledger/transactions/:id/apply-category', {
    schema: {
      tags: ['ledger'],
      summary: '把这笔账单的分类套用到同一商户的其他自动归类记录（本人改过的不动；金额不变）',
      params: IdParams,
      response: { 200: z.object({ updated: z.number().int(), category: z.string() }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const t = getTx(ctx, req.ownerId, req.params.id);
        const rows = similarRows(ctx, req.ownerId, t, t.category);
        for (const row of rows) setCategory(ctx, req.ownerId, row, t.category, 'learned');
        if (rows.length) ctx.events.record(req.ownerId, 'ledger.updated', 'transaction', t.id, { recategorized: rows.length });
        return { updated: rows.length, category: t.category };
      }),
  });

  const ReclassifySchema = z.object({
    token: z.string().describe('确认时原样带回；规则或账单变了会失效'),
    count: z.number().int(),
    groups: z.array(z.object({
      key: z.string(), label: z.string(), type: z.enum(['expense', 'income']),
      from: z.string(), to: z.string(), count: z.number().int(), cents: z.number().int(), amountLabel: z.string(),
    })),
  });
  const reclassifyView = (plan: ReclassifyGroup[]) => ({
    token: planToken(plan),
    count: plan.reduce((n, g) => n + g.ids.length, 0),
    groups: plan.map((g) => ({ key: g.key, label: g.label, type: g.type, from: g.from, to: g.to, count: g.ids.length, cents: g.cents, amountLabel: yuanLabel(g.cents) })),
  });

  r.get('/v1/ledger/reclassify', {
    schema: {
      tags: ['ledger'],
      summary: '预览：按当前分类规则与商户记忆，哪些自动归类的历史账单会换分类（本人改过的与退款不动）',
      response: { 200: ReclassifySchema, ...errorResponses },
    },
    handler: async (req) => reclassifyView(reclassifyPlan(ctx, req.ownerId)),
  });

  r.post('/v1/ledger/reclassify', {
    schema: {
      tags: ['ledger'],
      summary: '确认重新归类。只改分类，不改金额、时间与来源单号',
      body: z.object({ token: z.string().min(1).max(64), exclude: z.array(z.string().max(32)).max(500).default([]) }),
      response: { 200: z.object({ updated: z.number().int() }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const plan = reclassifyPlan(ctx, req.ownerId);
        if (planToken(plan) !== req.body.token) throw Errors.conflict('RECLASSIFY_STALE', '账单刚刚有变化，请重新查看');
        const skip = new Set(req.body.exclude);
        let updated = 0;
        for (const g of plan) {
          if (skip.has(g.key)) continue;
          for (const id of g.ids) {
            setCategory(ctx, req.ownerId, getTx(ctx, req.ownerId, id), g.to, 'rule');
            updated++;
          }
        }
        if (updated) ctx.events.record(req.ownerId, 'ledger.reclassified', 'transaction', 'bulk', { updated });
        return { updated };
      }),
  });

  r.post('/v1/ledger/quick-parse', {
    schema: {
      tags: ['ledger'],
      summary: '记一笔的一句话解析（不写入）：「午饭 麦当劳 32 微信」→ 金额、标题、分类、账户、时间',
      body: z.object({ text: z.string().max(200), type: z.enum(['expense', 'income']).optional().describe('本人已手动选定的收支类型') }),
      response: {
        200: z.object({
          type: z.enum(['expense', 'income']),
          amountCents: z.number().int().nullable(),
          title: z.string(),
          category: z.string(),
          categoryReason: z.string(),
          account: z.string(),
          occurredAt: IsoTime,
          missing: z.array(z.enum(['amount', 'title'])),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const accounts = recentAccounts(ctx, req.ownerId);
      const parsed = parseQuickEntry(req.body.text, { now: ctx.clock.now(), accounts, type: req.body.type });
      const c = classify({ type: parsed.type, source: 'manual', title: parsed.title }, loadLearned(ctx, req.ownerId));
      return { ...parsed, occurredAt: toBjIso(parsed.occurredAt), category: c.category, categoryReason: c.reason };
    },
  });

  r.get('/v1/ledger/presets', {
    schema: {
      tags: ['ledger'],
      summary: '记一笔的快捷项：最近常记的几笔（标题、分类、账户、金额）与常用账户',
      response: {
        200: z.object({
          recent: z.array(z.object({ type: z.enum(['expense', 'income']), title: z.string(), category: z.string(), account: z.string(), amountCents: z.number().int(), amountLabel: z.string() })),
          accounts: z.array(z.string()),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const since = ctx.clock.now() - 90 * 86_400_000;
      const recent = ctx.db.all<{ type: 'expense' | 'income'; title: string; category: string; account: string; amount_cents: number }>(
        `SELECT type, title, category, account, amount_cents FROM (
           SELECT type, title, category, account, amount_cents, COUNT(*) OVER (PARTITION BY type, title) AS n,
                  ROW_NUMBER() OVER (PARTITION BY type, title ORDER BY occurred_at DESC) AS rn, MAX(occurred_at) OVER (PARTITION BY type, title) AS last
           FROM transactions WHERE owner_id = ? AND source = 'manual' AND occurred_at >= ?)
         WHERE rn = 1 ORDER BY n DESC, last DESC LIMIT 6`,
        [req.ownerId, since],
      );
      return {
        recent: recent.map((t) => ({ type: t.type, title: t.title, category: t.category, account: t.account, amountCents: t.amount_cents, amountLabel: yuanLabel(t.amount_cents) })),
        accounts: recentAccounts(ctx, req.ownerId),
      };
    },
  });

  r.delete('/v1/ledger/transactions/:id', {
    schema: { tags: ['ledger'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        getTx(ctx, req.ownerId, req.params.id);
        ctx.db.run('DELETE FROM transactions WHERE id = ?', [req.params.id]);
        ctx.search.remove(req.ownerId, 'transaction', req.params.id);
        ctx.events.record(req.ownerId, 'ledger.deleted', 'transaction', req.params.id);
        return { ok: true as const };
      }),
  });

  // ---------------- bill imports ----------------
  r.post('/v1/ledger/imports', {
    bodyLimit: MAX_BASE64_LENGTH + 4096,
    errorHandler(error) {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') throw billTooLarge(uploadLimitMessage);
      throw error;
    },
    schema: {
      tags: ['ledger'],
      summary: '导入支付宝 / 微信支付账单（CSV / XLSX）：每份文件独立预览，确认前写入账本 0 笔',
      body: z.object({
        source: z.enum(['auto', 'alipay', 'wechatpay']).default('auto'),
        fileName: z.string().min(1).max(200),
        contentBase64: z.string()
          .describe('标准 Base64，按需以 = 补齐。解码后 1 至 10,485,760 字节。外层 ZIP 请在客户端解压。')
          .meta({ format: 'byte', minLength: 4, maxLength: MAX_BASE64_LENGTH }),
      }),
      response: { 201: ImportViewSchema, ...errorResponses, 413: billErrorSchema('BILL_TOO_LARGE'), 422: billErrorSchema('BILL_UNREADABLE') },
    },
    handler: async (req, reply) => {
      let parsed;
      try {
        parsed = parseBillBuffer(decodeUpload(req.body.contentBase64), req.body.source);
      } catch (err) {
        if (err instanceof BillSizeError) throw billTooLarge(err.message);
        if (err instanceof BillParseError) throw new AppError(422, 'BILL_UNREADABLE', err.message, { nextAction: { kind: 'fix_input' } });
        throw err;
      }
      const id = newId('limp');
      ctx.db.run(`INSERT INTO ledger_imports (id, owner_id, source, file_name, rows, status, created_at) VALUES (?, ?, ?, ?, ?, 'previewed', ?)`, [
        id,
        req.ownerId,
        parsed.source,
        req.body.fileName,
        JSON.stringify({ rows: parsed.rows, skipped: parsed.skipped, reconciliation: parsed.reconciliation, offsetRefunds: parsed.offsetRefunds }),
        Date.now(),
      ]);
      return reply.status(201).send(importView(ctx, ctx.db.get<ImportRow>('SELECT * FROM ledger_imports WHERE id = ?', [id])!));
    },
  });

  r.post('/v1/ledger/imports/:id/confirm', {
    schema: {
      tags: ['ledger'],
      summary: '确认导入。官方汇总存在差异时保留预览。重复确认已入账批次返回首次结果，按来源交易单号去重',
      params: IdParams,
      response: {
        200: ImportViewSchema,
        ...errorResponses,
        422: billErrorSchema('BILL_RECONCILIATION_MISMATCH'),
      },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const imp = ctx.db.get<ImportRow>('SELECT * FROM ledger_imports WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
        if (!imp) throw Errors.notFound('账单导入');
        if (imp.status === 'confirmed') return importView(ctx, imp);
        if (imp.status === 'discarded') throw Errors.conflict('IMPORT_DISCARDED', '这次导入已放弃');
        const parsed = JSON.parse(imp.rows) as StoredImport;
        const { reconciliation } = parsed;
        if (reconciliation?.hasOfficialSummary && !reconciliation.matched) {
          throw new AppError(422, 'BILL_RECONCILIATION_MISMATCH', BILL_MISMATCH_LABEL, { nextAction: { kind: 'fix_input' } });
        }
        const offsetRefs = prepareImport(ctx, imp, parsed);
        let inserted = 0;
        let duplicates = 0;
        let expenseCents = 0;
        let incomeCents = 0;
        const sampleDuplicates: boolean[] = [];
        const learned = loadLearned(ctx, req.ownerId);
        for (const row of parsed.rows) {
          const duplicate = !!ctx.db.get('SELECT 1 FROM transactions WHERE owner_id = ? AND source = ? AND external_ref = ?', [req.ownerId, imp.source, row.externalRef]);
          if (sampleDuplicates.length < 20) sampleDuplicates.push(duplicate);
          if (duplicate) {
            duplicates++;
            // Files imported before 交易类型 was kept left it empty. Fill only that source fact so 重新归类 can use it;
            // the category and anything the owner set stay as they are.
            if (row.rawCategory) {
              ctx.db.run(`UPDATE transactions SET raw_category = ? WHERE owner_id = ? AND source = ? AND external_ref = ? AND raw_category = ''`,
                [row.rawCategory, req.ownerId, imp.source, row.externalRef]);
            }
            continue;
          }
          const guess = withMemory(row, learned);
          insertTransaction(ctx, req.ownerId, {
            type: row.type, amount_cents: row.amountCents, category: guess.category, title: row.title, occurred_at: row.occurredAt, account: row.account, note: row.note,
            source: imp.source, external_ref: row.externalRef, import_id: imp.id,
            counterparty: row.counterparty === '/' ? '' : row.counterparty, raw_category: row.rawCategory ?? '', category_origin: guess.origin,
          });
          inserted++;
          if (row.type === 'expense') expenseCents += row.amountCents;
          else incomeCents += row.amountCents;
        }
        const appliedJson = JSON.stringify({ inserted, duplicates, expenseCents, incomeCents, sampleDuplicates, offsetRefs });
        const storedRows = JSON.stringify(parsed);
        ctx.db.run(`UPDATE ledger_imports SET status = 'confirmed', applied = ?, confirmed_at = ?, rows = ? WHERE id = ?`, [appliedJson, Date.now(), storedRows, imp.id]);
        ctx.events.record(req.ownerId, 'ledger.imported', 'ledger_import', imp.id, { inserted, duplicates });
        return importView(ctx, { ...imp, rows: storedRows, status: 'confirmed', applied: appliedJson });
      }),
  });

  r.post('/v1/ledger/imports/:id/discard', {
    schema: { tags: ['ledger'], params: IdParams, response: { 200: ImportViewSchema, ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const imp = ctx.db.get<ImportRow>('SELECT * FROM ledger_imports WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
        if (!imp) throw Errors.notFound('账单导入');
        if (imp.status === 'confirmed') throw Errors.conflict('IMPORT_ALREADY_CONFIRMED', '已确认的导入不能放弃');
        ctx.db.run(`UPDATE ledger_imports SET status = 'discarded' WHERE id = ?`, [imp.id]);
        return importView(ctx, { ...imp, status: 'discarded' });
      }),
  });
}
