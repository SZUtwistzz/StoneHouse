import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { createLocalWorkbench } from '../../../backend/scripts/local-workbench.ts';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

it('⌘K only opens search and ⌘J opens the single HouseBot route in the signed-in workspace', async () => {
  const wb = await createLocalWorkbench(':memory:');
  await wb.app.ready();
  let cookie = '';
  vi.stubGlobal('fetch', async (path, init = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (cookie) headers.cookie = cookie;
    const result = await wb.app.inject({ method: init.method || 'GET', url: path, headers, payload: init.body });
    const set = result.headers['set-cookie'];
    if (set) cookie = (Array.isArray(set) ? set[0] : set).split(';')[0];
    return new Response(result.payload, { status: result.statusCode, headers: { 'x-stonehouse-mode': 'local-simulation' } });
  });
  try {
    const record = wb.ctx.db.get('SELECT id FROM assignments WHERE title=?', ['数据库实验三']);
    window.history.replaceState(null, '', '/assignments/' + record.id);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '进入模拟工作台' }));
    await screen.findByRole('button', { name: '问 HouseBot' });
    await act(async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
    expect(await screen.findByRole('dialog', { name: '全局搜索' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'HouseBot 对话' })).toBeNull();
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();

    // IME composition must never trigger a shortcut.
    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true, isComposing: true }); });
    expect(screen.queryByRole('region', { name: 'HouseBot 对话' })).toBeNull();

    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true }); });
    expect(await screen.findByRole('region', { name: 'HouseBot 对话' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    expect(screen.getByText('引用作业')).toBeVisible();
    await act(async () => { fireEvent.keyDown(window, { key: 'j', metaKey: true }); });
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName('向 HouseBot 提问'));
    expect(window.location.pathname).toBe('/housebot');

    // Search hands a query to the assistant: search closes, HouseBot sends only the question.
    await act(async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索 Stone House' }), { target: { value: '本月花了多少钱' } });
    fireEvent.click(await screen.findByRole('button', { name: /问 HouseBot：“本月花了多少钱”/ }));
    expect(screen.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    const panel = await screen.findByRole('region', { name: 'HouseBot 对话' });
    await waitFor(() => expect(panel).toHaveTextContent('本月花了多少钱'));
    await waitFor(() => expect(panel.querySelector('.ai-msg--assistant')).not.toBeNull());
  } finally {
    await wb.close();
  }
});
