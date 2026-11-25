import assert from 'node:assert/strict';
import { test } from 'vitest';
import { get } from 'node:http';
import { Secret, TOTP } from 'otpauth';
import { startEnrollment } from '../scripts/enroll-authenticator-web.js';

test('only the correct localhost request and current phone code can install a seed', async () => {
  const seed = new Secret({ size: 20 });
  const clock = Date.now();
  let now = clock;
  let installed = 0;
  let stored = false;
  const run = await startEnrollment({
    secret: seed, now: () => now,
    preflight: async () => stored ? 'existing' : 'ready',
    install: async bytes => {
      installed++;
      stored = bytes.equals(Buffer.from(seed.base32, 'ascii'));
      return stored ? 'written' : 'failed';
    },
  });
  try {
    const origin = new URL(run.url).origin;
    const page = await fetch(run.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('referrer-policy'), 'same-origin');
    const html = await page.text();
    assert.ok(html.includes('data:image/png;base64,'));
    assert.ok(html.includes('手动输入密钥'));
    assert.ok(html.includes('Microsoft Authenticator'));
    assert.ok(html.includes('Google Authenticator'));
    assert.ok(html.includes('页面有效至本机时间'));
    const csrf = html.match(/name="csrf" value="([a-f0-9]+)"/)?.[1];
    assert.ok(csrf);
    const submit = (otp: string, extra: Record<string, string> = {}) => fetch(run.url, {
      method: 'POST', headers: { origin, ...extra },
      body: new URLSearchParams({ csrf, otp }),
    });
    assert.equal((await fetch(origin + '/wrong')).status, 404);
    const badHost = await new Promise((resolve, reject) => {
      get(run.url, { headers: { host: 'external.invalid' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(badHost, 403);
    assert.equal((await submit('123456', { origin: 'https://example.invalid' })).status, 403);
    assert.equal((await fetch(run.url, { method: 'POST', headers: { origin }, body: new URLSearchParams({ csrf: 'bad', otp: '123456' }) })).status, 403);
    const correct = new TOTP({ secret: seed }).generate({ timestamp: clock });
    assert.equal((await submit('wrong')).status, 400);
    assert.equal((await submit(correct)).status, 429);
    now += 1300;
    const result = await submit(correct);
    assert.equal(result.status, 200);
    assert.ok((await result.text()).includes('已绑定'));
    assert.equal(installed, 1);
    assert.equal(stored, true);
    assert.ok(seed.bytes.every(byte => byte === 0));
    await assert.rejects(fetch(run.url));
  } finally {
    run.stop();
  }
});

test('recognizes an existing enrollment before listening or attempting an install', async () => {
  await assert.rejects(() => startEnrollment({ preflight: async () => 'existing', install: async () => { throw Error('unexpected install'); } }), /已经绑定/);
});

test('expires and clears the local seed without writing', async () => {
  const seed = new Secret({ size: 20 });
  let writes = 0;
  const run = await startEnrollment({ secret: seed, lifetime: 30, preflight: async () => 'ready', install: async () => { writes++; return 'written'; } });
  await new Promise(resolve => setTimeout(resolve, 60));
  await assert.rejects(fetch(run.url));
  assert.ok(seed.bytes.every(byte => byte === 0));
  assert.equal(writes, 0);
});
