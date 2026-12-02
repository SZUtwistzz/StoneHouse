import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import connections from '../../../contracts/samples/46-connections.json';
import { LiveContext, invalidate } from './api';
import { LiveConnections } from './Messaging';

/** PR-10 follow-up: connection actions sit behind each row's "···" disclosure; open any collapsed ones first. */
async function openActions(scope: { findAllByRole: typeof screen.findAllByRole } = screen) {
  for (const button of await scope.findAllByRole('button', { name: /的更多操作$/ })) {
    if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  }
}


const account = { ...connections.response.body.items[2], id: 'connected-feishu', displayName: '飞书 · 小石', accountLabel: '小石', demo: false, canSendAsSelf: false };
const grants = { connectionId: account.id, directRead: true, groupRead: false, sendAsSelf: false, missingScopes: ['im:message.group_msg:get_as_user'] };
const setup = {
  storageReady: true,
  appConfigured: true,
  sendConfigured: true,
  callbackUrl: 'https://example.test/v1/chat/oauth/feishu/callback',
  accounts: [grants],
};
const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function page(simulation = false, url = '/connections') {
  invalidate();
  return render(<LiveContext value={{ ownerId: 'chat-owner', localSimulation: simulation }}>
    <MemoryRouter initialEntries={[url]}><LiveConnections /></MemoryRouter>
  </LiveContext>);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('飞书授权需先确认组织允许，取消后焦点回到添加入口', async () => {
  const fetch = vi.fn(async (path: string, _init: RequestInit) => response(path === '/v1/chat/setup' ? setup : { items: [] }));
  vi.stubGlobal('fetch', fetch);
  page();
  const add = screen.getByRole('button', { name: '添加飞书' });
  fireEvent.click(add);
  const form = screen.getByRole('region', { name: '添加飞书' });
  expect(within(form).getByRole('heading')).toHaveFocus();
  expect(await within(form).findByText(/新加坡.*30 天/)).toBeInTheDocument();
  expect(within(form).getByText(/限流.*延迟/)).toBeVisible();
  expect(within(form).getByText(/撤销授权.*同步.*回复/)).toBeVisible();
  fireEvent.click(within(form).getByRole('button', { name: '查看应用与组织配置' }));
  expect(within(form).getByText(/20027/)).toHaveTextContent('im:message.send_as_user');
  const consent = within(form).getByRole('checkbox');
  const authorize = within(form).getByRole('button', { name: '授权读取和本人发送' });
  const readOnly = within(form).getByRole('button', { name: '仅授权读取' });
  expect(authorize).toBeDisabled();
  expect(readOnly).toBeDisabled();
  fireEvent.click(consent);
  expect(authorize).toBeEnabled();
  expect(readOnly).toBeEnabled();
  fireEvent.click(within(form).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(add).toHaveFocus());
  expect(fetch.mock.calls.every(([, req]) => req.method === 'GET')).toBe(true);
});

it.each([
  { label: '授权读取和本人发送', readOnly: false },
  { label: '仅授权读取', readOnly: true },
])('重新授权时「$label」仅提交所选权限范围，并阻止重复提交', async ({ label, readOnly }) => {
  const requests: unknown[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/v1/chat/setup') return response(setup);
    if (path === '/v1/connections') return response({ items: [account] });
    if (path !== '/v1/chat/oauth/feishu/start' || init.method !== 'POST') throw Error('Unexpected route');
    requests.push(JSON.parse(String(init.body)));
    await pending;
    const code = readOnly ? 'FEISHU_READ_SCOPE_UNAVAILABLE' : 'FEISHU_CONFIG_REQUIRED';
    return Response.json({ error: { code, message: 'Unable to start OAuth' } }, { status: 409 });
  }));
  page();
  await openActions();
  fireEvent.click(await screen.findByRole('button', { name: '重新授权' }));
  const form = within(screen.getByRole('region', { name: '重新授权飞书' }));
  const submit = await form.findByRole('button', { name: label });
  fireEvent.click(submit);
  expect(requests).toEqual([]);
  fireEvent.click(form.getByRole('checkbox'));
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(requests).toEqual([{
    organizationAllowsSingapore: true, connectionId: account.id, ...(readOnly && { readOnly: true }),
  }]);
  expect(form.getByRole('button', { name: '授权读取和本人发送' })).toBeDisabled();
  expect(form.getByRole('button', { name: '仅授权读取' })).toBeDisabled();
  release();
  expect(await form.findByRole('alert')).toHaveTextContent(readOnly ? /请管理员核对.*读取权限/ : /请核对应用配置和网络/);
  expect(form.getByRole('button', { name: label })).toBeEnabled();
});

it('真实工作台以实际授权展示飞书能力，并隔离微信和 QQ 演示连接', async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => response(path === '/v1/chat/setup' ? setup : {
    items: [...connections.response.body.items, account],
  })));
  page();
  const row = await screen.findByRole('article', { name: '飞书 · 小石连接' });
  expect(await within(row).findByText('私聊已授权')).toBeInTheDocument();
  expect(within(row).getByText('群聊未授权')).toBeInTheDocument();
  expect(within(row).getByText('当前仅同步阅读；补齐发送权限后可在原会话回复')).toBeInTheDocument();
  await openActions(within(row));
  expect(within(row).queryByRole('button', { name: '开放回复' })).toBeNull();
  expect(screen.getAllByText('个人会话未接入')).toHaveLength(2);
  expect(screen.queryByText('读取消息（演示）')).toBeNull();
});

it('服务端未启用飞书发送权限配置时，禁用全权限按钮并提示先更新配置；占位姓名给出修改提示', async () => {
  const placeholderAccount = { ...account, accountLabel: '用户054008' };
  vi.stubGlobal('fetch', vi.fn(async (path: string) => response(
    path === '/v1/chat/setup' ? { ...setup, sendConfigured: false } : { items: [placeholderAccount] },
  )));
  page();
  const row = await screen.findByRole('article', { name: '飞书 · 小石连接' });
  expect(await within(row).findByText(/飞书个人资料尚未设置姓名/)).toBeInTheDocument();
  await openActions(within(row));
  fireEvent.click(await within(row).findByRole('button', { name: '重新授权' }));
  const form = within(screen.getByRole('region', { name: '重新授权飞书' }));
  expect(await form.findByText(/当前服务器飞书应用配置仅启用了只读权限/)).toBeInTheDocument();
  fireEvent.click(form.getByRole('checkbox'));
  expect(form.getByRole('button', { name: '授权读取和本人发送' })).toBeDisabled();
  expect(form.getByRole('button', { name: '仅授权读取' })).toBeEnabled();
});

it('从连接页进入真实 QQ，可见断线缺口和原文核对入口', async () => {
  const note = '历史窗口未覆盖全部消息，请在手机 QQ 打开原会话核对。';
  const fetch = vi.fn(async (path: string) => {
    if (path === '/v1/bridge/edges') return response({items:[{id:'incomplete-edge'}]});
    return response({ items: [
      { ...account, id: 'real-qq', provider: 'qq', displayName: 'QQ', note, status: 'ok', canRead: true },
    ] });
  });
  vi.stubGlobal('fetch', fetch);
  page(false, '/connections?focus=real-qq');
  expect(await screen.findByText(note)).toBeVisible();
  await waitFor(() => expect(fetch.mock.calls.some(([path]) => path === '/v1/bridge/edges')).toBe(true));
  expect(screen.queryByRole('button', {name:'开启已有私聊回复'})).toBeNull();
  expect(screen.queryByText('个人会话未接入')).toBeNull();
});
