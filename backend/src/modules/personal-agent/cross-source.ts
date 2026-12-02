import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { bjMidnight, bjParts } from '../../platform/time.js';
import { readPersonal } from '../ai/personal-reads.js';
import { readableAccount, sourceStatus, type SourceRef } from '../ai/source-access.js';
import { runReadTool, type DryRunResult, type LedgerDayReceipt } from '../ai/tools.js';
import { subscriptionCharges } from '../ledger/subscriptions.js';
import type { Evidence } from './pi-workspace.js';

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const unavailable = () => Errors.conflict('SOURCE_UNAVAILABLE', '请重新核对所需来源、日期及金额。');
const stamp = z.object({ id: z.string(), fingerprint: z.string().length(64) });
const journalRef = z.object({
  ownerId: z.string(),
  kind: z.enum(['trip', 'health']),
  id: z.string(),
  generation: z.string(),
});
const receipt = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('renewal'),
    ownerId: z.string(),
    subscription: stamp,
    charges: z.array(stamp).min(1),
    date: z.iso.date(),
    currency: z.literal('CNY'),
    subscriptionCurrency: z.string().regex(/^[A-Z]{3}$/),
    expectedCents: z.int(),
    chargedCents: z.int(),
    differenceCents: z.int(),
  }),
  z.object({
    kind: z.literal('journal'),
    ownerId: z.string(),
    day: z.object({
      ownerId: z.string(),
      date: z.iso.date(),
      expenseCents: z.int(),
      fingerprint: z.string().length(64),
    }),
    trip: z.object({ ref: journalRef, fingerprint: z.string().length(64) }),
    health: z.object({ ref: journalRef, fingerprint: z.string().length(64) }),
  }),
]);
export type CrossSourceReceipt = z.infer<typeof receipt>;
type Charge = { id: string; title: string; amount_cents: number; occurred_at: number };
type Subscription = {
  id: string;
  name: string;
  amount_cents: number;
  next_renewal_date: string;
  original_price_label: string | null;
};
type PersonalFact = {
  id: string;
  title: string;
  startDate?: string;
  endDate?: string;
  day?: string;
  source?: string;
  steps?: number;
};
function chargeFact(ctx: AppContext, owner: string, id: string) {
  return ctx.db.get<Charge>(
    `SELECT id,title,amount_cents,occurred_at,version,source,external_ref,created_at,account,note,counterparty
    FROM transactions WHERE owner_id=? AND id=? AND type='expense'`,
    [owner, id],
  );
}
function subscriptionFact(ctx: AppContext, owner: string, id: string) {
  return ctx.db.get<Subscription>(
    `SELECT s.id,s.external_id,s.connection_id,s.name,s.amount_cents,s.next_renewal_date,s.cycle,s.cycle_label,
    s.original_price_label,s.version,c.external_account_id,c.created_at AS connection_created
    FROM subscriptions s JOIN connections c ON c.id=s.connection_id AND c.owner_id=s.owner_id
    WHERE s.owner_id=? AND s.id=? AND s.source='calends' AND s.active=1 AND c.provider='calends' AND ${readableAccount('c')}
    AND NOT EXISTS (SELECT 1 FROM subscription_overrides o WHERE o.subscription_id=s.id AND
      (o.amount_cents IS NOT NULL OR o.next_renewal_date IS NOT NULL))`,
    [owner, id],
  );
}
const signed = (fact: { id: string }) => ({ id: fact.id, fingerprint: hash(fact) });
function personalFact(ctx: AppContext, owner: string, ref: SourceRef) {
  if (sourceStatus(ctx, owner, ref) !== 'readable' || (ref.kind !== 'trip' && ref.kind !== 'health'))
    throw unavailable();
  return readPersonal(ctx, owner, { domain: ref.kind === 'trip' ? 'trips' : 'health' }, ref.id).data as PersonalFact;
}
function numericValues(body: string, unit: 'steps' | 'expense') {
  const text = body.replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/g, '');
  const pattern =
    unit === 'steps'
      ? /(?<![\d.])(\d+)\s*步/g
      : /(?:支出|开销|消费|花费|花了|花掉|共花|用掉|花销)(?:总计|合计|共计|一共|总共|共|了|为|是|约|人民币|[：:\s])*([¥￥]?)(\d+(?:\.\d{1,2})?)\s*(元|分)?(?![\d.])/g;
  return [...text.matchAll(pattern)].map((m) => {
    if (unit === 'steps') return Number(m[1]);
    const n = m[2]!;
    if (m[3] === '分') return Number(n);
    const [yuan, fraction = ''] = n.split('.');
    return Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  });
}
function journalUses(body: string, trip: PersonalFact, health: PersonalFact, day: LedgerDayReceipt) {
  return (
    trip.startDate &&
    trip.startDate <= day.date &&
    trip.endDate &&
    trip.endDate >= day.date &&
    body.includes(trip.title) &&
    health.day === day.date &&
    health.source === 'apple_health' &&
    typeof health.steps === 'number' &&
    numericValues(body, 'steps').includes(health.steps) &&
    numericValues(body, 'expense').includes(day.expenseCents)
  );
}
function subscriptionPrice(sub: Subscription) {
  const original = sub.original_price_label ?? '';
  const currency = /^([A-Z]{3})\s/.exec(original)?.[1] ?? 'CNY';
  if (original.includes('待汇率折算') || (currency !== 'CNY' && !original.includes('折合'))) return;
  return { currency, cents: original.startsWith('免费') ? 0 : sub.amount_cents };
}
function sameBillingDate(ctx: AppContext, owner: string, sub: Subscription, date: string) {
  return (
    date === sub.next_renewal_date ||
    subscriptionCharges(ctx, owner, date, date).items.some((c) => c.subscriptionId === sub.id && c.date === date)
  );
}

