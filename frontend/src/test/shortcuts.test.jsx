import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { createLocalWorkbench } from '../../../backend/scripts/local-workbench.ts';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

it('⌘K only opens search and ⌘J only toggles the assistant in the signed-in workspace', async () => {
  const wb = await createLocalWorkbench(':memory:');
  await wb.app.ready();
  let cookie = '';
  vi.stubGlobal('fetch', async (path, init = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (cookie) headers.cookie = cookie;
    const result = await wb.app.inject({ method: init.method || 'GET', url: path, headers, payload: init.body });
    const set = result.headers['set-cookie'];
    if (set) cookie = (Array.isArray(set) ? set[0] : set).split(';')[0];
    return new Response(result.payload, { status: result.statusCode, headers: { ...result.headers, 'x-stonehouse-mode': 'local-simulation' } });
  });
  try {
    window.history.replaceState(null, '', '/today');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '进入模拟工作台' }));
    // Desktop topbar and phone header entries are both in the DOM; CSS shows one per layout.
    await screen.findAllByRole('button', { name: '打开 Stone House AI 助手' });

    await act(async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
    expect(screen.getByRole('dialog', { name: '全局搜索' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Stone House AI 助手' })).toBeNull();
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();

    // The palette walks results with ↑ ↓ and opens the highlighted one with ↵; IME composition never opens one.
    await act(async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
    const field = screen.getByRole('combobox', { name: '搜索 Stone House' });
    fireEvent.change(field, { target: { value: '数据库' } });
    await screen.findByRole('option', { name: /数据库实验三/ });
    const hits = screen.getAllByRole('option');
    expect(hits[0]).toHaveAttribute('aria-selected', 'true');
    expect(field).toHaveAttribute('aria-activedescendant', hits[0].id);
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    const second = screen.getAllByRole('option')[1];
    expect(second).toHaveAttribute('aria-selected', 'true');
    expect(field).toHaveAttribute('aria-activedescendant', second.id);
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(screen.getByRole('dialog', { name: '全局搜索' })).toBeInTheDocument();
    const target = hits[0].textContent;
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    expect(window.location.pathname).not.toBe('/today');
    expect(target).toBeTruthy();
    window.history.replaceState(null, '', '/today');

    // IME composition must never trigger a shortcut.
    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true, isComposing: true }); });
    expect(screen.queryByRole('dialog', { name: 'Stone House AI 助手' })).toBeNull();

    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true }); });
    expect(await screen.findByRole('dialog', { name: 'Stone House AI 助手' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true }); });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stone House AI 助手' })).toBeNull());

    // Search hands a query to the assistant: search closes, the panel opens and sends it.
    await act(async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
    fireEvent.change(screen.getByRole('combobox', { name: '搜索 Stone House' }), { target: { value: '本月花了多少钱' } });
    fireEvent.click(await screen.findByRole('option', { name: /问助手：“本月花了多少钱”/ }));
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    const panel = await screen.findByRole('dialog', { name: 'Stone House AI 助手' });
    await waitFor(() => expect(panel).toHaveTextContent('本月花了多少钱'));
    await waitFor(() => expect(panel.querySelector('.ai-msg--assistant')).not.toBeNull());
  } finally {
    await wb.close();
  }
});
