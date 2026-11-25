import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { FinancePage, RenewalPage, SubscriptionsPage } from '../live/Life';

// Pretend two logos are bundled, so the test does not depend on which asset files are in the repo.
vi.mock('../components/viz/brands', async importOriginal => {
  const real = await importOriginal();
  const logos = { chatgpt: { src: '/brand/chatgpt.svg', app: false }, claude: { src: '/brand/claude.webp', app: true } };
  return {
    ...real,
    brandLogo: key => logos[key],
    subscriptionBrand: name => { const key = real.matchBrandKey(name); return key && logos[key] ? key : null; },
  };
});

let server;
function open(path) {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/subscriptions" element={<SubscriptionsPage />} /><Route path="/subscriptions/:subId" element={<RenewalPage />} />
    <Route path="/finance" element={<FinancePage />} />
  </Routes></MemoryRouter></LiveContext>);
}
const add = name => server.send('POST', '/v1/subscriptions',
  { name, amountCents: 14000, cycle: 'monthly', nextRenewalDate: '2026-12-11', category: 'AI', note: '', active: true });

describe('订阅品牌图标', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    server = await makeApp();
    vi.stubGlobal('fetch', async (url, init = {}) => {
      const reply = await server.app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
      return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
    });
    expect((await add('ChatGPT Pro')).status).toBe(201);
    expect((await add('Claude Pro')).status).toBe(201);
  });
  afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

  it('认出的订阅在卡片、泡泡、时间线和月历里显示 logo，认不出的保持首字母', async () => {
    open('/subscriptions');
    const card = (await screen.findByRole('link', { name: /ChatGPT Pro.*下次续费 12 月 11 日/ }));
    expect(card).toHaveAttribute('data-brand', 'chatgpt');
    expect(card.querySelector('.viz-icon--brand img')).toHaveAttribute('src', '/brand/chatgpt.svg');
    expect(card.querySelector('.viz-tag')).toHaveAttribute('data-brand', 'chatgpt');

    const plain = screen.getByRole('link', { name: /云存储.*下次续费/ });
    expect(plain).not.toHaveAttribute('data-brand');
    expect(plain.querySelector('.viz-icon')).toHaveTextContent('云');

    const hero = screen.getByText('11 月订阅支出').closest('section');
    const bubble = within(hero).getByRole('link', { name: /Claude Pro，每月约/ });
    expect(bubble).toHaveAttribute('data-brand', 'claude');
    expect(bubble.querySelector('image')).toHaveAttribute('href', '/brand/claude.webp');
    // A complete app icon is clipped to the rounded tile instead of sitting on a plate.
    expect(bubble.querySelector('image')).toHaveAttribute('clip-path', expect.stringMatching(/^url\(#.+\)$/));

    const mark = await screen.findByRole('link', { name: '12 月 11 日 ChatGPT Pro ¥140.00' });
    expect(mark).toHaveAttribute('data-brand', 'chatgpt');
    expect(mark.querySelector('image')).toHaveAttribute('href', '/brand/chatgpt.svg');

    fireEvent.click(screen.getByRole('button', { name: '月历' }));
    fireEvent.click(await screen.findByRole('button', { name: '下个月' }));
    const grid = await screen.findByRole('grid', { name: '12 月续费月历' });
    const day = await within(grid).findByRole('link', { name: '12 月 11 日 ChatGPT Pro ¥140.00' });
    expect(day.querySelector('img')).toHaveAttribute('src', '/brand/chatgpt.svg');
  });

  it('详情页用品牌 logo 和品牌色', async () => {
    const { body: { items } } = await server.get('/v1/subscriptions');
    open('/subscriptions/' + items.find(s => s.name === 'Claude Pro').id);
    await screen.findByRole('heading', { name: 'Claude Pro' });
    const icon = document.querySelector('.viz-icon--xl');
    expect(icon.querySelector('img')).toHaveAttribute('src', '/brand/claude.webp');
    expect(icon).toHaveClass('viz-icon--app');
    expect(icon.closest('section')).toHaveAttribute('data-brand', 'claude');
  });

  it('账本分类图标不受影响', async () => {
    open('/finance');
    await waitFor(() => expect(document.querySelector('.viz-icon')).not.toBeNull());
    expect(document.querySelector('.viz-icon--brand')).toBeNull();
  });
});