export function requiresCrossSources(tool: string, instruction: string) {
  if (tool === 'update_subscription_reminder') {
    const sentences = instruction.split(/[；;。！？!?\n]+/);
    return sentences.some((sentence, index) => {
      if (!/提醒/.test(sentence)) return false;
      const basis = /据此|根据上述|按核对结果|对应的|这笔|该笔/.test(sentence)
        ? (sentences[index - 1] ?? '') + sentence
        : sentence;
      return (
        (/账单|账本|流水|消费记录|支付记录/.test(basis) && /订阅|Calends/i.test(basis)) ||
        /涨价|重复扣[费款]|多扣|差额/.test(basis) ||
        /(?:核对|检查|对比|对照|根据|依据|结合|实际|比对).{0,40}(?:扣款|扣费|账单|流水|消费)/.test(basis)
      );
    });
  }
  return (
    tool === 'upsert_journal_draft' &&
    /足迹|行程|地点/.test(instruction) &&
    /步数|步行|健康|Health/i.test(instruction) &&
    /账|支出|消费|花费/.test(instruction)
  );
}

// Only the running Pi tool handler may add facts. Its admitted rows and day receipt are never model arguments.
export function crossSourceReads(ctx: AppContext, owner: string) {
  const days = new Map<string, LedgerDayReceipt>(),
    charges = new Map<string, Charge>(),
    subscriptions = new Map<string, Subscription>();
  const personal = new Map<string, { ref: z.infer<typeof journalRef>; fact: PersonalFact }>();
  return {
    observe(tool: string, out: Evidence, visibleExcerpt?: string) {
      const shown = (row: unknown) => !visibleExcerpt || visibleExcerpt.includes(JSON.stringify(row));
      const data = out.data as Partial<PersonalFact> & { items?: PersonalFact[]; recentTransactions?: PersonalFact[] };
      let rows: PersonalFact[] = Array.isArray(data) ? data : (data?.items ?? (data?.id ? [data as PersonalFact] : []));
      if (out.ledgerDay && (!visibleExcerpt || visibleExcerpt.includes('"transactionCount":')))
        days.set(out.ledgerDay.date, out.ledgerDay);
      if (tool === 'record' && out.citations[0]?.href.startsWith('/ledger/') && shown(data)) {
        const fact = chargeFact(ctx, owner, out.citations[0].href.slice('/ledger/'.length));
        if (fact && fact.title === data.title) charges.set(fact.id, fact);
      }
      if (tool === 'ledger' || tool === 'get_ledger_summary') {
        for (const row of data?.recentTransactions ?? rows) {
          if (!shown(row)) continue;
          const fact = chargeFact(ctx, owner, row.id);
          if (fact && fact.title === row.title) charges.set(fact.id, fact);
        }
      } else if (tool === 'subscriptions' || tool === 'list_subscriptions') {
        for (const row of rows) {
          if (!shown(row)) continue;
          const projected = row as { id?: string; subscriptionId?: string; name?: string; amountCents?: number };
          const id = projected.id ?? projected.subscriptionId;
          if (!id) continue;
          const fact = subscriptionFact(ctx, owner, id);
          if (fact && fact.name === projected.name && subscriptionPrice(fact)?.cents === projected.amountCents)
            subscriptions.set(fact.id, fact);
        }
      }
      if (tool === 'life' || tool === 'get_life_recent') {
        const life = out.data as { trips?: { items?: PersonalFact[] }; health?: { items?: PersonalFact[] } };
        rows = [...(life.trips?.items ?? []), ...(life.health?.items ?? [])];
      }
      for (const ref of out.sourceRefs ?? []) {
        if (ref.kind !== 'trip' && ref.kind !== 'health') continue;
        const fact = rows.find((r) => r.id === ref.id);
        const parsed = journalRef.safeParse(ref);
        if (fact && shown(fact) && parsed.success) personal.set(ref.kind + ':' + ref.id, { ref: parsed.data, fact });
      }
    },
    /** What a required cross-source preview still lacks. Names reads and fields, never their values. */
    missing(dry: DryRunResult): string | undefined {
      if (dry.toolName === 'upsert_journal_draft') {
        const date = String(dry.payload.date);
        const day = days.get(date);
        const health = personal.get('health:' + date + '/apple_health');
        const trips = [...personal.values()].filter((p) => p.ref.kind === 'trip');
        const reads = [
          !trips.length && '足迹（read_workspace trips，带 date）',
          !health && 'Apple Health（read_workspace health，带 date）',
          !day && '当天账本（get_ledger_summary，带 date）',
        ].filter(Boolean);
        if (reads.length) return '还缺这一天的原件：' + reads.join('、') + '。';
        return 'date 须与原件同一天，body 须逐字写出行程名称、步数（数字加“步”）和当天支出合计（如“支出 12.30 元”）。';
      }
      if (dry.toolName === 'update_subscription_reminder') {
        const reads = [
          !subscriptions.has(String(dry.payload.subscriptionId)) && '这项订阅（list_subscriptions）',
          !charges.size && '同一账期的实际扣款（get_ledger_summary，带 query）',
        ].filter(Boolean);
        return reads.length ? '还缺核对所需原件：' + reads.join('、') + '。' : undefined;
      }
    },
    forPreview(dry: DryRunResult, instruction: string): CrossSourceReceipt | undefined {
      const required = requiresCrossSources(dry.toolName, instruction);
      if (dry.toolName === 'upsert_journal_draft') {
        const day = days.get(String(dry.payload.date)),
          body = String((dry.payload._requestedArgs as { body?: string }).body ?? '');
        const health = personal.get('health:' + day?.date + '/apple_health');
        if (day && health)
          for (const trip of personal.values()) {
            if (trip.ref.kind === 'trip' && journalUses(body, trip.fact, health.fact, day)) {
              // Bind the date of the sources or target draft, excluding dates in its requested prose.
              const dateClauses = instruction
                .split(/[，,。；;：:\n]+/)
                .filter(
                  (c) =>
                    /日记|草稿|足迹|行程|步数|健康|Health|账[本单]/i.test(c) &&
                    !/^(?:正文|写明|提到|提及|写下)/.test(c),
                );
              const dates = dateClauses.flatMap((c) =>
                [...c.matchAll(/(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)/g)]
                  .filter(
                    (m) =>
                      !/(?:考试|截止|预约|会议|活动)(?:日期|时间)?(?:在|为|定于|是)?\s*$/.test(c.slice(0, m.index)),
                  )
                  .map((m) => m[1]),
              );
              if (dates.some((d) => d !== day.date)) throw unavailable();
              return {
                kind: 'journal',
                ownerId: owner,
                day,
                trip: { ref: trip.ref, fingerprint: hash(trip.fact) },
                health: { ref: health.ref, fingerprint: hash(health.fact) },
              };
            }
          }
      } else if (dry.toolName === 'update_subscription_reminder') {
        const sub = subscriptions.get(String(dry.payload.subscriptionId));
        const price = sub && subscriptionPrice(sub);
        if (sub && price) {
          const matches = [...charges.values()].filter(
            (c) =>
              c.title.toLowerCase().includes(sub.name.toLowerCase()) &&
              sameBillingDate(ctx, owner, sub, bjParts(c.occurred_at).date),
          );
          const dates = new Set(matches.map((c) => bjParts(c.occurred_at).date));
          if (dates.size === 1) {
            const total = matches.reduce((n, c) => n + c.amount_cents, 0);
            if (matches.length > 1 || total !== price.cents)
              return {
                kind: 'renewal',
                ownerId: owner,
                subscription: signed(sub),
                charges: matches.map(signed),
                date: [...dates][0]!,
                currency: 'CNY',
                subscriptionCurrency: price.currency,
                expectedCents: price.cents,
                chargedCents: total,
                differenceCents: total - price.cents,
              };
          }
        }
      }
      if (required) throw unavailable();
    },
  };
}

