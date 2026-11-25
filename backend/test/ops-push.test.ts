import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { sha256 } from '../src/platform/crypto.js';

const publicKey = () => createECDH('prime256v1').generateKeys().toString('base64url');
const endpoint = 'https://web.push.apple.com/abc123';
const device = { endpoint, keys: { p256dh: publicKey(), auth: randomBytes(16).toString('base64url') } };
afterEach(() => vi.unstubAllEnvs());

it('scopes registration to an MFA session and grants the tunnel only snapshot and conditional expiry', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD','1');
  vi.resetModules();
  const { loadConfig } = await import('../src/config.js');
  const { buildApp } = await import('../src/app.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const token = randomBytes(32).toString('base64url');
  const vapid = publicKey();
  const config = loadConfig({ NODE_ENV: 'production', LOG_LEVEL: 'silent', DATABASE_PATH: ':memory:', CREDENTIALS_KEY: randomBytes(32).toString('base64') },
    { domainTotp: 'A'.repeat(32), cookieSecure: false });
  let enabled = true;
  const service = await buildApp(config, { mail: new ProviderMailGateway(() => null), pushConfig: () => enabled ? { publicKey: vapid, tokenHash: sha256(token) } : null });
  const { app, ctx } = service;
  const session = randomUUID();
  const owner = { host: 'stonehousedesk.cn', authorization: 'Bearer '+session };
  const nonce = randomBytes(24).toString('base64url');
  const machine = { host: 'localhost:5175', authorization: 'Bearer '+token, 'x-monitor-challenge':nonce };
  const base = '/v1/ops/push/';
  const put = (body: typeof device, key = randomUUID()) => app.inject({ method:'PUT', url:base+'subscription', headers:{ ...owner, 'idempotency-key':key }, payload:body });
  const snapshot = () => app.inject({ method:'GET', url:base+'devices', headers:machine });
  const expire = (id: string) => app.inject({ method:'POST', url:base+'expired', headers:machine, payload:{ id } });
  try {
    ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('owner','test','unused',0)");
    ctx.db.run("INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('session','owner',?,'device','test',0,0,1)", [sha256(session)]);
    expect((await app.inject({ method:'GET', url:base+'config', headers:owner })).json()).toEqual({ enabled:true, publicKey:vapid });
    expect((await app.inject({ method:'GET', url:base+'config', headers:{ ...owner, authorization:'' } })).statusCode).toBe(401);
    expect((await app.inject({ method:'GET', url:base+'devices', headers:{ ...machine,host:owner.host } })).statusCode).toBe(404);
    expect((await app.inject({ method:'GET', url:base+'devices', headers:{ ...owner,host:machine.host } })).statusCode).toBe(401);
    expect((await app.inject({ method:'GET', url:'/v1/mail', headers:machine })).statusCode).toBe(401);
    expect((await app.inject({ method:'PUT', url:base+'subscription', headers:owner, payload:device })).statusCode).toBe(400);
    for (const bad of ['https://web.push.apple.com.evil.invalid/a','https://127.0.0.1/a','https://user@web.push.apple.com/a','https://web.push.apple.com:8080/a','https://web.push.apple.com/a#b']) {
      expect((await put({ ...device,endpoint:bad })).statusCode).toBe(400);
    }
    expect((await put({ ...device,keys:{ ...device.keys,p256dh:'bad' } })).statusCode).toBe(400);
    const key = randomUUID();
    expect((await put(device,key)).json()).toEqual({ registered:true });
    expect((await put(device,key)).headers['idempotent-replayed']).toBe('true');
    const first = (await snapshot()).json();
    expect(first.challenge).toBe(nonce);
    expect(first.devices).toHaveLength(1);
    expect(first.devices[0].subscription).toEqual(device);
    const stored = JSON.stringify(ctx.db.all('SELECT * FROM ops_push_devices'));
    expect(stored).not.toContain(device.endpoint);
    expect(stored).not.toContain(device.keys.auth);
    await put(device);
    expect((await snapshot()).json()).toEqual(first);
    const remove = (target = endpoint, host = owner.host) => app.inject({ method:'DELETE',url:base+'subscription',headers:{ ...owner,host,'idempotency-key':randomUUID() },payload:{ endpoint:target } });
    expect((await remove(endpoint,'localhost:5175')).statusCode).toBe(403);
    enabled = false;
    expect((await app.inject({ method:'GET',url:base+'config',headers:owner })).json()).toEqual({ enabled:false,publicKey:null });
    expect((await put(device)).statusCode).toBe(503);
    expect((await remove()).json()).toEqual({ registered:false });
    enabled = true;
    expect((await snapshot()).json().devices).toEqual([]);
    expect((await put(device)).statusCode).toBe(410);
    const neverRegistered = { ...device, endpoint:endpoint+'-out-of-order' };
    await remove(neverRegistered.endpoint);
    expect((await put(neverRegistered)).statusCode).toBe(410);
    const renewed = { ...device, endpoint:endpoint+'-fresh' };
    expect((await put(renewed)).statusCode).toBe(200);
    const second = (await snapshot()).json();
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.devices[0].id).not.toBe(first.devices[0].id);
    await expire(first.devices[0].id);
    expect((await snapshot()).json()).toEqual(second);
    expect((await expire(second.devices[0].id)).statusCode).toBe(200);
    expect((await snapshot()).json().devices).toEqual([]);
    expect((await put(renewed)).statusCode).toBe(410);
    await remove(renewed.endpoint);
    expect((await put(renewed)).statusCode).toBe(410);
  } finally { await service.close(); }
});

