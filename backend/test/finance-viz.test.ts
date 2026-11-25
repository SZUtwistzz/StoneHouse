import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { seedFinanceShowcase } from '../src/scenarios/finance-showcase.js';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

describe('续费日程 /v1/subscriptions/charges', () => {
  it('defaults to the current month: 云存储 on 11-25 is the only November renewal, past ones are derived from the cycle', async () => {
    const r = await t.get('/v1/subscriptions/charges');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ from: '2026-11-01', to: '2026-11-30', today: '2026-11-19' });
    expect(r.body.items.map((c: any) => `${c.date} ${c.name} ${c.amountLabel} ${c.status} ${c.estimated}`)).toEqual([
      '2026-11-05 音乐会员 ¥10.00 past true',
      '2026-11-25 云存储 ¥12.00 upcoming false',
    ]);
    expect(r.body.total).toEqual({ cents: 2200, label: '¥22.00', count: 2 });
    expect(r.body.past).toEqual({ cents: 1000, label: '¥10.00', count: 1 });
    expect(r.body.upcoming).toEqual({ cents: 1200, label: '¥12.00', count: 1 });
    expect(r.body.days).toHaveLength(30);
    expect(r.body.days.at(-1).cumulativeCents).toBe(2200);
    expect(r.body.months).toEqual([{ month: '2026-11', monthLabel: '11 月', cents: 2200, label: '¥22.00', count: 2, upcomingCents: 1200 }]);
  });

  it('spans months, includes yearly subscriptions once a year and skips inactive ones', async () => {
    await t.send('POST', '/v1/subscriptions', { name: '域名', amountCents: 6900, cycle: 'yearly', nextRenewalDate: '2027-02-28', reminderDays: null });
    await t.send('POST', '/v1/subscriptions', { name: '停用', amountCents: 500, cycle: 'monthly', nextRenewalDate: '2026-11-20', active: false });
    const r = await t.get('/v1/subscriptions/charges?from=2026-10-01&to=2027-03-31');
    const names = r.body.items.map((c: any) => c.name);
    expect(names.filter((n: string) => n === '域名')).toHaveLength(1);
    expect(names).not.toContain('停用');
    expect(names.filter((n: string) => n === '云存储')).toHaveLength(6);
    expect(r.body.months.map((m: any) => m.month)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
    expect(r.body.total.cents).toBe(r.body.items.reduce((n: number, c: any) => n + c.amountCents, 0));
  });

  it('rejects inverted and over-long ranges', async () => {
    expect((await t.get('/v1/subscriptions/charges?from=2026-12-01&to=2026-11-01')).status).toBe(400);
    expect((await t.get('/v1/subscriptions/charges?from=2026-01-01&to=2027-06-01')).status).toBe(400);
  });
});

describe('概览补充字段与月度趋势', () => {
  it('summary keeps ¥142.00 and adds the daily running total and the October comparison', async () => {
    const s = (await t.get('/v1/ledger/summary?month=2026-11')).body;
    expect(s.expense.label).toBe('¥142.00');
    expect(s.asOf).toBe('2026-11-19');
    expect(s.daily).toHaveLength(30);
    expect(s.daily.find((d: any) => d.date === '2026-11-19')).toEqual({ date: '2026-11-19', expenseCents: 2200, expenseLabel: '¥22.00', cumulativeCents: 14200 });
    expect(s.daily.at(-1).cumulativeCents).toBe(14200);
    expect(s.previousMonth).toMatchObject({ month: '2026-10', monthLabel: '10 月', expense: { cents: 1000, label: '¥10.00' }, delta: { cents: 13200, label: '+¥132.00' } });
    expect(s.previousMonth.daily).toHaveLength(31);
  });

  it('trend returns 12 consecutive months ending this month with category totals', async () => {
    const r = await t.get('/v1/ledger/trend');
    expect(r.status).toBe(200);
    expect(r.body.months).toHaveLength(12);
    expect(r.body.from).toBe('2025-12');
    expect(r.body.months[1].monthLabel).toBe('2026 年 1 月');
    expect(r.body.months.at(-1)).toMatchObject({ month: '2026-11', expense: { label: '¥142.00' }, transactionCount: 7 });
    expect(r.body.months.at(-2).expense.label).toBe('¥10.00');
    expect(r.body.categories[0]).toEqual({ category: '餐饮', cents: 9600, label: '¥96.00' });
    expect(r.body.expense.cents).toBe(15200);
    expect((await t.get('/v1/ledger/trend?months=3&to=2026-10')).body.months.map((m: any) => m.month)).toEqual(['2026-08', '2026-09', '2026-10']);
    expect((await t.get('/v1/ledger/trend?months=30')).status).toBe(400);
  });
});

