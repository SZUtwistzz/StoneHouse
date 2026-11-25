import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { FinancePage, LedgerPage, RenewalPage, SubscriptionsPage } from '../live/Life';

let server;
let reads;
function open(path) {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/subscriptions" element={<SubscriptionsPage />} /><Route path="/subscriptions/:subId" element={<RenewalPage />} />
    <Route path="/finance" element={<FinancePage />} /><Route path="/ledger" element={<LedgerPage />} />
  </Routes></MemoryRouter></LiveContext>);
}

describe('订阅与账单可视化（本地接口联调）', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    server = await makeApp();
    reads = [];
    vi.stubGlobal('fetch', async (url, init = {}) => {
      if (!init.method || init.method === 'GET') reads.push(String(url));
      const reply = await server.app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
      return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
    });
  });
  afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

  it('订阅头图使用服务端的本月续费合计，泡泡、时间线和三种视图都能打开对应订阅', async () => {
    open('/subscriptions');
    const hero = (await screen.findByText('11 月订阅支出')).closest('section');
    expect(hero.querySelector('.viz-big')).toHaveTextContent('¥22.00');
    expect(within(hero).getByText('¥12.00')).toBeVisible(); // 本月待扣 = 11-25 云存储
    expect(within(hero).getByRole('link', { name: /云存储，每月约 ¥12\.00/ })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: '11 月 25 日 云存储 ¥12.00' })).toBeInTheDocument();
    expect(reads.some(u => u.startsWith('/v1/subscriptions/charges?from=2026-09-20&to=2027-09-15'))).toBe(true);

    expect(within(hero).getByRole('img', { name: '与上月持平' })).toBeInTheDocument();
    expect(reads).not.toContain('/v1/subscriptions/charges?from=2026-10-01&to=2026-10-31');
    fireEvent.focus(within(hero).getByRole('link', { name: /云存储，每月约/ }));
    expect(hero.querySelector('.viz-caption')).toHaveTextContent('每月约 ¥12.00 · 占 55%');
    expect(screen.getByRole('link', { name: /云存储.*下次续费 11 月 25 日/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(localStorage.getItem('stonehouse.ui.subscriptions.view')).toBe('list');
    expect(screen.getByRole('link', { name: /音乐会员.*下次续费 12 月 5 日/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '月历' }));
    const grid = await screen.findByRole('grid', { name: '11 月续费月历' });
    expect(await within(grid).findByRole('link', { name: '11 月 25 日 云存储 ¥12.00' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下个月' }));
    expect(await screen.findByRole('grid', { name: '12 月续费月历' })).toBeInTheDocument();
  });

  it('订阅详情显示每月占比和前后半年的续费', async () => {
    const { body: { items } } = await server.get('/v1/subscriptions');
    open('/subscriptions/' + items[0].id);
    expect(await screen.findByRole('img', { name: '占每月订阅 55%' })).toBeInTheDocument();
    expect(await screen.findByText('过去 6 次 · 之后 6 次')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存提醒' })).toBeEnabled();
  });

  it('财务概览：¥142.00、较上月、按分类与月份查看都来自服务端汇总', async () => {
    open('/finance');
    expect(await screen.findAllByText('¥142.00')).not.toHaveLength(0);
    // Compared with the same days of October (nothing then), not with all of October.
    expect(screen.getByText(/10 月同期（1–19 日）没有支出记录/)).toBeVisible();
    expect(screen.getByRole('group', { name: /2026 年 11 月每日支出，日均/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '餐饮 ¥96.00' })).toBeInTheDocument();
    const bars = await screen.findByRole('group', { name: '每月支出' });
    expect(within(bars).getAllByRole('button')).toHaveLength(12);
    fireEvent.click(within(bars).getByRole('button', { name: '10 月 ¥10.00' }));
    const breakdown = screen.getByRole('list', { name: '10 月分类支出' });
    expect(within(breakdown).getByText('学习')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^交通/ }));
    expect(within(bars).getByRole('button', { name: '11 月 ¥24.00' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '河流' }));
    expect(screen.getByRole('img', { name: '每月各分类支出' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '11 月 19 日 支出 ¥22.00' })).toHaveAttribute('href', '/ledger?month=2026-11#day-2026-11-19');
    expect(await screen.findByRole('link', { name: /云存储/ })).toHaveTextContent('6 天后');
  });

  it('账本按分类筛选时保留月份，并为每天画出相对支出', async () => {
    open('/ledger?month=2026-11');
    fireEvent.click(await screen.findByRole('button', { name: /^交通/ }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /餐饮 · 午餐/ })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: /交通 · 地铁/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2026 年 11 月' })).toHaveAttribute('aria-haspopup', 'dialog');
  });
});
