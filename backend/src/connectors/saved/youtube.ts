import { z } from 'zod';
import { retryAfterDelay, SavedSourceError, type SavedAdapter, type SavedApp, type SavedEntry, type SavedPage, type SavedTarget, type SavedToken } from './types.js';

const scope = 'https://www.googleapis.com/auth/youtube.readonly';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const api = 'https://www.googleapis.com/youtube/v3/';
const liked = 'liked';
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const videoId = /^[A-Za-z0-9_-]{11}$/;
const title = z.string().min(1);
const named = z.object({ id: identifier, snippet: z.object({ title }) });
const video = z.object({
  id: identifier,
  snippet: z.object({
    title,
    channelTitle: z.string().optional(),
    description: z.string().optional(),
  }),
  status: z.object({ uploadStatus: z.enum(['processed', 'uploaded', 'failed', 'rejected', 'deleted']) }),
});
const membership = z.object({ contentDetails: z.object({ videoId: z.string().optional() }).optional() });
const cursor = z.string().min(1).max(4096);
const tokenData = z.object({
  access_token: z.string().min(1), expires_in: z.number().int().positive(),
  token_type: z.string().regex(/^bearer$/i), scope: z.string().optional(), refresh_token: z.string().min(1).optional(),
});
const googleError = z.object({
  error: z.union([z.string(), z.object({ errors: z.array(z.object({ reason: z.string() })).optional() })]),
});
const videoFields = 'pageInfo/totalResults,items(id,snippet/title,snippet/channelTitle,snippet/description,status/uploadStatus)';

class MissingVideo extends SavedSourceError {
  constructor() { super('target'); }
}

function readPage<T>(schema: z.ZodType<T>, data: unknown) {
  const page = z.object({
    items: z.array(schema).max(50).optional(), nextPageToken: cursor.optional(),
    pageInfo: z.object({ totalResults: z.number().int().nonnegative() }).optional(),
  }).safeParse(data);
  if (!page.success || (!page.data.items && page.data.pageInfo?.totalResults !== 0)) throw new SavedSourceError('temporary');
  return { items: page.data.items ?? [], nextPageToken: page.data.nextPageToken };
}

