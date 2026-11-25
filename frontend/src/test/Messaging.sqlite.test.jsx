import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext, invalidate } from '../live/api';
import { LiveMessages } from '../live/Messaging';

let app;
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await app?.close(); });

it('两个登录会话共享草稿与渠道权限；核对失败后可原气泡重试，模拟平台只收一次', async () => {
  app = await makeApp({ devAutoLogin: false });
  const login = async deviceName => {
    const r = await app.send('POST', '/v1/auth/login', { password: 'stonehouse-demo', deviceName, mode: 'cookie' });
    expect(r.status).toBe(200);
    return { cookie: r.headers['set-cookie'].split(';')[0] };
  };
  const desktop = await login('桌面验收');
  const mobile = await login('移动验收');
  expect(desktop.cookie).not.toBe(mobile.cookie);
  const path = '/v1/conversations/conv_design';
  const asMobile = async (method, url, body) => {
    const r = await app.send(method, url, body, mobile);
    expect(r.status).toBeLessThan(300);
    return r.body;
  };
  const remote = async () => (await app.get(path, mobile)).body;
  vi.stubGlobal('fetch', async (url, init) => {
    const r = await app.app.inject({ method: init.method, url, headers: { ...init.headers, ...desktop }, payload: init.body });
    return new Response(r.payload, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
  });
  const view = () => render(<LiveContext value={{ownerId:'same-owner',localSimulation:true}}><MemoryRouter initialEntries={['/messages']}><Routes><Route path="/messages/:threadId?" element={<LiveMessages/>}/></Routes></MemoryRouter></LiveContext>);
  const refresh = () => act(async () => invalidate());
  const changeDraft = async (value) => {
    const input = await screen.findByRole('textbox');
    await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.blur(input); });
  };
  const click = async (name) => {
    const button = await screen.findByRole('button', {name});
    await act(async () => { fireEvent.click(button); });
  };
  const openFromList = async () => {
    const rows = await screen.findAllByRole('link', {name: /设计评审/});
    const conversation = rows.find(a => a.getAttribute('href') === '/messages/conv_design');
    expect(conversation).toBeDefined();
    await act(async () => { fireEvent.click(conversation); });
  };
  let ui = view();
  await openFromList();
  await changeDraft('A：收到改期');
  await waitFor(async () => expect((await remote()).draft.text).toBe('A：收到改期'));
  await asMobile('PUT', '/v1/connections/conn_feishu/permissions', {canSendAsSelf:false});
  await refresh();
  await waitFor(() => expect(screen.getByRole('button',{name:'发送'})).toBeDisabled());
  expect(screen.getByRole('textbox')).toHaveValue('A：收到改期');
  const other = await app.get('/v1/conversations/conv_mom', mobile);
  expect(other.body.permission.canSendAsSelf).toBe(true);
  await asMobile('PUT', '/v1/connections/conn_feishu/permissions', {canSendAsSelf:true});
  await asMobile('PUT', '/v1/dev/mock/chat/conn_feishu/faults', {faults:['timeout']});
  await refresh();
  await waitFor(() => expect(screen.getByRole('button',{name:'发送'})).toBeEnabled());
  await click('发送');
  await waitFor(async () => expect((await remote()).messages.some(m => m.status === 'sending')).toBe(true));
  await app.ctx.jobs.drain();
  ui.unmount(); ui = view();
  expect(await screen.findByLabelText('发送待确认')).toBeInTheDocument();
  await openFromList();
  expect(await screen.findByRole('button',{name:'核对原会话'})).toBeEnabled();
  expect(screen.getByRole('button',{name:'发送'})).toBeDisabled();
  await changeDraft('B：下一份草稿');
  await waitFor(async () => expect((await remote()).draft.text).toBe('B：下一份草稿'));
  await click('核对原会话');
  await click('重试发送');
  await waitFor(async () => expect((await remote()).messages.some(m => m.status === 'sending')).toBe(true));
  await app.ctx.jobs.drain();
  await refresh();
  expect(await screen.findByText('已发送')).toBeInTheDocument();
  expect(screen.getByRole('textbox')).toHaveValue('B：下一份草稿');
  expect((await remote()).messages.filter(m => m.mine)).toHaveLength(1);
  expect((await app.get('/v1/dev/mock/chat/conn_feishu/deliveries', mobile)).body.items).toHaveLength(1);
  ui.unmount();
});

