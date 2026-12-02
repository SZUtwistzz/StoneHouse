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

it('fans out only to opted-in devices, fences lost leases, and records Apple acceptance once per task delivery', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD','1');
  vi.resetModules();
  const { loadConfig } = await import('../src/config.js');
  const { buildApp } = await import('../src/app.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const token = randomBytes(32).toString('base64url');
  const key = publicKey();
  const config = loadConfig({ NODE_ENV:'production', LOG_LEVEL:'silent', DATABASE_PATH:':memory:',
    CREDENTIALS_KEY:randomBytes(32).toString('base64') },{ domainTotp:'A'.repeat(32),cookieSecure:false });
  const service = await buildApp(config, { mail:new ProviderMailGateway(() => null),
    pushConfig:() => ({publicKey:key,tokenHash:sha256(token)}) });
  const { app,ctx } = service;
  const session = randomUUID();
  const owner = { host:'stonehousedesk.cn',authorization:'Bearer '+session };
  const machine = { host:'localhost:5175',authorization:'Bearer '+token };
  const challenge = randomBytes(24).toString('base64url');
  const root = '/v1/ops/push/';
  const call = (method:'PUT'|'DELETE'|'POST', path:string, headers:typeof owner, payload:Record<string, unknown>) =>
    app.inject({method,url:root+path,headers:{...headers,'idempotency-key':randomUUID()},payload});
  const claim = async () => {
    const response = await call('POST','assistant-claim',machine,{challenge,protocol:2});
    expect(response.statusCode).toBe(200);
    expect(response.json().challenge).toBe(challenge);
    return response.json().deliveries as Array<{id:string;lease:string;taskId:string;message:string;subscription:typeof device}>;
  };
  const second = {...device,endpoint:endpoint+'-other'};
  try {
    ctx.clock.pin(Date.parse('2026-12-03T13:40:00+08:00'));
    ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('owner','test','unused',0)");
    ctx.db.run("INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('session','owner',?,'device','test',0,0,1)",[sha256(session)]);
    const delegated = await app.inject({method:'POST',url:'/v1/assistant/tasks',headers:{...owner,'idempotency-key':randomUUID()},
      payload:{title:'测试委托',instruction:'整理课程资料'}});
    expect(delegated.statusCode).toBe(201);
    const taskId = delegated.json().taskId;
    const publish = (id:string, message:string) => ctx.db.run(
      'INSERT INTO personal_agent_outbox(id,owner_id,task_id,message,created_at) VALUES(?,?,?,?,?)',[id,'owner',taskId,message,ctx.clock.now()]);
    const deliveredAt = (id:string) => ctx.db.get<{delivered_at:number|null}>('SELECT delivered_at FROM personal_agent_outbox WHERE id=?',[id])!.delivered_at;
    expect((await call('PUT','subscription',owner,device)).statusCode).toBe(200);
    publish('before-consent','原待办的成果已修订。');
    expect((await call('POST','assistant-claim',{...machine,host:owner.host},{challenge})).statusCode).toBe(404);
    expect((await call('POST','assistant-receipt',{...machine,host:owner.host},{id:'a'.repeat(32),lease:randomUUID(),status:201})).statusCode).toBe(404);
    expect((await call('POST','assistant-claim',{...owner,host:machine.host},{challenge})).statusCode).toBe(401);
    expect((await call('PUT','assistant-subscription',machine,device)).statusCode).toBe(401);
    expect(await claim()).toEqual([]);
    expect((await call('PUT','assistant-subscription',owner,device)).statusCode).toBe(200);
    expect((await call('PUT','assistant-subscription',owner,second)).statusCode).toBe(200);
    expect(await claim()).toEqual([]); // Never send prior events to a newly enrolled device.
    const snapshot = await app.inject({method:'GET',url:root+'devices',headers:{...machine,'x-monitor-challenge':challenge}});
    expect(snapshot.json().devices.map((d:{subscription:typeof device})=>d.subscription.endpoint)).toEqual([device.endpoint]);
    publish('revision','原待办的成果已修订。');
    const first = await claim();
    expect(first).toHaveLength(2);
    expect(first.every(j => j.taskId === taskId && j.message === '原待办的成果已修订。')).toBe(true);
    expect(await claim()).toEqual([]);
    const one = first.find(j=>j.subscription.endpoint===device.endpoint)!;
    const two = first.find(j=>j.subscription.endpoint===second.endpoint)!;
    const receipt = (job:typeof one,status:number) => call('POST','assistant-receipt',machine,{id:job.id,lease:job.lease,status});
    const opened = (task: string, delivery: string, authorization=owner.authorization) => app.inject({method:'POST',
      url:'/v1/assistant/tasks/'+task+'/notification-opened',headers:{...owner,authorization},payload:{deliveryId:delivery}});
    const openTime = () => ctx.db.get<{opened_at:number}>('SELECT opened_at FROM ops_assistant_deliveries WHERE id=?',[one.id])!.opened_at;
    expect((await opened('different_task',one.id)).statusCode).toBe(404);
    expect((await opened(taskId,one.id,'Bearer '+token)).statusCode).toBe(401);
    const otherSession = randomUUID();
    ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('other','test','unused',0)");
    ctx.db.run("INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('other-session','other',?,'device','test',0,0,1)",[sha256(otherSession)]);
    expect((await opened(taskId,one.id,'Bearer '+otherSession)).statusCode).toBe(404);
    expect(openTime()).toBeNull();
    expect((await opened(taskId,one.id)).json()).toEqual({recorded:true});
    const originalOpen = openTime();
    expect(originalOpen).toBeGreaterThan(0);
    expect(await opened(taskId,one.id).then(r=>r.statusCode)).toBe(200);
    expect(openTime()).toBe(originalOpen);
    expect(deliveredAt('revision')).toBeNull(); // Phone may arrive before the Apple receipt reaches Singapore.
    await receipt(one,201);
    expect(deliveredAt('revision')).toBeNull();
    ctx.db.run('UPDATE ops_assistant_deliveries SET lease_until=0 WHERE id=?',[two.id]);
    const [replay] = await claim();
    expect(replay!.id).toBe(two.id);
    expect(replay!.lease).not.toBe(two.lease);
    await receipt(two,201); // This worker lost the lease.
    expect(deliveredAt('revision')).toBeNull();
    await receipt(replay!,429);
    expect(await claim()).toEqual([]);
    ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0 WHERE id=?',[two.id]);
    const [retry] = await claim();
    await receipt(retry!,201);
    expect(deliveredAt('revision')).toBeGreaterThan(0);
    expect(deliveredAt('before-consent')).toBeNull();
    expect((await call('POST','assistant-subscription',owner,{endpoint})).json()).toMatchObject({outage:true,assistant:true,lastAcceptedAt:expect.any(Number)});
    expect((await call('DELETE','assistant-subscription',owner,{endpoint})).json()).toEqual({registered:false,keepSubscription:true});
    expect((await call('PUT','assistant-subscription',owner,device)).statusCode).toBe(410);
    const state = (await call('POST','assistant-subscription',owner,{endpoint})).json();
    expect((await call('PUT','assistant-subscription',owner,{...device,reactivate:state.assistantRevision})).statusCode).toBe(200);
    expect((await call('DELETE','subscription',owner,{endpoint})).json()).toEqual({registered:false,keepSubscription:true});
    publish('third','arbitrary private task title');
    const latest = await claim();
    expect(latest.map(j=>j.message)).toEqual(['打开待办查看更新。','打开待办查看更新。']);
    await receipt(latest.find(j=>j.subscription.endpoint===second.endpoint)!,410);
    const expired = (await call('POST','assistant-subscription',owner,{endpoint:second.endpoint})).json();
    expect(expired.assistant).toBe(false);
    expect((await call('DELETE','assistant-subscription',owner,{endpoint})).json()).toEqual({registered:false});
    expect(await claim()).toEqual([]);
    expect(deliveredAt('third')).toBeNull();
    // A late genuine success for the last leased submission survives opting out, without reviving consent.
    await receipt(latest.find(j=>j.subscription.endpoint===device.endpoint)!,201);
    expect(deliveredAt('third')).toBeGreaterThan(0);
    expect((await call('POST','assistant-subscription',owner,{endpoint})).json().assistant).toBe(false);
  } finally { await service.close(); }
});

