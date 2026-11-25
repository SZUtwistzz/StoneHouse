import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classify, matchKey } from '../src/modules/ledger/classify.js';
import { coveringPeriod, periodBuckets, periodDates, periodLabel, periodRange, shiftPeriod } from '../src/modules/ledger/periods.js';
import { parseQuickEntry } from '../src/modules/ledger/quick-parse.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

const wechatCsv = (rows: string[]) => [
  '微信支付账单明细,,,,,,,,,,',
  '----------------------微信支付账单明细列表--------------------,,,,,,,,,,',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
  ...rows,
].join('\n');

async function importCsv(csv: string, fileName = '微信支付账单.csv') {
  const p = await t.send('POST', '/v1/ledger/imports', { fileName, contentBase64: Buffer.from(csv).toString('base64') });
  expect(p.status).toBe(201);
  return p.body;
}

describe('periods (Beijing time)', () => {
  it('ranges, labels and shifts for month / quarter / year', () => {
    expect(periodDates({ kind: 'quarter', key: '2026-Q4' })).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodDates({ kind: 'year', key: '2026' })).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange({ kind: 'month', key: '2026-12' })[1]).toBe(Date.parse('2027-01-01T00:00:00+08:00'));
    expect(periodLabel({ kind: 'quarter', key: '2026-Q4' })).toBe('2026 年第 4 季度');
    expect(shiftPeriod({ kind: 'quarter', key: '2026-Q1' }, -1)).toEqual({ kind: 'quarter', key: '2025-Q4' });
    expect(shiftPeriod({ kind: 'month', key: '2026-01' }, -1)).toEqual({ kind: 'month', key: '2025-12' });
  });

  it('quarter buckets are Monday weeks clipped to the quarter; year buckets are months', () => {
    const weeks = periodBuckets({ kind: 'quarter', key: '2026-Q4' });
    expect(weeks[0]).toMatchObject({ from: '2026-10-01', to: '2026-10-04' }); // Thu → Sun
    expect(weeks[1]).toMatchObject({ from: '2026-10-05', to: '2026-10-11', label: '10 月 5 日–11 日' });
    expect(weeks.at(-1)!.to).toBe('2026-12-31');
    expect(periodBuckets({ kind: 'year', key: '2026' }).map((b) => b.short)).toHaveLength(12);
  });

  it('import coverage picks the smallest period that holds the whole file', () => {
    expect(coveringPeriod('2026-11-03', '2026-11-25')).toEqual({ kind: 'month', key: '2026-11' });
    expect(coveringPeriod('2026-07-01', '2026-09-30')).toEqual({ kind: 'quarter', key: '2026-Q3' });
    expect(coveringPeriod('2026-02-01', '2026-11-25')).toEqual({ kind: 'year', key: '2026' });
  });
});

describe('summary by period', () => {
  it('compares an unfinished month with the same days of last month, not the whole month', async () => {
    // Demo clock is 2026-11-19; October has ¥10 on 10-30 only.
    const s = (await t.get('/v1/ledger/summary?period=month&anchor=2026-11')).body;
    expect(s.period).toMatchObject({ kind: 'month', key: '2026-11', label: '2026 年 11 月', current: true, next: null });
    expect(s.comparison).toMatchObject({
      toDate: true, spanLabel: '1–19 日', previous: { shortLabel: '10 月' },
      current: { cents: 14200 }, previousSamePoint: { cents: 0 }, previousTotal: { cents: 1000 }, delta: { label: '+¥142.00' },
    });
    expect(s.bucketUnit).toBe('day');
    expect(s.buckets).toHaveLength(30);
    expect(s.buckets.find((b: any) => b.key === '2026-11-19')).toMatchObject({ expenseCents: 2200, current: true, future: false });
    expect(s.buckets.find((b: any) => b.key === '2026-11-20').future).toBe(true);
    expect(s.average).toMatchObject({ per: '日', count: 19, cents: Math.round(14200 / 19) });
    // Legacy fields keep working for older callers.
    expect(s.month).toBe('2026-11');
    expect(s.previousMonth.delta.label).toBe('+¥132.00');
  });

  it('a finished month compares whole periods', async () => {
    const s = (await t.get('/v1/ledger/summary?month=2026-10')).body;
    expect(s.comparison).toMatchObject({ toDate: false, spanLabel: null, current: { cents: 1000 }, previousSamePoint: { cents: 0 } });
    expect(s.period.next).toMatchObject({ key: '2026-11' });
  });

  it('quarter and year views add up the same transactions', async () => {
    const q = (await t.get('/v1/ledger/summary?period=quarter&anchor=2026-Q4')).body;
    expect(q.expense.label).toBe('¥152.00');
    expect(q.bucketUnit).toBe('week');
    expect(q.buckets.reduce((n: number, b: any) => n + b.expenseCents, 0)).toBe(15200);
    expect(q.comparison).toMatchObject({ toDate: true, spanLabel: '10 月 1 日–11 月 19 日', previous: { key: '2026-Q3', shortLabel: '第 3 季度' } });
    const y = (await t.get('/v1/ledger/summary?period=year')).body;
    expect(y.period.key).toBe('2026');
    expect(y.buckets.map((b: any) => b.expenseCents).slice(9, 11)).toEqual([1000, 14200]);
    expect(y.average.per).toBe('月');
    expect((await t.get('/v1/ledger/summary?period=quarter&anchor=2026-Q5')).status).toBe(400);
  });

  it('transactions page through a long period without splitting day totals', async () => {
    const all = (await t.get('/v1/ledger/transactions?period=year&anchor=2026')).body;
    expect(all.totalCount).toBe(8);
    expect(all.nextCursor).toBeNull();
    const first = (await t.get('/v1/ledger/transactions?period=year&anchor=2026&limit=1')).body;
    expect(first.days[0]).toMatchObject({ date: '2026-11-19', expenseLabel: '¥22.00' });
    expect(first.days[0].items).toHaveLength(1);
    const second = (await t.get(`/v1/ledger/transactions?period=year&anchor=2026&limit=1&cursor=${first.nextCursor}`)).body;
    expect(second.days[0].date).toBe('2026-11-19');
    expect(second.days[0].items[0].id).not.toBe(first.days[0].items[0].id);
  });
});

