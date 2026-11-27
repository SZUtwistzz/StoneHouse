// 账本 redesign against the real in-process workbench (Fastify + SQLite): period picker, period bars,
// the 记一笔 sheet and the reclassify review. Demo clock: 2026-11-19 13:40 (Thursday).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { LedgerPage, TransactionDetailPage } from '../live/Life';

let server;
let writes;
let location;
function Where() { location = useLocation(); return null; }
function open(path) {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={[path]}><Where /><Routes>
    <Route path="/ledger" element={<LedgerPage />} /><Route path="/ledger/new" element={<LedgerPage />} />
    <Route path="/ledger/:txId/edit" element={<LedgerPage />} /><Route path="/ledger/:txId" element={<TransactionDetailPage />} />
  </Routes></MemoryRouter></LiveContext>);
}

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  server = await makeApp();
  writes = [];
  vi.stubGlobal('fetch', async (url, init = {}) => {
    if (init.method && init.method !== 'GET') writes.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    const reply = await server.app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
    return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
  });
});
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

describe('账本周期', () => {
  it('switches between 月 / 季 / 年 without typing, remembers the choice and steps with ‹ ›', async () => {
    open('/ledger');
    expect(await screen.findByRole('button', { name: '2026 年 11 月' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^下一个/ })).toBeDisabled(); // December has not started

    fireEvent.click(screen.getByRole('button', { name: '季' }));
    expect(await screen.findByRole('button', { name: '2026 年第 4 季度' })).toBeInTheDocument();
    expect(location.search).toBe('?period=quarter&anchor=2026-Q4');
    expect(localStorage.getItem('stonehouse.ui.ledger.period')).toBe('quarter');
    expect(await screen.findByText('2026 年第 4 季度支出')).toBeVisible();
    expect(screen.getByRole('group', { name: /每周支出，周均/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '年' }));
    const bars = await screen.findByRole('group', { name: /2026 年每月支出/ });
    expect(within(bars).getAllByRole('button')).toHaveLength(12);
    // A month bar drills down to that month.
    fireEvent.click(within(bars).getByRole('button', { name: '2026 年 10 月 ¥10.00' }));
    expect(await screen.findByRole('button', { name: '2026 年 10 月' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /学习 · 文具/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^上一个/ }));
    expect(await screen.findByRole('button', { name: '2026 年 9 月' })).toBeInTheDocument();
  });

  it('opens a month grid, keeps future months disabled and closes on Esc', async () => {
    open('/ledger?month=2026-11');
    fireEvent.click(await screen.findByRole('button', { name: '2026 年 11 月' }));
    const grid = screen.getByRole('dialog', { name: '选择月份' });
    expect(within(grid).getByRole('button', { name: '2026 年 12 月' })).toBeDisabled();
    expect(within(grid).getByRole('button', { name: '2026 年 11 月' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(grid, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择月份' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '2026 年 11 月' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择月份' })).getByRole('button', { name: '2026 年 10 月' }));
    expect(await screen.findByText('2026 年 10 月支出')).toBeVisible();
    expect(location.search).toBe('?period=month&anchor=2026-10');
  });

  it('compares with the same days of the previous period in one sentence', async () => {
    await server.send('POST', '/v1/ledger/transactions', { type: 'expense', amountCents: 5000, category: '餐饮', title: '聚餐', occurredAt: '2026-10-10T19:00:00+08:00' });
    open('/ledger?month=2026-11');
    // Nov 1–19 ¥142 vs Oct 1–19 ¥50 (the ¥10 on Oct 30 is after the same point).
    const line = await screen.findByText((_, el) => !!el?.classList?.contains('viz-statement-line'));
    expect(line).toHaveTextContent('比 10 月同期（1–19 日）多花 ¥92 · 日均 ¥7.47');
  });
});

