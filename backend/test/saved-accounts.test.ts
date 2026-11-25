import { randomBytes, randomUUID } from 'node:crypto';
import { Secret } from 'otpauth';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { MailGateway } from '../src/connectors/mail/types.js';
import { SavedSourceError, type SavedAdapter, type SavedApp, type SavedTarget, type SavedToken } from '../src/connectors/saved/types.js';
import { maintainSavedCollections } from '../src/modules/collections/saved-sync.js';
import { hashPassword, sha256 } from '../src/platform/crypto.js';

const base = '/v1/collections/saved-accounts';
const host = 'localhost:5175';
const numericHost = '127.0.0.1:5175';
const providers = ['youtube', 'x', 'zhihu'] as const;
type Provider = typeof providers[number];
type Account = { name: string; revision: number; targets: SavedTarget[]; lastSuccessAt: string | null };
type AccountItem = { provider: Provider; configured: boolean; account: Account | null };
const lists = [{ id: 'list-one', name: '课程' }, { id: 'list-two', name: '音乐' }];
const password = randomUUID();
const token = { accessToken: 'synthetic-access-marker', refreshToken: 'synthetic-refresh-marker', expiresAt: Date.now() + 86_400_000 };

function stubAdapter() {
  return {
    authorize: vi.fn((app: SavedApp, state: string, challenge: string) => {
      const query = new URLSearchParams({ state, code_challenge: challenge, redirect_uri: app.redirectUri });
      return 'https://fixture.invalid/authorize?' + query;
    }),
    exchange: vi.fn<SavedAdapter['exchange']>().mockResolvedValue(token),
    refresh: vi.fn<SavedAdapter['refresh']>().mockResolvedValue(token),
    revoke: vi.fn<NonNullable<SavedAdapter['revoke']>>().mockResolvedValue(undefined),
    identity: vi.fn<SavedAdapter['identity']>().mockResolvedValue({ id: 'identity-one', name: '测试账号' }),
    targets: vi.fn<SavedAdapter['targets']>().mockResolvedValue(lists),
    page: vi.fn<SavedAdapter['page']>().mockResolvedValue({ items: [], next: null }),
  } satisfies SavedAdapter;
}
let built: BuiltApp, cookie: string, passwordHash: string;
let youtube: ReturnType<typeof stubAdapter>, x: ReturnType<typeof stubAdapter>, zhihu: ReturnType<typeof stubAdapter>;

async function login() {
  const res = await built.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { host },
    payload: { password, deviceName: 'Collection test', mode: 'cookie' } });
  expect(res.statusCode).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0]!;
}
beforeAll(async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  passwordHash = await hashPassword(password);
});
beforeEach(async () => {
  const { buildApp } = await import('../src/app.js');
  youtube = stubAdapter(); x = stubAdapter(); zhihu = stubAdapter();
  const config = loadConfig({ NODE_ENV: 'production', LOG_LEVEL: 'silent', DATABASE_PATH: ':memory:',
    CREDENTIALS_KEY: randomBytes(32).toString('base64') }, { domainTotp: new Secret({ size: 20 }).base32 });
  const registration = (provider: 'youtube' | 'x', adapter: SavedAdapter) => ({
    app: { clientId: 'fixture', clientSecret: 'synthetic-secret-marker',
      redirectUri: 'http://' + (provider === 'x' ? numericHost : host) + base + '/' + provider + '/callback' },
    adapter,
  });
  built = await buildApp(config, { mail: {} as MailGateway, savedSources: {
    youtube: registration('youtube', youtube), x: registration('x', x),
    zhihu: { app: { clientId: '', redirectUri: '', clientSecret: 'synthetic-personal-secret' }, adapter: { ...zhihu, revoke: undefined } },
  } });
  built.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
    ['owner', '隔离账号', passwordHash, Date.now()]);
  cookie = await login();
});
afterEach(async () => { await built?.close(); vi.restoreAllMocks(); });
afterAll(() => vi.unstubAllEnvs());

