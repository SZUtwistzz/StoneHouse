import {
  TransientSourceError,
  type CodeHostAdapter,
  type CodeProfile,
  type CodeRepo,
  type ConnectionHandle,
} from '../types.js';

const DEFAULT_BASE_URL = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 50;
const MAX_REDIRECTS = 3;
const USERNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const GITHUB_HEADERS: Record<string, string> = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'Stone-House-Workbench',
};

/** Raised when GitHub confirms the requested username does not exist (HTTP 404). */
export class GithubUserNotFoundError extends Error {
  readonly code = 'GITHUB_USER_NOT_FOUND';
  constructor(username: string) {
    super(`未在 GitHub 找到用户 ${username}`);
  }
}

export class GithubRateLimitedError extends TransientSourceError {
  readonly retryAfterMs: number;

  constructor(headers: Headers) {
    super('GitHub 公开接口触发限流，请稍后重试', 'GITHUB_RATE_LIMITED');
    const now = Date.now();
    const after = headers.get('retry-after') ?? '';
    const delay = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now;
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000 - now;
    this.retryAfterMs = Math.max(0, Number.isSafeInteger(delay) ? delay : 0, Number.isSafeInteger(reset) ? reset : 0);
  }
}

export interface PublicGithubOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
  perPage?: number;
  maxPages?: number;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TransientSourceError('GitHub 返回的数据格式无效', 'GITHUB_INVALID_RESPONSE');
  }
  return value as JsonObject;
}

function asHttpUrl(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) {
    throw new TransientSourceError('GitHub 返回了无效的链接地址', 'GITHUB_INVALID_RESPONSE');
  }
  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseRepoId(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  throw new TransientSourceError('GitHub 返回的仓库 ID 无效', 'GITHUB_INVALID_RESPONSE');
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Parses RFC 8288 Link header and returns the `rel="next"` target URL, if any. */
export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  let next: string | null = null;
  for (const part of linkHeader.split(/,\s*(?=<)/)) {
    const target = /^\s*<([^<>]+)>([^<>]*)$/.exec(part);
    const rel = target?.[2]?.match(/;\s*rel\s*=\s*(?:"([^"]+)"|([\w-]+))\s*(?:;|$)/i);
    if (!target || !rel) {
      throw new TransientSourceError('GitHub 分页链接不完整，已保留上次同步数据', 'GITHUB_INVALID_RESPONSE');
    }
    if ((rel[1] ?? rel[2]!).toLowerCase().split(/\s+/).includes('next')) {
      if (next !== null) throw new TransientSourceError('GitHub 返回多条下一页链接', 'GITHUB_INVALID_RESPONSE');
      next = target[1]!;
    }
  }
  return next;
}

function isRateLimited(status: number, headers: Headers, message: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  if (headers.get('x-ratelimit-remaining') === '0') return true;
  if (headers.get('retry-after') !== null) return true;
  return /rate limit|secondary rate limit|abuse/i.test(message);
}

/**
 * Anonymous read-only adapter for official GitHub public REST endpoints:
 * - GET /users/{username}
 * - GET /users/{username}/repos
 */
export class PublicGithubAdapter implements CodeHostAdapter {
  readonly kind = 'code' as const;
  private readonly request: typeof fetch;
  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly timeoutMs: number;
  private readonly perPage: number;
  private readonly maxPages: number;

  constructor(opts: PublicGithubOptions = {}) {
    this.request = opts.fetch ?? fetch;
    const base = new URL(opts.baseUrl ?? DEFAULT_BASE_URL);
    this.baseUrl = base.toString().replace(/\/+$/, '');
    this.origin = base.origin;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.perPage = Math.max(1, Math.min(100, opts.perPage ?? DEFAULT_PER_PAGE));
    this.maxPages = Math.max(1, opts.maxPages ?? DEFAULT_MAX_PAGES);
  }

  private usernameOf(conn: ConnectionHandle): string {
    const username = conn.externalAccountId.trim();
    if (!USERNAME_RE.test(username)) {
      throw new GithubUserNotFoundError(username);
    }
    return username;
  }

  private async fetchJson(
    initialUrl: string,
    username: string,
    opts: { treat404AsPartial?: boolean } = {},
  ): Promise<{ data: unknown; headers: Headers; url: string }> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let res: Response;
      try {
        res = await this.request(currentUrl, {
          method: 'GET',
          headers: GITHUB_HEADERS,
          redirect: 'manual',
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new TransientSourceError('连接 GitHub 超时，请稍后重试', 'GITHUB_TIMEOUT');
        }
        throw new TransientSourceError('无法连接 GitHub，请稍后重试', 'GITHUB_UNREACHABLE');
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          throw new TransientSourceError('GitHub 重定向次数过多或地址缺失', 'GITHUB_INVALID_RESPONSE');
        }
        let next: URL;
        try {
          next = new URL(location, currentUrl);
        } catch {
          throw new TransientSourceError('GitHub 返回了无效的重定向地址', 'GITHUB_INVALID_RESPONSE');
        }
        if (next.origin !== this.origin) {
          throw new TransientSourceError('GitHub 重定向至非预期域名，已中止读取', 'GITHUB_INVALID_RESPONSE');
        }
        currentUrl = next.toString();
        continue;
      }

      if (res.status === 404) {
        if (opts.treat404AsPartial) {
          throw new TransientSourceError('GitHub 仓库分页读取中断，已保留上次同步数据', 'GITHUB_PARTIAL_PAGE_FAILED');
        }
        throw new GithubUserNotFoundError(username);
      }

      let bodyText = '';
      let parsed: unknown = null;
      try {
        bodyText = await res.text();
        parsed = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        if (res.ok) {
          throw new TransientSourceError('GitHub 返回了无法解析的 JSON 数据', 'GITHUB_INVALID_RESPONSE');
        }
      }

