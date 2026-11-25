import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionGate } from './Session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('guides the owner through private first-use setup and opens normal login after initialization', async () => {
  let configured = false;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({error: configured
    ? {code:'UNAUTHENTICATED',message:'需要登录'}
    : {code:'MAIL_OWNER_SETUP_REQUIRED',message:'需要设置工作台密码'}}), {status:configured?401:409})));
  render(<SessionGate><span>账户内容</span></SessionGate>);
  expect(await screen.findByRole('heading',{name:'设置本机工作台密码'})).toBeInTheDocument();
  expect(screen.getByText('npm --prefix backend run mail:setup')).toBeInTheDocument();
  configured = true;
  fireEvent.click(screen.getByRole('button',{name:'已设置密码，继续登录'}));
  expect(await screen.findByLabelText('账户密码')).toBeInTheDocument();
});
