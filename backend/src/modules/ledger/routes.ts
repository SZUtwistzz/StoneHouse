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
import { BILL_MISMATCH_LABEL, BillParseError, BillSizeError, parseBillBuffer, type BillReconciliation, type OffsetRefund, type ParsedBillRow } from './csv.js';

export const EXPENSE_CATEGORIES = ['餐饮', '交通', '订阅', '购物', '日用', '学习', '娱乐', '医疗', '其他'] as const;
export const INCOME_CATEGORIES = ['生活费', '工资', '奖学金', '红包', '退款', '其他收入'] as const;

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
    version: t.version,
    href: `/ledger/${t.id}`,
  };
}

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** [start, end) of a Beijing calendar month in epoch ms — the only correct way to bucket by month. */
export function monthRange(month: string): [number, number] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const start = Date.parse(`${month}-01T00:00:00+08:00`);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [start, Date.parse(`${next}-01T00:00:00+08:00`)];
}

/** "2026-11" shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Every calendar date of a month, "YYYY-MM-DD". */
function monthDates(month: string): string[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** Daily expense with running total for every date of the month (Beijing time). */
function dailyExpense(rows: TxRow[], month: string) {
  const byDay = new Map<string, number>();
  for (const t of rows) if (t.type === 'expense') {
    const d = bjParts(t.occurred_at).date;
    byDay.set(d, (byDay.get(d) ?? 0) + t.amount_cents);
  }
  let running = 0;
  return monthDates(month).map((date) => {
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

function monthRows(ctx: AppContext, ownerId: string, month: string): TxRow[] {
  const [a, b] = monthRange(month);
  return ctx.db.all<TxRow>('SELECT * FROM transactions WHERE owner_id = ? AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at DESC', [ownerId, a, b]);
}

export function insertTransaction(ctx: AppContext, ownerId: string, t: Omit<TxRow, 'id' | 'owner_id' | 'version'> & { import_id?: string | null }): string {
  const id = newId('tx');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO transactions (id, owner_id, type, amount_cents, category, title, occurred_at, account, note, source, external_ref, import_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, t.type, t.amount_cents, t.category, t.title, t.occurred_at, t.account, t.note, t.source, t.external_ref, t.import_id ?? null, now, now],
  );
  ctx.search.upsert(ownerId, 'transaction', id, t.title, `${t.category} ${t.note} ${t.account}`);
  return id;
}

registerSearchResolver('transaction', (ctx, ownerId, id) => {
  const v = txView(getTx(ctx, ownerId, id));
  return { type: 'transaction', id, title: v.title, subtitle: `${v.category} · ${v.timeLabel}`, meta: v.amountYuanLabel, href: v.href };
});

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
  .refine((v) => (v.type === 'expense' ? (EXPENSE_CATEGORIES as readonly string[]).includes(v.category) : (INCOME_CATEGORIES as readonly string[]).includes(v.category)), {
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
});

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
  return {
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
      category: r.category,
      amountLabel: `${r.type === 'expense' ? '−' : '+'}${yuan(r.amountCents)}`,
      duplicate: applied?.sampleDuplicates?.[idx] ?? dupIdx.has(idx),
    })),
  };
}

