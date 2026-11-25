import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncMailConnection, maintainMail } from '../src/modules/mail/sync.js';
import { DEMO_PASSWORD } from '../src/scenarios/demo-1119.js';
import { makeApp, type TestApp } from './helpers.js';
import { MailContentTooLargeError } from '../src/connectors/mail/content.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { JobQueue } from '../src/platform/jobs.js';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { MailProviderError, type MailChanges, type MailContent, type MailGateway, type MailHeader } from '../src/connectors/mail/types.js';

const DAY = 86_400_000;
const now = Date.UTC(2026, 10, 19, 6);
const owner = 'own_demo';
const account = 'conn_synctest';
const secret = 'synthetic-mail-marker';
const header = (externalId: string, receivedAt: number, unread = true): MailHeader => ({
  externalId, receivedAt, unread, fromName: 'Test sender', fromEmail: 'sender@example.test',
  subject: 'Synthetic subject', preview: secret, attachments: [],
});
const page = (messages: MailHeader[], cursor: string, snapshot = false, removed: string[] = []): MailChanges =>
  ({ messages, cursor, snapshot, removed });

describe('read-only mail sync', () => {
  let t: TestApp;
  let changes = page([], 'initial', true);
  let model: ScriptedModelClient;
  const sync = vi.fn<MailGateway['sync']>();
  const readBody = vi.fn<MailGateway['readBody']>();
  const lookup = (id: string, conn = account) => t.ctx.db.get<{ id: string }>('SELECT id FROM mail_messages WHERE connection_id = ? AND external_id = ?', [conn, id])!.id;
  function connect(id = account) {
    const email = id + '@qq.com';
    const sealed = t.ctx.secrets.seal(JSON.stringify({ provider: 'qqmail', email, authCode: 'fixture-only' }));
    t.ctx.db.run(`INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter,
      status, can_read, can_send_as_self, credentials_enc, created_at, updated_at)
      VALUES (?, ?, 'qqmail', 'email', ?, ?, 'real-mail', 'ok', 1, 0, ?, ?, ?)`, [id, owner, email, email, sealed, now, now]);
  }
  async function run(data: MailChanges, id = account) {
    changes = data;
    const req = await t.send('POST', '/v1/connections/' + id + '/sync');
    expect(req.status).toBe(202);
    await t.ctx.jobs.drain();
  }
  beforeEach(async () => {
    model = new ScriptedModelClient().on('triage', () => ({ items: [] }));
    t = await makeApp({ credentialsKey: Buffer.alloc(32, 5) }, { model });
    t.ctx.clock.pin(now);
    Object.assign(t.ctx, {
      mail: {
        sync: sync.mockReset().mockImplementation(async () => changes),
        readBody: readBody.mockReset().mockResolvedValue({ body: 'a'.repeat(5000) + ' hidden-NEEDLE', attachments: [{ name: 'notes.txt', size: '1 KB' }] }),
      }
    });
    connect();
  });
  afterEach(async () => { await t.close(); });

  it('indexes only headers until explicitly opened, searches the full body, and preserves local reads', async () => {
    const msg = header('old', now - DAY);
    await run(page([msg], 'base', true));
    const list = await t.get('/v1/mail?account=' + account);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.accounts.find((c: any) => c.connectionId === account)).toMatchObject({ provider: 'qqmail', accountLabel: null });
    const id = list.body.items[0].id;
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({ body: '', bodyState: 'unopened', mailboxUrl: 'https://mail.qq.com/' });
    const find = async (q: string) => (await t.get('/v1/search?q=' + q + '&types=email')).body.total;
    expect(await find(secret)).toBe(1);
    expect(await find('NEEDLE')).toBe(0);
    expect(readBody).not.toHaveBeenCalled();
    await t.send('POST', '/v1/mail/' + id + '/read');
    const body = await t.get('/v1/mail/' + id + '/body');
    expect(body.body.body).toContain('NEEDLE');
    expect(await find('NEEDLE')).toBe(1);
    await run(page([msg], 'next'));
    expect(sync.mock.calls[1]![1]).toBe('base');
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({ unread: false, bodyState: 'cached', attachments: [{ name: 'notes.txt', size: '1 KB' }] });
    expect((await t.get('/v1/mail/' + id + '/body')).body).toEqual(body.body);
    expect(readBody).toHaveBeenCalledTimes(1);
  });

  it('routes new unread mail, deduplicates accounts and tasks, isolates AI, and removes confirmed archives', async () => {
    const arrived = header('shared', now + 2000);
    t.ctx.clock.pin(now + 4000);
    await run(page([header('old', now - DAY), arrived, header('seen', now + 1000, false)], 'base', true));
    connect('second');
    await run(page([header('shared', now - DAY)], 'other', true), 'second');
    expect(lookup('shared')).not.toBe(lookup('shared', 'second'));
    const id = lookup('shared');
    const inbox = (await t.get('/v1/inbox')).body.items.filter((i: any) => i.source.connectionId === account);
    expect(inbox.map((i: any) => i.source.mailId)).toEqual([id]);
    const ai = await t.send('POST', '/v1/ai/task-suggestions', { source: { type: 'email', id } });
    expect(ai.body.status).toBe('unavailable');
    expect(model.calls).toHaveLength(0);
    await t.send('POST', '/v1/ai/inbox-triage');
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.user).not.toContain(secret);
    await t.get('/v1/mail/' + id + '/body');
    await t.send('POST', '/v1/inbox/' + inbox[0].id + '/snooze', {});
    const task = (await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: inbox[0].id }, title: 'My personal task' })).body.task;
    expect((await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id } })).body.task.id).toBe(task.id);
    await run(page([], 'next', false, ['shared']));
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({ body: '', preview: '', bodyState: 'removed', taskId: task.id, attachments: [] });
    expect((await t.get('/v1/mail/' + id + '/body')).status).toBe(410);
    expect(t.ctx.search.query(owner, 'NEEDLE', ['email'], 20)).toEqual([]);
    expect((await t.get('/v1/tasks/' + task.id)).body).toMatchObject({ title: 'My personal task', source: { mailId: id } });
    expect(t.ctx.db.get('SELECT 1 FROM inbox_items WHERE id = ?', [inbox[0].id])).toBeUndefined();
    expect(t.ctx.db.get("SELECT 1 FROM idempotency_keys WHERE response_body LIKE ?", ['%' + secret + '%'])).toBeUndefined();
  });

  it('keeps cache and cursor after a temporary failure, then recovers from the last committed page', async () => {
    await run(page([header('old', now - DAY)], 'base', true));
    sync.mockRejectedValueOnce(new MailProviderError('temporary', 'untrusted-provider-text'));
    await run(page([], 'do-not-use'));
    expect((await t.get('/v1/connections/' + account)).body).toMatchObject({ status: 'error' });
    expect((await t.get('/v1/mail?account=' + account)).body.items).toHaveLength(1);
    await run(page([], 'recovered', true));
    expect(sync.mock.calls.at(-1)![1]).toBe('base');
    expect((await t.get('/v1/mail?account=' + account)).body.items).toHaveLength(0);
  });

  it.each(['archive', 'disconnect', 'expire'] as const)('rejects an in-flight body after %s', async (change) => {
    await run(page([header('pending', now - DAY)], 'first', true));
    const id = lookup('pending');
    let deliver!: (content: MailContent) => void;
    const started = new Promise<void>((ready) => {
      readBody.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; ready(); }));
    });
    const pending = t.get('/v1/mail/' + id + '/body');
    await started;
    if (change === 'archive') await run(page([], 'removed', false, ['pending']));
    if (change === 'disconnect') t.ctx.db.run("UPDATE connections SET credentials_enc = NULL, status = 'disconnected' WHERE id = ?", [account]);
    if (change === 'expire') t.ctx.clock.pin(now + 30 * DAY);
    deliver({ body: 'late-sensitive-value', attachments: [] });
    expect((await pending).status).toBeGreaterThanOrEqual(400);
    expect(t.ctx.search.query(owner, 'late-sensitive-value', ['email'], 10)).toEqual([]);
  });

  it('expires cached mail in disconnected accounts and schedules only due active accounts', async () => {
    await run(page([header('old', now - DAY)], 'base', true));
    const id = lookup('old');
    await t.get('/v1/mail/' + id + '/body');
    maintainMail(t.ctx);
    expect(await t.ctx.jobs.drain()).toBe(0);
    t.ctx.clock.pin(now + 5 * 60_000);
    maintainMail(t.ctx);
    maintainMail(t.ctx);
    expect(await t.ctx.jobs.drain()).toBe(1);
    t.ctx.db.run("UPDATE connections SET status='disconnected', credentials_enc=NULL WHERE id=?", [account]);
    t.ctx.clock.pin(now + 30 * DAY);
    maintainMail(t.ctx);
    expect(await t.ctx.jobs.drain()).toBe(0);
    expect((await t.get('/v1/mail?account=' + account)).body.items).toEqual([]);
    expect(t.ctx.search.query(owner, 'NEEDLE', ['email'], 10)).toEqual([]);
  });

  it('discards earlier parallel results and late auth errors after credentials rotate', async () => {
    let deliver!: (data: MailChanges) => void;
    sync.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const older = syncMailConnection(t.ctx, owner, account, 'older');
    changes = page([header('newer', now - DAY)], 'next', true);
    await syncMailConnection(t.ctx, owner, account, 'newer');
    deliver(page([header('stale', now - DAY)], 'stale', true));
    await older;
    expect((await t.get('/v1/mail?account=' + account)).body.items.map((i: any) => i.id)).toEqual([lookup('newer')]);
    let reject!: (error: Error) => void;
    sync.mockImplementationOnce(() => new Promise((_resolve, r) => { reject = r; }));
    const previous = syncMailConnection(t.ctx, owner, account, 'old-credentials');
    const rotated = t.ctx.secrets.seal(JSON.stringify({ provider: 'qqmail', email: account + '@qq.com', authCode: 'replacement' }));
    t.ctx.db.run('UPDATE connections SET credentials_enc=?, version=version+1 WHERE id=?', [rotated, account]);
    reject(new MailProviderError('auth', 'provider text'));
    await previous;
    expect((await t.get('/v1/connections/' + account)).body.status).toBe('ok');
  });

  it.each(['search', 'inbox'] as const)('hides aged real records from %s even before the next sweep', async (surface) => {
    t.ctx.clock.pin(now + 5000);
    await run(page([header('aged', now + 1000)], 'base', true));
    t.ctx.db.run("UPDATE connections SET status = 'needs_reauth' WHERE id = ?", [account]);
    t.ctx.clock.pin(now + 1001 + 30 * DAY);
    if (surface === 'search') {
      expect((await t.get('/v1/search?types=email&q=' + secret)).body.total).toBe(0);
    } else {
      expect((await t.get('/v1/inbox')).body.items.filter((item: any) => item.source.connectionId === account)).toEqual([]);
    }
  });

  it('keeps a confirmed removal ahead of a scan that is still waiting for its provider', async () => {
    await run(page([header('gone', now - DAY)], 'base', true));
    const id = lookup('gone');
    let noLongerPresent!: () => void;
    const reading = new Promise<void>(start => {
      readBody.mockImplementationOnce(() => new Promise((_res, rej) => {
        noLongerPresent = () => rej(new MailProviderError('gone', 'gone'));
        start();
      }));
    });
    const request = t.get('/v1/mail/' + id + '/body');
    await reading;
    let deliver!: (data: MailChanges) => void;
    sync.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const scan = syncMailConnection(t.ctx, owner, account, 'scan');
    noLongerPresent();
    expect((await request).status).toBe(410);
    deliver(page([header('gone', now - DAY)], 'stale', true));
    await scan;
    expect((await t.get('/v1/mail?account=' + account)).body.items).toEqual([]);
  });

  it('restores the identity and local read flag of mail moved back to Inbox without a second notification', async () => {
    const message = header('restored', now + 1000);
    t.ctx.clock.pin(now + 5000);
    await run(page([message], 'first', true));
    const id = lookup(message.externalId);
    await t.send('POST', '/v1/mail/' + id + '/read');
    await run(page([], 'archived', false, [message.externalId]));
    expect((await t.get('/v1/mail/' + id)).status).toBe(404);
    await run(page([message], 'unarchived'));
    expect(lookup(message.externalId)).toBe(id);
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({ unread: false, bodyState: 'unopened' });
    expect((await t.get('/v1/inbox')).body.items.filter((item: any) => item.source.connectionId === account)).toEqual([]);
  });

  it('rolls back a partially applied batch and resumes from the previous cursor', async () => {
    await run(page([header('baseline', now - DAY)], 'base', true));
    t.ctx.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON mail_messages WHEN NEW.external_id = 'broken'
      BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END;`);
    const inserted = { ...header('first', now + 1000), subject: 'Rolled back marker' };
    await run(page([inserted, header('broken', now + 2000)], 'bad', true));
    expect((await t.get('/v1/mail?account=' + account)).body.items.map((item: any) => item.id)).toEqual([lookup('baseline')]);
    expect((await t.get('/v1/inbox')).body.items.filter((item: any) => item.source.connectionId === account)).toEqual([]);
    expect(t.ctx.search.query(owner, inserted.subject, ['email'], 20)).toEqual([]);
    t.ctx.db.exec('DROP TRIGGER fail_second');
    await run(page([inserted], 'good'));
    expect(sync.mock.calls.at(-1)![1]).toBe('base');
    expect((await t.get('/v1/inbox')).body.items.filter((item: any) => item.source.connectionId === account)).toHaveLength(1);
  });

  it.each(['done', 'snooze'])('expires the %s replay before the next sweep, including a late receipt write', async (action) => {
    const receivedAt = now + 1000;
    t.ctx.clock.pin(receivedAt);
    await run(page([header('receipt', receivedAt)], 'base', true));
    const item = (await t.get('/v1/inbox')).body.items.find((i: any) => i.source.connectionId === account);
    const endpoint = '/v1/inbox/' + item.id + '/' + action;
    const headers = { 'idempotency-key': 'stable-inbox-action' };
    const original = await t.send('POST', endpoint, action === 'snooze' ? {} : undefined, headers);
    expect(original.body.bodyPreview).toBe(secret);
    expect((await t.send('POST', endpoint, action === 'snooze' ? {} : undefined, headers)).body).toEqual(original.body);

    t.ctx.clock.pin(receivedAt + 30 * DAY + 1);
    const expired = await t.send('POST', endpoint, action === 'snooze' ? {} : undefined, headers);
    expect(expired.status).toBe(404);
    expect(JSON.stringify(expired.body)).not.toContain(secret);

    // A different request can finish serializing its (formerly current) inbox receipt after removal.
    t.ctx.db.run('UPDATE idempotency_keys SET status_code = 200, response_body = ? WHERE owner_id = ? AND key = ?',
      [JSON.stringify(original.body), owner, headers['idempotency-key']]);
    const retry = await t.send('POST', endpoint, action === 'snooze' ? {} : undefined, headers);
    expect(retry.status).toBe(404);
    expect(t.ctx.db.get("SELECT 1 FROM idempotency_keys WHERE response_body LIKE ?", ['%' + secret + '%'])).toBeUndefined();
  });

  it('continues other mailboxes and serialized background work while one mailbox waits', async () => {
    connect('other');
    const legacy = vi.fn(async () => { });
    t.ctx.jobs.register('fixture.legacy', legacy);
    let release!: () => void;
    const slow = new Promise<MailChanges>(resolve => { release = () => resolve(page([], 'slow', true)); });
    sync.mockImplementation(async credentials => credentials.email === account + '@qq.com' ? slow : page([], 'fast', true));
    t.ctx.jobs.start();
    try {
      await t.send('POST', '/v1/connections/' + account + '/sync');
      await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
      const repeated = await t.send('POST', '/v1/connections/' + account + '/sync');
      expect(repeated.body.jobId).toBeNull();
      await t.send('POST', '/v1/connections/other/sync');
      t.ctx.jobs.enqueue('fixture.legacy', {});
      await vi.waitFor(() => {
        expect(legacy).toHaveBeenCalledTimes(1);
        expect(sync).toHaveBeenCalledTimes(2);
        expect(t.ctx.db.get("SELECT 1 FROM connections WHERE id='other' AND last_success_at IS NOT NULL")).toBeTruthy();
      }, { timeout: 500 });
      let stopped = false;
      const shutdown = t.ctx.jobs.stop().then(() => { stopped = true; });
      await Promise.resolve();
      expect(stopped).toBe(false);
      release();
      await shutdown;
      expect(stopped).toBe(true);
    } finally {
      release();
      await t.ctx.jobs.stop();
    }
    expect(t.ctx.db.get("SELECT 1 FROM jobs WHERE status='running'")).toBeUndefined();
  });

  it('exposes the original mailbox when a body exceeds the local read limit', async () => {
    await run(page([header('large', now - DAY)], 'base', true));
    const id = lookup('large');
    readBody.mockRejectedValueOnce(new MailContentTooLargeError());
    const response = await t.get('/v1/mail/' + id + '/body');
    expect(response.status).toBe(413);
    expect(response.body.error).toMatchObject({ code: 'MAIL_BODY_TOO_LARGE', retryable: false });
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({ body: '', bodyState: 'unopened', mailboxUrl: 'https://mail.qq.com/' });
    expect((await t.get('/v1/connections/' + account)).body.status).toBe('ok');
  });

  it('aborts both active provider reads on authenticated disconnect and discards late responses', async () => {
    await run(page([header('known', now - DAY)], 'base', true));
    const id = lookup('known');
    const login = await t.send('POST', '/v1/auth/login', {password: DEMO_PASSWORD, deviceName: 'synthetic test', mode: 'cookie'});
    expect(login.status).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const captured = new Map<string, AbortSignal | undefined>();
    let finishScan!: (data: MailChanges) => void;
    let finishBody!: (data: MailContent) => void;
    sync.mockImplementationOnce((_credentials, _cursor, _cutoff, signal?: AbortSignal) => new Promise(resolve => {
      captured.set('sync', signal);
      finishScan = resolve;
    }));
    readBody.mockImplementationOnce((_credentials, _externalId, signal?: AbortSignal) => new Promise(resolve => {
      captured.set('body', signal);
      finishBody = resolve;
    }));
    const scan = syncMailConnection(t.ctx, owner, account, 'manual');
    const body = t.get('/v1/mail/' + id + '/body');
    await vi.waitFor(() => expect(captured.size).toBe(2));
    try {
      const result = await t.send('POST', '/v1/mail/accounts/' + account + '/disconnect', undefined, {cookie});
      expect(result.status).toBe(200);
      expect(captured.get('sync')?.aborted).toBe(true);
      expect(captured.get('body')?.aborted).toBe(true);
    } finally {
      // Even an adapter that has already buffered its response must not write it after cancellation.
      finishScan(page([header('late', now - DAY)], 'late', true));
      finishBody({body:'late-private-text',attachments:[]});
      await scan;
      expect((await body).status).toBeGreaterThanOrEqual(400);
    }
    expect((await t.get('/v1/mail?account=' + account)).body.items.map((item:any) => item.id)).toEqual([id]);
    expect((await t.get('/v1/mail/' + id)).body).toMatchObject({body:'',bodyState:'unopened'});
    expect(t.ctx.search.query(owner,'late-private-text',['email'],10)).toEqual([]);
  });

  it('renews a long job, serializes a reauthorization on the same resource and reclaims a dead worker', async () => {
    const { db, log } = t.ctx;
    let time = now;
    const worker = new JobQueue(db, log, 250, () => time);
    const standby = new JobQueue(db, log, 250, () => time);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const recover = vi.fn(async () => { });
    worker.register('mail.fixture', async () => waiting, { concurrency: 3 });
    standby.register('mail.fixture', recover, { concurrency: 3 });
    const original = worker.enqueue('mail.fixture', {}, { dedupeKey: 'original', serialKey: account })!;
    const replacement = worker.enqueue('mail.fixture', {}, { dedupeKey: 'reauthorized', serialKey: account })!;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const first = worker.runOnce();
    try {
      for (let i = 0; i < 4; i++) {
        time += 20_000;
        await vi.advanceTimersByTimeAsync(20_000);
      }
      expect(db.get<{ lease_until: number }>('SELECT lease_until FROM jobs WHERE id = ?', [original])!.lease_until).toBeGreaterThan(time);
      expect(await standby.runOnce()).toBe(false);
    } finally {
      release();
      await first;
      vi.useRealTimers();
    }
    // Simulate a crash after claiming the replacement: only expiry allows another process to take its lease.
    db.run("UPDATE jobs SET status = 'running', attempts = 1, lease_until = ? WHERE id = ?", [time + 1000, replacement]);
    expect(await standby.runOnce()).toBe(false);
    time += 1001;
    expect(await standby.runOnce()).toBe(true);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(db.get('SELECT status, attempts FROM jobs WHERE id = ?', [replacement])).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('manual drain respects bounded mailbox concurrency and processes all waiting jobs', async () => {
    const queue = t.ctx.jobs;
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    queue.register('bounded.mail', async () => {
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => { releases.push(resolve); });
      active--;
    }, { concurrency: 3 });
    for (let i = 0; i < 5; i++) queue.enqueue('bounded.mail', {}, { serialKey: 'box-' + i });
    const drain = queue.drain();
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    releases.splice(0).forEach(release => release());
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.splice(0).forEach(release => release());
    expect(await drain).toBe(5);
    expect(peak).toBe(3);
  });

  it('keeps NetEase 163 repeat sync & task creation idempotent, preserves lastSuccessAt on errors, and isolates revoked credentials', async () => {
    const neteaseId = 'conn_netease_test';
    const sealed = t.ctx.secrets.seal(JSON.stringify({ provider: 'netease', email: 'reader@163.com', authCode: 'fixture-163' }));
    t.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
        status, can_read, can_send_as_self, credentials_enc, created_at, updated_at)
        VALUES (?, ?, 'netease', 'email', '网易 163 邮箱 · reader@163.com', 'reader@163.com', 'reader@163.com', 'imap', 'ok', 1, 0, ?, ?, ?)`,
      [neteaseId, owner, sealed, now, now],
    );

    const sample163 = header('16301:101', now + 1000, true);
    t.ctx.clock.pin(now + 2000);
    await run(page([sample163], 'cursor-1', true), neteaseId);
    await run(page([header('qq-1', now - DAY)], 'qq-base', true), account);

    const firstConn = (await t.get('/v1/connections/' + neteaseId)).body;
    expect(firstConn).toMatchObject({ status: 'ok', lastErrorCode: null });
    expect(firstConn.lastSuccessAt).toBeTruthy();

    // Repeat sync must stay idempotent and keep a single mail record.
    t.ctx.clock.pin(now + 5000);
    await run(page([sample163], 'cursor-2', false), neteaseId);
    const mailList = (await t.get('/v1/mail?account=' + neteaseId)).body.items;
    expect(mailList).toHaveLength(1);
    const mailId = mailList[0].id;
    expect((await t.get('/v1/mail/' + mailId)).body).toMatchObject({
      body: '',
      bodyState: 'unopened',
      mailboxUrl: 'https://mail.163.com/',
    });

    // Repeat task conversion from mail and inbox yields the same single task.
    const inboxItem = (await t.get('/v1/inbox')).body.items.find((i: any) => i.source.connectionId === neteaseId);
    expect(inboxItem).toBeTruthy();
    const task1 = (await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: mailId } })).body.task;
    const task2 = (await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: mailId } })).body.task;
    const task3 = (await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: inboxItem.id } })).body.task;
    expect(task2.id).toBe(task1.id);
    expect(task3.id).toBe(task1.id);

    const lastSuccessBeforeFailure = (await t.get('/v1/connections/' + neteaseId)).body.lastSuccessAt;

    // Temporary failure (e.g. Unsafe Login / rate limit) preserves lastSuccessAt and cached headers.
    t.ctx.clock.pin(now + 10_000);
    sync.mockRejectedValueOnce(new MailProviderError('temporary', '邮箱服务暂时无法完成读取'));
    await run(page([], 'ignored'), neteaseId);
    expect((await t.get('/v1/connections/' + neteaseId)).body).toMatchObject({
      status: 'error',
      lastErrorCode: 'MAIL_UNAVAILABLE',
      lastSuccessAt: lastSuccessBeforeFailure,
    });
    expect((await t.get('/v1/mail?account=' + neteaseId)).body.items).toHaveLength(1);

    // Revoked 163 auth code puts only 163 into needs_reauth, preserves lastSuccessAt, and leaves QQ intact.
    t.ctx.clock.pin(now + 20_000);
    sync.mockRejectedValueOnce(new MailProviderError('auth', '请检查邮箱授权或重新连接'));
    await run(page([], 'ignored'), neteaseId);
    expect((await t.get('/v1/connections/' + neteaseId)).body).toMatchObject({
      status: 'needs_reauth',
      lastErrorCode: 'MAIL_REAUTH_REQUIRED',
      lastSuccessAt: lastSuccessBeforeFailure,
    });
    expect((await t.get('/v1/connections/' + account)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    await run(page([header('qq-1', now - DAY)], 'qq-next', false), account);
    expect((await t.get('/v1/connections/' + account)).body).toMatchObject({ status: 'ok' });
  });

  it('isolates two Gmail accounts across /v1/mail filtering, local read state, 30-day window, and /email + /inbox task deduplication', async () => {
    const connectGmail = (id: string, email: string, refreshToken: string) => {
      const sealed = t.ctx.secrets.seal(JSON.stringify({ provider: 'gmail', email, refreshToken }));
      t.ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
          status, can_read, can_send_as_self, credentials_enc, created_at, updated_at)
          VALUES (?, ?, 'gmail', 'email', ?, ?, ?, 'gmail-api', 'ok', 1, 0, ?, ?, ?)`,
        [id, owner, 'Gmail · ' + email, email, email, sealed, now, now],
      );
    };
    const gmailA = 'conn_gmail_a';
    const gmailB = 'conn_gmail_b';
    connectGmail(gmailA, 'alpha@gmail.com', 'alpha-refresh');
    connectGmail(gmailB, 'beta@gmail.com', 'beta-refresh');

    const msgA: MailHeader = {
      ...header('gm-shared-1', now + 2000, true),
      fromName: 'Alpha Sender',
      fromEmail: 'sender-a@example.test',
      subject: 'Gmail A 验收测试邮件',
      preview: 'alpha-preview',
    };
    const agedA: MailHeader = {
      ...header('gm-too-old', now - 31 * DAY, true),
      subject: '超 30 天旧邮件',
      preview: 'expired-preview',
    };
    const msgB: MailHeader = {
      ...header('gm-shared-1', now + 3000, true),
      fromName: 'Beta Sender',
      fromEmail: 'sender-b@example.test',
      subject: 'Gmail B 独立邮件',
      preview: 'beta-preview',
    };

    t.ctx.clock.pin(now + 4000);
    await run(page([msgA, agedA], 'hist-a-1', true), gmailA);
    await run(page([msgB], 'hist-b-1', true), gmailB);

    const allMail = (await t.get('/v1/mail')).body;
    const gmailAccounts = allMail.accounts.filter((c: any) => c.connectionId === gmailA || c.connectionId === gmailB);
    expect(gmailAccounts).toHaveLength(2);
    expect(gmailAccounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ connectionId: gmailA, accountLabel: 'alpha@gmail.com', unread: 1, status: 'ok' }),
        expect.objectContaining({ connectionId: gmailB, accountLabel: 'beta@gmail.com', unread: 1, status: 'ok' }),
      ]),
    );

    const listA = (await t.get('/v1/mail?account=' + gmailA)).body.items;
    const listB = (await t.get('/v1/mail?account=' + gmailB)).body.items;
    expect(listA.map((m: any) => m.subject)).toEqual(['Gmail A 验收测试邮件']);
    expect(listB.map((m: any) => m.subject)).toEqual(['Gmail B 独立邮件']);

    const idA = lookup('gm-shared-1', gmailA);
    const idB = lookup('gm-shared-1', gmailB);
    expect(idA).not.toBe(idB);

    // Passive detail remains unopened and never triggers provider body read.
    expect((await t.get('/v1/mail/' + idA)).body).toMatchObject({
      body: '',
      bodyState: 'unopened',
      unread: true,
      mailboxUrl: 'https://mail.google.com/',
    });
    expect(readBody).not.toHaveBeenCalled();

    // Explicit open on Gmail A marks only Gmail A locally read, caches body, and leaves Gmail B untouched.
    readBody.mockResolvedValueOnce({
      body: 'x'.repeat(5050) + ' gmail-alpha-needle-5000',
      attachments: [{ name: 'alpha-spec.pdf', size: '' }],
    });
    await t.send('POST', '/v1/mail/' + idA + '/read');
    const bodyA = await t.get('/v1/mail/' + idA + '/body');
    expect(bodyA.status).toBe(200);
    expect(bodyA.body.body).toContain('gmail-alpha-needle-5000');
    expect((await t.get('/v1/search?q=gmail-alpha-needle-5000&types=email')).body.total).toBe(1);
    expect((await t.get('/v1/mail/' + idB)).body).toMatchObject({ unread: true, bodyState: 'unopened' });

    // Next sync where Gmail still reports UNREAD (read-only scope) preserves local read state & cache.
    t.ctx.clock.pin(now + 10_000);
    await run(page([msgA], 'hist-a-2', false), gmailA);
    expect((await t.get('/v1/mail/' + idA)).body).toMatchObject({
      unread: false,
      bodyState: 'cached',
      attachments: [{ name: 'alpha-spec.pdf', size: '' }],
    });
    expect((await t.get('/v1/mail/' + idA + '/body')).body).toEqual(bodyA.body);
    expect(readBody).toHaveBeenCalledTimes(1);

    // Converting the same Gmail email from /email and /inbox yields one task that links back to the original mail.
    const inboxA = (await t.get('/v1/inbox')).body.items.find((i: any) => i.source.connectionId === gmailA);
    expect(inboxA?.source).toMatchObject({ type: 'email', connectionId: gmailA, mailId: idA, href: '/email/' + idA });
    const fromEmail = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: idA } });
    expect(fromEmail.status).toBe(201);
    expect(fromEmail.body.created).toBe(true);
    const fromInbox = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: inboxA.id } });
    expect(fromInbox.status).toBe(200);
    expect(fromInbox.body.created).toBe(false);
    expect(fromInbox.body.task.id).toBe(fromEmail.body.task.id);
    expect(fromInbox.body.task.source).toMatchObject({
      type: 'email',
      connectionId: gmailA,
      mailId: idA,
      href: '/email/' + idA,
    });
    expect((await t.get('/v1/mail/' + idA)).body.taskId).toBe(fromEmail.body.task.id);

    // Gmail B's same-externalId email remains unlinked and produces a separate task if converted.
    expect((await t.get('/v1/mail/' + idB)).body.taskId).toBeNull();
    const taskB = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: idB } });
    expect(taskB.status).toBe(201);
    expect(taskB.body.task.id).not.toBe(fromEmail.body.task.id);
    expect(taskB.body.task.source).toMatchObject({ connectionId: gmailB, mailId: idB, href: '/email/' + idB });
  });

  it('isolates Gmail invalid_grant auth failure, refresh recovery, and disconnect revocation receipt from the other Gmail account', async () => {
    const revokeGoogle = vi.fn(async (_token: string) => true);
    Object.assign(t.ctx.mail!, { revokeGoogle });

    const connectGmail = (id: string, email: string, refreshToken: string) => {
      const sealed = t.ctx.secrets.seal(JSON.stringify({ provider: 'gmail', email, refreshToken }));
      t.ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
          status, can_read, can_send_as_self, credentials_enc, created_at, updated_at)
          VALUES (?, ?, 'gmail', 'email', ?, ?, ?, 'gmail-api', 'ok', 1, 0, ?, ?, ?)`,
        [id, owner, 'Gmail · ' + email, email, email, sealed, now, now],
      );
    };
    const gmailA = 'conn_gmail_iso_a';
    const gmailB = 'conn_gmail_iso_b';
    connectGmail(gmailA, 'iso-a@gmail.com', 'iso-a-refresh');
    connectGmail(gmailB, 'iso-b@gmail.com', 'iso-b-refresh');

    await run(page([header('cached-a', now - DAY), header('unopened-a', now - 1000)], 'hist-a-1', true), gmailA);
    await run(page([header('unopened-b', now - 1000)], 'hist-b-1', true), gmailB);
    const cachedA = lookup('cached-a', gmailA);
    const unopenedA = lookup('unopened-a', gmailA);
    const unopenedB = lookup('unopened-b', gmailB);

    readBody.mockResolvedValueOnce({ body: '已缓存的 Gmail A 正文', attachments: [] });
    expect((await t.get('/v1/mail/' + cachedA + '/body')).status).toBe(200);
    const lastSuccessA = (await t.get('/v1/connections/' + gmailA)).body.lastSuccessAt;
    expect(lastSuccessA).toBeTruthy();

    // Simulate OAuth invalid_grant on Gmail A only.
    t.ctx.clock.pin(now + 10_000);
    sync.mockRejectedValueOnce(new MailProviderError('auth', '请检查邮箱授权或重新连接'));
    await run(page([], 'ignored'), gmailA);
    expect((await t.get('/v1/connections/' + gmailA)).body).toMatchObject({
      status: 'needs_reauth',
      lastErrorCode: 'MAIL_REAUTH_REQUIRED',
      lastSuccessAt: lastSuccessA,
    });
    // Cached body on Gmail A remains readable; unopened body requests reauth.
    expect((await t.get('/v1/mail/' + cachedA + '/body')).body.body).toBe('已缓存的 Gmail A 正文');
    const blockedA = await t.get('/v1/mail/' + unopenedA + '/body');
    expect(blockedA.status).toBe(409);
    expect(blockedA.body.error).toMatchObject({
      code: 'MAIL_REAUTH_REQUIRED',
      nextAction: { kind: 'open_connection', href: '/connections?focus=' + gmailA },
    });

    // Gmail B remains completely unaffected: still ok, syncs, and reads unopened bodies.
    expect((await t.get('/v1/connections/' + gmailB)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    await run(page([header('unopened-b', now - 1000)], 'hist-b-2', false), gmailB);
    readBody.mockResolvedValueOnce({ body: 'Gmail B 正常正文', attachments: [] });
    const bodyB = await t.get('/v1/mail/' + unopenedB + '/body');
    expect(bodyB.status).toBe(200);
    expect(bodyB.body.body).toBe('Gmail B 正常正文');

    // Recover Gmail A via rotated refresh token and sync.
    const rotated = t.ctx.secrets.seal(
      JSON.stringify({ provider: 'gmail', email: 'iso-a@gmail.com', refreshToken: 'iso-a-refresh-recovered' }),
    );
    t.ctx.db.run(
      "UPDATE connections SET credentials_enc = ?, status = 'ok', last_error_code = NULL, version = version + 1 WHERE id = ?",
      [rotated, gmailA],
    );
    t.ctx.clock.pin(now + 20_000);
    await run(page([header('cached-a', now - DAY), header('unopened-a', now - 1000)], 'hist-a-2', false), gmailA);
    expect((await t.get('/v1/connections/' + gmailA)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    readBody.mockResolvedValueOnce({ body: '恢复后读取的 Gmail A 正文', attachments: [] });
    expect((await t.get('/v1/mail/' + unopenedA + '/body')).body.body).toBe('恢复后读取的 Gmail A 正文');

    // Authenticated disconnect revokes only Gmail A at Google and leaves Gmail B intact.
    const login = await t.send('POST', '/v1/auth/login', {
      password: DEMO_PASSWORD,
      deviceName: 'gmail-isolation-test',
      mode: 'cookie',
    });
    expect(login.status).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const disconnected = await t.send('POST', '/v1/mail/accounts/' + gmailA + '/disconnect', undefined, { cookie });
    expect(disconnected.status).toBe(200);
    expect(disconnected.body).toMatchObject({
      remoteRevoked: true,
      manageUrl: 'https://myaccount.google.com/connections',
      connection: {
        id: gmailA,
        status: 'disconnected',
        canRead: false,
        note: expect.stringContaining('Google 已撤销'),
      },
    });
    expect(revokeGoogle).toHaveBeenCalledTimes(1);
    expect(revokeGoogle).toHaveBeenCalledWith('iso-a-refresh-recovered');
    expect(t.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [gmailA])?.c).toBeNull();

    // Gmail B credentials, status, and sync remain intact.
    expect((await t.get('/v1/connections/' + gmailB)).body).toMatchObject({ status: 'ok', canRead: true });
    expect(t.ctx.db.get<{ c: string | null }>('SELECT credentials_enc c FROM connections WHERE id = ?', [gmailB])?.c).not.toBeNull();
    await run(page([header('unopened-b', now - 1000)], 'hist-b-3', false), gmailB);
    expect((await t.get('/v1/connections/' + gmailB)).body).toMatchObject({ status: 'ok' });
  });

  it('verifies QQ Mail 30-day window, passive body isolation, dual-entry task deduplication, repeat sync idempotency, and disposable auth-code reauth isolation while preserving the active QQ mailbox and QQ chat connection', async () => {
    // Active in-use QQ Mail connection (`account` = 'conn_synctest') plus an isolated disposable QQ Mail test connection and a QQ Chat connection.
    const disposableQq = 'conn_qq_disposable';
    const sealedDisposable = t.ctx.secrets.seal(
      JSON.stringify({ provider: 'qqmail', email: 'test-verify@foxmail.com', authCode: 'disposable-qq-code-1' }),
    );
    t.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
        status, can_read, can_send_as_self, read_scope, reply_scope, credentials_enc, created_at, updated_at)
        VALUES (?, ?, 'qqmail', 'email', 'QQ 邮箱 · test-verify@foxmail.com', 'test-verify@foxmail.com', 'test-verify@foxmail.com', 'imap', 'ok', 1, 0, '读取收件箱', '在原邮箱回复', ?, ?, ?)`,
      [disposableQq, owner, sealedDisposable, now, now],
    );
    const qqChatId = 'conn_qq_chat_secondary';
    t.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
        status, can_read, can_send_as_self, read_scope, reply_scope, is_demo, created_at, updated_at)
        VALUES (?, ?, 'qq', 'chat', 'QQ 小号消息连接', '10002', '10002', 'napcat', 'ok', 1, 0, '私聊与群 @', '未授权', 0, ?, ?)`,
      [qqChatId, owner, now, now],
    );

    const activeMsg: MailHeader = {
      ...header('170001:8801', now + 2000, true),
      fromName: 'QQ 邮箱本人测试',
      fromEmail: 'conn_synctest@qq.com',
      subject: 'QQ邮箱阅读与转待办验收邮件',
      preview: '',
    };
    const expiredMsg: MailHeader = {
      ...header('170001:8800', now - 31 * DAY, true),
      subject: '超过30天的QQ历史邮件',
      preview: '',
    };
    const disposableCached: MailHeader = {
      ...header('170002:9001', now + 1500, true),
      subject: '测试授权码已缓存邮件',
    };
    const disposableUnopened: MailHeader = {
      ...header('170002:9002', now + 1800, true),
      subject: '测试授权码未读邮件',
    };

    t.ctx.clock.pin(now + 4000);
    await run(page([activeMsg, expiredMsg], 'qq-prod-cursor-1', true), account);
    await run(page([disposableCached, disposableUnopened], 'qq-disp-cursor-1', true), disposableQq);

    // 1. Only the within-30-day message is stored; QQ chat connection never appears in /v1/mail accounts.
    const mailView = (await t.get('/v1/mail?account=' + account)).body;
    expect(mailView.items.map((m: any) => m.subject)).toEqual(['QQ邮箱阅读与转待办验收邮件']);
    expect(mailView.accounts.some((c: any) => c.connectionId === qqChatId || c.provider === 'qq')).toBe(false);
    const activeMailId = lookup('170001:8801', account);

    // 2. Repeat sync is idempotent: 1 mail record and 1 inbox item.
    t.ctx.clock.pin(now + 6000);
    await run(page([activeMsg], 'qq-prod-cursor-2', false), account);
    expect((await t.get('/v1/mail?account=' + account)).body.items).toHaveLength(1);
    const inboxItems = (await t.get('/v1/inbox')).body.items.filter((i: any) => i.source.connectionId === account);
    expect(inboxItems).toHaveLength(1);
    expect(inboxItems[0].source).toMatchObject({
      type: 'email',
      connectionId: account,
      mailId: activeMailId,
      href: '/email/' + activeMailId,
    });

    // 3. Before explicit open, bodyState is unopened, search for >5000-char tail keyword returns 0, and reply/source URL points to https://mail.qq.com/.
    expect((await t.get('/v1/mail/' + activeMailId)).body).toMatchObject({
      body: '',
      bodyState: 'unopened',
      unread: true,
      mailboxUrl: 'https://mail.qq.com/',
    });
    expect((await t.get('/v1/search?q=qq-tail-needle-5000&types=email')).body.total).toBe(0);
    expect(readBody).not.toHaveBeenCalled();

    // Explicit open reads >5000-char body and marks read only in Stone House; subsequent read-only IMAP syncs (where server flag stays unread: true) keep local unread: false.
    readBody.mockResolvedValueOnce({
      body: '文'.repeat(5020) + ' qq-tail-needle-5000',
      attachments: [{ name: 'qq-attachment.txt', size: '2 KB' }],
    });
    await t.send('POST', '/v1/mail/' + activeMailId + '/read');
    const openedBody = await t.get('/v1/mail/' + activeMailId + '/body');
    expect(openedBody.status).toBe(200);
    expect(openedBody.body.body).toContain('qq-tail-needle-5000');
    expect((await t.get('/v1/search?q=qq-tail-needle-5000&types=email')).body.total).toBe(1);

    t.ctx.clock.pin(now + 8000);
    await run(page([activeMsg], 'qq-prod-cursor-3', false), account);
    expect((await t.get('/v1/mail/' + activeMailId)).body).toMatchObject({
      unread: false,
      bodyState: 'cached',
      mailboxUrl: 'https://mail.qq.com/',
      attachments: [{ name: 'qq-attachment.txt', size: '2 KB' }],
    });
    expect(readBody).toHaveBeenCalledTimes(1);

    // 4. Dual-entry task conversion (/email and /inbox) yields the exact same task and links back to the original QQ email.
    const taskFromEmail = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'email', id: activeMailId },
    });
    expect(taskFromEmail.status).toBe(201);
    expect(taskFromEmail.body.created).toBe(true);
    const taskFromInbox = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'inbox', id: inboxItems[0].id },
    });
    expect(taskFromInbox.status).toBe(200);
    expect(taskFromInbox.body.created).toBe(false);
    expect(taskFromInbox.body.task.id).toBe(taskFromEmail.body.task.id);
    expect(taskFromInbox.body.task.source).toMatchObject({
      type: 'email',
      connectionId: account,
      mailId: activeMailId,
      href: '/email/' + activeMailId,
    });
    expect((await t.get('/v1/mail/' + activeMailId)).body.taskId).toBe(taskFromEmail.body.task.id);

    // 5. Disposable auth code failure (needs_reauth) and reconnection recovery on disposableQq never disrupt the active QQ mailbox or QQ chat connection.
    const dispCachedId = lookup('170002:9001', disposableQq);
    const dispUnopenedId = lookup('170002:9002', disposableQq);
    readBody.mockResolvedValueOnce({ body: '测试号已缓存正文', attachments: [] });
    expect((await t.get('/v1/mail/' + dispCachedId + '/body')).status).toBe(200);
    const dispLastSuccess = (await t.get('/v1/connections/' + disposableQq)).body.lastSuccessAt;
    expect(dispLastSuccess).toBeTruthy();

    t.ctx.clock.pin(now + 12_000);
    sync.mockRejectedValueOnce(new MailProviderError('auth', 'NO LOGIN [AUTHENTICATIONFAILED] code revoked'));
    await run(page([], 'ignored'), disposableQq);
    expect((await t.get('/v1/connections/' + disposableQq)).body).toMatchObject({
      status: 'needs_reauth',
      lastErrorCode: 'MAIL_REAUTH_REQUIRED',
      lastSuccessAt: dispLastSuccess,
    });
    expect((await t.get('/v1/mail/' + dispCachedId + '/body')).body.body).toBe('测试号已缓存正文');
    const uncachedBlocked = await t.get('/v1/mail/' + dispUnopenedId + '/body');
    expect(uncachedBlocked.status).toBe(409);
    expect(uncachedBlocked.body.error).toMatchObject({
      code: 'MAIL_REAUTH_REQUIRED',
      nextAction: { kind: 'open_connection', href: '/connections?focus=' + disposableQq },
    });

    // Active in-use QQ Mail connection and QQ Chat connection remain 'ok' and sync normally.
    expect((await t.get('/v1/connections/' + account)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    expect((await t.get('/v1/connections/' + qqChatId)).body).toMatchObject({
      provider: 'qq',
      category: 'chat',
      status: 'ok',
    });
    await run(page([activeMsg], 'qq-prod-cursor-4', false), account);
    expect((await t.get('/v1/connections/' + account)).body).toMatchObject({ status: 'ok', lastErrorCode: null });

    // Reconnect disposableQq with a replacement authorization code and verify recovery.
    const rotatedDisposable = t.ctx.secrets.seal(
      JSON.stringify({ provider: 'qqmail', email: 'test-verify@foxmail.com', authCode: 'disposable-qq-code-2' }),
    );
    t.ctx.db.run(
      "UPDATE connections SET credentials_enc = ?, status = 'ok', last_error_code = NULL, version = version + 1 WHERE id = ?",
      [rotatedDisposable, disposableQq],
    );
    t.ctx.clock.pin(now + 16_000);
    await run(page([disposableCached, disposableUnopened], 'qq-disp-cursor-2', false), disposableQq);
    expect((await t.get('/v1/connections/' + disposableQq)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    readBody.mockResolvedValueOnce({ body: '重连恢复后读取的QQ邮件正文', attachments: [] });
    expect((await t.get('/v1/mail/' + dispUnopenedId + '/body')).body.body).toBe('重连恢复后读取的QQ邮件正文');
  });

  it('verifies SZU Student Mail (szu_exmail) 30-day retention, Beijing time, >5000-char read-only body & Seen preservation, /email + /inbox task convergence, and dedicated-password revocation isolation', async () => {
    const szuActive = 'conn_szu_active';
    const szuDisposable = 'conn_szu_disposable';
    const gmailActive = 'conn_gmail_peer';

    const insertMailConn = (id: string, provider: 'szu_exmail' | 'gmail', email: string, creds: object) => {
      const sealed = t.ctx.secrets.seal(JSON.stringify(creds));
      const label = provider === 'szu_exmail' ? '深大学生邮箱 · ' + email : 'Gmail · ' + email;
      const adapter = provider === 'gmail' ? 'gmail-api' : 'imap';
      t.ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter,
          status, can_read, can_send_as_self, read_scope, reply_scope, credentials_enc, created_at, updated_at)
         VALUES (?, ?, ?, 'email', ?, ?, ?, ?, 'ok', 1, 0, '读取收件箱', '在原邮箱回复', ?, ?, ?)`,
        [id, owner, provider, label, email, email, adapter, sealed, now, now],
      );
    };

    insertMailConn(szuActive, 'szu_exmail', '20240001@mails.szu.edu.cn', {
      provider: 'szu_exmail',
      email: '20240001@mails.szu.edu.cn',
      authCode: 'szu-active-dedicated-pass',
    });
    insertMailConn(szuDisposable, 'szu_exmail', '20240002@mails.szu.edu.cn', {
      provider: 'szu_exmail',
      email: '20240002@mails.szu.edu.cn',
      authCode: 'szu-disposable-dedicated-pass-1',
    });
    insertMailConn(gmailActive, 'gmail', 'owner@gmail.com', {
      provider: 'gmail',
      email: 'owner@gmail.com',
      refreshToken: 'gmail-active-refresh',
    });

    const szuTestMsg: MailHeader = {
      ...header('1732198140:802', now + 2000, true),
      fromName: '深大计算机与软件学院',
      fromEmail: 'csse@mails.szu.edu.cn',
      subject: '深大学生邮箱首次同步后阅读与转待办验收',
      preview: '',
    };
    const szuOlderThan30Days: MailHeader = {
      ...header('1732198140:801', now - 31 * DAY, true),
      subject: '超 30 天深大历史邮件',
      preview: '',
    };
    const dispCachedMsg: MailHeader = {
      ...header('1732199999:901', now + 1500, true),
      subject: '测试专用密码已缓存深大邮件',
    };
    const dispUncachedMsg: MailHeader = {
      ...header('1732199999:902', now + 1800, true),
      subject: '测试专用密码未读深大邮件',
    };

    t.ctx.clock.pin(now + 4000);
    await run(page([szuTestMsg, szuOlderThan30Days], 'szu-cursor-1', true), szuActive);
    await run(page([dispCachedMsg, dispUncachedMsg], 'szu-disp-cursor-1', true), szuDisposable);
    await run(page([header('gm-peer-1', now - DAY)], 'gm-cursor-1', true), gmailActive);

    // Evidence 1 (连接正常): connection status is ok, lastSuccessAt recorded, 30-day window enforced, repeat sync idempotent.
    const activeConn = (await t.get('/v1/connections/' + szuActive)).body;
    expect(activeConn).toMatchObject({
      id: szuActive,
      provider: 'szu_exmail',
      status: 'ok',
      canRead: true,
      canSendAsSelf: false,
      lastErrorCode: null,
    });
    expect(activeConn.lastSuccessAt).toMatch(/\+08:00$/);

    t.ctx.clock.pin(now + 6000);
    await run(page([szuTestMsg], 'szu-cursor-2', false), szuActive);
    const szuList = (await t.get('/v1/mail?account=' + szuActive)).body;
    expect(szuList.items.map((m: any) => m.subject)).toEqual(['深大学生邮箱首次同步后阅读与转待办验收']);
    const szuMailId = lookup('1732198140:802', szuActive);

    // Passive detail before opening: unopened, Beijing time (+08:00), reply URL points to Tencent Exmail webmail, search for >5000-char tail returns 0.
    const passiveDetail = (await t.get('/v1/mail/' + szuMailId)).body;
    expect(passiveDetail).toMatchObject({
      body: '',
      bodyState: 'unopened',
      unread: true,
      mailboxUrl: 'https://exmail.qq.com/login',
    });
    expect(passiveDetail.receivedAt).toMatch(/\+08:00$/);
    expect(passiveDetail.provenance.syncedAt).toMatch(/\+08:00$/);
    expect((await t.get('/v1/search?q=szu-tail-needle-5000&types=email')).body.total).toBe(0);
    expect(readBody).not.toHaveBeenCalled();

    // Evidence 2 (测试邮件已读到): explicit open reads >5000-char body, indexes tail keyword, marks local_read=1 while server flag stays unread.
    readBody.mockResolvedValueOnce({
      body: '荔'.repeat(5030) + ' szu-tail-needle-5000',
      attachments: [{ name: 'szu-experiment-guide.pdf', size: '3 KB' }],
    });
    await t.send('POST', '/v1/mail/' + szuMailId + '/read');
    const openedBody = await t.get('/v1/mail/' + szuMailId + '/body');
    expect(openedBody.status).toBe(200);
    expect(openedBody.body.body).toContain('szu-tail-needle-5000');
    expect((await t.get('/v1/search?q=szu-tail-needle-5000&types=email')).body.total).toBe(1);

    // Subsequent sync where Tencent Exmail still reports unread: true (because EXAMINE + BODY.PEEK never modifies \Seen) keeps local unread: false.
    t.ctx.clock.pin(now + 8000);
    await run(page([szuTestMsg], 'szu-cursor-3', false), szuActive);
    expect((await t.get('/v1/mail/' + szuMailId)).body).toMatchObject({
      unread: false,
      bodyState: 'cached',
      mailboxUrl: 'https://exmail.qq.com/login',
      attachments: [{ name: 'szu-experiment-guide.pdf', size: '3 KB' }],
    });
    expect(readBody).toHaveBeenCalledTimes(1);

    // Dual-entry task conversion from /email and /inbox converges on the exact same task and links back to /email/{mailId}.
    const szuInboxItems = (await t.get('/v1/inbox')).body.items.filter((i: any) => i.source.connectionId === szuActive);
    expect(szuInboxItems).toHaveLength(1);
    const taskFromEmail = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'email', id: szuMailId },
    });
    expect(taskFromEmail.status).toBe(201);
    expect(taskFromEmail.body.created).toBe(true);
    const taskFromInbox = await t.send('POST', '/v1/tasks/from-source', {
      source: { type: 'inbox', id: szuInboxItems[0].id },
    });
    expect(taskFromInbox.status).toBe(200);
    expect(taskFromInbox.body.created).toBe(false);
    expect(taskFromInbox.body.task.id).toBe(taskFromEmail.body.task.id);
    expect(taskFromInbox.body.task.source).toMatchObject({
      type: 'email',
      connectionId: szuActive,
      mailId: szuMailId,
      href: '/email/' + szuMailId,
    });
    expect((await t.get('/v1/mail/' + szuMailId)).body.taskId).toBe(taskFromEmail.body.task.id);

    // Evidence 3 (服务商已撤销 / 专用密码过期隔离验证): test on szuDisposable without touching active szuActive, Gmail, or QQ Mail.
    const dispCachedId = lookup('1732199999:901', szuDisposable);
    const dispUncachedId = lookup('1732199999:902', szuDisposable);
    readBody.mockResolvedValueOnce({ body: '测试号已缓存深大邮件正文', attachments: [] });
    expect((await t.get('/v1/mail/' + dispCachedId + '/body')).status).toBe(200);
    const dispLastSuccess = (await t.get('/v1/connections/' + szuDisposable)).body.lastSuccessAt;
    expect(dispLastSuccess).toBeTruthy();

    t.ctx.clock.pin(now + 12_000);
    sync.mockRejectedValueOnce(new MailProviderError('auth', 'NO LOGIN [AUTHENTICATIONFAILED] dedicated password revoked'));
    await run(page([], 'ignored'), szuDisposable);
    expect((await t.get('/v1/connections/' + szuDisposable)).body).toMatchObject({
      status: 'needs_reauth',
      lastErrorCode: 'MAIL_REAUTH_REQUIRED',
      lastSuccessAt: dispLastSuccess,
    });
    expect((await t.get('/v1/mail/' + dispCachedId + '/body')).body.body).toBe('测试号已缓存深大邮件正文');
    const blockedUncached = await t.get('/v1/mail/' + dispUncachedId + '/body');
    expect(blockedUncached.status).toBe(409);
    expect(blockedUncached.body.error).toMatchObject({
      code: 'MAIL_REAUTH_REQUIRED',
      nextAction: { kind: 'open_connection', href: '/connections?focus=' + szuDisposable },
    });

    // Active SZU Student Mail, Gmail, and QQ Mail connections remain 'ok' and continue syncing.
    for (const peerId of [szuActive, gmailActive, account]) {
      expect((await t.get('/v1/connections/' + peerId)).body).toMatchObject({ status: 'ok', lastErrorCode: null });
    }
    await run(page([szuTestMsg], 'szu-cursor-4', false), szuActive);
    expect((await t.get('/v1/connections/' + szuActive)).body).toMatchObject({ status: 'ok', lastErrorCode: null });

    // Retention check: when the SZU email later exceeds the 30-day window, expireMail clears body/preview/search/inbox while preserving the linked task pointer.
    t.ctx.clock.pin(now + 2000 + 30 * DAY + 1);
    expect((await t.get('/v1/search?q=szu-tail-needle-5000&types=email')).body.total).toBe(0);
    expect((await t.get('/v1/mail/' + szuMailId)).body).toMatchObject({
      body: '',
      preview: '',
      bodyState: 'removed',
      taskId: taskFromEmail.body.task.id,
      mailboxUrl: 'https://exmail.qq.com/login',
    });
    expect((await t.get('/v1/mail/' + szuMailId + '/body')).status).toBe(410);
    expect((await t.get('/v1/tasks/' + taskFromEmail.body.task.id)).body).toMatchObject({
      id: taskFromEmail.body.task.id,
      source: { mailId: szuMailId, href: '/email/' + szuMailId },
    });
  });
});

it('upgrades queued real mailbox jobs from a previous installation without changing demo jobs or dedupe keys', () => {
  const db = new Db(':memory:');
  try {
    const upgrade = migrations.findIndex(m => m.id === '011_parallel_job_resources');
    migrate(db, migrations.slice(0, upgrade));
    db.run("INSERT INTO owners(id,display_name,created_at) VALUES ('owner','fixture',0)");
    for (const id of ['real', 'demo']) {
      db.run(`INSERT INTO connections (id,owner_id,provider,category,display_name,external_account_id,adapter,status,
        can_read,can_send_as_self,is_demo,created_at,updated_at)
        VALUES (?, 'owner', 'gmail','email','fixture',?,'fixture','ok',1,0,?,0,0)`, [id, id, id === 'demo']);
      db.run(`INSERT INTO jobs (id,owner_id,kind,payload,status,run_at,dedupe_key,created_at,updated_at)
        VALUES (?,'owner','connection.sync',?,'queued',0,?,0,0)`, [id, JSON.stringify({ connectionId: id, trigger: 'manual' }), 'sync:' + id]);
    }
    migrate(db, migrations);
    expect(db.get("SELECT kind, serial_key, dedupe_key FROM jobs WHERE id='real'")).toMatchObject({
      kind: 'mail.sync', serial_key: 'sync:real', dedupe_key: 'sync:real',
    });
    expect(db.get("SELECT kind, serial_key FROM jobs WHERE id='demo'")).toMatchObject({ kind: 'connection.sync', serial_key: null });
  } finally {
    db.close();
  }
});
