import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionGate } from '../live/Session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opens the workbench only after the phone verification step completes', async () => {
  let authenticated = false;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/auth/session' && authenticated) return Response.json({owner:{id:'test-owner'}});
    if (path === '/v1/auth/login') {
      const data = JSON.parse(String(init.body));
      expect(data.password).toBe('test password');
      if (data.otp === '123456') {
        authenticated = true;
        return Response.json({});
      }
      return Response.json({error:{code:'SECOND_FACTOR_REQUIRED', message:'手机验证码'}},{status:401});
    }
    return Response.json({error:{code:'UNAUTHENTICATED',message:'登录'}},{status:401});
  });
  render(<SessionGate><p>个人待办</p></SessionGate>);
  fireEvent.change(await screen.findByLabelText('账户密码'), {target:{value:'test password'}});
  fireEvent.click(screen.getByRole('button',{name:'登录'}));
  const code = await screen.findByLabelText('手机验证器的 6 位验证码');
  expect(screen.queryByText('个人待办')).toBeNull();
  fireEvent.change(code,{target:{value:'123456'}});
  fireEvent.click(screen.getByRole('button',{name:'登录'}));
  expect(await screen.findByText('个人待办')).toBeInTheDocument();
});