function failure(response: Response, data: unknown, readingTarget: boolean, resourceGet = false) {
  const parsed = googleError.safeParse(data);
  const error = parsed.success ? parsed.data.error : undefined;
  const reasons = typeof error === 'string' ? [error] : error?.errors?.map(item => item.reason) ?? [];
  if (response.status === 429 || reasons.some(r => ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'].includes(r)))
    return new SavedSourceError('quota', retryAfterDelay(response.headers));
  if (response.status >= 500 || response.status === 408) return new SavedSourceError('temporary', retryAfterDelay(response.headers));
  if (reasons.includes('youtubeSignupRequired')) return new SavedSourceError('target');
  if (response.status === 401 && resourceGet) return new SavedSourceError('auth', undefined, true);
  if (response.status === 401 || reasons.some(r => ['invalid_grant', 'invalid_client', 'invalid_scope', 'unauthorized_client', 'access_denied', 'insufficientPermissions', 'authError'].includes(r)))
    return new SavedSourceError('auth');
  if (reasons.some(r => ['accessNotConfigured', 'serviceDisabled'].includes(r))) return new SavedSourceError('temporary');
  if (response.status === 404 && reasons.includes('videoNotFound')) return new MissingVideo();
  if (readingTarget && [400, 403, 404].includes(response.status)) return new SavedSourceError('target');
  if (response.status === 403) return new SavedSourceError('auth');
  return new SavedSourceError('temporary');
}

function cleanYoutubeSnippet(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const flat = raw.replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  const chars = [...flat];
  return chars.length > 600 ? `${chars.slice(0, 600).join('').trimEnd()}…` : flat;
}

function entry(item: z.infer<typeof video>): SavedEntry {
  const author = item.snippet.channelTitle?.trim() || undefined;
  const summary = cleanYoutubeSnippet(item.snippet.description);
  return {
    id: item.id,
    title: item.snippet.title,
    url: 'https://www.youtube.com/watch?v=' + item.id,
    ...(author ? { author } : {}),
    ...(summary ? { summary } : {}),
  };
}

export class YoutubeSavedAdapter implements SavedAdapter {
  constructor(private readonly request: typeof fetch = fetch) {}

  authorize(app: SavedApp, state: string, challenge: string): string {
    if (!app.clientSecret || !state || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new SavedSourceError('auth');
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: app.clientId, redirect_uri: app.redirectUri, response_type: 'code', scope,
      state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
      include_granted_scopes: 'false',
    }).toString();
    return url.href;
  }

  private async send(url: URL | string, init: RequestInit): Promise<Response> {
    try {
      return await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new SavedSourceError('temporary');
    }
  }

  private async json(url: URL | string, init: RequestInit, readingTarget = false): Promise<unknown> {
    const response = await this.send(url, init);
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) throw failure(response, data, readingTarget, (init.method ?? 'GET') === 'GET');
    if (data === null) throw new SavedSourceError('temporary');
    return data;
  }

  private async token(app: SavedApp, fields: Record<string, string>, priorRefresh?: string): Promise<SavedToken> {
    if (!app.clientSecret) throw new SavedSourceError('auth');
    const raw = await this.json(tokenUrl, {
      method: 'POST', body: new URLSearchParams({ ...fields, client_id: app.clientId, client_secret: app.clientSecret }),
    });
    const parsed = tokenData.safeParse(raw);
    if (!parsed.success) throw new SavedSourceError('auth');
    const grant = parsed.data;
    // Google may omit the unchanged scope and refresh token on rotation.
    if ((!priorRefresh || grant.scope !== undefined) && grant.scope?.trim() !== scope) throw new SavedSourceError('auth');
    const refreshToken = grant.refresh_token ?? priorRefresh;
    if (!refreshToken) throw new SavedSourceError('auth');
    return { accessToken: grant.access_token, refreshToken, expiresAt: Date.now() + grant.expires_in * 1000 };
  }

  async exchange(app: SavedApp, code: string, verifier: string) {
    if (!code || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new SavedSourceError('auth');
    return this.token(app, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: app.redirectUri });
  }

  async refresh(app: SavedApp, refreshToken: string) {
    if (!refreshToken) throw new SavedSourceError('auth');
    return this.token(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, refreshToken);
  }

  async revoke(_app: SavedApp, token: SavedToken): Promise<void> {
    const response = await this.send('https://oauth2.googleapis.com/revoke', {
      method: 'POST', body: new URLSearchParams({ token: token.refreshToken ?? token.accessToken }),
    });
    if (response.status === 200) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    const data: unknown = await response.json().catch(() => null);
    const error = googleError.safeParse(data);
    if (response.status === 400 && error.success && error.data.error === 'invalid_token') return;
    throw failure(response, data, false);
  }

  private get(access: string, resource: string, params: Record<string, string>, readingTarget = false) {
    const url = new URL(resource, api);
    url.search = new URLSearchParams(params).toString();
    return this.json(url, { headers: { Authorization: 'Bearer ' + access } }, readingTarget);
  }

  async identity(access: string) {
    const data = await this.get(access, 'channels', { part: 'snippet', mine: 'true', fields: 'pageInfo/totalResults,items(id,snippet/title)' });
    const { items } = readPage(named, data);
    const channel = items[0];
    if (!channel || items.length !== 1) throw new SavedSourceError('target');
    return { id: channel.id, name: channel.snippet.title };
  }

  async targets(access: string): Promise<SavedTarget[]> {
    const targets = new Map([[liked, '喜欢的视频']]);
    const seen = new Set<string>();
    const params: Record<string, string> = { part: 'snippet', mine: 'true', fields: 'nextPageToken,pageInfo/totalResults,items(id,snippet/title)', maxResults: '50' };
    for (;;) {
      const page = readPage(named, await this.get(access, 'playlists', params));
      for (const item of page.items) {
        if (item.id !== liked && item.id !== 'WL' && item.id !== 'HL') targets.set(item.id, item.snippet.title);
      }
      if (!page.nextPageToken) return Array.from(targets, ([id, name]) => ({ id, name }));
      if (seen.has(page.nextPageToken)) throw new SavedSourceError('temporary');
      seen.add(page.nextPageToken);
      params.pageToken = page.nextPageToken;
    }
  }

  async page(access: string, target: string, pageToken: string | null): Promise<SavedPage> {
    if (!identifier.safeParse(target).success || target === 'WL' || target === 'HL') throw new SavedSourceError('target');
    if (pageToken !== null && !cursor.safeParse(pageToken).success) throw new SavedSourceError('target');
    const params: Record<string, string> = { maxResults: '50' };
    if (pageToken !== null) params.pageToken = pageToken;
    if (target === liked) {
      const raw = await this.get(access, 'videos', { ...params, part: 'snippet,status', myRating: 'like', fields: 'nextPageToken,' + videoFields }, true);
      const page = readPage(video, raw);
      if (page.nextPageToken === pageToken) throw new SavedSourceError('temporary');
      return { items: page.items.filter(available).map(entry), next: page.nextPageToken ?? null };
    }
    const raw = await this.get(access, 'playlistItems', { ...params, part: 'contentDetails', playlistId: target,
      fields: 'nextPageToken,pageInfo/totalResults,items(contentDetails/videoId)' }, true);
    const page = readPage(membership, raw);
    if (page.nextPageToken === pageToken) throw new SavedSourceError('temporary');
    const ids = new Set<string>();
    for (const item of page.items) {
      const id = item.contentDetails?.videoId;
      if (id && videoId.test(id)) ids.add(id);
    }
    const next = page.nextPageToken ?? null;
    if (!ids.size) return { items: [], next };
    // Playlist rows can survive deletion or loss of access. Only the authorized video lookup supplies titles.
    const visible = await this.videoDetails(access, [...ids]);
    const byId = new Map(visible.filter(available).map(item => [item.id, entry(item)]));
    return { items: Array.from(ids).flatMap(id => byId.get(id) ?? []), next };
  }

  private async videoDetails(access: string, ids: string[]): Promise<z.infer<typeof video>[]> {
    try {
      const raw = await this.get(access, 'videos', { part: 'snippet,status', id: ids.join(','), fields: videoFields }, true);
      return readPage(video, raw).items;
    } catch (err) {
      if (!(err instanceof MissingVideo)) throw err;
      if (ids.length === 1) return [];
    }
    // A batch-level 404 does not identify the removed video. Probe only this page; any quota error stops the scan.
    const items: z.infer<typeof video>[] = [];
    for (const id of ids) items.push(...await this.videoDetails(access, [id]));
    return items;
  }
}

function available(item: z.infer<typeof video>) {
  return videoId.test(item.id) && ['uploaded', 'processed'].includes(item.status.uploadStatus);
}