// Common first-preview / renewal gate. Read current rows under the caller's transaction, including
// complete day membership. The persisted tier is never evidence of current authority.
export function verifyCrossSource(ctx: AppContext, owner: string, dry: DryRunResult, raw: unknown, refs: SourceRef[]) {
  const parsed = receipt.safeParse(raw);
  if (!parsed.success || parsed.data.ownerId !== owner) throw unavailable();
  const proof = parsed.data;
  let label: string, value: string;
  if (proof.kind === 'renewal') {
    const sub = subscriptionFact(ctx, owner, proof.subscription.id);
    if (
      dry.toolName !== 'update_subscription_reminder' ||
      dry.payload.subscriptionId !== sub?.id ||
      !sub ||
      hash(sub) !== proof.subscription.fingerprint ||
      !sameBillingDate(ctx, owner, sub, proof.date)
    )
      throw unavailable();
    let total = 0;
    if (new Set(proof.charges.map((c) => c.id)).size !== proof.charges.length) throw unavailable();
    for (const charge of proof.charges) {
      const fact = chargeFact(ctx, owner, charge.id);
      if (
        !fact ||
        hash(fact) !== charge.fingerprint ||
        !fact.title.toLowerCase().includes(sub.name.toLowerCase()) ||
        bjParts(fact.occurred_at).date !== proof.date
      )
        throw unavailable();
      total += fact.amount_cents;
    }
    // A second matching debit may have arrived since the query, including beyond its 15 displayed rows.
    const from = bjMidnight(proof.date);
    const members = ctx.db
      .all<{ id: string; title: string }>(
        `SELECT id,title FROM transactions
      WHERE owner_id=? AND type='expense' AND occurred_at>=? AND occurred_at<?`,
        [owner, from, from + 86_400_000],
      )
      .filter((row) => row.title.toLowerCase().includes(sub.name.toLowerCase()));
    const price = subscriptionPrice(sub);
    if (
      members.length !== proof.charges.length ||
      !price ||
      price.currency !== proof.subscriptionCurrency ||
      proof.expectedCents !== price.cents ||
      total !== proof.chargedCents ||
      total - price.cents !== proof.differenceCents
    )
      throw unavailable();
    label = '扣款核对';
    value = `${sub.name} · ${proof.date} · CNY 实扣 ${total} 分，订阅 ${price.cents} 分，差额 ${proof.differenceCents} 分`;
  } else {
    const day = runReadTool(ctx, owner, 'get_ledger_summary', { date: proof.day.date }).ledgerDay;
    if (
      dry.toolName !== 'upsert_journal_draft' ||
      dry.payload.date !== proof.day.date ||
      !day ||
      day.ownerId !== proof.day.ownerId ||
      day.fingerprint !== proof.day.fingerprint ||
      day.expenseCents !== proof.day.expenseCents
    )
      throw unavailable();
    if (
      proof.trip.ref.kind !== 'trip' ||
      proof.health.ref.kind !== 'health' ||
      [proof.trip, proof.health].some(
        (p) =>
          !refs.some(
            (r) =>
              r.kind === p.ref.kind && r.id === p.ref.id && r.ownerId === owner && r.generation === p.ref.generation,
          ),
      )
    )
      throw unavailable();
    const trip = personalFact(ctx, owner, proof.trip.ref),
      health = personalFact(ctx, owner, proof.health.ref);
    const body = String((dry.payload._requestedArgs as { body?: string }).body ?? '');
    if (
      hash(trip) !== proof.trip.fingerprint ||
      hash(health) !== proof.health.fingerprint ||
      !journalUses(body, trip, health, day)
    )
      throw unavailable();
    label = '日记依据';
    value = `${day.date} · ${trip.title} · ${health.steps} 步 · 全日支出 ${day.expenseCents} 分`;
  }
  return {
    ...dry,
    tier: 'L2' as const,
    payload: { ...dry.payload, _crossSource: proof },
    diff: [...dry.diff, { label, before: null, after: value }],
  };
}
export function renewCrossSource(
  ctx: AppContext,
  owner: string,
  dry: DryRunResult,
  payload: Record<string, unknown>,
  tier: string,
  previousDiff: string,
) {
  if (dry.toolName !== 'upsert_journal_draft' && dry.toolName !== 'update_subscription_reminder') return dry;
  const refs = Array.isArray(payload._sourceRefs) ? (payload._sourceRefs as SourceRef[]) : [];
  const thirdParty = refs.some((r) => ['email', 'conversation', 'message', 'dream_source'].includes(r.kind));
  const crossDiff = (JSON.parse(previousDiff) as { label: string }[]).some((d) =>
    ['扣款核对', '日记依据'].includes(d.label),
  );
  if (payload._crossSource !== undefined || crossDiff || (tier === 'L2' && !thirdParty))
    return verifyCrossSource(ctx, owner, dry, payload._crossSource, refs);
  return dry;
}
