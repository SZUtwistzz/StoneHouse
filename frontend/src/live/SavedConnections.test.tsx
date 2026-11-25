import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveContext, invalidate } from './api';
import { SavedConnections } from './SavedConnections';

const base = '/v1/collections/saved-accounts';
const t1 = { id: 'one', name: '课程片单' };
const t2 = { id: 'two', name: '音乐片单' };
const account = { name: '测试账号', status: 'connected', targets: [t1], lastSuccessAt: '2026-11-24T06:40:00Z', revision: 7 };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function LocationProbe() {
  return <output aria-label="当前查询参数">{useLocation().search}</output>;
}
function show(handler: (path: string, init: RequestInit) => Response | Promise<Response>, entry = '/connections', simulation = false) {
  const fetch = vi.fn(handler);
  vi.stubGlobal('fetch', fetch);
  invalidate();
  render(<MemoryRouter initialEntries={[entry]}><LiveContext value={{ ownerId: 'owner', localSimulation: simulation }}><SavedConnections /><LocationProbe /></LiveContext></MemoryRouter>);
  return fetch;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('fetches available playlists only on request and saves both additions and an empty selection with the loaded revision', async () => {
  let current = { ...account };
  const fetch = show((path, init) => {
    if (path === base) return json({ items: [{ provider: 'youtube', configured: true, account: current }] });
    if (path !== base + '/youtube/targets') throw Error('Unexpected path');
    if (init.method === 'GET') return json({ items: [t1, t2], revision: current.revision });
    const ids = JSON.parse(String(init.body)).targetIds as string[];
    expect(new Headers(init.headers).get('If-Match')).toBe('"' + current.revision + '"');
    current = { ...current, revision: current.revision + 1, targets: [t1, t2].filter(t => ids.includes(t.id)) };
    return json({ ok: true });
  });
  const edit = () => screen.findByRole('button', { name: '选择清单' });
  await edit();
  expect(fetch.mock.calls.filter(([p]) => p !== base)).toHaveLength(0);
  fireEvent.click(await edit());
  expect(await screen.findByRole('checkbox', { name: t1.name })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: t2.name }));
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  await waitFor(() => expect(current.targets).toHaveLength(2));
  fireEvent.click(await edit());
  fireEvent.click(await screen.findByRole('checkbox', { name: t1.name }));
  fireEvent.click(screen.getByRole('checkbox', { name: t2.name }));
  expect(screen.getByText(/手工.*保留/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  await waitFor(() => expect(current.targets).toEqual([]));
  expect(fetch.mock.calls.filter(([,i]) => i.method === 'PUT').map(([,i]) => JSON.parse(String(i.body)))).toEqual([{ targetIds: ['one','two'] }, { targetIds: [] }]);
});

it.each([['x', 'X'], ['zhihu', '知乎']])('requires explicit paid access consent for %s before sending authorization', async (provider, name) => {
  const fetch = show((path) => path === base ? json({ items: [{ provider, configured: true, account: null }] })
    : provider === 'zhihu' ? json({ connected: true }) : json({ authorizationUrl: 'https://example.invalid/authorize' }));
  fireEvent.click(await screen.findByRole('button', { name: '连接' + name }));
  expect(screen.getByRole('button', { name: '确认连接' })).toBeDisabled();
  expect(fetch.mock.calls.filter(([, i]) => i.method === 'POST')).toHaveLength(0);
  fireEvent.click(screen.getByRole('checkbox', { name: /计费/ }));
  fireEvent.click(screen.getByRole('button', { name: '确认连接' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(base + '/' + provider + '/authorize', expect.objectContaining({ method: 'POST', body: JSON.stringify({ acceptCharges: true }) })));
  if (provider === 'x') expect(await screen.findByRole('alert')).toHaveTextContent('授权地址');
  else await waitFor(() => expect(fetch.mock.calls.filter(([p]) => p === base)).toHaveLength(2));
});

it('shows a private-workbench hint on 404 and suppresses the integration in local simulation', async () => {
  const missing = () => json({ error: { message: '不存在' } }, 404);
  show(missing);
  expect(await screen.findByText(/请在私有工作台/)).toBeVisible();
  cleanup();
  const fetch = show(missing, '/connections', true);
  expect(screen.queryByRole('heading', { name: '收藏自动同步' })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('ignores old target reads after an account change and confirms disconnect with the new revision', async () => {
  let current: typeof account | null = { ...account };
  let finish!: (value: Response) => void;
  const fetch = show((path, init) => {
    if (path === base) return json({ items: [{ provider: 'youtube', configured: true, account: current }] });
    if (init.method === 'DELETE') { current = null; return json({ ok: true, remoteRevoked: false, manageUrl: 'https://myaccount.google.com/connections' }); }
    return new Promise(r => { finish = r; });
  }, '/connections?saved=denied&provider=youtube&keep=1');
  expect(await screen.findByText(/YouTube.*已取消/)).toBeVisible();
  expect(screen.getByLabelText('当前查询参数')).toHaveTextContent('?keep=1');
  fireEvent.click(await screen.findByRole('button', { name: '选择清单' }));
  await waitFor(() => expect(finish).toBeDefined());
  current = { ...account, name: '新账号', targets: [], revision: 8 };
  act(() => invalidate());
  await screen.findByText('新账号');
  await act(async () => finish(json({ items: [t1], revision: 7 })));
  expect(screen.queryByRole('checkbox')).toBeNull();
  const row = within(screen.getByRole('region', { name: 'YouTube' }));
  fireEvent.click(row.getByRole('button', { name: '断开连接' }));
  expect(fetch.mock.calls.filter(([, i]) => i.method === 'DELETE')).toHaveLength(0);
  fireEvent.click(row.getByRole('button', { name: '确认断开' }));
  await screen.findByRole('button', { name: '连接YouTube' });
  expect(screen.getByText(/还需到平台管理页撤销/)).toBeVisible();
  expect(screen.getByRole('link', { name: '管理平台授权' })).toHaveAttribute('href', 'https://myaccount.google.com/connections');
  expect(fetch).toHaveBeenCalledWith(base + '/youtube', expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"8"' }) }));
});

it.each([
  ['zhihu', false, 'https://developer.zhihu.com/profile', true],
  ['x', false, 'https://example.invalid/settings', false],
  ['x', true, 'https://x.com/settings/connected_apps', false],
])('shows the actual platform revocation outcome for %s (%s)', async (provider, remoteRevoked, manageUrl, link) => {
  let connected = true;
  show((path) => {
    if (path === base) return json({ items: [{ provider, configured: true, account: connected ? account : null }] });
    connected = false;
    return json({ ok: true, remoteRevoked, manageUrl });
  });
  fireEvent.click(await screen.findByRole('button', { name: '断开连接' }));
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByText(remoteRevoked ? /平台授权已撤销/ : /还需到平台管理页撤销/)).toBeVisible();
  if (link) expect(screen.getByRole('link', { name: '管理平台授权' })).toHaveAttribute('href', manageUrl);
  else expect(screen.queryByRole('link', { name: '管理平台授权' })).toBeNull();
});

it('requires a fresh selection after a stale target revision or conflicting update', async () => {
  let revision = 7;
  let staleRead = true;
  const fetch = show((path, init) => {
    if (path === base) return json({ items: [{ provider: 'youtube', configured: true, account: { ...account, revision } }] });
    if (init.method === 'PUT') {
      revision++;
      return json({ error: { message: '版本过期' } }, 412);
    }
    if (staleRead) { revision++; staleRead = false; }
    return json({ items: [t1,t2], revision });
  });
  fireEvent.click(await screen.findByRole('button', { name: '选择清单' }));
  expect(await screen.findByText(/已有更新，请重新选择/)).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: '选择清单' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: t2.name }));
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  expect(await screen.findByText(/已有更新，请核对/)).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(fetch.mock.calls.filter(([,i]) => i.method === 'PUT')).toHaveLength(1);
});

it('can remove saved targets without paid discovery when reauthorization is needed', async () => {
  let targets = [t1];
  const fetch = show((path, init) => {
    if (path === base) return json({ items: [{ provider: 'zhihu', configured: false, account: { ...account, status: 'needs_reauth', targets } }] });
    if (init.method !== 'PUT') throw Error('Unexpected discovery request');
    targets = [];
    return json({ ok: true });
  });
  fireEvent.click(await screen.findByRole('button', { name: '管理已选清单' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: t1.name }));
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  expect(await screen.findByText('知乎 同步清单已更新。')).toBeVisible();
  expect(fetch.mock.calls.filter(([p, i]) => p.endsWith('/targets') && i.method === 'GET')).toHaveLength(0);
});

it('区分额度、计费和授权问题，仅显示已有的重试安排', async () => {
  show(() => json({items:[
    {provider:'youtube', configured:true, account:{...account,status:'error',lastError:'quota',nextRetryAt:'2026-11-25T01:20:00Z'}},
    {provider:'x', configured:true, account:{...account,status:'error',lastError:'billing'}},
    {provider:'zhihu', configured:true, account:{...account,status:'needs_reauth',lastError:'auth'}},
  ]}));
  const youtube = within(await screen.findByRole('region',{name:'YouTube'}));
  expect(youtube.getByText(/平台限制了读取次数/)).toBeVisible();
  expect(youtube.getByText('11 月 25 日 09:20')).toHaveAttribute('dateTime','2026-11-25T01:20:00Z');
  expect(within(screen.getByRole('region',{name:'X'})).getByText(/请核对平台账户的余额或计费设置/)).toBeVisible();
  expect(within(screen.getByRole('region',{name:'知乎'})).getByText('需要重新授权')).toBeVisible();
});
it('仅在选择知乎清单时说明发现范围，并保留范围外的已选收藏夹', async () => {
  show(path => path === base ? json({items:[{provider:'zhihu', configured:true, account}]}) :
    json({revision:account.revision, items:[t2], discoveryLimit:20}));
  expect(screen.queryByText(/前 20 个/)).toBeNull();
  fireEvent.click(await screen.findByRole('button',{name:'选择清单'}));
  expect(await screen.findByText(/前 20 个收藏夹中查找公开收藏夹/)).toBeVisible();
  expect(screen.getByRole('checkbox',{name:t1.name})).toBeChecked();
});

it.each([
  ['billing', '请核对平台账户的余额或计费设置'],
  ['quota', '平台限制了读取次数'],
])('首次授权返回 %s 时提示平台原因并清理回调参数', async (reason, message) => {
  show(() => json({items:[]}), '/connections?saved=' + reason + '&provider=x&keep=1');
  expect(await screen.findByText('X 连接未完成。' + message + '。')).toBeVisible();
  expect(screen.getByLabelText('当前查询参数')).toHaveTextContent('?keep=1');
});

it('已选清单的收藏来源支持点击「立即同步」并附带 If-Match 版本头', async () => {
  const fetch = show((path, init) => {
    if (path === base) return json({ items: [{ provider: 'x', configured: true, account }] });
    if (path === base + '/x/sync' && init.method === 'POST') return json({ ok: true, queued: true });
    throw Error('Unexpected request: ' + path);
  });
  fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
  expect(await screen.findByText(/已开始同步 X/)).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(
    base + '/x/sync',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'If-Match': '"7"' }),
    }),
  );
});
