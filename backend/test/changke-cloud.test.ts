import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { maintainChangke } from '../src/modules/campus/changke.js';
import { createSession } from '../src/modules/auth/routes.js';

const root = '/v1/campus/changke';
const credentials = { account: 'synthetic-student', password: 'synthetic-private-password' };
const fixture = {
  externalId: 'a1', externalCourseId: 'c1', courseName: '样例课', title: '样例作业', description: '', deadlineAt: 1800000000000,
  deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/1/learning-activity/1'
};
const snapshot = { status: 'ok', courses: [{ externalCourseId: 'c1', name: '样例课', assignments: [fixture] }, { externalCourseId: 'c2', name: '零作业课', assignments: [] }] };
const browser = { sync: vi.fn(), reset: vi.fn(), viewer: vi.fn(), status: vi.fn() };
let t: BuiltApp, owner: string, other: string;
const cfg = () => loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, { databasePath: ':memory:', credentialsKey: randomBytes(32), devAutoLogin: false, devRoutesEnabled: false });
const request = async (method: 'GET' | 'POST' | 'PUT', url: string, body?: object, who = owner) => {
  const r = await t.app.inject({ method, url, payload: body, headers: { authorization: 'Bearer ' + who, 'idempotency-key': randomUUID() } });
  return { code: r.statusCode, body: r.json() };
};
const connect = () => request('POST', root + '/connect', credentials);
const state = async () => (await request('GET', root)).body;
const connection = async () => (await request('GET', '/v1/campus/sources')).body.lms.id;
const advance = () => {
  const later = Date.now() + 181 * 60000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
};
beforeEach(async () => {
  browser.sync.mockReset().mockResolvedValue(snapshot);
  browser.status.mockReset().mockResolvedValue('needs_verification');
  browser.reset.mockReset().mockResolvedValue(undefined);
  browser.viewer.mockReset().mockResolvedValue('view9AbC');
  t = await buildApp(cfg(), { changke: { browser, intervalMinutes: 180 } });
  t.ctx.db.run("INSERT INTO owners (id,display_name,created_at) VALUES ('owner','本人',1),('other','其他',2)");
  owner = createSession(t.ctx, 'owner', 'device', '测试').token;
  other = createSession(t.ctx, 'other', 'device', '测试').token;
});
afterEach(async () => { await t.close(); vi.restoreAllMocks(); });

it('requires the primary owner, encrypts credentials, queues one bounded read and imports the full course roster', async () => {
  expect((await request('GET', root, undefined, '')).code).toBe(401);
  expect((await request('POST', root + '/connect', credentials, other)).code).toBe(403);
  expect((await connect()).body).toMatchObject({ enabled: true, status: 'pending', connected: true, intervalMinutes: 180 });
  expect((await request('POST', root + '/connect', { ...credentials, account: 'other-student' })).code).toBe(409);
  const row = t.ctx.db.get<{ credentials_enc: string }>("SELECT * FROM connections WHERE provider='changke'")!;
  expect(JSON.stringify(row)).not.toContain(credentials.account);
  expect(JSON.parse(t.ctx.secrets.open(row.credentials_enc))).toEqual(credentials);
  const id = await connection();
  await request('POST', `/v1/connections/${id}/sync`);
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).toHaveBeenCalledTimes(1);
  expect(browser.sync.mock.calls[0]![0]).toMatchObject(credentials);
  expect(await state()).toMatchObject({ status: 'ok', lastSuccessAt: expect.any(String) });
  expect((await request('GET', root + '/courses')).body.items.map((c: any) => c.name)).toEqual(expect.arrayContaining(['样例课', '零作业课']));
  expect((await request('GET', '/v1/campus/assignments')).body.items[0]).toMatchObject({ title: '样例作业', provenance: { demo: false }, platformStatus: 'pending' });
  await request('POST', `/v1/connections/${id}/sync`);
  await connect();
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).toHaveBeenCalledTimes(1);
  advance(); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).toHaveBeenCalledTimes(2);
});

it('holds rejected credentials across scheduled and manual attempts until changed, keeps the last good cache', async () => {
  await connect(); await t.ctx.jobs.drain({ asOf: Date.now() });
  browser.sync.mockResolvedValue({ status: 'credentials_rejected' });
  advance(); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(await state()).toMatchObject({status:'credentials_rejected',nextReadAt:null});
  const count = browser.sync.mock.calls.length;
  advance(); await connect();
  await request('POST', `/v1/connections/${await connection()}/sync`); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).toHaveBeenCalledTimes(count);
  expect((await request('GET', '/v1/campus/assignments')).body.items[0].provenance.freshness).toBe('cached');
  browser.sync.mockResolvedValue(snapshot);
  await request('POST', root + '/connect', { ...credentials, password: 'changed-synthetic-secret' }); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect((await state()).status).toBe('ok');
});

