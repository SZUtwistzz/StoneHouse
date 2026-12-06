import { z } from 'zod';
import { retryAfterDelay, SavedSourceError, type SavedAdapter, type SavedApp, type SavedPage, type SavedToken } from './types.js';

const API = 'https://api.x.com/2';
const SCOPES = ['tweet.read', 'users.read', 'bookmark.read', 'offline.access'];
const XId = z.string().regex(/^[0-9]{1,19}$/);
const User = z.object({ data: z.object({ id: XId, name: z.string().min(1) }) });
const Grant = z.object({
  token_type: z.string(),
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});
const XAuthor = z.object({
  id: XId,
  name: z.string().optional(),
  username: z.string().optional(),
  protected: z.boolean().optional(),
});
const XPost = z.object({
  id: XId,
  text: z.string().optional(),
  author_id: XId.optional(),
  note_tweet: z.object({ text: z.string().optional() }).optional(),
  // Link previews and media keys only add readable text: a shape X changes must not fail the bookmark sync.
  entities: z.object({
    urls: z.array(z.object({ title: z.string().optional(), description: z.string().optional() })).optional(),
  }).optional().catch(undefined),
  attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional().catch(undefined),
});
const XMedia = z.object({ media_key: z.string(), alt_text: z.string().optional() });
const Bookmarks = z.object({
  data: z.array(XPost).optional(),
  includes: z.object({
    users: z.array(XAuthor).optional(),
    media: z.array(XMedia).optional().catch(undefined),
  }).optional(),
  meta: z.object({
    next_token: z.string().min(1).optional(),
    result_count: z.number().int().nonnegative().optional(),
  }).optional(),
  errors: z.array(z.object({
    type: z.string(),
    resource_type: z.string(),
    resource_id: XId,
  })).optional(),
});

