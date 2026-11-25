import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { LiveCollectionPage } from '../live/Collections';

let server;
function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; }
function open(path) {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={[path]}><main><Routes>
    <Route path="/collection" element={<><LiveCollectionPage /><Where /></>} />
    <Route path="/collection/:format/:itemId" element={<Where />} />
  </Routes></main></MemoryRouter></LiveContext>);
}

describe('收藏库概览（jsdom 无 WebGL → 2D 星图）', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    server = await makeApp();
    vi.stubGlobal('fetch', async (url, init = {}) => {
      const reply = await server.app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
      return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
    });
  });
  afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

  it('星图、主题联动筛选、点星打开，以及四个模块', async () => {
    open('/collection');
    const map = await screen.findByRole('group', { name: '收藏知识星图' });
    expect(document.querySelector('.star3d')).toBeNull(); // no WebGL in jsdom: the 3D chunk is never loaded
    expect(screen.getByText(/5 条收藏 · \d+ 个主题 · 技术 与 AI 交集最多（2 条）/)).toBeVisible();

    fireEvent.click(within(map).getByRole('button', { name: /^主题 AI，/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/collection?topic=AI'));
    expect(screen.getByRole('button', { name: 'AI' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^AI \d+$/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '全部 5' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/collection$/));

    fireEvent.pointerEnter(within(map).getByRole('link', { name: /^从零实现 BPE，/ }));
    expect(screen.getByText(/^从零实现 BPE · 博客/)).toBeVisible();

    const reading = screen.getByRole('region', { name: '接着读' });
    expect(within(reading).getByRole('link', { name: /从零实现 BPE.*34%.*MacBook Air/ })).toHaveAttribute('href', '/collection/article/col_bpe');
    const backlog = screen.getByRole('region', { name: '未读积压' });
    expect(within(backlog).getByText('4')).toBeVisible();
    expect(within(backlog).getByRole('img', { name: '未读 2，在读 2，读完 0，仅链接 1' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /近 52 周收藏数，本周 3 条/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /哔哩哔哩 2 条/ })).toBeInTheDocument();

    fireEvent.click(within(map).getByRole('link', { name: /^从零实现 BPE，/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/collection/article/col_bpe'));
  });
});