it('keeps viewer access private and out of the idempotency log', async () => {
  browser.sync.mockResolvedValue({ status: 'needs_verification' });
  await connect(); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect((await request('POST', root + '/verify', {}, other)).code).toBe(403);
  const result = await request('POST', root + '/verify', {});
  expect(result.code).toBe(200);
  const url = new URL(result.body.url);
  expect([url.hostname, url.port, url.pathname]).toEqual(['127.0.0.1', '5177', '/vnc.html']);
  expect(url.hash).toContain('password=view9AbC');
  const receipts = t.ctx.db.all('SELECT * FROM idempotency_keys');
  expect(JSON.stringify(receipts)).not.toContain('view9AbC');
});

it('revokes reads in flight and preserves the minimum interval across reset and reconnection', async () => {
  let finish!: (value: unknown) => void;
  browser.sync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await connect();
  const running = t.ctx.jobs.runOnce();
  await vi.waitFor(() => expect(browser.sync).toHaveBeenCalledOnce());
  expect((await request('POST', root + '/disconnect')).body).toMatchObject({ connected: false, status: 'unconfigured' });
  expect(browser.reset).toHaveBeenCalled();
  finish(snapshot); await running;
  expect((await request('GET', '/v1/campus/assignments')).body.items).toHaveLength(0);
  await request('POST', root + '/connect', { ...credentials, account: 'second-synthetic-student' });
  await t.ctx.jobs.drain({ asOf: Date.now() }); expect(browser.sync).toHaveBeenCalledTimes(1);
  advance(); await t.ctx.jobs.drain({ asOf: Date.now() }); expect(browser.sync).toHaveBeenCalledTimes(2);
});

it('leaves cleanup retryable when the browser is busy, blocks new accounts until the cookie session is gone', async () => {
  await connect();
  browser.reset.mockRejectedValueOnce(new Error('busy'));
  expect((await request('POST', root + '/disconnect')).code).toBe(503);
  expect(await state()).toMatchObject({ connected: false, status: 'unavailable' });
  expect((await connect()).code).toBe(409);
  expect((await request('POST', root + '/disconnect')).body).toMatchObject({ connected: false, status: 'unconfigured' });
  expect((await connect()).code).toBe(200);
});

it('clears the worker refusal latch before reauthorizing a changed password', async () => {
  browser.sync.mockResolvedValue({ status: 'credentials_rejected' });
  await connect(); await t.ctx.jobs.drain({ asOf: Date.now() });
  browser.reset.mockClear();
  advance(); await request('POST', root + '/connect', { ...credentials, password: 'synthetic-new' });
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.reset).toHaveBeenCalledOnce();
  expect(browser.reset.mock.invocationCallOrder[0]).toBeLessThan(browser.sync.mock.invocationCallOrder[1]!);
});

it('keeps course/assignment collections authoritative and preserves flags on temporarily failed courses', async () => {
  await connect(); await t.ctx.jobs.drain({ asOf: Date.now() });
  const getAssignments = async () => (await request('GET', '/v1/campus/assignments')).body.items;
  const id = (await getAssignments())[0].id;
  const r = await t.app.inject({ method: 'PUT', url: '/v1/campus/assignments/' + id + '/personal', headers: { authorization: 'Bearer ' + owner, 'idempotency-key': randomUUID() }, payload: { handled: true } });
  expect(r.statusCode).toBe(200);
  advance(); browser.sync.mockResolvedValue({ status: 'ok', courses: [{ externalCourseId: 'c1', name: '样例课', assignments: null }, { externalCourseId: 'c2', name: '零作业课', assignments: [] }] });
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(await getAssignments()).toMatchObject([{ id, provenance: { freshness: 'cached' }, personal: { handled: true } }]);
  expect((await request('GET', '/v1/campus/sources')).body.lms.coverage).toMatchObject({ total: 2, ok: 1 });
  advance(); browser.sync.mockResolvedValue({ status: 'ok', courses: [] }); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(await getAssignments()).toHaveLength(0);
  expect((await request('GET', root + '/courses')).body.items).toHaveLength(0);
  expect((await request('GET', '/v1/campus/assignments/' + id)).body.personal.handled).toBe(true);
  expect((await state()).status).toBe('ok');
});

it('honors the rollout watermark before scheduling the first read', async () => {
  await t.close();
  const notBefore = Math.ceil(Date.now() / 1000) * 1000 + 120 * 60000;
  t = await buildApp(cfg(), { changke: { browser, intervalMinutes: 180, notBefore } });
  t.ctx.db.run("INSERT INTO owners (id,display_name,created_at) VALUES ('owner','本人',1)");
  owner = createSession(t.ctx, 'owner', 'device', '测试').token;
  const enrollment = await connect();
  expect(Date.parse(enrollment.body.nextReadAt)).toBe(notBefore);
  expect((await state()).nextReadAt).toBe(enrollment.body.nextReadAt);
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).not.toHaveBeenCalled();
  vi.spyOn(Date, 'now').mockReturnValue(notBefore);
  await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(browser.sync).toHaveBeenCalledOnce();
  expect(Date.parse((await state()).nextReadAt)).toBe(notBefore + 180 * 60_000);
  expect((await request('POST',root+'/disconnect')).body.nextReadAt).toBeNull();
  expect((await state()).nextReadAt).toBeNull();
});