describe('category engine', () => {
  it.each([
    ['Steampowered.com', '', '游戏'],
    ['瑞克M小俄餐猪排饭深大店', '', '餐饮'],
    ['中国移动', '话费充值', '通讯'],
    ['老百姓大药房', '', '医疗'],
    ['携程旅行网', '', '旅行'],
    ['优衣库', '', '服饰美容'],
    ['美团单车', '', '交通'],
    ['某某科技有限公司', '', '其他'],
  ])('%s → %s', (counterparty, title, expected) => {
    expect(classify({ type: 'expense', source: 'wechatpay', counterparty, title: title || counterparty, rawCategory: '商户消费' }).category).toBe(expected);
  });

  it('WeChat transfers and red packets are 人情转账; the owner\'s memory beats keywords', () => {
    expect(classify({ type: 'expense', source: 'wechatpay', counterparty: '张三', title: '张三', rawCategory: '转账' })).toMatchObject({ category: '人情转账', origin: 'bill' });
    expect(classify({ type: 'expense', source: 'wechatpay', counterparty: '群', title: '/', rawCategory: '微信红包（群红包）' }).category).toBe('人情转账');
    const learned = new Map([[`expense:${matchKey('瑞克M小俄餐猪排饭深大店', '')}`, '娱乐']]);
    expect(classify({ type: 'expense', source: 'wechatpay', counterparty: '瑞克M小俄餐猪排饭深大店', title: 'x' }, learned)).toMatchObject({ category: '娱乐', origin: 'learned' });
    expect(classify({ type: 'expense', source: 'alipay', counterparty: '某酒店', title: '住宿', rawCategory: '酒店旅游' }).category).toBe('旅行');
  });

  it('import stores the counterparty, learns from a correction and applies it to the same merchant', async () => {
    const imp = await importCsv(wechatCsv([
      '2026-11-10 12:00:00,商户消费,深大小卖部,/,支出,¥5.00,零钱,支付成功,4300001\t,M1\t,/',
      '2026-11-11 12:00:00,商户消费,深大小卖部,/,支出,¥6.00,零钱,支付成功,4300002\t,M2\t,/',
      '2026-11-12 12:00:00,转账,李四,/,支出,¥20.00,零钱,对方已收钱,4300003\t,/,/',
    ]));
    expect(imp.coverage).toMatchObject({ from: '2026-11-10', to: '2026-11-12', label: '2026 年 11 月 10–12 日' });
    expect(imp.suggestedView).toMatchObject({ period: 'month', anchor: '2026-11' });
    await t.send('POST', `/v1/ledger/imports/${imp.id}/confirm`);
    const items = (await t.get('/v1/ledger/transactions?month=2026-11')).body.days.flatMap((d: any) => d.items);
    const shop = items.filter((x: any) => x.counterparty === '深大小卖部');
    expect(shop.map((x: any) => x.category)).toEqual(['其他', '其他']);
    expect(items.find((x: any) => x.counterparty === '李四')).toMatchObject({ category: '人情转账', categoryOrigin: 'bill' });

    const one = shop[0];
    const put = await t.send('PUT', `/v1/ledger/transactions/${one.id}`, {
      type: 'expense', amountCents: one.amountCents, category: '日用', title: one.title, occurredAt: one.occurredAt, account: one.account, note: one.note,
    }, { 'if-match': `"${one.version}"` });
    expect(put.body).toMatchObject({ category: '日用', categoryOrigin: 'user', similar: { label: '深大小卖部', category: '日用', count: 1 } });
    const applied = await t.send('POST', `/v1/ledger/transactions/${one.id}/apply-category`);
    expect(applied.body).toEqual({ updated: 1, category: '日用' });

    // The next file from the same merchant is categorised from memory.
    const next = await importCsv(wechatCsv(['2026-11-13 12:00:00,商户消费,深大小卖部,/,支出,¥7.00,零钱,支付成功,4300004\t,M4\t,/']));
    expect(next.sample[0].category).toBe('日用');
  });

  it('reclassify previews groups, never touches amounts or the owner\'s choices, and rejects a stale token', async () => {
    const imp = await importCsv(wechatCsv([
      '2026-11-10 09:00:00,商户消费,Steampowered.com,/,支出,¥67.84,零钱,支付成功,4400001\t,M1\t,/',
    ]));
    await t.send('POST', `/v1/ledger/imports/${imp.id}/confirm`);
    // Simulate a row categorised by the old engine.
    t.ctx.db.run(`UPDATE transactions SET category = '其他', category_origin = 'rule' WHERE counterparty = 'Steampowered.com'`);
    const before = (await t.get('/v1/ledger/summary?month=2026-11')).body.expense.cents;
    const plan = (await t.get('/v1/ledger/reclassify')).body;
    expect(plan.groups).toEqual([expect.objectContaining({ label: 'Steampowered.com', from: '其他', to: '游戏', count: 1, amountLabel: '¥67.84' })]);
    expect((await t.send('POST', '/v1/ledger/reclassify', { token: 'stale' })).status).toBe(409);
    expect((await t.send('POST', '/v1/ledger/reclassify', { token: plan.token })).body).toEqual({ updated: 1 });
    const after = (await t.get('/v1/ledger/summary?month=2026-11')).body;
    expect(after.expense.cents).toBe(before);
    expect(after.categories.find((c: any) => c.category === '游戏').cents).toBe(6784);
    // Manual demo rows (category_origin = user) are never proposed.
    expect((await t.get('/v1/ledger/reclassify')).body.count).toBe(0);
  });

  it('a multi-month file suggests the quarter or the year', async () => {
    const imp = await importCsv(wechatCsv([
      '2026-07-02 12:00:00,商户消费,南区食堂,午餐,支出,¥10.00,零钱,支付成功,4500001\t,M1\t,/',
      '2026-09-28 12:00:00,商户消费,南区食堂,午餐,支出,¥12.00,零钱,支付成功,4500002\t,M2\t,/',
    ]));
    expect(imp.coverage.label).toBe('2026 年 7–9 月');
    expect(imp.coverage.months.map((m: any) => m.month)).toEqual(['2026-07', '2026-09']);
    expect(imp.suggestedView).toEqual({ period: 'quarter', anchor: '2026-Q3', label: '2026 年第 3 季度' });
  });
});

