import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { sha256 } from '../src/platform/crypto.js';
import { DEMO_PASSWORD } from '../src/scenarios/demo-1119.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe('Idempotency-Key', () => {
  it('requires a key on writes', async () => {
    t = await makeApp();
    const r = await t.app.inject({ method: 'POST', url: '/v1/connections/conn_changke/sync' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('replays the stored response for the same key and rejects a different body', async () => {
    t = await makeApp();
    const id = (await t.get('/v1/campus/assignments')).body.items[0].id;
    const h = { 'idempotency-key': 'same-key-123456' };
    const a = await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { reminderOffsetMinutes: 45 }, h);
    const b = await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { reminderOffsetMinutes: 45 }, h);
    expect(b.status).toBe(200);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body.personal.version).toBe(a.body.personal.version); // not applied twice
    const c = await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { reminderOffsetMinutes: 10 }, h);
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('Errors', () => {
  it('uses one envelope with request id', async () => {
    t = await makeApp();
    const r = await t.get('/v1/campus/assignments/asg_missing', { 'x-request-id': 'req-test-0001' });
    expect(r.status).toBe(404);
    expect(r.body.error).toMatchObject({ code: 'NOT_FOUND', retryable: false, requestId: 'req-test-0001', nextAction: { kind: 'none' } });
    expect(r.headers['x-request-id']).toBe('req-test-0001');
  });
  it('validates input', async () => {
    t = await makeApp();
    const r = await t.get('/v1/search?limit=999');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('Auth', () => {
  it('without dev bypass, requires a session; device tokens work and can be revoked', async () => {
    t = await makeApp({ devAutoLogin: false });
    expect((await t.get('/v1/today')).status).toBe(401);
    expect((await t.get('/v1/health')).status).toBe(200);

    const bad = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { password: 'nope', deviceName: 'x', mode: 'token' } });
    expect(bad.statusCode).toBe(401);

    const ok = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { password: DEMO_PASSWORD, deviceName: 'iPhone', mode: 'token' } });
    const { token, sessionId } = ok.json();
    const auth = { authorization: `Bearer ${token}` };
    expect((await t.get('/v1/today', auth)).status).toBe(200);
    expect((await t.get('/v1/auth/session', auth)).body.session).toMatchObject({ kind: 'device', deviceName: 'iPhone' });

    await t.app.inject({ method: 'DELETE', url: `/v1/auth/devices/${sessionId}`, headers: auth });
    expect((await t.get('/v1/today', auth)).status).toBe(401);
  });

  it('cookie login sets an httpOnly SameSite cookie', async () => {
    t = await makeApp({ devAutoLogin: false });
    const r = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { password: DEMO_PASSWORD, deviceName: 'Mac' } });
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/sh_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const me = await t.get('/v1/auth/session', { cookie: cookie.split(';')[0]! });
    expect(me.body.session.kind).toBe('cookie');
  });

  it('rate limits password guessing', async () => {
    t = await makeApp({ devAutoLogin: false });
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { password: 'x', deviceName: 'x' } })).statusCode;
    }
    expect(last).toBe(429);
  });
});

describe('Durability', () => {
  it('keeps data and recovers queued jobs across a restart', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dbPath = `${mkdtempSync(`${tmpdir()}/sh-`)}/db.sqlite`;
    t = await makeApp({}, { dbPath });
    await t.send('POST', '/v1/connections/conn_changke/reauthorize'); // enqueues a sync job, not run
    await t.close();

    t = await makeApp({}, { dbPath, seed: false });
    expect(await t.ctx.jobs.drain()).toBe(1);
    const list = await t.get('/v1/campus/assignments');
    expect(list.body.source.coverage.label).toBe('6/6 门课已同步');
  });
});

it('migrates a pre-existing course and one-time token receipt without losing IDs or exposing its raw token', () => {
  const db = new Db(':memory:');
  try {
    migrate(db, migrations.slice(0, 7));
    db.run("INSERT INTO owners (id,display_name,created_at) VALUES ('own','测试',0)");
    db.run("INSERT INTO terms VALUES ('term','own','期初','2026-08-31',18,1)");
    db.run("INSERT INTO courses (id, owner_id, term_id, name, name_key, short_name, origin, created_at, updated_at) VALUES ('crs','own','term','数学','数学','数学','manual',0,0)");
    db.run("INSERT INTO course_meetings VALUES ('meeting','own','crs',1,600,660,'A',2,12,'even','',NULL)");
    const token = 'shi_one_time_fixture';
    const scopes = ['homelab'];
    db.run('INSERT INTO ingest_tokens (id,owner_id,name,token_hash,scopes,created_at) VALUES (?,?,?,?,?,0)',
      ['agent', 'own', '测试', sha256(token), JSON.stringify(scopes)]);
    db.run('INSERT INTO idempotency_keys (owner_id,key,method,route,request_hash,status_code,response_body,created_at) VALUES (?,?,?,?,?,201,?,0)',
      ['own', 'old-action', 'POST', '/v1/ingest-tokens', 'request-hash', JSON.stringify({ id: 'agent', scopes, token })]);
    migrate(db, migrations);
    expect(db.get('SELECT id,week_from,week_to,parity,room FROM course_meetings')).toEqual({ id: 'meeting', week_from: 2, week_to: 12, parity: 'even', room: 'A' });
    expect(db.get('SELECT creation_key,token_hash FROM ingest_tokens')).toEqual({ creation_key: 'old-action', token_hash: sha256(token) });
    const replay = db.get<{ status_code: number; response_body: string }>('SELECT status_code,response_body FROM idempotency_keys')!;
    expect(replay.status_code).toBe(200);
    expect(JSON.parse(replay.response_body)).toEqual({ id: 'agent', scopes });
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