it('limits laboratory phone consent to its exact HTTPS origin and an already MFA-verified owner', async () => {
  vi.resetModules();
  const { loadConfig } = await import('../src/config.js');
  const { buildApp } = await import('../src/app.js');
  const token = randomBytes(32).toString('base64url'), pub = publicKey();
  const origin = 'https://phone-fixture.example.test';
  const config = loadConfig({ NODE_ENV:'test',LOG_LEVEL:'silent',DATABASE_PATH:':memory:',CREDENTIALS_KEY:randomBytes(32).toString('base64') },
    { ownerTotp:'A'.repeat(32),devAutoLogin:false,devRoutesEnabled:false,cookieSecure:true,demoClockMs:null });
  const service = await buildApp(config,{ assistantLabOrigin:origin,pushConfig:()=>({publicKey:pub,tokenHash:sha256(token)}) });
  const { app,ctx } = service;
  try {
    const address = new URL(origin).host;
    const session = randomUUID();
    ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('owner','test','unused',0)");
    ctx.db.run("INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('session','owner',?,'cookie','test',0,0,0)",[sha256(session)]);
    const headers = {host:address,cookie:'sh_session='+session,origin};
    const url='/v1/ops/push/assistant-subscription';
    const subscribe = (host: string, from: string) => app.inject({method:'PUT',url,headers:{...headers,host,origin:from,'idempotency-key':randomUUID()},payload:device});
    expect((await subscribe(address,origin)).statusCode).toBe(401);
    ctx.db.run("UPDATE sessions SET second_factor_verified=1 WHERE id='session'");
    expect((await subscribe(address,origin)).statusCode).toBe(200);
    expect((await subscribe('unrelated.example.test','https://unrelated.example.test')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await subscribe(address,'https://unrelated.example.test')).statusCode).toBeGreaterThanOrEqual(400);
    const privateOnly=await app.inject({method:'POST',url:'/v1/ops/push/assistant-claim',
      headers:{host:address,authorization:'Bearer '+token},payload:{challenge:randomBytes(24).toString('base64url')}});
    expect(privateOnly.statusCode).toBe(404);
  } finally { await service.close(); }
});