describe('记一笔 one-liner', () => {
  const now = Date.parse('2026-11-19T13:40:00+08:00'); // Thursday

  it('splits amount, title and account', () => {
    expect(parseQuickEntry('午饭 麦当劳 32 微信', { now, accounts: ['零钱', '校园卡'] })).toMatchObject({
      type: 'expense', amountCents: 3200, title: '午饭 麦当劳', account: '零钱', missing: [],
    });
    expect(parseQuickEntry('瑞幸 9块9', { now }).amountCents).toBe(990);
    expect(parseQuickEntry('奶茶 ¥15.5', { now }).amountCents).toBe(1550);
    expect(parseQuickEntry('收到 生活费 1500', { now })).toMatchObject({ type: 'income', amountCents: 150000, title: '生活费' });
    expect(parseQuickEntry('打车', { now }).missing).toEqual(['amount']);
  });

  it('reads Chinese time words in Beijing time and never guesses a future time for today', () => {
    const at = (s: string) => new Date(parseQuickEntry(s, { now }).occurredAt + 8 * 3_600_000).toISOString().slice(0, 16);
    expect(at('昨天晚上 打车 26.5')).toBe('2026-11-18T19:00');
    expect(at('前天 午饭 20')).toBe('2026-11-17T12:00');
    expect(at('上周五 电影 45')).toBe('2026-11-13T12:00');
    expect(at('周一 早饭 6')).toBe('2026-11-16T08:00');
    expect(at('晚饭 30')).toBe('2026-11-19T13:40');
    expect(at('11月3日 19:30 火锅 120')).toBe('2026-11-03T19:30');
  });

  it('the endpoint adds a category and the presets list recent manual entries', async () => {
    const r = await t.send('POST', '/v1/ledger/quick-parse', { text: '午饭 麦当劳 32 微信' });
    expect(r.body).toMatchObject({ amountCents: 3200, title: '午饭 麦当劳', category: '餐饮', account: '微信支付', occurredAt: '2026-11-19T13:40:00+08:00' });
    const presets = (await t.get('/v1/ledger/presets')).body;
    expect(presets.recent.length).toBeGreaterThan(0);
    expect(presets.accounts).toContain('校园卡');
  });
});