export function registerLedgerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const currentMonth = () => bjParts(ctx.clock.now()).date.slice(0, 7);

  r.get('/v1/ledger/categories', {
    schema: { tags: ['ledger'], response: { 200: z.object({ expense: z.array(z.string()), income: z.array(z.string()) }) } },
    handler: async () => ({ expense: [...EXPENSE_CATEGORIES], income: [...INCOME_CATEGORIES] }),
  });

  r.get('/v1/ledger/transactions', {
    schema: {
      tags: ['ledger'],
      summary: '账单明细（30）：按北京时间的月份筛选，按日分组',
      querystring: z.object({ month: Month.optional(), category: z.string().optional(), type: z.enum(['expense', 'income']).optional() }),
      response: {
        200: z.object({
          month: z.string(),
          monthLabel: z.string(),
          days: z.array(z.object({ date: z.string(), dateLabel: z.string(), expenseCents: z.number().int(), expenseLabel: z.string(), items: z.array(TxSchema) })),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const month = req.query.month ?? currentMonth();
      const rows = monthRows(ctx, req.ownerId, month).filter((t) => (!req.query.category || t.category === req.query.category) && (!req.query.type || t.type === req.query.type));
      const days = new Map<string, TxRow[]>();
      for (const t of rows) {
        const d = bjParts(t.occurred_at).date;
        days.set(d, [...(days.get(d) ?? []), t]);
      }
      return {
        month,
        monthLabel: `${Number(month.slice(5))} 月`,
        days: [...days].map(([date, items]) => {
          const exp = items.filter((t) => t.type === 'expense').reduce((n, t) => n + t.amount_cents, 0);
          return { date, dateLabel: `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`, expenseCents: exp, expenseLabel: yuanLabel(exp), items: items.map(txView) };
        }),
      };
    },
  });

  r.get('/v1/ledger/summary', {
    schema: {
      tags: ['ledger'],
      summary: '财务概览（31）：本月支出与分类。分类之和恒等于总额',
      querystring: z.object({ month: Month.optional() }),
      response: {
        200: z.object({
          month: z.string(),
          monthLabel: z.string(),
          expense: z.object({ cents: z.number().int(), label: z.string() }),
          income: z.object({ cents: z.number().int(), label: z.string() }),
          categories: z.array(z.object({ category: z.string(), cents: z.number().int(), label: z.string(), ratio: z.number().describe('0..1 for the segmented bar') })),
          transactionCount: z.number().int(),
          note: z.string(),
          asOf: z.string().describe('Today (Beijing date); days after it in `daily` have not happened yet'),
          daily: DailySchema.describe('Every date of the month with expense and running total'),
          previousMonth: z.object({
            month: z.string(),
            monthLabel: z.string(),
            expense: MoneySchema,
            delta: MoneySchema.describe('this month − previous month; label is signed (+¥12.00 / −¥3.00 / ¥0.00)'),
            daily: DailySchema,
          }),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const month = req.query.month ?? currentMonth();
      const rows = monthRows(ctx, req.ownerId, month);
      const prevMonth = shiftMonth(month, -1);
      const prevRows = monthRows(ctx, req.ownerId, prevMonth);
      const prevTotal = prevRows.filter((t) => t.type === 'expense').reduce((n, t) => n + t.amount_cents, 0);
      const exp = rows.filter((t) => t.type === 'expense');
      const total = exp.reduce((n, t) => n + t.amount_cents, 0);
      const byCat = new Map<string, number>();
      for (const t of exp) byCat.set(t.category, (byCat.get(t.category) ?? 0) + t.amount_cents);
      const income = rows.filter((t) => t.type === 'income').reduce((n, t) => n + t.amount_cents, 0);
      return {
        month,
        monthLabel: `${Number(month.slice(5))} 月`,
        expense: { cents: total, label: yuanLabel(total) },
        income: { cents: income, label: yuanLabel(income) },
        categories: [...byCat]
          .sort((a, b) => b[1] - a[1])
          .map(([category, cents]) => ({ category, cents, label: `${category} ${yuanLabel(cents)}`, ratio: total ? cents / total : 0 })),
        transactionCount: rows.length,
        note: '仅为个人记账汇总，不构成理财建议。',
        asOf: bjParts(ctx.clock.now()).date,
        daily: dailyExpense(rows, month),
        previousMonth: {
          month: prevMonth,
          monthLabel: `${Number(prevMonth.slice(5))} 月`,
          expense: { cents: prevTotal, label: yuanLabel(prevTotal) },
          delta: { cents: total - prevTotal, label: signedYuanLabel(total - prevTotal) },
          daily: dailyExpense(prevRows, prevMonth),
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
          });
          ctx.events.record(req.ownerId, 'ledger.created', 'transaction', id);
          return txView(getTx(ctx, req.ownerId, id));
        }),
      ),
  });

  r.put('/v1/ledger/transactions/:id', {
    schema: { tags: ['ledger'], summary: '编辑账单（33）。If-Match', params: IdParams, body: TxInputSchema, response: { 200: TxSchema, ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const cur = getTx(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== cur.version) throw Errors.versionConflict(txView(cur));
        const b = req.body;
        ctx.db.run(
          `UPDATE transactions SET type = ?, amount_cents = ?, category = ?, title = ?, occurred_at = ?, account = ?, note = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [b.type, b.amountCents, b.category, b.title, Date.parse(b.occurredAt), b.account, b.note, Date.now(), cur.id],
        );
        ctx.search.upsert(req.ownerId, 'transaction', cur.id, b.title, `${b.category} ${b.note} ${b.account}`);
        ctx.events.record(req.ownerId, 'ledger.updated', 'transaction', cur.id);
        return txView(getTx(ctx, req.ownerId, cur.id));
      }),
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
        for (const row of parsed.rows) {
          const duplicate = !!ctx.db.get('SELECT 1 FROM transactions WHERE owner_id = ? AND source = ? AND external_ref = ?', [req.ownerId, imp.source, row.externalRef]);
          if (sampleDuplicates.length < 20) sampleDuplicates.push(duplicate);
          if (duplicate) {
            duplicates++;
            continue;
          }
          insertTransaction(ctx, req.ownerId, {
            type: row.type, amount_cents: row.amountCents, category: row.category, title: row.title, occurred_at: row.occurredAt, account: row.account, note: row.note,
            source: imp.source, external_ref: row.externalRef, import_id: imp.id,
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
