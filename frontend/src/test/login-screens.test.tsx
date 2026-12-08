import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionGate } from '../live/Session';
import { Appearance } from '../live/Settings';
import { LiveContext } from '../live/api';
import { APPEARANCE_KEY } from '../components/theme';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); delete document.documentElement.dataset.theme; });

const unauthenticated = () => Response.json({ error: { code: 'UNAUTHENTICATED', message: '登录' } }, { status: 401 });

it('auto-submits a complete 6-digit code once, with the unchanged login body', async () => {
  const logins: any[] = [];
  let authenticated = false;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/auth/session') return authenticated ? Response.json({ owner: { id: 'o1' } }) : unauthenticated();
    if (path === '/v1/auth/login') {
      const body = JSON.parse(String(init.body));
      logins.push(body);
      if (body.otp === '654321') { authenticated = true; return Response.json({}); }
      return Response.json({ error: { code: 'SECOND_FACTOR_REQUIRED', message: '手机验证码' } }, { status: 401 });
    }
    return unauthenticated();
  });
  render(<SessionGate><p>个人待办</p></SessionGate>);
  fireEvent.change(await screen.findByLabelText('账户密码'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  expect(await screen.findByRole('heading', { name: '输入验证码' })).toBeInTheDocument();
  const code = screen.getByLabelText('手机验证器的 6 位验证码');
  expect(code).toHaveAttribute('autocomplete', 'one-time-code');
  fireEvent.change(code, { target: { value: '65 43 21' } });
  expect(await screen.findByText('个人待办')).toBeInTheDocument();
  expect(logins).toEqual([
    { password: 'pw', deviceName: 'Stone House 浏览器', mode: 'cookie' },
    { password: 'pw', otp: '654321', deviceName: 'Stone House 浏览器', mode: 'cookie' },
  ]);
});

it('returns from the code step to the password step and clears the code', async () => {
  vi.stubGlobal('fetch', async (path: string) => path === '/v1/auth/login'
    ? Response.json({ error: { code: 'SECOND_FACTOR_REQUIRED', message: '手机验证码' } }, { status: 401 })
    : unauthenticated());
  render(<SessionGate><p>个人待办</p></SessionGate>);
  fireEvent.change(await screen.findByLabelText('账户密码'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  fireEvent.change(await screen.findByLabelText('手机验证器的 6 位验证码'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(screen.getByLabelText('账户密码')).toHaveValue('pw');
  expect(screen.queryByLabelText('手机验证器的 6 位验证码')).toBeNull();
});

it('shows a wrong password inline, keeps focus in the field and can reveal the password', async () => {
  vi.stubGlobal('fetch', async (path: string) => path === '/v1/auth/login'
    ? Response.json({ error: { code: 'INVALID_CREDENTIALS', message: '密码不正确' } }, { status: 401 })
    : unauthenticated());
  render(<SessionGate><p>个人待办</p></SessionGate>);
  const field = await screen.findByLabelText('账户密码');
  expect(field).toHaveAttribute('type', 'password');
  fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
  expect(field).toHaveAttribute('type', 'text');
  fireEvent.change(field, { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('密码不正确');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  await waitFor(() => expect(document.activeElement).toBe(field));
});

it('offers a reconnect when the workspace cannot be reached', async () => {
  let up = false;
  vi.stubGlobal('fetch', async () => { if (!up) throw new TypeError('offline'); return unauthenticated(); });
  render(<SessionGate><p>个人待办</p></SessionGate>);
  expect(await screen.findByRole('heading', { name: '暂时连不上工作台' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('网络中断');
  up = true;
  fireEvent.click(screen.getByRole('button', { name: '重新连接' }));
  expect(await screen.findByLabelText('账户密码')).toBeInTheDocument();
});

it('remembers the appearance so the login screen keeps the theme after signing out', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ appearance: 'dark', readerFontSize: 17 }));
  const view = render(<LiveContext value={{ ownerId: 'o1', localSimulation: false }}><Appearance /></LiveContext>);
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  expect(localStorage.getItem(APPEARANCE_KEY)).toBe('dark');
  act(() => view.unmount());
  expect(document.documentElement.dataset.theme).toBe('dark');
});

it('toggles light/dark appearance before signing in and persists it', async () => {
  vi.stubGlobal('fetch', async () => unauthenticated());
  render(<SessionGate><p>个人待办</p></SessionGate>);
  await screen.findByLabelText('账户密码');

  fireEvent.click(screen.getByRole('button', { name: '切换到深色外观' }));
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem(APPEARANCE_KEY)).toBe('dark');

  fireEvent.click(screen.getByRole('button', { name: '切换到浅色外观' }));
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light');
});

it('lets local simulation preview the password error shake and 6-cell code flow', async () => {
  let authenticated = false;
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/v1/auth/session') {
      return authenticated
        ? Response.json({ owner: { id: 'sim-1' } }, { headers: { 'x-stonehouse-mode': 'local-simulation' } })
        : Response.json({ error: { code: 'UNAUTHENTICATED', message: '登录' } }, { status: 401, headers: { 'x-stonehouse-mode': 'local-simulation' } });
    }
    if (path === '/v1/auth/login') {
      authenticated = true;
      return Response.json({});
    }
    return unauthenticated();
  });
  render(<SessionGate><p>个人待办</p></SessionGate>);
  fireEvent.click(await screen.findByRole('button', { name: '密码登录' }));
  const pw = await screen.findByLabelText('账户密码');
  fireEvent.change(pw, { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('密码不正确');

  fireEvent.change(pw, { target: { value: 'open-sesame' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  const otp = await screen.findByLabelText('手机验证器的 6 位验证码');
  fireEvent.change(otp, { target: { value: '246810' } });
  expect(await screen.findByText('个人待办')).toBeInTheDocument();
});
