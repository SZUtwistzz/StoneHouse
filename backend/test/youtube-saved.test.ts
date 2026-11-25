import { describe, expect, it, vi } from 'vitest';
import { YoutubeSavedAdapter } from '../src/connectors/saved/youtube.js';

const app = { clientId: 'youtube-fixture', clientSecret: 'private-fixture', redirectUri: 'https://owner.example/callback' };
const scope = 'https://www.googleapis.com/auth/youtube.readonly';
const token = { access_token: 'access-fixture', refresh_token: 'refresh-fixture', token_type: 'Bearer', scope, expires_in: 3600 };
const verifier = 'v'.repeat(64);
const a = 'abcdefghij1', b = 'abcdefghij2', hidden = 'hidden12345';
function setup(...responses: Response[]) {
  const request = vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return next;
  });
  return { adapter: new YoutubeSavedAdapter(request), request };
}
const json = (data: unknown) => Response.json(data);
const video = (id: string, title: string) => ({ id, snippet: { title }, status: { uploadStatus: 'processed' } });

describe('YouTube saved lists, isolated Google transport', () => {
  it('requests only offline YouTube read access with a PKCE challenge and a dedicated callback', () => {
    const { adapter, request } = setup();
    const url = new URL(adapter.authorize(app, 'opaque-state', 'c'.repeat(43)));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: app.clientId, redirect_uri: app.redirectUri, response_type: 'code', scope, access_type: 'offline',
      prompt: 'consent', code_challenge_method: 'S256', code_challenge: 'c'.repeat(43), state: 'opaque-state',
    });
    expect(url.searchParams.get('include_granted_scopes')).not.toBe('true');
    expect(url.href).not.toContain(app.clientSecret);
    expect(request).not.toHaveBeenCalled();
  });

  it('exchanges on the fixed token endpoint and retains the previous refresh token when Google omits it', async () => {
    const { adapter, request } = setup(json(token), json({ ...token, scope: undefined, refresh_token: undefined }));
    const before = Date.now();
    const first = await adapter.exchange(app, 'fixture+code', verifier);
    expect(first.expiresAt).toBeGreaterThanOrEqual(before + 3600_000);
    expect(first.expiresAt).toBeLessThanOrEqual(Date.now() + 3600_000);
    expect(await adapter.refresh(app, first.refreshToken!)).toMatchObject({ accessToken: token.access_token, refreshToken: token.refresh_token });
    const forms = request.mock.calls.map(([url, init]) => {
      expect(String(url)).toBe('https://oauth2.googleapis.com/token');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      return Object.fromEntries(new URLSearchParams(String(init?.body)));
    });
    expect(forms).toEqual([
      { client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'authorization_code', code: 'fixture+code', code_verifier: verifier, redirect_uri: app.redirectUri },
      { client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'refresh_token', refresh_token: token.refresh_token },
    ]);
  });

  it('refuses incomplete offline enrollment, extra scopes and revoked grants', async () => {
    for (const fields of [{ refresh_token: undefined }, { scope: undefined }, { scope: scope + ' https://mail.google.com/' }, { token_type: 'unknown' }]) {
      const { adapter } = setup(json({ ...token, ...fields }));
      await expect(adapter.exchange(app, 'code', verifier)).rejects.toMatchObject({ kind: 'auth' });
    }
    const { adapter } = setup(Response.json({ error: 'invalid_grant', error_description: 'private fixture message' }, { status: 400 }));
    await expect(adapter.refresh(app, 'old')).rejects.toMatchObject({ kind: 'auth', message: 'auth' });
  });

  it('revokes with the refresh token, or the access token if none remains, accepting explicit invalidation', async () => {
    const { adapter, request } = setup(new Response(null, { status: 200 }),
      Response.json({ error: 'invalid_token' }, { status: 400 }));
    const grant = { accessToken: 'access-fixture', refreshToken: 'refresh+/&=', expiresAt: 0 };
    await adapter.revoke(app, grant);
    await adapter.revoke(app, { ...grant, refreshToken: undefined });
    expect(request.mock.calls.map(([url, init]) => {
      expect(String(url)).toBe('https://oauth2.googleapis.com/revoke');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      return Object.fromEntries(new URLSearchParams(String(init?.body)));
    })).toEqual([{ token: 'refresh+/&=' }, { token: 'access-fixture' }]);
  });

  it.each([[400, 'invalid_request'], [503, 'temporarily_unavailable']])('keeps revocation pending on %i %s', async (status, error) => {
    const { adapter } = setup(Response.json({ error }, { status: Number(status) }));
    await expect(adapter.revoke(app, { accessToken: 'fixture', expiresAt: 0 })).rejects.toMatchObject({ kind: 'temporary' });
  });

  it('identifies the selected channel and enumerates owned playlists across pages plus liked videos', async () => {
    const channel = { id: 'UC_owner', snippet: { title: '本人频道' } };
    const playlist = { id: 'PL_one', snippet: { title: '私人清单' } };
    const { adapter, request } = setup(json({ items: [channel] }), json({ items: [playlist], nextPageToken: 'p+2' }),
      json({ items: [playlist, { id: 'PL_two', snippet: { title: '其他清单' } }] }));
    expect(await adapter.identity('test')).toEqual({ id: 'UC_owner', name: '本人频道' });
    expect(await adapter.targets('test')).toEqual([{ id: 'liked', name: '喜欢的视频' }, { id: 'PL_one', name: '私人清单' }, { id: 'PL_two', name: '其他清单' }]);
    const urls = request.mock.calls.map(([input, init]) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://www.googleapis.com');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test');
      expect(init?.redirect).toBe('error');
      expect(url.searchParams.get('mine')).toBe('true');
      return url;
    });
    expect(urls.map(url => url.pathname)).toEqual(['/youtube/v3/channels','/youtube/v3/playlists','/youtube/v3/playlists']);
    expect(urls[2]!.searchParams.get('pageToken')).toBe('p+2');
  });

  it('joins only visible video resources in membership order and preserves the cursor across holes', async () => {
    const item = (videoId: string) => ({ contentDetails: { videoId } });
    const { adapter, request } = setup(json({ items: [item(a), item(hidden), item(b), item(a)], nextPageToken: 'next' }),
      json({ items: [video(b, '本人可读'), video(a, '可读视频')] }), json({ items: [item(hidden)], nextPageToken: 'last' }), json({ items: [] }));
    expect(await adapter.page('test', 'PL_one', null)).toEqual({ items: [
      { id: a, url: 'https://www.youtube.com/watch?v=' + a, title: '可读视频' },
      { id: b, url: 'https://www.youtube.com/watch?v=' + b, title: '本人可读' },
    ], next: 'next' });
    expect(await adapter.page('test', 'PL_one', 'next')).toEqual({ items: [], next: 'last' });
    const urls = request.mock.calls.map(([u]) => new URL(String(u)));
    expect(urls[0]!.searchParams.get('playlistId')).toBe('PL_one');
    expect(urls[1]!.searchParams.get('id')).toBe([a, hidden, b].join(','));
    expect(urls[2]!.searchParams.get('pageToken')).toBe('next');
  });

  it('reads likes with myRating and ignores deleted or failed uploads', async () => {
    const { adapter, request } = setup(json({ items: [video(a, '喜欢'), { ...video(b, '已移除'), status: { uploadStatus: 'deleted' } }] }));
    const page = await adapter.page('test', 'liked', 'likes-2');
    expect(page.items.map(item => item.id)).toEqual([a]);
    expect(page.next).toBeNull();
    const url = new URL(String(request.mock.calls[0]![0]));
    expect(url.pathname).toBe('/youtube/v3/videos');
    expect(url.searchParams.get('myRating')).toBe('like');
    expect(url.searchParams.get('pageToken')).toBe('likes-2');
  });

  it('recovers readable videos when a metadata batch returns videoNotFound, without dropping the playlist', async () => {
    const missing = () => Response.json({ error: { errors: [{ reason: 'videoNotFound' }] } }, { status: 404 });
    const { adapter, request } = setup(json({ items: [a, hidden].map(videoId => ({ contentDetails: { videoId } })) }),
      missing(), json({ items: [video(a, '原视频')] }), missing());
    const page = await adapter.page('test', 'PL_one', null);
    expect(page.items.map(item => item.id)).toEqual([a]);
    expect(request.mock.calls.slice(1).map(([url]) => new URL(String(url)).searchParams.get('id'))).toEqual([a + ',' + hidden, a, hidden]);
  });

  it('accepts an omitted items array only when Google explicitly reports zero results', async () => {
    const { adapter } = setup(json({ pageInfo: { totalResults: 0 } }), json({ pageInfo: { totalResults: 2 } }));
    expect(await adapter.targets('test')).toEqual([{ id: 'liked', name: '喜欢的视频' }]);
    await expect(adapter.page('test', 'liked', null)).rejects.toMatchObject({ kind: 'temporary' });
  });

  it.each([[403,'quotaExceeded','quota'],[403,'userRateLimitExceeded','quota'],[429,'','quota'],
    [401,'authError','auth'],[403,'insufficientPermissions','auth'],[403,'playlistItemsNotAccessible','target'],
    [404,'playlistNotFound','target'],[503,'backendError','temporary']] as const)('maps %i %s to %s', async (status, reason, kind) => {
    const { adapter, request } = setup(Response.json({ error: { message: 'private title', errors: [{ reason }] } },
      { status, headers: { 'retry-after': '120' } }));
    const err = adapter.page('test', 'PL_one', null);
    await expect(err).rejects.toMatchObject({ kind, message: kind, ...(kind === 'quota' ? { retryAfterMs: 120000 } : {}) });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('fails incomplete membership reads instead of returning an authoritative empty list', async () => {
    const { adapter } = setup(json({ items: [], nextPageToken: 'same' }), json({ items: [], nextPageToken: 'same' }), json({}));
    await expect(adapter.targets('test')).rejects.toMatchObject({ kind: 'temporary' });
    await expect(adapter.page('test', 'PL_one', null)).rejects.toMatchObject({ kind: 'temporary' });
  });
});
