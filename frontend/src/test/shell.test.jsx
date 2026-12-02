import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { createLocalWorkbench } from '../../../backend/scripts/local-workbench.ts';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); delete document.documentElement.dataset.theme; });

async function signedIn(path = '/today') {
  const wb = await createLocalWorkbench(':memory:');
  await wb.app.ready();
  let cookie = '';
  const writes = [];
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (cookie) headers.cookie = cookie;
    if (init.method && init.method !== 'GET') writes.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined });
    const result = await wb.app.inject({ method: init.method || 'GET', url, headers, payload: init.body });
    const set = result.headers['set-cookie'];
    if (set) cookie = (Array.isArray(set) ? set[0] : set).split(';')[0];
    return new Response(result.payload, { status: result.statusCode, headers: { 'x-stonehouse-mode': 'local-simulation' } });
  });
  window.history.replaceState(null, '', path);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '进入模拟工作台' }));
  await screen.findByRole('button', { name: /^账户菜单/ });
  return { wb, writes };
}

it('collapses the sidebar with ⌘\\, keeps item names for assistive tech and remembers the choice', async () => {
  const { wb } = await signedIn();
  try {
    const nav = screen.getByRole('complementary', { name: '主导航' });
    await act(async () => { fireEvent.keyDown(window, { key: '\\', metaKey: true }); });
    expect(nav).toHaveClass('is-collapsed');
    expect(localStorage.getItem('stonehouse.ui.sidebar.collapsed')).toBe('1');
    const today = within(nav).getByRole('button', { name: '今天' });
    expect(today).toHaveAttribute('data-tooltip', '今天');
    expect(today).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(nav).getByRole('button', { name: '展开侧栏' }));
    expect(nav).not.toHaveClass('is-collapsed');
    expect(localStorage.getItem('stonehouse.ui.sidebar.collapsed')).toBe('0');
  } finally { await wb.close(); }
});

it('sidebar starts at 今天, keeps 畅课作业 with the main pages and folds Homelab without hiding alerts or the open page', async () => {
  const { wb } = await signedIn();
  try {
    const nav = screen.getByRole('complementary', { name: '主导航' });
    expect(within(nav).queryByRole('button', { name: '搜索' })).toBeNull();
    expect(within(nav).getByRole('button', { name: '畅课作业' })).toBeInTheDocument();
    const toggle = within(nav).getByRole('button', { name: 'Homelab' });
    const devices = within(nav).getByRole('button', { name: '设备概览' });
    // Pending alerts hold the folded-by-default group open.
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    expect(devices.closest('.nav-fold')).toHaveClass('is-shown');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem('stonehouse.ui.sidebar.homelab.collapsed')).toBe('1');
    expect(devices.closest('.nav-fold')).not.toHaveClass('is-shown');
    expect(devices.closest('.nav-fold')).toHaveAttribute('inert');
    expect(within(toggle).getByTitle(/待处理告警/)).toBeInTheDocument();

    // The open Homelab page stays in the folded group.
    fireEvent.click(toggle);
    fireEvent.click(devices);
    await waitFor(() => expect(devices).toHaveAttribute('aria-current', 'page'));
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(devices.closest('.nav-fold')).toHaveClass('is-shown');
    expect(within(nav).getByRole('button', { name: '应用' }).closest('.nav-fold')).not.toHaveClass('is-shown');
  } finally { await wb.close(); }
});

it('account menu changes appearance through the existing settings request and signs out', async () => {
  const { wb, writes } = await signedIn();
  try {
    expect(screen.getAllByText('模拟数据').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /^账户菜单/ }));
    const menu = screen.getByRole('menu', { name: '账户' });
    expect(within(menu).getByRole('menuitem', { name: '连接管理' })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /深色/ }));
    await waitFor(() => expect(writes).toContainEqual({ method: 'PATCH', url: '/v1/settings', body: { appearance: 'dark' } }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));

    fireEvent.click(screen.getByRole('button', { name: /^账户菜单/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }));
    expect(await screen.findByRole('button', { name: '进入模拟工作台' })).toBeInTheDocument();
    expect(writes.some(w => w.method === 'POST' && w.url === '/v1/auth/logout')).toBe(true);
    // The remembered theme survives on the login screen.
    expect(document.documentElement.dataset.theme).toBe('dark');
  } finally { await wb.close(); }
});
