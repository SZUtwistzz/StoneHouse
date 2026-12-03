import { configuredResearchUrls } from '../ai/public-sources.js';
import { parseHTML } from 'linkedom';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { extract } from '../collections/extract.js';
import { publicPageUrl, protectedText } from './pi-privacy.js';
import type { Evidence } from './pi-workspace.js';

const result = z.object({ title: z.string(), url: z.string(), description: z.string().optional() });
const braveResults = z.object({ web: z.object({ results: z.array(result) }).optional() });
const wikiResults = z.object({
  query: z.object({ search: z.array(z.object({ title: z.string(), snippet: z.string() })) }),
});
const newsResults = z.object({
  hits: z.array(z.object({ title: z.string().nullable(), url: z.string().nullable(), created_at: z.string() })),
});

/** The provider itself failed, so another query in this turn would fail the same way. */
export class PublicSearchUnavailable extends Error {}

async function jsonSearch(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<unknown> {
  const request = () => fetchFn(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    redirect: 'error',
    headers: {
      'User-Agent': 'StoneHouse/1.0 (https://stonehousedesk.cn)',
      Accept: 'application/json',
      ...headers,
    },
  });
  const response = await request().catch((error: unknown) => {
    if (signal.aborted) throw error;
    throw new PublicSearchUnavailable('公开搜索暂不可用');
  });
  if (!response.ok || !response.body) throw new PublicSearchUnavailable('公开搜索暂不可用');
  const reader = response.body.getReader();
  const buffers: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256_000) throw Error('搜索响应过大');
      buffers.push(value);
    }
    return JSON.parse(Buffer.concat(buffers).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function searchPublicWeb(
  ctx: AppContext,
  ownerId: string,
  query: string,
  recent: boolean,
  signal: AbortSignal,
  fetchFn = fetch,
): Promise<Evidence> {
  if (
    !query.trim() ||
    query.length > 120 ||
    /[\r\n@/\\]|\b(?:own|task|msg|mail|cnv|asg|conn|dev|pa)_[\w-]+/i.test(query) ||
    protectedText(ctx, ownerId, query)
  ) {
    throw Error('搜索限公开主题词');
  }
  let sources: { title: string; url: string; description?: string }[];
  let provider: string;
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (key) {
    provider = 'Brave';
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({ q: query, count: '6', ...(recent ? { freshness: 'pw' } : {}) }).toString();
    sources =
      braveResults.parse(await jsonSearch(url, { 'X-Subscription-Token': key }, signal, fetchFn)).web?.results ??
      [];
  } else if (recent) {
    provider = 'Hacker News';
    const url = new URL('https://hn.algolia.com/api/v1/search_by_date');
    url.search = new URLSearchParams({ query, tags: 'story', hitsPerPage: '6' }).toString();
    const data = newsResults.parse(await jsonSearch(url, {}, signal, fetchFn));
    sources = data.hits.flatMap((h) =>
      h.title && h.url ? [{ title: h.title, url: h.url, description: h.created_at }] : [],
    );
  } else {
    const lang = /\p{Script=Han}/u.test(query) ? 'zh' : 'en';
    provider = 'Wikipedia';
    const url = new URL('https://' + lang + '.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({
      action: 'query',
      format: 'json',
      list: 'search',
      srsearch: query,
      srlimit: '6',
    }).toString();
    const data = wikiResults.parse(await jsonSearch(url, {}, signal, fetchFn));
    sources = data.query.search.map((r) => ({
      title: r.title,
      url: url.origin + '/wiki/' + encodeURIComponent(r.title.replaceAll(' ', '_')),
      description: r.snippet,
    }));
  }
  const items = sources.slice(0, 6).flatMap((item) => {
    const href = publicPageUrl(item.url);
    if (!href || protectedText(ctx, ownerId, item.title + '\n' + href)) return [];
    const { document } = parseHTML('<html><body>' + (item.description ?? '').slice(0, 1200) + '</body></html>');
    return [{ title: item.title.slice(0, 160), href, excerpt: (document.body.textContent ?? '').slice(0, 400) }];
  });
  return {
    data: { provider, items },
    citations: items.map((i) => ({ label: i.title, href: i.href })),
    publicUrls: items.map((i) => i.href),
  };
}

export async function readPublicPage(
  ctx: AppContext,
  ownerId: string,
  raw: string,
  allowed: Set<string>,
  signal: AbortSignal,
): Promise<Evidence> {
  const url = publicPageUrl(raw);
  if (!url || !allowed.has(url)) throw Error('请使用主人提供或公开搜索找到的页面');
  const allowUrl = (candidate: string) => !!publicPageUrl(candidate) && !protectedText(ctx, ownerId, candidate);
  const page = await ctx.fetcher.fetchPage(url, { signal, allowUrl });
  if (!allowUrl(page.finalUrl)) throw Error('页面不在公开范围');
  if (page.status < 200 || page.status >= 300) throw Error('公开页面暂不可读');
  const article = extract(page);
  if (article.status !== 'ok') throw Error('公开正文暂不可读');
  const text = article.blocks
    .flatMap((b) => ('text' in b ? [b.text] : b.type === 'list' ? b.items : []))
    .join('\n')
    .slice(0, 6000);
  const href = publicPageUrl(page.finalUrl)!;
  const references: { label: string; href: string }[] = [];
  if (page.html) {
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
  return {
    data: { title: article.title, excerpt: text, href, references },
    citations: [{ label: (article.title || new URL(href).hostname).slice(0, 160), href }],
    publicUrls: [href, ...references.map((ref) => ref.href)],
  };
}

// A tool may choose to perform a lookup, but cannot construct its query, parameters
// or destination from a private tool result. Only this turn's owner text opens a grant.
export function publicResearch(
  ctx: AppContext,
  owner: string,
  ownerText: string,
  signal: AbortSignal,
  fetchFn?: typeof fetch,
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
  async function open(url: string) {
    if (opened.has(url)) return opened.get(url)!;
    const out = await readPublicPage(ctx, owner, url, urls, signal);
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
    topics: [...topics.keys()],
    urls: [...urls],
    async search(query: string) {
      const recent = topics.get(query);
      if (recent === undefined) throw Error('请使用主人本轮指定的公开主题');
      const out = await searchPublicWeb(ctx, owner, query, recent, signal, fetchFn);
      for (const url of out.publicUrls ?? []) urls.add(url);
      return out;
    },
    open,
  };
}
