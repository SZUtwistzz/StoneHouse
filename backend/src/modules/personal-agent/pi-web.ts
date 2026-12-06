import { configuredResearchUrls } from '../ai/public-sources.js';
import { parseHTML } from 'linkedom';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { FetchBlockedError } from '../../connectors/web/fetcher.js';
import { extract } from '../collections/extract.js';
import { publicPageUrl, protectedText } from './pi-privacy.js';
import type { Evidence } from './pi-workspace.js';

const result = z.object({ title: z.string(), url: z.string(), description: z.string().optional() });
const serperResults = z.object({
  organic: z
    .array(z.object({ title: z.string(), link: z.string(), snippet: z.string().nullish(), date: z.string().nullish() }))
    .optional(),
});
const tavilyResults = z.object({
  results: z
    .array(z.object({ title: z.string().nullish(), url: z.string(), content: z.string().nullish() }))
    .optional(),
});
const tavilyExtractResults = z.object({
  results: z
    .array(z.object({ url: z.string().nullish(), raw_content: z.string().nullish(), title: z.string().nullish() }))
    .optional(),
});
const braveResults = z.object({ web: z.object({ results: z.array(result) }).optional() });
const searxngResults = z.object({
  results: z
    .array(z.object({ title: z.string().nullish(), url: z.string(), content: z.string().nullish() }))
    .optional(),
});
const wikiResults = z.object({
  query: z.object({ search: z.array(z.object({ title: z.string(), snippet: z.string() })) }),
});
const newsResults = z.object({
  hits: z.array(z.object({ title: z.string().nullable(), url: z.string().nullable(), created_at: z.string() })),
});

const PAGE_TEXT_LIMIT = 10_000;
const MIN_STATIC_EXTRACT_CHARS = 200;
const ipv4Agent = new Agent({ connect: { family: 4, timeout: 6_000 } });

/** The provider itself failed, so another query in this turn would fail the same way. */
export class PublicSearchUnavailable extends Error {}

export type PublicPageErrorCode = 'URL_NOT_ALLOWED' | 'URL_FORBIDDEN' | 'PAGE_UNREADABLE';

/** Fixed, safe error for read_public_page without leaking raw URLs or backend network details. */
export class PublicPageError extends Error {
  constructor(readonly code: PublicPageErrorCode, message: string) {
    super(message);
  }
}

export type SearchProviderKind = 'serper' | 'tavily' | 'brave' | 'searxng' | 'fallback';

export function activeSearchProvider(): SearchProviderKind {
  if (process.env.SERPER_API_KEY?.trim()) return 'serper';
  if (process.env.TAVILY_API_KEY?.trim()) return 'tavily';
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) return 'brave';
  if (process.env.SEARXNG_BASE_URL?.trim()) return 'searxng';
  return 'fallback';
}

function isIpv6LiteralHost(hostname: string): boolean {
  return hostname.startsWith('[') && hostname.endsWith(']');
}

async function performFetch(
  url: URL,
  init: { method?: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal: AbortSignal },
  fetchFn: typeof fetch,
): Promise<Response> {
  if (fetchFn === fetch && !isIpv6LiteralHost(url.hostname)) {
    return (await undiciFetch(url, {
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body,
      signal: init.signal,
      redirect: 'error',
      dispatcher: ipv4Agent,
    })) as unknown as Response;
  }
  return fetchFn(url, {
    method: init.method ?? 'GET',
    headers: init.headers,
    body: init.body,
    signal: init.signal,
    redirect: 'error',
  });
}