      const errorMessage =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as JsonObject).message === 'string'
          ? String((parsed as JsonObject).message)
          : bodyText;

      if (isRateLimited(res.status, res.headers, errorMessage)) {
        throw new GithubRateLimitedError(res.headers);
      }
      if (res.status === 403) {
        throw new TransientSourceError('GitHub 拒绝访问公开接口', 'GITHUB_FORBIDDEN');
      }
      if (!res.ok) {
        throw new TransientSourceError(`GitHub 返回异常状态（HTTP ${res.status}）`, 'GITHUB_UPSTREAM_ERROR');
      }

      return { data: parsed, headers: res.headers, url: currentUrl };
    }
    throw new TransientSourceError('GitHub 重定向次数过多', 'GITHUB_INVALID_RESPONSE');
  }

  async getProfile(conn: ConnectionHandle): Promise<CodeProfile> {
    const username = this.usernameOf(conn);
    const { data } = await this.fetchJson(`${this.baseUrl}/users/${encodeURIComponent(username)}`, username);
    const obj = asObject(data);
    const login = typeof obj.login === 'string' && obj.login.trim() ? obj.login.trim() : null;
    if (!login) throw new TransientSourceError('GitHub 用户资料缺少 login 字段', 'GITHUB_INVALID_RESPONSE');
    const avatarRaw = optionalString(obj.avatar_url);
    return {
      login,
      name: optionalString(obj.name),
      avatarUrl: avatarRaw && /^https?:\/\//i.test(avatarRaw) ? avatarRaw : null,
      bio: optionalString(obj.bio),
      htmlUrl: asHttpUrl(obj.html_url),
    };
  }

  async listPublicRepos(conn: ConnectionHandle): Promise<CodeRepo[]> {
    const username = this.usernameOf(conn);
    const firstUrl = `${this.baseUrl}/users/${encodeURIComponent(username)}/repos?type=owner&sort=pushed&direction=desc&per_page=${this.perPage}&page=1`;
    const byId = new Map<string, CodeRepo>();
    const visited = new Set<string>();

    let nextUrl: string | null = firstUrl;
    let pageCount = 0;

    while (nextUrl) {
      if (visited.has(nextUrl)) {
        throw new TransientSourceError('GitHub 分页链接出现循环，已中止同步', 'GITHUB_INVALID_RESPONSE');
      }
      if (pageCount >= this.maxPages) {
        throw new TransientSourceError('GitHub 公开仓库页数超过单次同步上限，已中止同步', 'GITHUB_PAGINATION_LIMIT');
      }
      visited.add(nextUrl);
      pageCount++;

      const { data, headers, url: resolvedUrl } = await this.fetchJson(nextUrl, username, {
        treat404AsPartial: true,
      });
      if (!Array.isArray(data)) {
        throw new TransientSourceError('GitHub 返回的仓库列表不是数组', 'GITHUB_INVALID_RESPONSE');
      }

      for (const raw of data) {
        const repo = asObject(raw);
        if (repo.private === true) continue;
        if (typeof repo.visibility === 'string' && repo.visibility !== 'public') continue;

        const externalId = parseRepoId(repo.id);
        const fullName = typeof repo.full_name === 'string' && repo.full_name.trim() ? repo.full_name.trim() : null;
        const name = typeof repo.name === 'string' && repo.name.trim() ? repo.name.trim() : null;
        if (!fullName || !name) {
          throw new TransientSourceError('GitHub 仓库记录缺少名称字段', 'GITHUB_INVALID_RESPONSE');
        }
        if (fullName.toLowerCase() !== `${username}/${name}`.toLowerCase()) {
          throw new TransientSourceError('GitHub 返回了其他账号的仓库，已保留上次同步数据', 'GITHUB_INVALID_RESPONSE');
        }
        const stars =
          typeof repo.stargazers_count === 'number' && Number.isFinite(repo.stargazers_count)
            ? Math.max(0, Math.trunc(repo.stargazers_count))
            : 0;

        byId.set(externalId, {
          externalId,
          fullName,
          name,
          description: typeof repo.description === 'string' ? repo.description : '',
          htmlUrl: asHttpUrl(repo.html_url),
          language: optionalString(repo.language),
          stars,
          pushedAt: parseTimestamp(repo.pushed_at),
          isFork: repo.fork === true,
          archived: repo.archived === true,
        });
      }

      const rawNext = parseNextLink(headers.get('link'));
      if (!rawNext) {
        nextUrl = null;
        continue;
      }

      let parsedNext: URL;
      try {
        parsedNext = new URL(rawNext, resolvedUrl);
      } catch {
        throw new TransientSourceError('GitHub 返回了无效的分页链接', 'GITHUB_INVALID_RESPONSE');
      }
      if (parsedNext.origin !== this.origin) {
        throw new TransientSourceError('GitHub 分页链接指向非预期域名，已中止同步', 'GITHUB_INVALID_RESPONSE');
      }
      const basePath = new URL(this.baseUrl).pathname.replace(/\/$/, '');
      const listPath = parsedNext.pathname.slice(basePath.length);
      const ownerList = listPath.toLowerCase() === `/users/${username.toLowerCase()}/repos`;
      if (!parsedNext.pathname.startsWith(basePath + '/') || (!ownerList && !/^\/user\/\d+\/repos$/.test(listPath))
        || parsedNext.username || parsedNext.password || parsedNext.searchParams.get('page') !== String(pageCount + 1)) {
        throw new TransientSourceError('GitHub 仓库分页不连续或列表地址有误，已保留上次同步数据', 'GITHUB_INVALID_RESPONSE');
      }
      nextUrl = parsedNext.toString();
    }

    return Array.from(byId.values());
  }
}
