import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import {
  savedClientFingerprint,
  SavedSourceError,
  type SavedAdapter,
  type SavedPage,
} from '../src/connectors/saved/types.js';
import {
  getSavedAccess,
  maintainSavedCollections,
  pruneSavedMembership,
} from '../src/modules/collections/saved-sync.js';

const owner = DEMO_IDS.owner;
const videoId = 'abcdefghij1';
const entry = {
  id: 'playlist-entry',
  url: 'https://www.youtube.com/watch?v=' + videoId,
  title: 'Official title',
};
const empty: SavedPage = { items: [], next: null };
let app: TestApp;
const page = vi.fn<SavedAdapter['page']>();
const refresh = vi.fn<SavedAdapter['refresh']>();
function due() {
  app.ctx.db.run('UPDATE saved_accounts SET next_sync_at=0');
  maintainSavedCollections(app.ctx);
  return app.ctx.jobs.drain();
}
function read() {
  return app.ctx.db.get<{ id: string; title: string; personal_note: string }>(
    'SELECT id,title,personal_note FROM collection_items WHERE owner_id=? AND canonical_url=?',
    [owner, entry.url],
  );
}
beforeEach(async () => {
  page.mockReset();
  refresh.mockReset();
  app = await makeApp({ credentialsKey: Buffer.alloc(32, 6) });
  const adapter: SavedAdapter = {
    page,
    refresh,
    authorize: vi.fn(),
    exchange: vi.fn(),
    identity: vi.fn(),
    targets: vi.fn(),
  };
  app.ctx.savedSources.youtube = {
    app: { clientId: 'mock', redirectUri: 'http://localhost/callback' },
    adapter,
  };
  const token = app.ctx.secrets.seal(
    JSON.stringify({
      clientFingerprint: savedClientFingerprint('youtube', app.ctx.savedSources.youtube.app),
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 3600000,
    }),
  );
  app.ctx.db.run(
    `INSERT INTO saved_accounts(owner_id,provider,external_id,account_name,credentials_enc,targets_json)
    VALUES (?,'youtube','example','Demo',?,?)`,
    [owner, token, JSON.stringify([{ id: 'list', name: 'test' }])],
  );
});
afterEach(async () => {
  await app.close();
});
it('rechecks YouTube channel and playlist names and continues the remaining lists when an upstream playlist disappears', async () => {
  const ctx = app.ctx;
  const removed = { ...entry, id: 'gone', url: 'https://www.youtube.com/watch?v=removed0001' };
  ctx.db.run('UPDATE saved_accounts SET targets_json=?', [
    JSON.stringify([
      { id: 'list', name: 'before rename' },
      { id: 'removed-list', name: 'old list' },
    ]),
  ]);
  page.mockImplementation(async (_token, target) => ({
    items: [target === 'list' ? entry : removed],
    next: null,
  }));
  await due();
  expect(ctx.db.get('SELECT 1 FROM collection_items WHERE canonical_url=?', [removed.url])).toBeDefined();
  const adapter = ctx.savedSources.youtube!.adapter;
  adapter.identity = vi.fn(async () => ({ id: 'example', name: 'current channel' }));
  adapter.targets = vi.fn(async () => [
    { id: 'list', name: 'renamed list' },
    { id: 'unselected', name: 'never read' },
  ]);
  ctx.db.run('UPDATE saved_accounts SET last_error=?', ['target']);
  await due();
  await due();
  expect(ctx.db.get('SELECT 1 FROM collection_items WHERE canonical_url=?', [removed.url])).toBeUndefined();
  expect(read()?.title).toBe(entry.title);
  expect(ctx.db.get('SELECT account_name,targets_json FROM saved_accounts')).toEqual({
    account_name: 'current channel',
    targets_json: JSON.stringify([{ id: 'list', name: 'renamed list' }]),
  });
  expect(page.mock.calls.filter(([, target]) => target === 'unselected')).toEqual([]);
});
it('publishes only complete official lists and preserves personal edits after upstream removal', async () => {
  page
    .mockResolvedValueOnce({ items: [entry], next: 'second' })
    .mockRejectedValueOnce(new SavedSourceError('quota', 60000));
  await due();
  expect(read()).toBeUndefined();
  expect(app.ctx.db.get<{ status: string }>('SELECT status FROM saved_accounts')?.status).toBe('error');
  page.mockResolvedValueOnce(empty);
  await due();
  expect(page.mock.calls.at(-1)?.[2]).toBe('second');
  expect(read()?.title).toBe(entry.title);
  const id = read()!.id;
  expect((await app.send('PATCH', '/v1/collections/' + id, { personalNote: 'My note' })).status).toBe(200);
  page.mockResolvedValue(empty);
  await due();
  expect(read()?.personal_note).toBe('My note');
  expect(read()?.title).not.toBe(entry.title);
  expect(app.ctx.db.get('SELECT 1 FROM saved_members')).toBeUndefined();
});
it('does not reinsert an item locally deleted while it stays bookmarked', async () => {
  page.mockResolvedValue({ items: [entry], next: null });
  await due();
  const id = read()!.id;
  expect((await app.send('DELETE', '/v1/collections/' + id)).status).toBe(200);
  await due();
  expect(read()).toBeUndefined();
  page.mockResolvedValue(empty);
  await due();
  page.mockResolvedValue({ items: [entry], next: null });
  await due();
  expect(read()?.title).toBe(entry.title);
});
it('discards a reply after disconnect and removes source-only records without deleting existing personal items', async () => {
  page.mockResolvedValueOnce({ items: [entry], next: null });
  await due();
  expect(read()).toBeDefined();
  page.mockImplementationOnce(async () => {
    pruneSavedMembership(app.ctx, owner, 'youtube', []);
    app.ctx.db.run('DELETE FROM saved_accounts WHERE owner_id=?', [owner]);
    return { items: [entry], next: null };
  });
  await due();
  expect(read()).toBeUndefined();
  expect(app.ctx.db.get('SELECT 1 FROM saved_snapshot')).toBeUndefined();
});