const request = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, extra: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload, headers: { host, cookie, 'idempotency-key': randomUUID(), ...extra } });
const start = (p: Provider, payload: object = {}) => request('POST', base + '/' + p + '/authorize', payload);
async function begin(p: 'youtube' | 'x' = 'youtube') {
  const res = await start(p, p === 'x' ? { acceptCharges: true } : {});
  expect(res.statusCode).toBe(200);
  return new URL(res.json().authorizationUrl);
}
function callback(state: string, options: { provider?: Provider; cookie?: string; host?: string; denied?: boolean } = {}) {
  const p = options.provider ?? 'youtube';
  const query = new URLSearchParams({ state, ...(options.denied ? { error: 'access_denied' } : { code: 'synthetic-code-marker' }) });
  return request('GET', base + '/' + p + '/callback?' + query, undefined,
    { host: options.host ?? host, cookie: options.cookie ?? cookie, 'sec-fetch-site': 'cross-site' });
}
async function account(p: Provider = 'youtube'): Promise<Account | null> {
  const res = await request('GET', base);
  expect(res.statusCode).toBe(200);
  return res.json<{ items: AccountItem[] }>().items.find(item => item.provider === p)!.account;
}
async function bindYoutube() {
  const url = await begin();
  const res = await callback(url.searchParams.get('state')!);
  expect(res.statusCode).toBe(303);
  expect(res.headers.location).toBe('/connections?saved=connected&provider=youtube');
  return (await account())!;
}
function storedYoutubeGrant(): SavedToken {
  const row = built.ctx.db.get<{ credentials_enc: string }>("SELECT credentials_enc FROM saved_accounts WHERE provider='youtube'")!;
  expect(row.credentials_enc).toMatch(/^v1\./);
  return JSON.parse(built.ctx.secrets.open(row.credentials_enc));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(ok => { resolve = ok; });
  return { promise, resolve };
}
const ifMatch = (revision: number) => ({ 'if-match': '"' + revision + '"' });
async function runSync() {
  maintainSavedCollections(built.ctx);
  await built.ctx.jobs.drain();
}
const targets = base + '/youtube/targets';
const select = (ids: string[], revision: number) => request('PUT', targets, { targetIds: ids }, ifMatch(revision));

it('shows configured sources, requires owner login and keeps machine authorizations and management private', async () => {
  expect((await request('GET', base, undefined, { cookie: '' })).statusCode).toBe(401);
  const list = await request('GET', base);
  expect(list.statusCode).toBe(200);
  expect(list.json().items).toEqual(expect.arrayContaining(providers.map(provider => ({ provider, configured: true, account: null }))));
  const publicHost = { host: 'stonehousedesk.cn' };
  for (const path of [base, targets, base + '/youtube/callback?state=test&code=test']) {
    expect((await request('GET', path, undefined, publicHost)).statusCode).toBe(404);
  }
  expect((await request('POST', base + '/x/authorize', { acceptCharges: true }, publicHost)).statusCode).toBe(404);
  expect((await request('GET', base, undefined, { host: numericHost })).statusCode).toBe(403);
  expect((await request('GET', base + '/youtube/callback?state=test&code=test', undefined, { host: numericHost })).statusCode).toBe(403);
  expect(x.authorize).not.toHaveBeenCalled();
  expect(youtube.exchange).not.toHaveBeenCalled();
});