function cleanTweetText(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const withoutTrailingTco = normalized.replace(/(?:\s*https?:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/g, '').trim();
  return withoutTrailingTco;
}

/**
 * A media, link or Article post can carry no words of its own beyond t.co links. X then still describes the
 * linked page (entities.urls title and description, "when available") and the image (alt_text, if the author
 * wrote one). One line per piece: the first becomes the title snippet.
 */
function linkAndImageText(post: z.infer<typeof XPost>, mediaByKey: Map<string, z.infer<typeof XMedia>>): string {
  const lines: string[] = [];
  const add = (text: string | undefined) => {
    const flat = text?.replace(/\s+/g, ' ').trim();
    if (flat && !lines.includes(flat)) lines.push(flat);
  };
  for (const link of post.entities?.urls ?? []) {
    add(link.title);
    add(link.description);
  }
  for (const key of post.attachments?.media_keys ?? []) add(mediaByKey.get(key)?.alt_text);
  return lines.join('\n');
}

function formatXBookmarkAuthor(author: z.infer<typeof XAuthor>): { display: string | null; short: string | null } {
  const name = author.name?.replace(/\s+/g, ' ').trim() || null;
  const handle = author.username?.trim() ? `@${author.username.trim().replace(/^@+/, '')}` : null;
  if (name && handle) {
    const display = name.toLowerCase() === handle.slice(1).toLowerCase() ? name : `${name} (${handle})`;
    return { display, short: name };
  }
  const single = name ?? handle;
  return { display: single, short: single };
}

function buildXBookmarkEntry(
  post: z.infer<typeof XPost>,
  usersById: Map<string, z.infer<typeof XAuthor>>,
  mediaByKey: Map<string, z.infer<typeof XMedia>>,
) {
  const url = 'https://x.com/i/status/' + post.id;
  const fallback = { id: post.id, url, title: 'X 帖文 ' + post.id };
  const author = post.author_id ? usersById.get(post.author_id) : undefined;
  // Fail closed: only index post text when X explicitly confirms the author account is public (protected === false).
  if (!author || author.protected !== false) return fallback;
  const { display, short } = formatXBookmarkAuthor(author);
  const rawText = post.note_tweet?.text ?? post.text ?? '';
  const cleaned = cleanTweetText(rawText) || linkAndImageText(post, mediaByKey);
  if (!cleaned) {
    return {
      id: post.id,
      url,
      title: short ? `${short} 的 X 帖文` : fallback.title,
      author: display,
      summary: '',
    };
  }
  const firstLine = cleaned.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find(Boolean) ?? cleaned.replace(/\s+/g, ' ');
  const firstChars = [...firstLine];
  const snippet = firstChars.length > 60 ? `${firstChars.slice(0, 60).join('').trimEnd()}…` : firstLine;
  const title = short ? `${short}：${snippet}` : snippet;
  const flat = cleaned.replace(/\s+/g, ' ').trim();
  const flatChars = [...flat];
  const summary = flatChars.length > 600 ? `${flatChars.slice(0, 600).join('').trimEnd()}…` : flat;
  return { id: post.id, url, title, author: display, summary };
}

function rateLimitDelay(headers: Headers): number | undefined {
  const now = Date.now();
  const delay = retryAfterDelay(headers) ?? 0;
  const reset = Number(headers.get('x-rate-limit-reset')) * 1000 - now;
  const wait = Math.max(Number.isSafeInteger(delay) ? delay : 0, Number.isSafeInteger(reset) ? reset : 0);
  return wait > 0 ? wait : undefined;
}

export class XSavedAdapter implements SavedAdapter {
  constructor(private readonly request: typeof fetch = fetch) {}

  authorize(app: SavedApp, state: string, challenge: string): string {
    const url = new URL('https://x.com/i/oauth2/authorize');
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: app.clientId,
      redirect_uri: app.redirectUri,
      scope: SCOPES.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  exchange(app: SavedApp, code: string, verifier: string): Promise<SavedToken> {
    return this.token(app, new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: app.redirectUri,
    }));
  }

  refresh(app: SavedApp, refreshToken: string): Promise<SavedToken> {
    return this.token(app, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }), refreshToken);
  }

  async revoke(app: SavedApp, token: SavedToken): Promise<void> {
    const body = new URLSearchParams({ client_id: app.clientId, token: token.refreshToken ?? token.accessToken });
    const receipt = await this.oauthPost(app, 'revoke', body);
    if (receipt !== undefined && !z.object({ revoked: z.literal(true) }).safeParse(receipt).success) {
      throw new SavedSourceError('temporary');
    }
  }

  private oauthPost(app: SavedApp, endpoint: 'token' | 'revoke', body: URLSearchParams): Promise<unknown> {
    const headers = new Headers({ 'content-type': 'application/x-www-form-urlencoded' });
    if (app.clientSecret) {
      const basic = Buffer.from(app.clientId + ':' + app.clientSecret).toString('base64');
      headers.set('authorization', 'Basic ' + basic);
    } else {
      body.set('client_id', app.clientId);
    }
    return this.json(API + '/oauth2/' + endpoint, { method: 'POST', headers, body });
  }

  private async token(app: SavedApp, body: URLSearchParams, previousRefreshToken?: string): Promise<SavedToken> {
    const response = await this.oauthPost(app, 'token', body);
    const parsed = Grant.safeParse(response);
    if (!parsed.success) throw new SavedSourceError('temporary');
    const grant = parsed.data;
    const refreshToken = grant.refresh_token ?? previousRefreshToken;
    if (grant.token_type.toLowerCase() !== 'bearer' || !refreshToken) throw new SavedSourceError('auth');
    // OAuth may omit scope when it matches the request. Refuse a different grant when X reports it.
    if (grant.scope !== undefined) {
      const granted = new Set(grant.scope.trim().split(/\s+/));
      if (granted.size !== SCOPES.length || !SCOPES.every(scope => granted.has(scope))) throw new SavedSourceError('auth');
    }
    return { accessToken: grant.access_token, refreshToken, expiresAt: Date.now() + grant.expires_in * 1000 };
  }

  async identity(accessToken: string): Promise<{ id: string; name: string }> {
    const parsed = User.safeParse(await this.get(API + '/users/me', accessToken));
    if (!parsed.success) throw new SavedSourceError('temporary');
    return parsed.data.data;
  }

  async targets(accessToken: string) {
    const owner = await this.identity(accessToken);
    return [{ id: owner.id, name: '我的书签' }];
  }

  async page(accessToken: string, target: string, cursor: string | null): Promise<SavedPage> {
    if (!XId.safeParse(target).success) throw new SavedSourceError('target');
    const url = new URL(API + '/users/' + target + '/bookmarks');
    url.searchParams.set('max_results', '100');
    url.searchParams.set('expansions', 'author_id,attachments.media_keys');
    url.searchParams.set('tweet.fields', 'author_id,note_tweet,entities,attachments');
    url.searchParams.set('user.fields', 'name,username,protected');
    url.searchParams.set('media.fields', 'alt_text');
    if (cursor !== null) url.searchParams.set('pagination_token', cursor);
    const parsed = Bookmarks.safeParse(await this.get(url.toString(), accessToken));
    if (!parsed.success) throw new SavedSourceError('temporary');
    const { data, includes, meta, errors } = parsed.data;
    // X can omit individual unavailable Posts from a successful page. Other errors leave the scan incomplete.
    for (const error of errors ?? []) {
      const post = error.resource_type === 'tweet' || error.resource_type === 'post';
      const unavailable = error.type.endsWith('/resource-not-found') || error.type.endsWith('/not-authorized-for-resource');
      if (!post || !unavailable) throw new SavedSourceError('temporary');
    }
    const count = meta?.result_count;
    if (!data && count !== 0) throw new SavedSourceError('temporary');
    const posts = data ?? [];
    if (count !== undefined && count !== posts.length) throw new SavedSourceError('temporary');
    if (meta?.next_token && meta.next_token === cursor) throw new SavedSourceError('target');
    const usersById = new Map((includes?.users ?? []).map((u) => [u.id, u]));
    const mediaByKey = new Map((includes?.media ?? []).map((m) => [m.media_key, m]));
    return {
      items: posts.map((post) => buildXBookmarkEntry(post, usersById, mediaByKey)),
      next: meta?.next_token ?? null,
    };
  }

  private get(url: string, accessToken: string): Promise<unknown> {
    return this.json(url, { method: 'GET', headers: { authorization: 'Bearer ' + accessToken } });
  }

  private async json(url: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new SavedSourceError('temporary');
    }
    let body: unknown;
    try {
      const raw = await response.text();
      if (raw) body = JSON.parse(raw);
    } catch {
      if (response.ok) throw new SavedSourceError('temporary');
    }
    if (response.ok) return body;
    const { status } = response;
    const problem = z.object({ type: z.string().optional(), error: z.string().optional() }).safeParse(body).data;
    if (status === 402) throw new SavedSourceError('billing', rateLimitDelay(response.headers));
    if (status === 429 || problem?.type?.endsWith('/usage-capped') || problem?.type?.endsWith('/rate-limit-exceeded')) {
      throw new SavedSourceError('quota', rateLimitDelay(response.headers));
    }
    if (status === 403 && problem?.type?.endsWith('/client-forbidden')) throw new SavedSourceError('temporary');
    if (status === 403 && problem?.type?.endsWith('/not-authorized-for-resource')) throw new SavedSourceError('target');
    if (status === 401 || status === 403) throw new SavedSourceError('auth', undefined, status === 401 && init.method === 'GET');
    if (status === 400 && init.method === 'POST') {
      if (problem?.error && ['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_scope', 'invalid_request'].includes(problem.error)) {
        throw new SavedSourceError('auth');
      }
    }
    if (status === 400 && new URL(url).searchParams.has('pagination_token')) throw new SavedSourceError('target');
    if (status === 404) throw new SavedSourceError('target');
    throw new SavedSourceError('temporary', retryAfterDelay(response.headers));
  }
}