it('enforces expired route auth/idempotency, challenge format, and the 32-device cap', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.resetModules();
  const { loadConfig } = await import('../src/config.js');
  const { buildApp } = await import('../src/app.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const token = randomBytes(32).toString('base64url');
  const vapid = publicKey();
  const config = loadConfig(
    { NODE_ENV: 'production', LOG_LEVEL: 'silent', DATABASE_PATH: ':memory:', CREDENTIALS_KEY: randomBytes(32).toString('base64') },
    { domainTotp: 'A'.repeat(32), cookieSecure: false },
  );
  const service = await buildApp(config, {
    mail: new ProviderMailGateway(() => null),
    pushConfig: () => ({ publicKey: vapid, tokenHash: sha256(token) }),
  });
  const { app, ctx } = service;
  const session = randomUUID();
  const owner = { host: 'stonehousedesk.cn', authorization: 'Bearer ' + session };
  const nonce = randomBytes(24).toString('base64url');
  const machine = { host: 'localhost:5175', authorization: 'Bearer ' + token, 'x-monitor-challenge': nonce };
  const base = '/v1/ops/push/';
  const makeDevice = (suffix: string) => ({
    endpoint: `https://web.push.apple.com/device-${suffix}`,
    keys: { p256dh: publicKey(), auth: randomBytes(16).toString('base64url') },
  });
  try {
    ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('owner','test','unused',0)");
    ctx.db.run(
      "INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('session','owner',?,'device','test',0,0,1)",
      [sha256(session)],
    );
    // Challenge validation and machine auth boundaries on /devices and /expired
    expect((await app.inject({ method: 'GET', url: base + 'devices', headers: { host: 'localhost:5175', authorization: 'Bearer ' + token } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: base + 'devices', headers: { ...machine, 'x-monitor-challenge': 'short' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: base + 'expired', headers: { ...machine, host: owner.host }, payload: { id: randomUUID() } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: base + 'expired', headers: { host: 'localhost:5175', authorization: 'Bearer ' + randomBytes(32).toString('base64url') }, payload: { id: randomUUID() } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: base + 'expired', headers: machine, payload: { id: 'not-a-uuid' } })).statusCode).toBe(400);

    // Fill all 32 active device slots
    for (let i = 0; i < 32; i++) {
      const res = await app.inject({
        method: 'PUT',
        url: base + 'subscription',
        headers: { ...owner, 'idempotency-key': randomUUID() },
        payload: makeDevice(String(i)),
      });
      expect(res.statusCode).toBe(200);
    }
    const overflow = await app.inject({
      method: 'PUT',
      url: base + 'subscription',
      headers: { ...owner, 'idempotency-key': randomUUID() },
      payload: makeDevice('overflow'),
    });
    expect(overflow.statusCode).toBe(409);
    expect(overflow.json().error.code).toBe('PUSH_DEVICE_LIMIT');

    // Expiring one device is idempotent on repeat and frees a slot for a fresh device
    const before = (await app.inject({ method: 'GET', url: base + 'devices', headers: machine })).json();
    expect(before.devices).toHaveLength(32);
    const targetId = before.devices[0].id;
    expect((await app.inject({ method: 'POST', url: base + 'expired', headers: machine, payload: { id: targetId } })).statusCode).toBe(200);
    const afterFirstExpire = (await app.inject({ method: 'GET', url: base + 'devices', headers: machine })).json();
    expect(afterFirstExpire.devices).toHaveLength(31);
    expect(afterFirstExpire.revision).toBe(before.revision + 1);
    expect((await app.inject({ method: 'POST', url: base + 'expired', headers: machine, payload: { id: targetId } })).statusCode).toBe(200);
    const afterSecondExpire = (await app.inject({ method: 'GET', url: base + 'devices', headers: machine })).json();
    expect(afterSecondExpire.revision).toBe(afterFirstExpire.revision);

    const replacement = await app.inject({
      method: 'PUT',
      url: base + 'subscription',
      headers: { ...owner, 'idempotency-key': randomUUID() },
      payload: makeDevice('replacement'),
    });
    expect(replacement.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: base + 'devices', headers: machine })).json().devices).toHaveLength(32);
  } finally {
    await service.close();
  }
});