it('redeems PKCE once, selects two targets with optimistic locking and checks identity on reauthorization', async () => {
  const auth = await begin();
  const state = auth.searchParams.get('state')!;
  const pending = built.ctx.db.get<{ state_hash: string; verifier_enc: string }>('SELECT state_hash,verifier_enc FROM saved_oauth_states')!;
  expect(pending.state_hash).toBe(sha256(state));
  expect(pending.verifier_enc).toMatch(/^v1\./);
  const res = await callback(state);
  expect(res.headers.location).toBe('/connections?saved=connected&provider=youtube');
  const verifier = youtube.exchange.mock.calls[0]![2];
  expect(sha256(verifier)).toBe(auth.searchParams.get('code_challenge'));
  expect(auth.searchParams.get('redirect_uri')).toBe('http://' + host + base + '/youtube/callback');
  const ready = await request('GET', targets);
  expect(ready.statusCode).toBe(200);
  expect(ready.json().items).toEqual(lists);
  const revision = ready.json().revision;
  expect((await request('PUT', targets, { targetIds: [] })).statusCode).toBe(400);
  expect((await select(['not-owned'], revision)).statusCode).toBe(400);
  expect((await select(lists.map(list => list.id), revision)).json()).toEqual({ ok: true });
  const selected = (await account())!;
  expect(selected.targets).toEqual(expect.arrayContaining(lists));
  expect(selected.targets).toHaveLength(2);
  youtube.page.mockResolvedValueOnce({ items: [{ id: 'video-entry', title: '隔离课程视频',
    url: 'https://www.youtube.com/watch?v=abcdefghij1' }], next: null });
  await runSync();
  const collections = async () => (await request('GET', '/v1/collections')).json().items;
  expect(await collections()).toMatchObject([{ title: '隔离课程视频' }]);
  expect(selected.revision).toBeGreaterThan(revision);
  expect((await select([], revision)).statusCode).toBe(412);
  expect((await request('DELETE', base + '/youtube', undefined, ifMatch(revision))).statusCode).toBe(412);
  youtube.exchange.mockResolvedValueOnce({ accessToken: 'same-identity-new-token', expiresAt: token.expiresAt });
  const previousGrant = Date.now() - 31 * 86_400_000;
  built.ctx.db.run("UPDATE saved_accounts SET granted_at=? WHERE owner_id='owner' AND provider='youtube'", [previousGrant]);
  expect((await bindYoutube()).targets).toEqual(selected.targets);
  const renewed = built.ctx.db.get<{ granted_at: number }>("SELECT granted_at FROM saved_accounts WHERE owner_id='owner' AND provider='youtube'");
  expect(renewed?.granted_at).toBeGreaterThan(previousGrant);
  expect(storedYoutubeGrant().refreshToken === token.refreshToken).toBe(true);
  expect(await collections()).toHaveLength(1);
  youtube.identity.mockResolvedValue({ id: 'identity-two', name: '另一账号' });
  youtube.exchange.mockResolvedValueOnce({ accessToken: 'new-identity-new-token', expiresAt: token.expiresAt });
  const switched = await bindYoutube();
  expect(storedYoutubeGrant().refreshToken).toBeUndefined();
  expect(await collections()).toEqual([]);
  expect(switched).toMatchObject({ name: '另一账号', targets: [], lastSuccessAt: null });
  expect((await request('DELETE', base + '/youtube', undefined, ifMatch(switched.revision))).json()).toMatchObject({ ok: true, remoteRevoked: true, manageUrl: expect.stringMatching(/^https:\/\//) });
  expect(youtube.revoke).toHaveBeenCalledTimes(1);
  expect(await account()).toBeNull();
  const stored = JSON.stringify(built.ctx.db.all('SELECT * FROM idempotency_keys'));
  for (const marker of [auth.href, state, verifier, token.accessToken, token.refreshToken, 'synthetic-secret-marker', 'synthetic-code-marker']) {
    expect(stored.includes(marker)).toBe(false);
  }
});

it('rejects wrong-session, superseded, expired, denied and duplicate callbacks before taking or reusing a grant', async () => {
  const superseded = (await begin()).searchParams.get('state')!;
  const active = (await begin()).searchParams.get('state')!;
  expect((await callback(superseded)).headers.location).toContain('saved=failed');
  const other = await login();
  expect((await callback(active, { cookie: other })).headers.location).toContain('saved=failed');
  expect(youtube.exchange).not.toHaveBeenCalled();
  const results = await Promise.all([callback(active), callback(active)]);
  expect(results.map(r => r.headers.location).sort()).toEqual([
    '/connections?saved=connected&provider=youtube', '/connections?saved=failed&provider=youtube',
  ]);
  expect(youtube.exchange).toHaveBeenCalledTimes(1);
  const denied = (await begin()).searchParams.get('state')!;
  expect((await callback(denied, { denied: true })).headers.location).toContain('saved=denied');
  expect((await callback(denied)).headers.location).toContain('saved=failed');
  const expired = (await begin()).searchParams.get('state')!;
  const later = Date.now() + 86_400_000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  expect((await callback(expired)).headers.location).toContain('saved=failed');
  expect(youtube.exchange).toHaveBeenCalledTimes(1);
});

it.each(['logout', 'disconnect', 'reauthorize'] as const)('discards an in-flight grant after %s', async action => {
  const initial = await bindYoutube();
  const state = (await begin()).searchParams.get('state')!;
  const entered = deferred(), resume = deferred();
  youtube.identity.mockImplementationOnce(async () => {
    entered.resolve();
    await resume.promise;
    return { id: 'late', name: '过期身份' };
  });
  const response = callback(state).then(r => r.headers.location);
  try {
    await entered.promise;
    if (action === 'logout') {
      expect((await request('POST', '/v1/auth/logout')).statusCode).toBe(200);
      cookie = await login();
    } else if (action === 'disconnect') {
      expect((await request('DELETE', base + '/youtube', undefined, ifMatch(initial.revision))).statusCode).toBe(200);
    } else {
      await bindYoutube();
    }
  } finally { resume.resolve(); }
  expect(await response).toContain('saved=failed');
  expect((await account())?.name ?? null).toBe(action === 'disconnect' ? null : initial.name);
});

it('requires X cost consent, transfers only its designated numeric callback to the cookie host and waits for a target selection', async () => {
  for (const payload of [{}, { acceptCharges: false }]) {
    const rejected = await start('x', payload);
    expect(rejected.statusCode).toBeGreaterThanOrEqual(400);
    expect(rejected.statusCode).toBeLessThan(500);
  }
  expect(x.authorize).not.toHaveBeenCalled();
  expect(x.identity).not.toHaveBeenCalled();
  const url = await begin('x');
  expect(url.searchParams.get('redirect_uri')).toBe('http://' + numericHost + base + '/x/callback');
  const state = url.searchParams.get('state')!;
  const alias = await callback(state, { provider: 'x', host: numericHost, cookie: '' });
  expect([302, 303, 307]).toContain(alias.statusCode);
  expect(x.exchange).not.toHaveBeenCalled();
  const dest = new URL(String(alias.headers.location));
  expect(dest.origin + dest.pathname).toBe('http://' + host + base + '/x/callback');
  expect(dest.searchParams.get('state')).toBe(state);
  expect(dest.searchParams.get('code')).toBe('synthetic-code-marker');
  const connected = await request('GET', dest.pathname + dest.search, undefined, { 'sec-fetch-site': 'cross-site' });
  expect(connected.headers.location).toBe('/connections?saved=connected&provider=x');
  expect((await account('x'))?.targets).toEqual([]);
  await runSync();
  expect(x.page).not.toHaveBeenCalled();
});

it('binds a Zhihu personal credential only after cost consent and stops locally when the source has no revoke operation', async () => {
  expect((await start('zhihu')).statusCode).toBe(400);
  expect(zhihu.identity).not.toHaveBeenCalled();
  const res = await start('zhihu', { acceptCharges: true });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ connected: true });
  expect(zhihu.identity).toHaveBeenCalledTimes(1);
  expect(zhihu.authorize).not.toHaveBeenCalled();
  expect(zhihu.exchange).not.toHaveBeenCalled();
  await runSync();
  expect(zhihu.page).not.toHaveBeenCalled();
  expect((await callback('unused', { provider: 'zhihu' })).statusCode).toBe(403);
  expect((await request('GET', base + '/zhihu/callback')).statusCode).toBe(404);
  const local = (await account('zhihu'))!;
  expect(local.targets).toEqual([]);
  const removed = await request('DELETE', base + '/zhihu', undefined, ifMatch(local.revision));
  expect(removed.json()).toMatchObject({ ok: true, remoteRevoked: false, manageUrl: expect.stringMatching(/^https:\/\//) });
  expect(await account('zhihu')).toBeNull();
});

it('stops local reads even when provider revocation fails and keeps provider error details private', async () => {
  const local = await bindYoutube();
  youtube.revoke.mockRejectedValueOnce(new Error('synthetic-revocation-detail'));
  const res = await request('DELETE', base + '/youtube', undefined, ifMatch(local.revision));
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ ok: true, remoteRevoked: false, manageUrl: expect.stringMatching(/^https:\/\//) });
  expect(res.body).not.toContain('synthetic-revocation-detail');
  expect(await account()).toBeNull();
  expect((await request('GET', targets)).statusCode).toBe(404);
  expect(youtube.targets).not.toHaveBeenCalled();
});

it('holds reauthorization until the previous remote revocation settles', async () => {
  const local = await bindYoutube();
  const entered = deferred(), resume = deferred();
  youtube.revoke.mockImplementationOnce(async () => {
    entered.resolve();
    await resume.promise;
  });
  const removal = request('DELETE', base + '/youtube', undefined, ifMatch(local.revision)).then(res => res.json());
  try {
    await entered.promise;
    expect(await account()).toBeNull();
    const blocked = await start('youtube');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe('SAVED_REVOCATION_PENDING');
  } finally { resume.resolve(); }
  expect(await removal).toMatchObject({ ok: true, remoteRevoked: true });
  expect((await bindYoutube()).revision).toBeGreaterThan(local.revision);
});

it('does not begin the X identity read after logout during the code exchange', async () => {
  const authorization = await begin('x');
  const entered = deferred(), resume = deferred();
  x.exchange.mockImplementationOnce(async () => {
    entered.resolve();
    await resume.promise;
    return token;
  });
  const state = authorization.searchParams.get('state')!;
  const response = callback(state, { provider: 'x' }).then(res => res.headers.location);
  try {
    await entered.promise;
    expect((await request('POST', '/v1/auth/logout')).statusCode).toBe(200);
  } finally { resume.resolve(); }
  expect(await response).toContain('saved=failed');
  expect(x.identity).not.toHaveBeenCalled();
  expect(x.page).not.toHaveBeenCalled();
});

it.each(['replaced client', 'legacy grant'] as const)('disconnects a %s locally without submitting the grant for remote revocation', async scenario => {
  const bound = await bindYoutube();
  if (scenario === 'replaced client') {
    built.ctx.savedSources.youtube!.app.clientId = 'replacement-client';
  } else {
    const legacy = built.ctx.secrets.seal(JSON.stringify(token));
    built.ctx.db.run("UPDATE saved_accounts SET credentials_enc=? WHERE provider='youtube'", [legacy]);
  }
  const removed = await request('DELETE', base + '/youtube', undefined, ifMatch(bound.revision));
  expect(removed.statusCode).toBe(200);
  expect(await account()).toBeNull();
  expect(youtube.revoke).toHaveBeenCalledTimes(0);
  expect(removed.json()).toEqual({ ok: true, remoteRevoked: false, manageUrl: 'https://myaccount.google.com/connections' });
});

it('does not inherit a refresh token when the same identity authorizes a replacement client', async () => {
  await bindYoutube();
  const original = storedYoutubeGrant();
  built.ctx.savedSources.youtube!.app.clientId = 'replacement-client';
  youtube.exchange.mockResolvedValueOnce({ accessToken: 'new-client-access', expiresAt: token.expiresAt });
  await bindYoutube();
  const rebound = storedYoutubeGrant();
  expect(rebound.refreshToken).toBeUndefined();
  expect(original.clientFingerprint).toEqual(expect.any(String));
  expect(rebound.clientFingerprint).toEqual(expect.any(String));
  expect(rebound.clientFingerprint).not.toBe(original.clientFingerprint);
});

it('retains a previously selected Zhihu folder outside the capped catalog while adding a currently visible folder', async () => {
  expect((await start('zhihu', {acceptCharges:true})).statusCode).toBe(200);
  const path = base + '/zhihu/targets';
  const first = {id:'981',name:'早期选择'};
  const second = {id:'982',name:'本次可见'};
  let revision = (await account('zhihu'))!.revision;
  zhihu.targets.mockResolvedValueOnce([first]);
  expect((await request('PUT',path,{targetIds:[first.id]},ifMatch(revision))).statusCode).toBe(200);
  revision = (await account('zhihu'))!.revision;
  zhihu.targets.mockResolvedValueOnce([second]);
  expect((await request('PUT',path,{targetIds:[first.id,second.id]},ifMatch(revision))).statusCode).toBe(200);
  expect((await account('zhihu'))!.targets).toEqual([first,second]);
  revision = (await account('zhihu'))!.revision;
  zhihu.targets.mockResolvedValueOnce([second]);
  expect((await request('PUT',path,{targetIds:[first.id,'unknown']},ifMatch(revision))).statusCode).toBe(400);
});

it.each(['billing','quota'] as const)('shows an initial X %s failure without exposing state or binding the account', async kind => {
  const url = await begin('x');
  x.identity.mockRejectedValueOnce(new SavedSourceError(kind));
  const result = await callback(url.searchParams.get('state')!,{provider:'x'});
  expect(result.headers.location).toBe('/connections?saved='+kind+'&provider=x');
  expect(await account('x')).toBeNull();
  expect(x.page).not.toHaveBeenCalled();
});

it('queues an immediate private sync with version check and blocks public host access', async () => {
  const url = await begin('x');
  expect((await callback(url.searchParams.get('state')!, { provider: 'x' })).headers.location).toBe('/connections?saved=connected&provider=x');
  const rev0 = (await account('x'))!.revision;
  // Cannot sync before choosing targets
  expect((await request('POST', base + '/x/sync', undefined, ifMatch(rev0))).statusCode).toBe(400);
  x.targets.mockResolvedValueOnce([{ id: '42', name: '我的书签' }]);
  expect((await request('PUT', base + '/x/targets', { targetIds: ['42'] }, ifMatch(rev0))).statusCode).toBe(200);
  const rev1 = (await account('x'))!.revision;
  // Push next_sync_at into the future, then trigger immediate sync
  built.ctx.db.run("UPDATE saved_accounts SET next_sync_at=? WHERE provider='x'", [Date.now() + 86_400_000]);
  expect((await request('POST', base + '/x/sync', undefined, ifMatch(rev0))).statusCode).toBe(412);
  const publicRes = await built.app.inject({ method: 'POST', url: base + '/x/sync', headers: { host: 'stonehousedesk.cn', cookie, ...ifMatch(rev1) } });
  expect(publicRes.statusCode).toBe(404);
  const okRes = await request('POST', base + '/x/sync', undefined, ifMatch(rev1));
  expect(okRes.statusCode).toBe(200);
  expect(okRes.json()).toEqual({ ok: true, queued: true });
  x.page.mockResolvedValueOnce({
    items: [{ id: '999', url: 'https://x.com/i/status/999', title: 'Alice：Agent workflow note', author: 'Alice (@alice)', summary: 'Agent workflow note' }],
    next: null,
  });
  await built.ctx.jobs.drain();
  expect(x.page).toHaveBeenCalledTimes(1);
});