describe('本机视觉验收数据 seedFinanceShowcase', () => {
  it('adds subscriptions and half a year of spending, never after the demo clock, and is idempotent', async () => {
    const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
    const first = seedFinanceShowcase(t.ctx, owner);
    expect(first.added).toBe(true);
    expect(seedFinanceShowcase(t.ctx, owner).added).toBe(false);
    const subs = (await t.get('/v1/subscriptions')).body;
    expect(subs.items.length).toBeGreaterThanOrEqual(10);
    expect(new Set(subs.items.map((s: any) => s.category)).size).toBeGreaterThanOrEqual(5);
    const trend = (await t.get('/v1/ledger/trend?months=6')).body;
    expect(trend.months.every((m: any) => m.expense.cents > 0)).toBe(true);
    const latest = t.ctx.db.get<{ at: number }>('SELECT MAX(occurred_at) AS at FROM transactions')!.at;
    expect(latest).toBeLessThanOrEqual(t.ctx.clock.now());
  });
});

describe('可视化契约的服务端事实', () => {
  it('returns the same Beijing date and renewal distance in list and detail across local midnight', async () => {
    for (const [utc, today, days] of [
      ['2026-11-19T15:59:59Z', '2026-11-19', 6],
      ['2026-11-19T16:00:00Z', '2026-11-20', 5],
    ] as const) {
      t.ctx.clock.pin(Date.parse(utc));
      const list = (await t.get('/v1/subscriptions')).body;
      const cloud = list.items.find((s: { name: string }) => s.name === '云存储');
      expect(cloud).toMatchObject({ today, daysUntilRenewal: days });
      expect((await t.get('/v1/subscriptions/' + cloud.id)).body).toEqual(cloud);
    }
  });

  it('uses active monthly equivalents for list and detail shares, including annual rounding', async () => {
    const yearly = await t.send('POST', '/v1/subscriptions', { name: '年费', amountCents: 29800, cycle: 'yearly', nextRenewalDate: '2027-02-01' });
    const inactive = await t.send('POST', '/v1/subscriptions', { name: '停用', amountCents: 9999, cycle: 'monthly', nextRenewalDate: '2026-11-01', active: false });
    const { items, monthlyTotalCents } = (await t.get('/v1/subscriptions')).body;
    expect(monthlyTotalCents).toBe(4683);
    const active = items.filter((s: any) => s.active);
    expect(active.reduce((sum: number, s: any) => sum + s.monthlyShare, 0)).toBeCloseTo(1);
    for (const sub of active) expect(sub.monthlyShare).toBeCloseTo(sub.monthlyEquivalentCents / monthlyTotalCents);
    for (const [id, fields] of [
      [yearly.body.id, { monthlyEquivalentLabel: '¥24.83', monthlyShare: 2483 / 4683 }],
      [inactive.body.id, { monthlyEquivalentLabel: '¥99.99', monthlyShare: null }],
    ] as const) {
      expect(items.find((s: any) => s.id === id)).toMatchObject(fields);
      expect((await t.get(`/v1/subscriptions/${id}`)).body).toMatchObject(fields);
    }
    t.ctx.db.run('UPDATE subscriptions SET monthly_equivalent_cents = 0');
    const free = (await t.get('/v1/subscriptions')).body;
    expect(free.monthlyTotalCents).toBe(0);
    for (const sub of free.items) expect(sub).toMatchObject({ monthlyEquivalentLabel: '¥0.00', monthlyShare: null });
  });

  it('counts Beijing calendar days and compares November with all 31 days of October', async () => {
    await t.send('POST', '/v1/subscriptions', { name: '十月年费', amountCents: 300, cycle: 'yearly', nextRenewalDate: '2027-10-01' });
    const charges = (await t.get('/v1/subscriptions/charges')).body;
    expect(charges.items.map((c: any) => [c.date, c.daysUntil])).toEqual([['2026-11-05', -14], ['2026-11-25', 6]]);
    expect(charges.days.map((d: any) => d.label)).toEqual(charges.days.map((d: any) =>
      d.date === '2026-11-05' ? '¥10.00' : d.date === '2026-11-25' ? '¥12.00' : '¥0.00'));
    expect(charges.previousPeriod).toEqual({
      from: '2026-10-01', to: '2026-10-31', total: { cents: 2500, label: '¥25.00', count: 3 }, delta: { cents: -300, label: '−¥3.00' },
    });
    expect((await t.get('/v1/subscriptions/charges?from=2026-10-01&to=2026-10-31')).body.total).toEqual(charges.previousPeriod.total);
  });

  it('compares an ordinary 15-day interval with the preceding 15 days and signs positive and zero deltas', async () => {
    const charges = (await t.get('/v1/subscriptions/charges?from=2026-11-12&to=2026-11-26')).body;
    expect(charges.previousPeriod).toEqual({
      from: '2026-10-28', to: '2026-11-11', total: { cents: 1000, label: '¥10.00', count: 1 }, delta: { cents: 200, label: '+¥2.00' },
    });
    expect((await t.get('/v1/subscriptions/charges')).body.previousPeriod.delta).toEqual({ cents: 0, label: '¥0.00' });
  });

  it('labels daily expenses in both months, including days without expenses', async () => {
    const summary = (await t.get('/v1/ledger/summary?month=2026-11')).body;
    for (const days of [summary.daily, summary.previousMonth.daily]) {
      expect(days.some((d: any) => d.expenseCents > 0)).toBe(true);
      for (const day of days) expect(day.expenseLabel).toBe(`¥${(day.expenseCents / 100).toFixed(2)}`);
    }
  });
});

