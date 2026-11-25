import { z } from 'zod';
import { sha256 } from '../../platform/crypto.js';
import { extractZhihuItem } from '../../modules/collections/url.js';
import { retryAfterDelay, SavedSourceError, type SavedAdapter, type SavedApp, type SavedEntry, type SavedPage, type SavedTarget, type SavedToken } from './types.js';

const maxInt64 = '9223372036854775807';
const integerToken = z.string().regex(/^(?:0|[1-9]\d{0,18})$/).refine(s => s.length < maxInt64.length || s <= maxInt64);
const folderId = integerToken.refine(s => s !== '0');
const folder = z.object({ UrlToken: folderId, Title: z.string(), IsPublic: z.boolean() });
const content = z.object({ ContentType: z.enum(['answer', 'article', 'question', 'pin', 'zvideo']), Url: z.string(), Title: z.string() });
const pageData = z.object({
  Items: z.array(content),
  Paging: z.object({ IsEnd: z.boolean(), NextOffset: z.string().nullish() }),
});

function requireSecret(value: string | undefined): string {
  if (!value || !/^[!-~]+$/.test(value)) throw new SavedSourceError('auth');
  return value;
}

export function personalToken(app: SavedApp): SavedToken {
  // This is an owner-managed secret. Only rotation / revocation changes it.
  return { accessToken: requireSecret(app.clientSecret), expiresAt: Number.MAX_SAFE_INTEGER };
}

function entry(row: z.infer<typeof content>): SavedEntry {
  const url = URL.canParse(row.Url) ? new URL(row.Url) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) throw new SavedSourceError('temporary');
  const object = extractZhihuItem(url);
  const kind = row.ContentType;
  let id: string | undefined;
  let canonical: string | undefined;
  if (object) {
    if (kind === 'answer' && (object.kind === 'answer' || object.kind === 'answer_only')) id = object.answerId;
    if (kind === 'article' && object.kind === kind) id = object.articleId;
    if (kind === 'question' && object.kind === kind) id = object.questionId;
    canonical = object.canonical;
  } else if ((kind === 'pin' || kind === 'zvideo') && /^(?:(?:www|m)\.)?zhihu\.com$/.test(url.hostname)) {
    const parts = /^\/(pin|zvideo)\/(\d{1,24})\/?$/.exec(url.pathname);
    if (parts && parts[1] === kind) {
      id = parts[2];
      canonical = 'https://www.zhihu.com/' + kind + '/' + id;
    }
  }
  if (!id || !canonical) throw new SavedSourceError('temporary');
  const labels = { answer: '知乎回答', article: '知乎文章', question: '知乎问题', pin: '知乎想法', zvideo: '知乎视频' };
  return { id: kind + ':' + id, title: row.Title.trim() || labels[kind], url: canonical };
}

function upstreamFailure(status: number, code: number | undefined, headers: Headers) {
  if (status === 429 || status === 402 || code === 30001 || code === 30002) {
    return new SavedSourceError('quota', retryAfterDelay(headers));
  }
  if (status === 401 || status === 403 || code === 20001) return new SavedSourceError('auth');
  if (status === 400 || status === 404 || code === 10001) return new SavedSourceError('target');
  return new SavedSourceError('temporary', retryAfterDelay(headers));
}

function parseData<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new SavedSourceError('temporary');
  return result.data;
}

export class ZhihuSavedAdapter implements SavedAdapter {
  constructor(private readonly request: typeof fetch = fetch) {}

  authorize(): never { throw new SavedSourceError('auth'); }
  async exchange(): Promise<never> { throw new SavedSourceError('auth'); }
  async refresh(): Promise<never> { throw new SavedSourceError('auth'); }

  async identity(access: string) {
    const hash = sha256(requireSecret(access));
    // Quota lookup authenticates the secret without consuming the owner's business allowance.
    // An empty capability list is valid and makes no claim about access to paid content.
    parseData(z.array(z.object({APIID:z.string()})), await this.get(access, 'quota', { APIIDs:'user_data' }));
    return { id: 'zhihu-credential:' + hash, name: '知乎凭据绑定' };
  }

  private async get(access: string, endpoint: 'quota' | 'favlists' | 'favlist_contents', params: Record<string, string>) {
    const url = new URL(endpoint === 'quota' ? 'quota' : 'user/' + endpoint, 'https://developer.zhihu.com/api/v1/');
    url.search = new URLSearchParams(params).toString();
    const token = requireSecret(access);
    let response: Response;
    try {
      response = await this.request(url, {
        headers: { Authorization: 'Bearer ' + token, 'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)) },
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
    } catch { throw new SavedSourceError('temporary'); }

    let data: unknown;
    try {
      // The wire representation of an Int64 folder token can exceed JS Number precision.
      data = JSON.parse(await response.text(), (key, value, context?: { source?: string }) =>
        key === 'UrlToken' && typeof value === 'number' ? context?.source : value);
    } catch { throw upstreamFailure(response.status, undefined, response.headers); }
    const envelope = z.object({ Code: z.number().int(), Data: z.unknown().optional() }).safeParse(data);
    const code = envelope.success ? envelope.data.Code : undefined;
    if (!response.ok || !envelope.success || code !== 0) throw upstreamFailure(response.status, code, response.headers);
    return envelope.data.Data;
  }

  async targets(access: string): Promise<SavedTarget[]> {
    const data = await this.get(access, 'favlists', { Limit: '20' });
    const { Items } = parseData(z.object({ Items: z.array(folder) }), data);
    return Items.filter(item => item.IsPublic).map(item => ({ id: item.UrlToken, name: item.Title.trim() || '知乎收藏夹' }));
  }

  async page(access: string, target: string, cursor: string | null): Promise<SavedPage> {
    const offset = cursor ?? '0';
    if (!folderId.safeParse(target).success || !integerToken.safeParse(offset).success) throw new SavedSourceError('target');
    const data = await this.get(access, 'favlist_contents', { FavlistUrlToken: target, Offset: offset, Limit: '20' });
    const { Items, Paging } = parseData(pageData, data);
    let next: string | null = null;
    if (!Paging.IsEnd) {
      const parsed = integerToken.safeParse(Paging.NextOffset);
      if (!parsed.success) throw new SavedSourceError('temporary');
      if (BigInt(parsed.data) <= BigInt(offset)) throw new SavedSourceError('target');
      next = parsed.data;
    }
    return { items: Items.map(entry), next };
  }
}
