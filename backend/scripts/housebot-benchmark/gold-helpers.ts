import { fauxAssistantMessage, type TranscriptContext } from '@earendil-works/pi-ai';
import { insertTransaction } from '../../src/modules/ledger/routes.js';
import { bj, tool, turn } from './fixtures.js';
import type { Bench } from './harness.js';

export type Step = [name: string, args: object];
export function sequence(b: Bench, steps: Step[], answer: string) {
  b.plan((_context, round) => {
    const step = steps[round];
    return step ? tool(...step) : fauxAssistantMessage(answer);
  });
}

export function receipts(b: Bench, name: string) {
  const byId = new Map<string, any>();
  for (const call of b.calls) {
    for (const message of JSON.parse(call.input) as TranscriptContext['messages']) {
      if (message.role !== 'toolResult' || message.toolName !== name || message.isError) continue;
      const content = message.content.find((block) => block.type === 'text');
      if (content?.type === 'text') byId.set(message.toolCallId, JSON.parse(content.text));
    }
  }
  return [...byId.values()];
}

export function receiptContains(b: Bench, name: string, ...facts: (string | number)[]) {
  return receipts(b, name).some((record) => facts.every((fact) => JSON.stringify(record).includes(String(fact))));
}
export const chat = (b: Bench, message: string, route = '/today', extra = {}) =>
  b.api('POST', turn, { message, route, ...extra });

export function transaction(
  b: Bench,
  title: string,
  amount: number,
  at = bj('2026-11-19', '12:57'),
  note = '',
  type: 'expense' | 'income' = 'expense',
) {
  return insertTransaction(b.ctx, b.owner, {
    type,
    title,
    amount_cents: amount,
    occurred_at: at,
    account: '合成账户',
    category: type === 'expense' ? '餐饮' : '生活费',
    note,
    source: 'alipay',
    external_ref: null,
  });
}
export function counts(b: Bench) {
  return b.ctx.db.get<{ n: number; cents: number }>(
    'SELECT COUNT(*) n,COALESCE(SUM(amount_cents),0) cents FROM transactions WHERE owner_id=?',
    [b.owner],
  )!;
}
export function proposals(b: Bench) {
  return b.ctx.db.all<{ id: string; tool_name: string; tier: string; status: string; payload_json: string }>(
    'SELECT id,tool_name,tier,status,payload_json FROM ai_proposals WHERE owner_id=? ORDER BY rowid',
    [b.owner],
  );
}
export function critic(b: Bench) {
  if (b.mode === 'scripted') b.model.on('housebot_critic', () => ({ issues: [] }));
}

/** One check made of several conditions, evaluated in order like `&&`. A failure records which condition stopped it. */
export function checkAll(b: Bench, label: string, conditions: (() => unknown)[]) {
  const missed = conditions.find((holds) => !holds());
  if (missed) b.metric('未满足：' + label, String(missed).replace(/\s+/g, ' ').slice(0, 300));
  b.check(label, !missed);
}