async function jsonRequest(
  url: URL,
  opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; maxBytes?: number; timeoutMs?: number },
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<unknown> {
  const response = await performFetch(
    url,
    {
      method: opts.method ?? 'GET',
      signal: AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs ?? 12_000)]),
      headers: {
        'User-Agent': 'StoneHouse/1.0 (https://stonehousedesk.cn)',
        Accept: 'application/json',
        ...opts.headers,
      },
      body: opts.body,
    },
    fetchFn,
  ).catch((error: unknown) => {
    if (signal.aborted) throw error;
    throw new PublicSearchUnavailable('公开搜索暂不可用');
  });
  if (!response.ok || !response.body) throw new PublicSearchUnavailable('公开搜索暂不可用');
  const reader = response.body.getReader();
  const buffers: Uint8Array[] = [];
  const maxBytes = opts.maxBytes ?? 384_000;
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw Error('搜索响应过大');
      buffers.push(value);
    }
    return JSON.parse(Buffer.concat(buffers).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function buildSearxngUrl(rawBase: string, query: string, recent: boolean): URL {
  let url: URL;
  try {
    url = new URL(rawBase);
  } catch {
    throw new PublicSearchUnavailable('SearXNG 地址配置无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PublicSearchUnavailable('SearXNG 仅支持 HTTP/HTTPS 地址');
  }
  if (!url.pathname || url.pathname === '/') url.pathname = '/search';
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  if (recent) url.searchParams.set('time_range', 'week');
  return url;
}

export async function searchPublicWeb(
  ctx: AppContext,
  ownerId: string,
  query: string,
  recent: boolean,
  signal: AbortSignal,
  fetchFn = fetch,
): Promise<Evidence> {
  const cleaned = query.trim();
  if (
    !cleaned ||
    cleaned.length > 120 ||
    /[\r\n@/\\]|\b(?:own|task|msg|mail|cnv|asg|conn|dev|pa)_[\w-]+/i.test(cleaned) ||
    protectedText(ctx, ownerId, cleaned)
  ) {
    throw Error('搜索限公开主题词');
  }
  const hasHan = /\p{Script=Han}/u.test(cleaned);
  let sources: { title: string; url: string; description?: string }[];
  let provider: string;
  let fallbackNote: string | undefined;

  const serperKey = process.env.SERPER_API_KEY?.trim();
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const searxngBase = process.env.SEARXNG_BASE_URL?.trim();

  if (serperKey) {
    provider = 'Google (Serper)';
    const url = new URL('https://google.serper.dev/search');
    const payload = {
      q: cleaned,
      num: 8,
      ...(hasHan ? { gl: 'cn', hl: 'zh-cn' } : {}),
      ...(recent ? { tbs: 'qdr:w' } : {}),
    };
    const data = serperResults.parse(
      await jsonRequest(
        url,
        {
          method: 'POST',
          headers: { 'X-API-KEY': serperKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        signal,
        fetchFn,
      ),
    );
    sources = (data.organic ?? []).map((item) => ({
      title: item.title,
      url: item.link,
      description: [item.date, item.snippet].filter(Boolean).join(' · '),
    }));
  } else if (tavilyKey) {
    provider = 'Tavily';
    const url = new URL('https://api.tavily.com/search');
    const payload = {
      query: cleaned,
      max_results: 8,
      search_depth: 'basic',
      topic: recent ? 'news' : 'general',
      ...(recent ? { days: 7 } : {}),
    };
    const data = tavilyResults.parse(
      await jsonRequest(
        url,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${tavilyKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        signal,
        fetchFn,
      ),
    );
    sources = (data.results ?? []).map((item) => ({
      title: item.title || item.url,
      url: item.url,
      description: item.content ?? undefined,
    }));
  } else if (braveKey) {
    provider = 'Brave';
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({ q: cleaned, count: '8', ...(recent ? { freshness: 'pw' } : {}) }).toString();
    sources =
      braveResults.parse(await jsonRequest(url, { headers: { 'X-Subscription-Token': braveKey } }, signal, fetchFn)).web
        ?.results ?? [];
  } else if (searxngBase) {
    provider = 'SearXNG';
    const url = buildSearxngUrl(searxngBase, cleaned, recent);
    const data = searxngResults.parse(await jsonRequest(url, {}, signal, fetchFn));
    sources = (data.results ?? []).map((item) => ({
      title: item.title || item.url,
      url: item.url,
      description: item.content ?? undefined,
    }));
  } else if (recent) {
    provider = 'Hacker News';
    fallbackNote = '当前未配置全网搜索引擎（Serper/Tavily/Brave/SearXNG），仅使用 Hacker News 兜底源，中文或时效结果可能不全。';
    const url = new URL('https://hn.algolia.com/api/v1/search_by_date');
    url.search = new URLSearchParams({ query: cleaned, tags: 'story', hitsPerPage: '8' }).toString();
    const data = newsResults.parse(await jsonRequest(url, {}, signal, fetchFn));
    sources = data.hits.flatMap((h) =>
      h.title && h.url ? [{ title: h.title, url: h.url, description: h.created_at }] : [],
    );
  } else {
    const lang = hasHan ? 'zh' : 'en';
    provider = 'Wikipedia';
    fallbackNote = '当前未配置全网搜索引擎（Serper/Tavily/Brave/SearXNG），仅使用 Wikipedia 兜底源，实时资讯与岗位信息可能不全。';
    const url = new URL('https://' + lang + '.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({
      action: 'query',
      format: 'json',
      list: 'search',
      srsearch: cleaned,
      srlimit: '8',
    }).toString();
    const data = wikiResults.parse(await jsonRequest(url, {}, signal, fetchFn));
    sources = data.query.search.map((r) => ({
      title: r.title,
      url: url.origin + '/wiki/' + encodeURIComponent(r.title.replaceAll(' ', '_')),
      description: r.snippet,
    }));
  }
  const items = sources.slice(0, 8).flatMap((item) => {
    const href = publicPageUrl(item.url);
    if (!href || protectedText(ctx, ownerId, item.title + '\n' + href)) return [];
    const { document } = parseHTML('<html><body>' + (item.description ?? '').slice(0, 1400) + '</body></html>');
    return [{ title: item.title.slice(0, 160), href, excerpt: (document.body.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) }];
  });
  return {
    data: { provider, items, ...(fallbackNote ? { note: fallbackNote } : {}) },
    citations: items.map((i) => ({ label: i.title, href: i.href })),
    publicUrls: items.map((i) => i.href),
  };
}

function fallbackHtmlText(html: string): { title: string; text: string } | null {
  const { document } = parseHTML(html);
  for (const el of Array.from(document.querySelectorAll('script,style,noscript,svg,iframe'))) el.remove();
  const root = document.querySelector('article,main') ?? document.body;
  const text = (root?.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 80) return null;
  const title = (document.querySelector('title')?.textContent ?? '').replace(/\s+/g, ' ').trim();
  return { title, text: text.slice(0, PAGE_TEXT_LIMIT) };
}

async function tryTavilyExtract(
  url: string,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<{ title: string; text: string } | null> {
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (!tavilyKey) return null;
  try {
    const data = tavilyExtractResults.parse(
      await jsonRequest(
        new URL('https://api.tavily.com/extract'),
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${tavilyKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: [url] }),
          maxBytes: 512_000,
          timeoutMs: 12_000,
        },
        signal,
        fetchFn,
      ),
    );
    const first = data.results?.[0];
    const text = (first?.raw_content ?? '').trim();
    if (!text) return null;
    return { title: (first?.title ?? '').trim(), text: text.slice(0, PAGE_TEXT_LIMIT) };
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

export async function readPublicPage(
  ctx: AppContext,
  ownerId: string,
  raw: string,
  allowed: Set<string>,
  signal: AbortSignal,
  fetchFn = fetch,
): Promise<Evidence> {
  const url = publicPageUrl(raw);
  if (!url || !allowed.has(url)) {
    throw new PublicPageError('URL_NOT_ALLOWED', '请使用主人提供、本人收藏库或公开搜索找到的公开页面');
  }
  const allowUrl = (candidate: string) => !!publicPageUrl(candidate) && !protectedText(ctx, ownerId, candidate);
  if (!allowUrl(url)) throw new PublicPageError('URL_FORBIDDEN', '页面不在公开范围');

  let page: Awaited<ReturnType<AppContext['fetcher']['fetchPage']>> | null = null;
  try {
    page = await ctx.fetcher.fetchPage(url, { signal, allowUrl });
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof FetchBlockedError && ['BLOCKED_ADDRESS', 'BLOCKED_SCHEME', 'BLOCKED_PORT'].includes(error.code)) {
      throw new PublicPageError('URL_FORBIDDEN', '页面不在公开范围');
    }
  }

  if (page && !allowUrl(page.finalUrl)) throw new PublicPageError('URL_FORBIDDEN', '页面不在公开范围');

  let title = '';
  let text = '';
  const href = page ? publicPageUrl(page.finalUrl)! : url;

  if (page && page.status >= 200 && page.status < 300) {
    const article = extract(page);
    if (article.status === 'ok') {
      title = article.title ?? '';
      text = article.blocks
        .flatMap((b) => ('text' in b ? [b.text] : b.type === 'list' ? b.items : []))
        .join('\n')
        .slice(0, PAGE_TEXT_LIMIT);
    } else if (page.html) {
      const plain = fallbackHtmlText(page.html);
      if (plain) {
        title = plain.title;
        text = plain.text;
      }
    }
  }

  if (text.length < MIN_STATIC_EXTRACT_CHARS) {
    const enhanced = await tryTavilyExtract(href, signal, fetchFn);
    if (enhanced && enhanced.text.length > text.length) {
      title = title || enhanced.title;
      text = enhanced.text;
    }
  }

  if (!text) {
    if (page && (page.status < 200 || page.status >= 300)) throw new PublicPageError('PAGE_UNREADABLE', '公开页面暂不可读');
    throw new PublicPageError('PAGE_UNREADABLE', '公开正文暂不可读');
  }

  const references: { label: string; href: string }[] = [];
  if (page?.html) {
    const { document } = parseHTML(page.html);
    const content = document.querySelector('article,main') ?? document.body;
    const visited = new Set([href]);
    for (const anchor of Array.from(content.querySelectorAll('a[href]')).slice(0, 48)) {
      if (references.length >= 8) break;
      let target: URL;
      try {
        target = new URL(anchor.getAttribute('href')!, href);
      } catch {
        continue;
      }
      const link = publicPageUrl(target.href);
      const label = (anchor.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!label || !link || visited.has(link) || !allowUrl(link) || protectedText(ctx, ownerId, label)) continue;
      visited.add(link);
      references.push({ label, href: link });
    }
  }
  const safeTitle = title || new URL(href).hostname;
  return {
    data: { title: safeTitle, excerpt: text, href, references },
    citations: [{ label: safeTitle.slice(0, 160), href }],
    publicUrls: [href, ...references.map((ref) => ref.href)],
  };
}

export interface PublicResearchOptions {
  allowFreeSearch?: () => boolean;
  maxFreeSearches?: number;
}

// In clean owner-direct turns (before any third-party incoming mail/chat is read), the agent
// may formulate and refine public search queries freely within a per-turn budget, while every
// outbound query and URL still passes protectedText + publicPageUrl + SSRF guards.
// Once third-party untrusted content enters the turn (or in autonomous/wake runs), outbound
// queries lock strictly to owner-declared public topics and configured/verified public URLs.
export function publicResearch(
  ctx: AppContext,
  owner: string,
  ownerText: string,
  signal: AbortSignal,
  fetchFn?: typeof fetch,
  options?: PublicResearchOptions,
) {
  const instruction = ownerText.split('\n\n与本次交办有关的讨论')[0]!;
  const urls = new Set<string>(
    configuredResearchUrls(ctx, owner)
      .map(publicPageUrl)
      .filter((url): url is string => url !== null),
  );
  const configured = [...urls];
  for (const m of instruction.matchAll(/https:\/\/[^\s<>"'）。，、)\]]+/g)) {
    const url = publicPageUrl(m[0]);
    const before =
      instruction
        .slice(0, m.index)
        .split(/[。，；;\n]/)
        .at(-1) ?? '';
    if (
      url &&
      (!before.trim() ||
        /(?:查证|核对|打开|阅读|查阅|核实|访问|看一下|查看|open|read|verify|check)\s*(?:这(?:个|篇|条)?(?:链接|网页|网址|文章)?|the (?:page|link))?[：:\s「“"]*$/i.test(
          before,
        ))
    )
      urls.add(url);
  }
  const topics = new Map<string, boolean>();
  const target =
    /(?:公开(?:查证|检索|搜索|查询)|联网(?:搜索|检索|查询|查证)|上网(?:搜索|查证|查询)|(?:搜索|查证|检索)(?:公开资料|公开主题)?|search(?: the web)?(?: for)?|research)\s{0,8}[:：]?\s{0,8}(?:[「“"『]([^」”"』\n]{1,120})[」”"』]|([^\n，。；;！？?!]{1,120}))/gi;
  for (const m of instruction.matchAll(target)) {
    const topic = (m[1] ?? m[2] ?? '').trim();
    if (
      topic &&
      !protectedText(ctx, owner, topic) &&
      !/私信|私聊|邮件|聊天|日记|验证码|密码|原文|附上|包含/.test(topic)
    )
      topics.set(topic, /(?:近期|最近|最新|recent|latest)/i.test(instruction));
  }
  // Extract the subject of ordinary public-news questions from the owner's own
  // clause, even when separate clauses refer to a private source.
  for (const clause of instruction.split(/[，。,；;！!？?\n]/)) {
    const action = clause
      .trim()
      .replace(
        /^(?:请|帮我|给我|替我|再|并且|并|然后|麻烦|想知道|想了解|看看|整理|总结|核对|了解|关注|跟进|查一下|查询)*/,
        '',
      )
      .trim();
    const news =
      /^(?:(?:今天|今日|本周|近期|最近|最新|昨日|昨天|本月)的?\s*)?(?:关于)?([\p{L}\p{N}][\p{L}\p{N} .+#-]{0,65}?)(?:的)?(?:最新|近期|最近|本周|今天|今日)?(?:公开)?(?:新闻|报道|动态|进展)(?:有哪些|有什么|如何|怎么样|吗)?$/u.exec(
        action,
      );
    const western =
      /^(?:what(?:'s| is) |summarize |show me )?(?:the )?(?:latest |recent |today.?s )?(?:news|updates) (?:on|about|in) ([\w .+#-]{1,65})$/i.exec(
        action,
      );
    const topic = (news?.[1] ?? western?.[1] ?? '').trim();
    if (
      topic &&
      !protectedText(ctx, owner, topic) &&
      !/(?:我|私信|私聊|邮件|聊天|日记|验证码|密码|原文|收藏|健康|账单|住址|家庭|内容|联系人|给出|附上)/.test(
        topic,
      )
    )
      topics.set(topic, true);
  }
  const opened = new Map<string, Evidence>();
  let freeSearchesUsed = 0;
  const maxFreeSearches = options?.maxFreeSearches ?? 5;
  const isFree = () => Boolean(options?.allowFreeSearch?.());

  async function open(url: string) {
    if (opened.has(url)) return opened.get(url)!;
    const out = await readPublicPage(ctx, owner, url, urls, signal, fetchFn);
    for (const discovered of out.publicUrls ?? []) urls.add(discovered);
    opened.set(url, out);
    return out;
  }
  return {
    async verifyConfigured(): Promise<Evidence[]> {
      const relevant =
        topics.size > 0 || /公开(?:来源|网页|资料|数据|信息)|预设来源|指定来源|public sources?/i.test(instruction);
      const targets = relevant ? configured : configured.filter((url) => instruction.includes(url));
      const checked: Evidence[] = [];
      for (let i = 0; i < targets.length; i += 4) {
        const batch = await Promise.allSettled(targets.slice(i, i + 4).map(open));
        for (const result of batch) if (result.status === 'fulfilled') checked.push(result.value);
        signal.throwIfAborted();
      }
      return checked;
    },
    get freeSearchAllowed() {
      return isFree();
    },
    get remainingFreeSearches() {
      return Math.max(0, maxFreeSearches - freeSearchesUsed);
    },
    topics: [...topics.keys()],
    urls: [...urls],
    allow(candidates?: readonly string[]) {
      for (const candidate of candidates ?? []) {
        const safe = publicPageUrl(candidate);
        if (safe && !protectedText(ctx, owner, safe)) urls.add(safe);
      }
    },
    async search(query: string, recentOverride?: boolean) {
      const topicRecent = topics.get(query);
      let recent: boolean;
      if (topicRecent !== undefined) {
        recent = recentOverride ?? topicRecent;
      } else if (isFree()) {
        if (freeSearchesUsed >= maxFreeSearches) {
          throw Error(`本轮自主联网搜索已达上限（${maxFreeSearches} 次），请结合已获取资料作答或深读已找到的原文。`);
        }
        recent = recentOverride ?? /(?:近期|最近|最新|今天|今日|本周|202\d|实习|招聘|岗位|news|latest|recent)/i.test(query + ' ' + instruction);
        freeSearchesUsed++;
      } else {
        throw Error('请使用主人本轮指定的公开主题');
      }
      const out = await searchPublicWeb(ctx, owner, query, recent, signal, fetchFn);
      for (const url of out.publicUrls ?? []) urls.add(url);
      return out;
    },
    open,
  };
}