it('completes an interrupted browser cleanup through the durable queue without reading the source', async () => {
  await connect();
  browser.reset.mockRejectedValueOnce(new Error('busy'));
  expect((await request('POST', root + '/disconnect')).code).toBe(503);
  advance(); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect(await state()).toMatchObject({ connected: false, status: 'unconfigured' });
  expect(browser.sync).not.toHaveBeenCalled();
});

it('does not surface an archived source assignment as a current search result', async () => {
  await connect(); await t.ctx.jobs.drain({ asOf: Date.now() });
  const url = '/v1/search?types=assignment&q=' + encodeURIComponent('样例作业');
  expect((await request('GET', url)).body.total).toBe(1);
  advance(); browser.sync.mockResolvedValue({ status: 'ok', courses: [] }); await t.ctx.jobs.drain({ asOf: Date.now() });
  expect((await request('GET', url)).body.total).toBe(0);
});

it('resumes one scheduled job after restart on the encrypted-workspace database', async () => {
  await t.close();
  const { mkdtemp, rm } = await import('node:fs/promises');
  const directory = await mkdtemp('/tmp/stone-szu-backend-');
  const config = { ...cfg(), databasePath: directory + '/test.db' };
  const deps = { changke: { browser, intervalMinutes: 180 } };
  try {
    t = await buildApp(config, deps);
    t.ctx.db.run("INSERT INTO owners (id,display_name,created_at) VALUES ('owner','本人',1)");
    owner = createSession(t.ctx, 'owner', 'device', '测试').token;
    await connect(); await t.ctx.jobs.drain({ asOf: Date.now() }); await t.close();
    t = await buildApp(config, deps);
    expect((await state()).status).toBe('ok');
    await connect(); await request('POST', '/v1/connections/' + (await connection()) + '/sync');
    await t.ctx.jobs.drain({ asOf: Date.now() }); expect(browser.sync).toHaveBeenCalledTimes(1);
    advance(); await t.ctx.jobs.drain({ asOf: Date.now() }); expect(browser.sync).toHaveBeenCalledTimes(2);
  } finally {
    await t.close();
    await rm(directory, { force: true, recursive: true });
    t = await buildApp(cfg());
  }
});

it('observes MFA approval in the existing browser without importing or advancing the allowed course read', async () => {
  await connect(); await t.ctx.jobs.drain({asOf:Date.now()});
  const cache = (await request('GET','/v1/campus/assignments')).body.items;
  const success = (await state()).lastSuccessAt;
  advance(); browser.sync.mockResolvedValueOnce({status:'needs_verification'});
  await t.ctx.jobs.drain({asOf:Date.now()});
  const waiting = await state();
  expect(waiting.status).toBe('needs_verification');
  expect(browser.status).not.toHaveBeenCalled();
  browser.status.mockResolvedValue('ok');
  maintainChangke(t.ctx);
  await t.ctx.jobs.drain({asOf:Date.now()});
  expect(browser.status).toHaveBeenCalledOnce();
  expect(await state()).toMatchObject({status:'pending',lastSuccessAt:success,nextReadAt:waiting.nextReadAt});
  expect((await request('GET','/v1/campus/assignments')).body.items[0].id).toBe(cache[0].id);
  expect(browser.sync).toHaveBeenCalledTimes(2);
  advance(); await t.ctx.jobs.drain({asOf:Date.now()});
  expect(browser.sync).toHaveBeenLastCalledWith(credentials,true);
  expect((await state()).status).toBe('ok');
});

