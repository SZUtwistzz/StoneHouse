import { afterEach, describe, expect, it, vi } from 'vitest';
import { XSavedAdapter } from '../src/connectors/saved/x.js';

const app = { clientId: 'fixture-id', redirectUri: 'https://workbench.example/callback' };
const scopes = ['bookmark.read', 'offline.access', 'tweet.read', 'users.read'];
const stamp = Date.UTC(2026, 10, 24);
const token = {
  access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer',
  expires_in: 7200, scope: scopes.join(' '),
};

function fixture() {
  const request = vi.fn<typeof fetch>();
  return { request, adapter: new XSavedAdapter(request) };
}

afterEach(() => vi.useRealTimers());

describe('X API v2 · owner bookmarks', () => {
  it('builds the official read-only user authorization with S256', () => {
    const { adapter } = fixture();
    const url = new URL(adapter.authorize({ ...app, clientSecret: 'fixture-secret' }, 'nonce+&=', 'challenge'));
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: app.clientId, redirect_uri: app.redirectUri, state: 'nonce+&=',
      code_challenge: 'challenge', code_challenge_method: 'S256', scope: expect.any(String),
    });
    expect(url.searchParams.get('scope')!.split(' ').sort()).toEqual(scopes);
  });

  it.each([false, true])('exchanges and refreshes with the registered client authentication (secret=%s)', async confidential => {
    const { request, adapter } = fixture();
    vi.useFakeTimers().setSystemTime(stamp);
    request.mockResolvedValueOnce(Response.json(token)).mockResolvedValueOnce(Response.json({
      ...token, refresh_token: 'rotated', access_token: 'renewed',
    }));
    const registration = confidential ? { ...app, clientSecret: 'fixture-secret' } : app;
    await expect(adapter.exchange(registration, 'fixture+code', 'fixture-verifier')).resolves.toEqual({
      accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: stamp + 7200_000,
    });
    await expect(adapter.refresh(registration, 'fixture-refresh')).resolves.toMatchObject({ accessToken: 'renewed', refreshToken: 'rotated' });
    const calls = request.mock.calls.map(args => new Request(...args));
    const [exchange, refresh] = calls as [Request, Request];
    const client = confidential ? {} : { client_id: app.clientId };
    for (const req of calls) {
      expect(req.url).toBe('https://api.x.com/2/oauth2/token');
      expect(req.method).toBe('POST');
      expect(req.redirect).toBe('error');
      expect(req.headers.get('content-type')).toContain('application/x-www-form-urlencoded');
      expect(req.headers.get('authorization')).toBe(confidential ? 'Basic ' + Buffer.from('fixture-id:fixture-secret').toString('base64') : null);
    }
    expect(Object.fromEntries(new URLSearchParams(await exchange.text()))).toEqual({
      ...client, grant_type: 'authorization_code', redirect_uri: app.redirectUri, code: 'fixture+code', code_verifier: 'fixture-verifier',
    });
    expect(Object.fromEntries(new URLSearchParams(await refresh.text()))).toEqual({
      ...client, grant_type: 'refresh_token', refresh_token: 'fixture-refresh',
    });
  });

  it('requires offline authorization and preserves the existing refresh token when a refresh omits its replacement', async () => {
    const { request, adapter } = fixture();
    const { refresh_token, ...withoutRefresh } = token;
    request.mockResolvedValueOnce(Response.json(withoutRefresh))
      .mockResolvedValueOnce(Response.json(withoutRefresh))
      .mockResolvedValueOnce(Response.json({ ...token, scope: 'tweet.read users.read' }))
      .mockResolvedValueOnce(Response.json({ ...token, scope: token.scope + ' dm.read' }));
    await expect(adapter.exchange(app, 'code', 'verifier')).rejects.toMatchObject({ kind: 'auth' });
    await expect(adapter.refresh(app, refresh_token)).resolves.toMatchObject({ refreshToken: refresh_token });
    await expect(adapter.exchange(app, 'code', 'verifier')).rejects.toMatchObject({ kind: 'auth' });
    await expect(adapter.exchange(app, 'code', 'verifier')).rejects.toMatchObject({ kind: 'auth' });
  });

  it.each([false, true])('revokes at the official endpoint with the registered client (secret=%s)', async confidential => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({ revoked: true }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const registration = confidential ? { ...app, clientSecret: 'fixture-secret' } : app;
    const accessOnly = { accessToken: 'fixture+access', expiresAt: stamp };
    await adapter.revoke(registration, { ...accessOnly, refreshToken: 'fixture+refresh' });
    await adapter.revoke(registration, accessOnly);
    const submitted = [];
    for (const args of request.mock.calls) {
      const req = new Request(...args);
      expect(req.method).toBe('POST');
      expect(req.url).toBe('https://api.x.com/2/oauth2/revoke');
      expect(req.redirect).toBe('error');
      expect(req.headers.get('content-type')).toContain('application/x-www-form-urlencoded');
      expect(req.headers.get('authorization')).toBe(confidential ? 'Basic ' + Buffer.from('fixture-id:fixture-secret').toString('base64') : null);
      submitted.push(Object.fromEntries(new URLSearchParams(await req.text())));
    }
    expect(submitted).toEqual([
      { client_id: app.clientId, token: 'fixture+refresh' }, { client_id: app.clientId, token: 'fixture+access' },
    ]);
  });

  it('keeps unsuccessful revocation distinguishable from confirmation', async () => {
    const { request, adapter } = fixture();
    const grant = { accessToken: 'fixture', expiresAt: stamp };
    request.mockResolvedValueOnce(Response.json({ revoked: false }))
      .mockResolvedValueOnce(new Response('temporarily unavailable', { status: 503 }));
    await expect(adapter.revoke(app, grant)).rejects.toMatchObject({ kind: 'temporary' });
    await expect(adapter.revoke(app, grant)).rejects.toMatchObject({ kind: 'temporary' });
  });

  it('derives the single bookmark target from the authenticated account and reads two pages one at a time', async () => {
    const { request, adapter } = fixture();
    const owner = { id: '9123456789012345678', name: 'Synthetic Owner', username: 'example' };
    const id = '9123456789012345679';
    request.mockResolvedValueOnce(Response.json({ data: owner })).mockResolvedValueOnce(Response.json({ data: owner }))
      .mockResolvedValueOnce(Response.json({
        data: [{ id, text: 'private fixture content' }], meta: { result_count: 1, next_token: 'opaque+&=' },
      })).mockResolvedValueOnce(Response.json({ meta: { result_count: 0 } }));
    expect(await adapter.identity('user')).toEqual({ id: owner.id, name: owner.name });
    expect(await adapter.targets('user')).toEqual([{ id: owner.id, name: '我的书签' }]);
    const first = await adapter.page('user', owner.id, null);
    expect(first).toEqual({ items: [{ id, url: 'https://x.com/i/status/' + id, title: 'X 帖文 ' + id }], next: 'opaque+&=' });
    expect(await adapter.page('user', owner.id, first.next)).toEqual({ items: [], next: null });
    const calls = request.mock.calls.map(args => new Request(...args));
    expect(calls.map(req => new URL(req.url).pathname)).toEqual(['/2/users/me', '/2/users/me', ...Array(2).fill('/2/users/' + owner.id + '/bookmarks')]);
    for (const req of calls) {
      expect(new URL(req.url).origin).toBe('https://api.x.com');
      expect(req.method).toBe('GET');
      expect(req.redirect).toBe('error');
      expect(req.headers.get('authorization')).toBe('Bearer user');
    }
    expect(Object.fromEntries(new URL(calls[2]!.url).searchParams)).toEqual({
      max_results: '100',
      expansions: 'author_id,attachments.media_keys',
      'tweet.fields': 'author_id,note_tweet,entities,attachments',
      'user.fields': 'name,username,protected',
      'media.fields': 'alt_text',
    });
    expect(new URL(calls[3]!.url).searchParams.get('pagination_token')).toBe('opaque+&=');
  });

  it('extracts public tweet title, author and summary while keeping protected tweets opaque', async () => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({
      data: [
        {
          id: '1001',
          author_id: '501',
          text: 'Short preview https://t.co/abc123',
          note_tweet: { text: 'Deep dive into transformer KV cache quantization and serving latency.\nSecond line details. https://t.co/abc123' },
        },
        {
          id: '1002',
          author_id: '502',
          text: 'Private thoughts that must never enter the index',
        },
        {
          id: '1003',
          author_id: '501',
          text: 'https://t.co/onlymedia',
        },
      ],
      includes: {
        users: [
          { id: '501', name: 'Andrej Karpathy', username: 'karpathy', protected: false },
          { id: '502', name: 'Locked User', username: 'locked', protected: true },
        ],
      },
      meta: { result_count: 3 },
    }));
    const page = await adapter.page('user', '42', null);
    expect(page.next).toBeNull();
    expect(page.items).toEqual([
      {
        id: '1001',
        url: 'https://x.com/i/status/1001',
        title: 'Andrej Karpathy：Deep dive into transformer KV cache quantization and serving…',
        author: 'Andrej Karpathy (@karpathy)',
        summary: 'Deep dive into transformer KV cache quantization and serving latency. Second line details.',
      },
      {
        id: '1002',
        url: 'https://x.com/i/status/1002',
        title: 'X 帖文 1002',
      },
      {
        id: '1003',
        url: 'https://x.com/i/status/1003',
        title: 'Andrej Karpathy 的 X 帖文',
        author: 'Andrej Karpathy (@karpathy)',
        summary: '',
      },
    ]);
  });

  it('reads link previews and image alt text for public posts whose own text is only t.co links', async () => {
    const { request, adapter } = fixture();
    const preview = {
      start: 0, end: 23, url: 'https://t.co/link01', expanded_url: 'https://example.com/kv-cache', display_url: 'example.com/kv-cache',
      status: 200, title: 'Serving LLMs with a paged KV cache', description: 'How paging cuts memory waste\nwhen batching requests.',
      unwound_url: 'https://example.com/kv-cache',
    };
    request.mockResolvedValueOnce(Response.json({
      data: [
        // Link post: X resolved the page and returned its title and description.
        { id: '2001', author_id: '601', text: 'https://t.co/link01', entities: { urls: [preview] } },
        // Image post: only the image alt text says what it shows; the pic.x.com entity has no preview.
        {
          id: '2002', author_id: '601', text: 'https://t.co/pic02',
          attachments: { media_keys: ['3_2002'] },
          entities: { urls: [{ start: 0, end: 19, url: 'https://t.co/pic02', expanded_url: 'https://x.com/a/status/2002/photo/1', display_url: 'pic.x.com/pic02' }] },
        },
        // X Article: the post links to x.com/i/article and the preview carries the Article headline.
        {
          id: '2003', author_id: '601', text: 'https://t.co/art03',
          entities: { urls: [{ start: 0, end: 19, url: 'https://t.co/art03', expanded_url: 'https://x.com/i/article/2003', display_url: 'x.com/i/article/2003', title: 'Notes on evaluating agents' }] },
        },
        // Video without alt text and a link X could not describe: nothing readable, so the summary stays empty.
        {
          id: '2004', author_id: '601', text: 'https://t.co/vid04 https://t.co/dead04',
          attachments: { media_keys: ['13_2004'] },
          entities: { urls: [{ start: 0, end: 19, url: 'https://t.co/vid04', expanded_url: 'https://x.com/a/status/2004/video/1', display_url: 'pic.x.com/vid04' },
            { start: 20, end: 39, url: 'https://t.co/dead04', expanded_url: 'https://example.com/gone', display_url: 'example.com/gone', status: 404 }] },
        },
        // The post's own words win over the link preview.
        { id: '2005', author_id: '601', text: 'Worth reading https://t.co/link01', entities: { urls: [{ ...preview, start: 14, end: 37 }] } },
        // A protected author stays opaque even when X describes the link.
        { id: '2006', author_id: '602', text: 'https://t.co/link01', entities: { urls: [preview] } },
      ],
      includes: {
        users: [
          { id: '601', name: 'Synthetic Writer', username: 'writer', protected: false },
          { id: '602', name: 'Locked Writer', username: 'locked', protected: true },
        ],
        media: [
          { media_key: '3_2002', type: 'photo', alt_text: 'Bar chart of GPU memory use before and after paging' },
          { media_key: '13_2004', type: 'video' },
        ],
      },
      meta: { result_count: 6 },
    }));
    const { items } = await adapter.page('user', '42', null);
    const author = 'Synthetic Writer (@writer)';
    expect(items).toEqual([
      {
        id: '2001', url: 'https://x.com/i/status/2001', author,
        title: 'Synthetic Writer：Serving LLMs with a paged KV cache',
        summary: 'Serving LLMs with a paged KV cache How paging cuts memory waste when batching requests.',
      },
      {
        id: '2002', url: 'https://x.com/i/status/2002', author,
        title: 'Synthetic Writer：Bar chart of GPU memory use before and after paging',
        summary: 'Bar chart of GPU memory use before and after paging',
      },
      {
        id: '2003', url: 'https://x.com/i/status/2003', author,
        title: 'Synthetic Writer：Notes on evaluating agents',
        summary: 'Notes on evaluating agents',
      },
      { id: '2004', url: 'https://x.com/i/status/2004', author, title: 'Synthetic Writer 的 X 帖文', summary: '' },
      { id: '2005', url: 'https://x.com/i/status/2005', author, title: 'Synthetic Writer：Worth reading', summary: 'Worth reading' },
      { id: '2006', url: 'https://x.com/i/status/2006', title: 'X 帖文 2006' },
    ]);
  });

  it('keeps syncing when X changes the shape of link previews or media', async () => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({
      data: [{
        id: '3001', author_id: '701', text: 'https://t.co/odd01',
        entities: { urls: [{ start: 0, end: 19, title: { text: 'unexpected' } }] }, attachments: 'unexpected',
      }],
      includes: { users: [{ id: '701', name: 'Synthetic Writer', protected: false }], media: [{ alt_text: 'no key' }] },
      meta: { result_count: 1, next_token: 'next' },
    }));
    expect(await adapter.page('user', '42', null)).toEqual({
      items: [{ id: '3001', url: 'https://x.com/i/status/3001', author: 'Synthetic Writer', title: 'Synthetic Writer 的 X 帖文', summary: '' }],
      next: 'next',
    });
  });

  it('rejects a nonnumeric target before an outbound request', async () => {
    const { request, adapter } = fixture();
    await expect(adapter.page('user', 'me', null)).rejects.toMatchObject({ kind: 'target' });
    expect(request).not.toHaveBeenCalled();
  });

  it('distinguishes an empty bookmark list from a broken page', async () => {
    const { request, adapter } = fixture();
    for (const body of [{}, { meta: { result_count: 2 } }, { data: [{ id: 123 }] },
      { errors: [{ title: 'Unavailable' }], meta: { result_count: 0 } }]) {
      request.mockResolvedValueOnce(Response.json(body));
      await expect(adapter.page('user', '123', 'repeated')).rejects.toMatchObject({ kind: 'temporary' });
    }
  });

  it('invalidates a stale or stalled pagination checkpoint so the scheduler can rescan', async () => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({ meta: { result_count: 0, next_token: 'repeated' } }))
      .mockResolvedValueOnce(Response.json({ title: 'Invalid Request' }, { status: 400 }));
    await expect(adapter.page('user', '42', 'repeated')).rejects.toMatchObject({ kind: 'target' });
    await expect(adapter.page('user', '42', 'expired')).rejects.toMatchObject({ kind: 'target' });
  });

  it('allows specific unavailable posts to be skipped while continuing pagination', async () => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({
      data: [{ id: '123' }], errors: [{ type: 'https://api.x.com/2/problems/resource-not-found', resource_type: 'tweet', resource_id: '234' }],
      meta: { result_count: 1, next_token: 'next' },
    }));
    expect(await adapter.page('user', '42', null)).toMatchObject({ items: [{ id: '123' }], next: 'next' });
  });

  it('surfaces quota delays from X without an immediate retry', async () => {
    const { request, adapter } = fixture();
    vi.useFakeTimers().setSystemTime(stamp);
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: {
      'retry-after': '25', 'x-rate-limit-reset': String(stamp / 1000 + 45),
    } })).mockResolvedValueOnce(new Response(null, { status: 402 }));
    await expect(adapter.page('user', '42', null)).rejects.toMatchObject({ kind: 'quota', retryAfterMs: 45_000 });
    await expect(adapter.page('user', '42', null)).rejects.toMatchObject({ kind: 'billing' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('keeps an explicit usage cap separate from a revoked grant even with HTTP 403', async () => {
    const { request, adapter } = fixture();
    request.mockResolvedValueOnce(Response.json({ type: 'https://api.x.com/2/problems/usage-capped' }, { status: 403 }));
    await expect(adapter.page('user', '42', null)).rejects.toMatchObject({ kind: 'quota' });
  });

  it('reports revoked grants, denied access, unavailable targets and transient faults without leaking upstream detail', async () => {
    const { request, adapter } = fixture();
    for (const [status, kind] of [[401, 'auth'], [403, 'auth'], [404, 'target'], [503, 'temporary']] as const) {
      request.mockResolvedValueOnce(Response.json({ detail: 'private fixture detail' }, { status }));
      await expect(adapter.page('user', '42', null)).rejects.toMatchObject({ kind, message: kind });
    }
    request.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
      .mockRejectedValueOnce(new Error('private fixture detail'));
    await expect(adapter.refresh(app, 'revoked')).rejects.toMatchObject({ kind: 'auth' });
    await expect(adapter.identity('user')).rejects.toMatchObject({ kind: 'temporary', message: 'temporary' });
  });
});

it('retains the user grant when the provider reports app enrollment or a specific resource denial', async () => {
  const {request,adapter} = fixture();
  for (const [type,kind] of [['client-forbidden','temporary'],['not-authorized-for-resource','target'],['rate-limit-exceeded','quota']]) {
    request.mockResolvedValueOnce(Response.json({type:'https://api.x.com/2/problems/'+type},{status:403}));
    await expect(adapter.page('user','42',null)).rejects.toMatchObject({kind});
  }
});
