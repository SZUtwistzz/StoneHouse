import { expect, it } from 'vitest';
import { makeApp } from './helpers.js';
import { createSession } from '../src/modules/auth/routes.js';
import { TOTP } from 'otpauth';

it('requires both factors for browser and device logins, rejects legacy sessions and code reuse', async () => {
  const totp = new TOTP({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' });
  const t = await makeApp({ devAutoLogin: false, ownerTotp: totp.secret.base32 });
  try {
    const owner = t.ctx.db.get<{id:string}>('SELECT id FROM owners')!;
    const old = createSession(t.ctx, owner.id, 'device', 'old');
    expect((await t.get('/v1/auth/session', {authorization: 'Bearer ' + old.token})).status).toBe(401);
    const login = (mode: string, otp?: string) => t.send('POST', '/v1/auth/login', {password:'stonehouse-demo',mode,deviceName:'test',otp});
    expect((await login('token')).status).toBe(401);
    expect((await login('cookie')).status).toBe(401);
    const token = totp.generate();
    const browser = await login('cookie', token);
    expect(browser.status).toBe(200);
    const cookie = String(browser.headers['set-cookie']).split(';')[0]!;
    expect((await t.get('/v1/auth/session', {cookie})).status).toBe(200);
    expect((await login('token', token)).status).toBe(401);
  } finally { await t.close(); }
});