it('expires an unverified YouTube grant and invalidates the old revision while a page is in flight', async () => {
  page.mockResolvedValueOnce({ items: [entry], next: null });
  await due();
  const before = app.ctx.db.get<{ revision: number }>('SELECT revision FROM saved_accounts')!.revision;
  page.mockImplementationOnce(async () => {
    app.ctx.db.run('UPDATE saved_accounts SET last_success_at=?', [Date.now() - 31 * 86400000]);
    maintainSavedCollections(app.ctx);
    return { items: [entry], next: null };
  });
  await due();
  expect(read()).toBeUndefined();
  expect(app.ctx.db.get('SELECT status,credentials_enc,revision FROM saved_accounts')).toEqual({
    status: 'needs_reauth',
    credentials_enc: '',
    revision: before + 1,
  });
  expect(app.ctx.db.get('SELECT 1 FROM saved_snapshot')).toBeUndefined();
});

it('shares a rotating refresh grant across selection changes and rejects a replaced client before using the token', async () => {
  const ctx = app.ctx;
  const source = ctx.savedSources.youtube!;
  const fingerprint = savedClientFingerprint('youtube', source.app);
  const expired = {
    accessToken: 'expired',
    refreshToken: 'first',
    expiresAt: 0,
    clientFingerprint: fingerprint,
  };
  ctx.db.run('UPDATE saved_accounts SET credentials_enc=?', [ctx.secrets.seal(JSON.stringify(expired))]);
  const rotated = { accessToken: 'new-access', refreshToken: 'second', expiresAt: Date.now() + 3600000 };
  let release!: (value: typeof rotated) => void;
  refresh.mockReturnValue(
    new Promise<typeof rotated>((resolve) => {
      release = resolve;
    }),
  );
  const a = getSavedAccess(ctx, owner, 'youtube');
  ctx.db.run('UPDATE saved_accounts SET revision=revision+1');
  const b = getSavedAccess(ctx, owner, 'youtube');
  release(rotated);
  expect(await Promise.all([a, b])).toEqual(['new-access', 'new-access']);
  expect(refresh).toHaveBeenCalledTimes(1);
  const row = ctx.db.get<{ credentials_enc: string }>('SELECT credentials_enc FROM saved_accounts')!;
  expect(JSON.parse(ctx.secrets.open(row.credentials_enc))).toEqual({
    ...rotated,
    clientFingerprint: fingerprint,
  });
  source.app = { ...source.app, clientId: 'another-app' };
  await expect(getSavedAccess(ctx, owner, 'youtube')).rejects.toMatchObject({ kind: 'auth' });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('refreshes a provider-rejected access token once before expiry and retries the same page', async () => {
  const expired = Object.assign(new SavedSourceError('auth'), { rejectedAccessToken: true });
  page.mockRejectedValueOnce(expired).mockResolvedValueOnce({ items:[entry],next:null });
  refresh.mockResolvedValue({accessToken:'new',expiresAt:Date.now()+3600_000});
  await due();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(page.mock.calls.map(([token]) => token)).toEqual(['access','new']);
  expect(read()?.title).toBe(entry.title);
});

it('retains the completed snapshot and grant when the early refresh encounters a temporary outage', async () => {
  page.mockResolvedValueOnce({items:[entry],next:null});
  await due();
  page.mockRejectedValueOnce(Object.assign(new SavedSourceError('auth'), {rejectedAccessToken:true}));
  refresh.mockRejectedValueOnce(new SavedSourceError('temporary',7200_000));
  await due();
  expect(read()?.title).toBe(entry.title);
  const row = app.ctx.db.get<{status:string;next_sync_at:number;credentials_enc:string}>('SELECT * FROM saved_accounts')!;
  expect(row.status).toBe('error');
  expect(row.credentials_enc).toBeTruthy();
  expect(row.next_sync_at).toBeGreaterThan(Date.now()+7100_000);
});