describe('记一笔', () => {
  it('fills amount, category, account and time from one line and lands on the new row', async () => {
    open('/ledger/new');
    const sheet = await screen.findByRole('dialog', { name: '记一笔' });
    const line = await within(sheet).findByRole('textbox', { name: '一句话记一笔' });
    await waitFor(() => expect(line).toHaveFocus());
    fireEvent.change(line, { target: { value: '昨天晚上 打车 26.5 微信' } });
    await waitFor(() => expect(within(sheet).getByLabelText('金额（元）')).toHaveValue('26.50'), { timeout: 2000 });
    expect(within(sheet).getByRole('textbox', { name: '标题' })).toHaveValue('打车');
    expect(within(sheet).getByRole('button', { name: /交通\s*，更改分类/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /昨天 周三 19:00\s*，更改时间/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /微信支付\s*，更改账户/ })).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole('button', { name: '记下' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '记一笔' })).toBeNull());
    expect(location.pathname).toBe('/ledger');
    const row = await screen.findByRole('link', { name: /交通 · 打车 −¥26\.50 11 月 18 日 19:00/ });
    expect(row).toHaveClass('is-new');
    expect(writes.filter(w => w.url === '/v1/ledger/transactions')).toHaveLength(1);
  });

  it('asks only for the amount, ignores Enter while an IME is composing and saves once on a double click', async () => {
    open('/ledger/new');
    const sheet = await screen.findByRole('dialog', { name: '记一笔' });
    const title = await within(sheet).findByRole('textbox', { name: '标题' });
    fireEvent.change(title, { target: { value: '奶茶' } });
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true });
    expect(writes.filter(w => w.url === '/v1/ledger/transactions')).toHaveLength(0);
    fireEvent.click(within(sheet).getByRole('button', { name: '记下' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('还差金额');
    fireEvent.change(within(sheet).getByLabelText('金额（元）'), { target: { value: '15' } });
    const save = within(sheet).getByRole('button', { name: '记下' });
    await act(async () => { fireEvent.click(save); fireEvent.click(save); });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '记一笔' })).toBeNull());
    expect(writes.filter(w => w.url === '/v1/ledger/transactions')).toHaveLength(1);
    expect(writes.find(w => w.url === '/v1/ledger/transactions').body).toMatchObject({ title: '奶茶', amountCents: 1500, type: 'expense' });
  });

  it('a recent entry fills the card in one tap; Esc closes the sheet', async () => {
    open('/ledger/new');
    const sheet = await screen.findByRole('dialog', { name: '记一笔' });
    fireEvent.click(await within(sheet).findByRole('button', { name: /^午餐 ¥18/ }));
    expect(within(sheet).getByLabelText('金额（元）')).toHaveValue('18');
    expect(within(sheet).getByRole('button', { name: /校园卡\s*，更改账户/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '记一笔' })).toBeNull());
  });
});

describe('分类修正与重新归类', () => {
  async function importSteam() {
    const csv = [
      '微信支付账单明细,,,,,,,,,,',
      '----------------------微信支付账单明细列表--------------------,,,,,,,,,,',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-10 09:00:00,商户消费,深大小卖部,/,支出,¥5.00,零钱,支付成功,4600001\t,M1\t,/',
      '2026-11-11 09:00:00,商户消费,深大小卖部,/,支出,¥6.00,零钱,支付成功,4600002\t,M2\t,/',
    ].join('\n');
    const p = await server.send('POST', '/v1/ledger/imports', { fileName: 'wx.csv', contentBase64: Buffer.from(csv).toString('base64') });
    await server.send('POST', `/v1/ledger/imports/${p.body.id}/confirm`);
  }

  it('editing one category offers to change the same merchant\'s other rows', async () => {
    await importSteam();
    const items = (await server.get('/v1/ledger/transactions?month=2026-11')).body.days.flatMap(d => d.items).filter(t => t.counterparty === '深大小卖部');
    open(`/ledger/${items[0].id}/edit`);
    const sheet = await screen.findByRole('dialog', { name: '编辑账单' });
    fireEvent.click(await within(sheet).findByRole('button', { name: /更改分类/ }));
    fireEvent.click(within(sheet).getByRole('radio', { name: '日用' }));
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }));
    expect(await within(sheet).findByText(/以后「深大小卖部」都归为/)).toBeVisible();
    fireEvent.click(within(sheet).getByRole('button', { name: '一起改 1 笔' }));
    await waitFor(() => expect(location.pathname).toBe(`/ledger/${items[0].id}`));
    const after = (await server.get('/v1/ledger/transactions?month=2026-11')).body.days.flatMap(d => d.items).filter(t => t.counterparty === '深大小卖部');
    expect(after.map(t => t.category)).toEqual(['日用', '日用']);
  });

  it('shows one quiet line for rows the new rules would file better, and changes only what is ticked', async () => {
    await importSteam();
    server.ctx.db.run(`UPDATE transactions SET counterparty = 'Steampowered.com', title = 'Steampowered.com' WHERE counterparty = '深大小卖部'`);
    open('/ledger?month=2026-11');
    expect(await screen.findByText('有 2 笔账单可以归得更细')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '查看' }));
    const sheet = await screen.findByRole('dialog', { name: '重新归类' });
    await waitFor(() => expect(within(sheet).getByText('Steampowered.com')).toBeVisible()); // the sheet fades in
    fireEvent.click(within(sheet).getByRole('button', { name: '改 2 笔' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重新归类' })).toBeNull());
    const summary = (await server.get('/v1/ledger/summary?month=2026-11')).body;
    expect(summary.categories.find(c => c.category === '游戏').cents).toBe(1100);
    expect(summary.expense.cents).toBe(14200 + 1100);
    await waitFor(() => expect(screen.queryByText(/可以归得更细/)).toBeNull());
  });
});