describe('订阅列表的提醒读取', () => {
  it('reads subscriptions and reminders once per request regardless of library size', async () => {
    async function reads(url: string) {
      const get = vi.spyOn(t.ctx.db, 'get');
      const all = vi.spyOn(t.ctx.db, 'all');
      try {
        expect((await t.get(url)).status).toBe(200);
        return [...get.mock.calls, ...all.mock.calls].filter(([sql]) => /\b(subscriptions|subscription_reminders)\b/i.test(sql)).length;
      } finally {
        get.mockRestore();
        all.mockRestore();
      }
    }
    for (const size of ['demo', 'showcase']) {
      if (size === 'showcase') seedFinanceShowcase(t.ctx, DEMO_IDS.owner);
      for (const url of ['/v1/subscriptions', '/v1/subscriptions/charges', '/v1/today']) {
        expect(await reads(url), `${size} ${url}`).toBe(1);
      }
    }
  });

  it('keeps subscriptions with a missing reminder and distinguishes disabled and same-day reminders', async () => {
    const ids: string[] = [];
    for (const reminderDays of [null, 0, 3]) {
      const created = await t.send('POST', '/v1/subscriptions', {
        name: `提醒 ${reminderDays}`, amountCents: 1200, cycle: 'monthly', nextRenewalDate: '2026-11-19', reminderDays,
      });
      expect(created.status).toBe(201);
      ids.push(created.body.id);
    }
    const [disabled, sameDay, missing] = ids;
    t.ctx.db.run('DELETE FROM subscription_reminders WHERE subscription_id = ?', [missing!]);
    const list = (await t.get('/v1/subscriptions')).body;
    for (const [id, reminder] of [
      [disabled, { offsetDays: null, label: '不提醒', version: 1, dueToday: false }],
      [sameDay, { offsetDays: 0, label: '当天提醒', version: 1, dueToday: true }],
      [missing, { offsetDays: null, label: '不提醒', version: 0, dueToday: false }],
    ] as const) {
      const detail = (await t.get(`/v1/subscriptions/${id}`)).body;
      expect(detail.reminder).toEqual(reminder);
      expect(list.items).toContainEqual(detail);
    }
    const renewals = (await t.get('/v1/today')).body.renewals;
    expect(renewals.map((item: { id: string }) => item.id).filter((id: string) => ids.includes(id))).toEqual([sameDay]);
  });
});