it('immediately schedules the first course read after initial MFA verification instead of waiting 180 minutes', async () => {
  const t0 = Date.parse('2026-11-26T15:56:46+08:00');
  const tVerify = Date.parse('2026-11-26T15:58:30+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);
  browser.sync.mockResolvedValueOnce({ status: 'needs_verification' });
  await connect();
  await t.ctx.jobs.drain({ asOf: t0 });
  expect(await state()).toMatchObject({ status: 'needs_verification', lastSuccessAt: null });

  nowSpy.mockReturnValue(tVerify);
  browser.status.mockResolvedValueOnce('ok');
  browser.sync.mockResolvedValueOnce(snapshot);
  maintainChangke(t.ctx);
  await t.ctx.jobs.drain({ asOf: tVerify });
  expect(browser.status).toHaveBeenCalledOnce();
  expect(browser.sync).toHaveBeenCalledTimes(2);
  expect(await state()).toMatchObject({
    status: 'ok',
    lastSuccessAt: '2026-11-26T15:58:30+08:00',
    nextReadAt: '2026-11-26T18:58:30+08:00',
    retryAvailableAt: null,
  });
});

it('exposes non-PII diagnostic failure reasons, enforces manual retry cooldown, and records home-todo warnings on ok sync', async () => {
  const t0 = Date.parse('2026-11-26T18:56:55+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);
  browser.sync.mockResolvedValueOnce({ status: 'unavailable', reason: 'filter_failed' });
  await connect();
  await t.ctx.jobs.drain({ asOf: t0 });
  expect(await state()).toMatchObject({
    status: 'unavailable',
    lastErrorCode: 'SZU_FILTER_FAILED',
    lastNote: expect.stringContaining('课程筛选'),
    retryAvailableAt: '2026-11-26T19:06:55+08:00',
  });

  // Retrying within the 10-minute cooldown is rejected.
  nowSpy.mockReturnValue(t0 + 5 * 60_000);
  const early = await request('POST', root + '/retry');
  expect(early.code).toBe(409);
  expect(early.body.error.code).toBe('SZU_RETRY_COOLDOWN');
  expect(browser.sync).toHaveBeenCalledTimes(1);

  // Retrying after 10 minutes runs immediately and surfaces warning notes without failing the sync.
  nowSpy.mockReturnValue(t0 + 11 * 60_000);
  browser.sync.mockResolvedValueOnce({ ...snapshot, warnings: ['home_todos_partial'] });
  const retried = await request('POST', root + '/retry');
  expect(retried.code).toBe(200);
  expect(retried.body.status).toBe('pending');
  await t.ctx.jobs.drain({ asOf: t0 + 11 * 60_000 });
  expect(browser.sync).toHaveBeenCalledTimes(2);
  expect(await state()).toMatchObject({
    status: 'ok',
    lastErrorCode: null,
    lastNote: expect.stringContaining('部分首页待办'),
    retryAvailableAt: null,
  });

  // Retry is rejected once healthy so it cannot bypass the 180-minute cadence.
  const healthyRetry = await request('POST', root + '/retry');
  expect(healthyRetry.code).toBe(409);
  expect(healthyRetry.body.error.code).toBe('SZU_RETRY_NOT_NEEDED');
});

it('keeps canRead true during transient unavailable errors, caps backoff below 24h, and clears canRead on auth failure', async () => {
  const t0 = Date.parse('2026-11-26T09:00:00+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);
  await connect();
  await t.ctx.jobs.drain({ asOf: t0 });
  const connId = await connection();
  expect((await request('GET', `/v1/connections/${connId}`)).body).toMatchObject({ status: 'ok', canRead: true });

  // Failure #1: transient error keeps canRead=true and schedules next attempt in 180 min.
  const t1 = t0 + 180 * 60_000;
  nowSpy.mockReturnValue(t1);
  browser.sync.mockResolvedValueOnce({ status: 'unavailable', reason: 'page_timeout' });
  await t.ctx.jobs.drain({ asOf: t1 });
  expect((await request('GET', `/v1/connections/${connId}`)).body).toMatchObject({
    status: 'error',
    canRead: true,
    lastErrorCode: 'SZU_PAGE_TIMEOUT',
  });
  expect(Date.parse((await state()).nextReadAt)).toBe(t1 + 180 * 60_000);

  // Failure #2 and #3: backoff caps at 2x interval (360 min = 6h), never 24h.
  const t2 = t1 + 180 * 60_000;
  nowSpy.mockReturnValue(t2);
  browser.sync.mockResolvedValueOnce({ status: 'unavailable', reason: 'scrape_failed' });
  await t.ctx.jobs.drain({ asOf: t2 });
  expect(Date.parse((await state()).nextReadAt)).toBe(t2 + 360 * 60_000);

  const t3 = t2 + 360 * 60_000;
  nowSpy.mockReturnValue(t3);
  browser.sync.mockResolvedValueOnce({ status: 'unavailable', reason: 'scrape_failed' });
  await t.ctx.jobs.drain({ asOf: t3 });
  expect(Date.parse((await state()).nextReadAt)).toBe(t3 + 360 * 60_000);
  expect((await request('GET', `/v1/connections/${connId}`)).body).toMatchObject({ status: 'error', canRead: true });

  // Auth interruption (needs_verification) genuinely revokes canRead until re-verified.
  const t4 = t3 + 360 * 60_000;
  nowSpy.mockReturnValue(t4);
  browser.sync.mockResolvedValueOnce({ status: 'needs_verification' });
  await t.ctx.jobs.drain({ asOf: t4 });
  expect((await request('GET', `/v1/connections/${connId}`)).body).toMatchObject({
    status: 'needs_reauth',
    canRead: false,
    lastErrorCode: 'SZU_NEEDS_VERIFICATION',
  });
});

it('stops scheduled reads when the passive browser check sees an explicit rejection', async () => {
  browser.sync.mockResolvedValue({status:'needs_verification'});
  await connect(); await t.ctx.jobs.drain({asOf:Date.now()});
  browser.status.mockResolvedValue('credentials_rejected');
  maintainChangke(t.ctx); await t.ctx.jobs.drain({asOf:Date.now()});
  expect(await state()).toMatchObject({status:'credentials_rejected',nextReadAt:null});
  advance(); maintainChangke(t.ctx); await t.ctx.jobs.drain({asOf:Date.now()});
  expect(browser.sync).toHaveBeenCalledOnce();
  expect(browser.status).toHaveBeenCalledOnce();
});

it('discards a late MFA observation after the owner has disconnected', async () => {
  browser.sync.mockResolvedValue({status:'needs_verification'});
  await connect(); await t.ctx.jobs.drain({asOf:Date.now()});
  let approve!: (result:string) => void;
  browser.status.mockImplementationOnce(() => new Promise(resolve => { approve = resolve; }));
  maintainChangke(t.ctx);
  const observing = t.ctx.jobs.runOnce();
  await vi.waitFor(() => expect(browser.status).toHaveBeenCalledOnce());
  await request('POST',root+'/disconnect');
  approve('ok'); await observing;
  expect(await state()).toMatchObject({status:'unconfigured',connected:false,nextReadAt:null});
});

it('coalesces pending verification checks and keeps the challenge on a temporary socket failure', async () => {
  browser.sync.mockResolvedValue({status:'needs_verification'});
  await connect(); await t.ctx.jobs.drain({asOf:Date.now()});
  const before = await state();
  browser.status.mockRejectedValueOnce(new Error('socket unavailable'));
  maintainChangke(t.ctx); maintainChangke(t.ctx);
  await t.ctx.jobs.drain({asOf:Date.now()});
  await state(); await state();
  maintainChangke(t.ctx); await t.ctx.jobs.drain({asOf:Date.now()});
  expect(browser.status).toHaveBeenCalledOnce();
  expect(await state()).toEqual(before);
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+61_000);
  await t.ctx.jobs.drain({asOf:Date.now()});
  expect(browser.status).toHaveBeenCalledTimes(2);
  expect(browser.sync).toHaveBeenCalledOnce();
});

it('updates 13:50 deadline ahead of 14:00 class across today/search/detail, keeps personal flags independent of platform status, and keeps timetable snapshot time separate', async () => {
  const tImport = Date.parse('2026-11-19T10:00:00+08:00');
  const tSync1 = Date.parse('2026-11-19T10:05:00+08:00');
  const tSync2 = Date.parse('2026-11-19T13:10:00+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(tImport);

  expect((await request('PUT', '/v1/campus/term', { name: '2026秋', week1Monday: '2026-08-31', weeksCount: 18 })).code).toBe(200);
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:计算机网络', 'DTSTART:20261119T140000', 'DTEND:20261119T153500', 'LOCATION:N203', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const preview = await request('POST', '/v1/campus/timetable-imports', { fileName: 'szu-2026-fall.ics', content: ics });
  expect(preview.code).toBe(201);
  expect((await request('POST', `/v1/campus/timetable-imports/${preview.body.id}/confirm`)).code).toBe(200);

  nowSpy.mockReturnValue(tSync1);
  const makeSnapshot = (deadlineIso: string) => ({
    status: 'ok' as const,
    courses: [
      {
        externalCourseId: 'szu-c1', name: '数据库系统', sourceUrl: 'https://lms.szu.edu.cn/course/101/index',
        assignments: [{
          externalId: 'szu-c1:501', externalCourseId: 'szu-c1', courseName: '数据库系统', title: '数据库实验三',
          description: '', deadlineAt: Date.parse(deadlineIso), deadlinePrecision: 'datetime' as const,
          platformStatus: 'pending' as const, attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/101/learning-activity#/501',
        }],
      },
      { externalCourseId: 'szu-c2', name: '零作业研讨课', sourceUrl: 'https://lms.szu.edu.cn/course/102/index', assignments: [] },
    ],
  });
  browser.sync.mockResolvedValueOnce(makeSnapshot('2026-11-19T23:59:00+08:00'));
  await connect();
  await t.ctx.jobs.drain({ asOf: tSync1 });

  const todayBefore = await request('GET', '/v1/today?at=' + encodeURIComponent('2026-11-19T13:40:00+08:00'));
  expect(todayBefore.body.timeline.map((i: any) => `${i.timeLabel} ${i.title}`)).toEqual(['14:00 计算机网络', '23:59 数据库实验三']);
  expect(todayBefore.body.next).toMatchObject({ kind: 'course', title: '计算机网络', timeLabel: '14:00' });

  const assignmentId = (await request('GET', '/v1/campus/assignments')).body.items[0].id;
  const personal = await request('PUT', `/v1/campus/assignments/${assignmentId}/personal`, { handled: true, reminderOffsetMinutes: 30 });
  expect(personal.code).toBe(200);
  expect(personal.body.personal).toMatchObject({ handled: true, reminderOffsetMinutes: 30, reminderLabel: '提前 30 分钟' });
  expect(personal.body.platformStatus).toBe('pending');
  expect(personal.body.platformStatusLabel).toBe('待提交');

  const sourcesBefore = (await request('GET', '/v1/campus/sources')).body;
  expect(sourcesBefore.timetable.lastImport.confirmedAt).toBe('2026-11-19T10:00:00+08:00');
  expect(sourcesBefore.lms.lastSuccessAt).toBe('2026-11-19T10:05:00+08:00');

  // Teacher moves deadline to 13:50; next permitted sync (>= 180 min later) ingests the change.
  nowSpy.mockReturnValue(tSync2);
  browser.sync.mockResolvedValueOnce(makeSnapshot('2026-11-19T13:50:00+08:00'));
  await t.ctx.jobs.drain({ asOf: tSync2 });

  const todayAfter = await request('GET', '/v1/today?at=' + encodeURIComponent('2026-11-19T13:40:00+08:00'));
  expect(todayAfter.body.timeline.map((i: any) => `${i.timeLabel} ${i.title}`)).toEqual(['13:50 数据库实验三', '14:00 计算机网络']);
  expect(todayAfter.body.next).toMatchObject({
    kind: 'assignment', title: '数据库实验三', timeLabel: '13:50', urgencyBadge: '10 分钟后截止',
    deadlineAdjusted: true, platformStatusLabel: '待提交', personalHandled: true,
  });

  const search = await request('GET', '/v1/search?types=assignment&q=' + encodeURIComponent('数据库'));
  expect(search.body.groups[0].items[0]).toMatchObject({
    id: assignmentId, title: '数据库实验三', subtitle: '数据库系统 · 待提交', meta: '11 月 19 日 13:50 · 截止已调整',
  });

  const detail = await request('GET', `/v1/campus/assignments/${assignmentId}`);
  expect(detail.body).toMatchObject({
    deadline: { at: '2026-11-19T13:50:00+08:00', label: '11 月 19 日 13:50' },
    deadlineAdjusted: true,
    previousDeadline: { at: '2026-11-19T23:59:00+08:00', label: '11 月 19 日 23:59' },
    platformStatus: 'pending',
    platformStatusLabel: '待提交',
    personal: { handled: true, reminderOffsetMinutes: 30 },
  });

  const sourcesAfter = (await request('GET', '/v1/campus/sources')).body;
  expect(sourcesAfter.timetable.lastImport.confirmedAt).toBe('2026-11-19T10:00:00+08:00');
  expect(sourcesAfter.lms.lastSuccessAt).toBe('2026-11-19T13:10:00+08:00');
});

it('preserves cached assignments, course lastSuccessAt and coverage on single-course failure, and keeps same-minute/date/none deadlines', async () => {
  const t1 = Date.parse('2026-11-21T09:00:00+08:00');
  const t2 = Date.parse('2026-11-21T12:05:00+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t1);
  const sameMinute = Date.parse('2026-11-22T23:59:00+08:00');

  browser.sync.mockResolvedValueOnce({
    status: 'ok',
    courses: [
      {
        externalCourseId: 'c-a', name: '算法设计', sourceUrl: 'https://lms.szu.edu.cn/course/201/index',
        assignments: [
          { externalId: 'c-a:1', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A1', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/1' },
          { externalId: 'c-a:2', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A2', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/2' },
          { externalId: 'c-a:3', externalCourseId: 'c-a', courseName: '算法设计', title: '日期精度作业', description: '', deadlineAt: Date.parse('2026-11-25T00:00:00+08:00'), deadlinePrecision: 'date', platformStatus: 'unknown', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/3' },
          { externalId: 'c-a:4', externalCourseId: 'c-a', courseName: '算法设计', title: '无截止作业', description: '', deadlineAt: null, deadlinePrecision: 'none', platformStatus: 'unknown', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/4' },
        ],
      },
      {
        externalCourseId: 'c-b', name: '机器学习', sourceUrl: 'https://lms.szu.edu.cn/course/202/index',
        assignments: [
          { externalId: 'c-b:1', externalCourseId: 'c-b', courseName: '机器学习', title: '机器学习实验', description: '', deadlineAt: Date.parse('2026-11-23T20:00:00+08:00'), deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/202/learning-activity#/1' },
        ],
      },
      { externalCourseId: 'c-c', name: '形势与政策', sourceUrl: 'https://lms.szu.edu.cn/course/203/index', assignments: [] },
    ],
  });
  await connect();
  await t.ctx.jobs.drain({ asOf: t1 });

  const initialItems = (await request('GET', '/v1/campus/assignments')).body.items;
  expect(initialItems).toHaveLength(5);
  expect(new Set(initialItems.filter((a: any) => a.deadline.at === '2026-11-22T23:59:00+08:00').map((a: any) => a.id)).size).toBe(2);
  expect(initialItems.find((a: any) => a.title === '日期精度作业').deadline).toMatchObject({ precision: 'date', label: '11 月 25 日' });
  expect(initialItems.find((a: any) => a.title === '无截止作业').deadline).toMatchObject({ precision: 'none', at: null, label: '未设截止' });

  // Single course fails on next permitted sync: cache & previous course lastSuccessAt survive.
  nowSpy.mockReturnValue(t2);
  browser.sync.mockResolvedValueOnce({
    status: 'ok',
    courses: [
      {
        externalCourseId: 'c-a', name: '算法设计', sourceUrl: 'https://lms.szu.edu.cn/course/201/index',
        assignments: [
          { externalId: 'c-a:1', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A1', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/1' },
          { externalId: 'c-a:2', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A2', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/2' },
          { externalId: 'c-a:3', externalCourseId: 'c-a', courseName: '算法设计', title: '日期精度作业', description: '', deadlineAt: Date.parse('2026-11-25T00:00:00+08:00'), deadlinePrecision: 'date', platformStatus: 'unknown', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/3' },
          { externalId: 'c-a:4', externalCourseId: 'c-a', courseName: '算法设计', title: '无截止作业', description: '', deadlineAt: null, deadlinePrecision: 'none', platformStatus: 'unknown', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/4' },
        ],
      },
      { externalCourseId: 'c-b', name: '机器学习', sourceUrl: 'https://lms.szu.edu.cn/course/202/index', assignments: null },
      { externalCourseId: 'c-c', name: '形势与政策', sourceUrl: 'https://lms.szu.edu.cn/course/203/index', assignments: [] },
    ],
  });
  await t.ctx.jobs.drain({ asOf: t2 });

  const afterBody = (await request('GET', '/v1/campus/assignments')).body;
  const afterItems = afterBody.items;
  expect(afterItems.find((a: any) => a.title === '机器学习实验').provenance.freshness).toBe('cached');
  expect(afterItems.find((a: any) => a.title === '作业A1').provenance.freshness).toBe('live');
  // Courses roster includes zero-assignment 形势与政策 (sorted last) and failed 机器学习 with preserved lastSuccessAt.
  expect(afterBody.courses.map((c: any) => c.externalCourseId)).toEqual(['c-a', 'c-b', 'c-c']);
  expect(afterBody.courses.find((c: any) => c.externalCourseId === 'c-c')).toMatchObject({
    name: '形势与政策', sourceUrl: 'https://lms.szu.edu.cn/course/203/index',
    syncStatus: 'ok', counts: { total: 0, pending: 0, submitted: 0 }, nextDeadline: null,
  });
  const zeroCourse = (await request('GET', '/v1/campus/assignments?externalCourseId=c-c')).body;
  expect(zeroCourse.items).toEqual([]);
  expect(zeroCourse.summary.total).toBe(0);

  const courses = (await request('GET', root + '/courses')).body.items;
  expect(courses).toHaveLength(3);
  expect(courses.find((c: any) => c.externalCourseId === 'c-b')).toMatchObject({ status: 'failed', lastSuccessAt: '2026-11-21T09:00:00+08:00' });
  expect(courses.find((c: any) => c.externalCourseId === 'c-c')).toMatchObject({ status: 'ok', lastSuccessAt: '2026-11-21T12:05:00+08:00' });

  const sources = (await request('GET', '/v1/campus/sources')).body;
  expect(sources.lms.coverage).toMatchObject({
    total: 3, ok: 2, label: '2/3 门课已同步',
    failed: [{ scopeKey: 'c-b', label: '机器学习', lastSuccessAt: '2026-11-21T09:00:00+08:00' }],
  });

  // Syncing a previously unknown assignment as submitted updates platformStatus without erasing personal flags.
  const unknownItem = afterItems.find((a: any) => a.title === '日期精度作业');
  await t.app.inject({
    method: 'PUT', url: `/v1/campus/assignments/${unknownItem.id}/personal`,
    headers: { authorization: 'Bearer ' + owner, 'idempotency-key': randomUUID() },
    payload: { handled: true, reminderOffsetMinutes: 60 },
  });
  const t3 = Date.parse('2026-11-21T15:10:00+08:00');
  nowSpy.mockReturnValue(t3);
  browser.sync.mockResolvedValueOnce({
    status: 'ok',
    courses: [
      {
        externalCourseId: 'c-a', name: '算法设计', sourceUrl: 'https://lms.szu.edu.cn/course/201/index',
        assignments: [
          { externalId: 'c-a:1', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A1', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/1' },
          { externalId: 'c-a:2', externalCourseId: 'c-a', courseName: '算法设计', title: '作业A2', description: '', deadlineAt: sameMinute, deadlinePrecision: 'datetime', platformStatus: 'pending', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/2' },
          { externalId: 'c-a:3', externalCourseId: 'c-a', courseName: '算法设计', title: '日期精度作业', description: '', deadlineAt: Date.parse('2026-11-25T00:00:00+08:00'), deadlinePrecision: 'date', platformStatus: 'submitted', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/3' },
          { externalId: 'c-a:4', externalCourseId: 'c-a', courseName: '算法设计', title: '无截止作业', description: '', deadlineAt: null, deadlinePrecision: 'none', platformStatus: 'unknown', attachments: [], sourceUrl: 'https://lms.szu.edu.cn/course/201/learning-activity#/4' },
        ],
      },
      { externalCourseId: 'c-b', name: '机器学习', sourceUrl: 'https://lms.szu.edu.cn/course/202/index', assignments: null },
      { externalCourseId: 'c-c', name: '形势与政策', sourceUrl: 'https://lms.szu.edu.cn/course/203/index', assignments: [] },
    ],
  });
  await t.ctx.jobs.drain({ asOf: t3 });
  const updatedUnknown = (await request('GET', `/v1/campus/assignments/${unknownItem.id}`)).body;
  expect(updatedUnknown).toMatchObject({
    platformStatus: 'submitted',
    displayStatus: 'submitted',
    displayStatusLabel: '已提交',
    personal: { handled: true, reminderOffsetMinutes: 60 },
  });
});

it('directs szu-changke reauthorize to /campus and completes cross-day renewal while enforcing >=180-minute intervals', async () => {
  const day1 = Date.parse('2026-11-21T20:00:00+08:00');
  const day2 = Date.parse('2026-11-22T09:00:00+08:00');
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(day1);

  await connect();
  await t.ctx.jobs.drain({ asOf: day1 });
  const connId = await connection();
  const reauth = await request('POST', `/v1/connections/${connId}/reauthorize`);
  expect(reauth.code).toBe(409);
  expect(reauth.body.error).toMatchObject({
    code: 'SZU_OWNER_LOGIN_REQUIRED',
    nextAction: { kind: 'open_connection', href: '/campus' },
  });

  // Cross-day sync succeeds and schedules the next allowed read at least 180 minutes later.
  nowSpy.mockReturnValue(day2);
  await t.ctx.jobs.drain({ asOf: day2 });
  expect(browser.sync).toHaveBeenCalledTimes(2);
  expect(await state()).toMatchObject({
    status: 'ok',
    lastSuccessAt: '2026-11-22T09:00:00+08:00',
    nextReadAt: '2026-11-22T12:00:00+08:00',
  });
});

it('enforces private and domain-2FA auth chain on /v1/campus/changke routes under STONE_HOUSE_DOMAIN_ACCESS', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { Secret, TOTP } = await import('otpauth');
  const { buildApp: buildCloudApp } = await import('../src/app.js');
  const { loadConfig: loadCloudConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadCloudConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false, domainTotp: totp.secret.base32 });
  const service = await buildCloudApp(config, {
    mail: new ProviderMailGateway(() => null),
    changke: { browser, intervalMinutes: 180 },
  });
  const privateHost = 'localhost:5175';
  const domainHost = 'stonehousedesk.cn';
  const password = randomBytes(16).toString('hex');
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', '本人', await hashPassword(password), Date.now()]);
    expect((await service.app.inject({ method: 'GET', url: root, headers: { host: domainHost } })).statusCode).toBe(401);
    expect((await service.app.inject({ method: 'GET', url: root + '/courses', headers: { host: privateHost } })).statusCode).toBe(401);

    const privLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'SSH', mode: 'cookie' },
    });
    const privCookie = String(privLogin.headers['set-cookie']).split(';')[0]!;
    expect((await service.app.inject({ method: 'GET', url: root, headers: { host: privateHost, cookie: privCookie } })).statusCode).toBe(200);
    // Private cookie without 2FA must be rejected on public domain.
    expect((await service.app.inject({ method: 'GET', url: root, headers: { host: domainHost, cookie: privCookie } })).statusCode).toBe(401);

    const pubLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: domainHost },
      payload: { password, otp: totp.generate(), deviceName: 'Domain', mode: 'cookie' },
    });
    expect(pubLogin.statusCode).toBe(200);
    const pubCookie = String(pubLogin.headers['set-cookie']).split(';')[0]!;
    const pubState = await service.app.inject({ method: 'GET', url: root, headers: { host: domainHost, cookie: pubCookie } });
    expect(pubState.statusCode).toBe(200);
    expect(pubState.json()).toMatchObject({ enabled: true, connected: false, status: 'unconfigured', intervalMinutes: 180 });
    expect((await service.app.inject({ method: 'GET', url: root + '/courses', headers: { host: domainHost, cookie: pubCookie } })).statusCode).toBe(200);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