it('中文输入法选词回车保留编辑状态；发送 A 超时后刷新再起草 B，A 的迟到回执仅清理 A 的版本并完整保留 B', async () => {
  app = await makeApp({ devAutoLogin: false });
  const login = async deviceName => {
    const r = await app.send('POST', '/v1/auth/login', { password: 'stonehouse-demo', deviceName, mode: 'cookie' });
    expect(r.status).toBe(200);
    return { cookie: r.headers['set-cookie'].split(';')[0] };
  };
  const desktop = await login('桌面输入法与迟到回执');
  const mobile = await login('移动端观测');
  const path = '/v1/conversations/conv_design';
  const asMobile = async (method, url, body) => {
    const r = await app.send(method, url, body, mobile);
    expect(r.status).toBeLessThan(300);
    return r.body;
  };
  const remote = async () => (await app.get(path, mobile)).body;
  vi.stubGlobal('fetch', async (url, init) => {
    const r = await app.app.inject({ method: init.method, url, headers: { ...init.headers, ...desktop }, payload: init.body });
    return new Response(r.payload, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
  });
  const view = () => render(
    <LiveContext value={{ ownerId: 'same-owner', localSimulation: true }}>
      <MemoryRouter initialEntries={['/messages/conv_design']}>
        <Routes><Route path="/messages/:threadId?" element={<LiveMessages />} /></Routes>
      </MemoryRouter>
    </LiveContext>,
  );
  const refresh = () => act(async () => invalidate());

  let ui = view();
  const input = await screen.findByRole('textbox');
  expect(input).toHaveValue('收到，我下午看完给你反馈。');

  // 1. 中文输入法组字期间按 Enter（isComposing / keyCode 229）及 compositionEnd 后 80ms 窗口内按 Enter 均不得误触发发送
  await act(async () => {
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'A：中文输入法选词确认' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent.blur(input);
  });
  await waitFor(async () => expect((await remote()).draft.text).toBe('A：中文输入法选词确认'));
  expect((await remote()).messages.filter(m => m.mine)).toHaveLength(0);
  expect(screen.getByRole('textbox')).toHaveValue('A：中文输入法选词确认');

  // 2. 发送 A 发生 receipt_lost（平台已收但回执超时丢失 → pending_confirmation）
  await asMobile('PUT', '/v1/dev/mock/chat/conn_feishu/faults', { faults: ['receipt_lost'] });
  const sendBtn = await screen.findByRole('button', { name: '发送' });
  await act(async () => { fireEvent.click(sendBtn); });
  await waitFor(async () => expect((await remote()).messages.some(m => m.status === 'sending')).toBe(true));
  await app.ctx.jobs.drain();
  await waitFor(async () => expect((await remote()).messages.some(m => m.status === 'pending_confirmation')).toBe(true));

  // 3. 刷新页面（卸载并重新挂载），在待确认期间起草 B
  ui.unmount();
  ui = view();
  expect(await screen.findByRole('button', { name: '核对原会话' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();

  const refreshedInput = await screen.findByRole('textbox');
  await act(async () => {
    fireEvent.change(refreshedInput, { target: { value: 'B：迟到回执后仍须保留的新草稿' } });
    fireEvent.blur(refreshedInput);
  });
  await waitFor(async () => expect((await remote()).draft.text).toBe('B：迟到回执后仍须保留的新草稿'));

  // 4. A 的迟到回执通过核对原会话到达（无重试发送），A 变为已发送，B 完整保留
  const reconcileBtn = await screen.findByRole('button', { name: '核对原会话' });
  await act(async () => { fireEvent.click(reconcileBtn); });
  await refresh();
  expect(await screen.findByText('已发送')).toBeInTheDocument();
  expect(screen.getByRole('textbox')).toHaveValue('B：迟到回执后仍须保留的新草稿');
  const after = await remote();
  expect(after.draft).toMatchObject({ text: 'B：迟到回执后仍须保留的新草稿', version: 3 });
  expect(after.messages.filter(m => m.mine)).toHaveLength(1);
  expect(after.messages.find(m => m.mine)).toMatchObject({ status: 'sent', text: 'A：中文输入法选词确认' });
  expect((await app.get('/v1/dev/mock/chat/conn_feishu/deliveries', mobile)).body.items).toHaveLength(1);
  ui.unmount();
});
