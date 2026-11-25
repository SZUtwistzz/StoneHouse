import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { z } from 'zod';
import { PLATFORM_NAME, VIDEO_PLATFORMS, detectPlatform, extractXStatus, type Platform } from './url.js';
import type { FetchedPage } from '../../connectors/web/fetcher.js';

export const ContentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), level: z.number().int().min(2).max(4), text: z.string() }),
  z.object({ type: z.literal('paragraph'), text: z.string() }),
  z.object({ type: z.literal('code'), lang: z.string().nullable(), text: z.string() }),
  z.object({ type: z.literal('quote'), text: z.string() }),
  z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(z.string()) }),
  z.object({ type: z.literal('image'), src: z.string(), alt: z.string() }),
]);
export type ContentBlock = z.infer<typeof ContentBlockSchema>;

export interface Extraction {
  status: 'ok' | 'restricted' | 'failed' | 'not_applicable';
  reason: string | null;
  platform: Platform;
  format: 'article' | 'blog' | 'video' | 'link';
  title: string | null;
  author: string | null;
  siteName: string | null;
  summary: string | null;
  durationSec: number | null;
  blocks: ContentBlock[];
  readMinutes: number | null;
}

const RESTRICTED_MARKERS = [
  /环境异常/,
  /请在微信客户端打开/,
  /该内容已被发布者删除/,
  /请?登录后(查看|阅读)/,
  /付费(阅读|内容)/,
  /Subscribe to (continue|read)/i,
  /This post is for paid subscribers/i,
  /(sign|log) in to (continue|read)/i,
  /验证码/,
];

function meta(doc: Document, ...names: string[]): string | null {
  for (const n of names) {
    const el = doc.querySelector(`meta[property="${n}"]`) ?? doc.querySelector(`meta[name="${n}"]`);
    const v = el?.getAttribute('content')?.trim();
    if (v) return v;
  }
  return null;
}

function isoDurationToSec(v: string | null): number | null {
  if (!v) return null;
  const s = v.trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(s);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const total = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return total > 0 ? total : null;
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

const HIGHLIGHT_NON_LANG = new Set(['source', 'code', 'block', 'chroma', 'table', 'line', 'lines', 'gutter', 'figure', 'container', 'wrap', 'wrapper', 'pre', 'box']);

function detectCodeLanguage(code: Element | null, pre: Element): string | null {
  const chain: Element[] = [];
  if (code) chain.push(code);
  let cur: Element | null = pre;
  for (let depth = 0; depth < 6 && cur && cur.id !== 'root'; depth++) {
    chain.push(cur);
    cur = cur.parentElement;
  }
  for (const el of chain) {
    const dataLang = clean(el.getAttribute('data-lang') ?? el.getAttribute('data-language'));
    if (dataLang) return dataLang.toLowerCase();
  }
  const cls = chain.map((el) => el.getAttribute('class')).filter(Boolean).join(' ');
  const explicit = /(?:language|lang)-([\w+#.-]+)/i.exec(cls)?.[1];
  if (explicit) return explicit.toLowerCase();
  const hl = /\bhighlight(?:-|\s+)([a-z][\w+#-]*)/i.exec(cls)?.[1]?.toLowerCase();
  if (hl && !HIGHLIGHT_NON_LANG.has(hl)) return hl;
  return null;
}

function preText(el: Element): string {
  // Preserve explicit <br> line breaks inside <pre> blocks used by some blogs/CMSes.
  for (const br of Array.from(el.querySelectorAll('br'))) {
    br.replaceWith('\n');
  }
  return (el.textContent ?? '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

/** Turns Readability's HTML into a small, safe block model the native reader renders itself. */
export function htmlToBlocks(html: string, baseUrl: string): ContentBlock[] {
  const { document } = parseHTML(`<!doctype html><html><body><div id="root">${html}</div></body></html>`);
  const blocks: ContentBlock[] = [];
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      const cls = child.getAttribute('class') ?? '';
      // Skip syntax-highlighter line-number gutters (e.g. Hexo / Hugo Chroma tables).
      if (/\b(gutter|linenos|line-numbers?)\b/i.test(cls)) continue;
      if (/^h[1-6]$/.test(tag)) {
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'heading', level: Math.min(4, Math.max(2, Number(tag[1]))), text });
      } else if (tag === 'pre') {
        const code = child.querySelector('code');
        const lang = detectCodeLanguage(code, child);
        const text = preText(code ?? child);
        if (text.trim()) blocks.push({ type: 'code', lang, text });
      } else if (tag === 'p') {
        const imgs = Array.from(child.querySelectorAll('img'));
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'paragraph', text });
        for (const img of imgs) pushImage(img);
      } else if (tag === 'blockquote') {
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'quote', text });
      } else if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(child.querySelectorAll(':scope > li')).map((li) => clean(li.textContent)).filter(Boolean);
        if (items.length) blocks.push({ type: 'list', ordered: tag === 'ol', items });
      } else if (tag === 'img') {
        pushImage(child);
      } else if (tag === 'figure') {
        const img = child.querySelector('img');
        if (img) pushImage(img, clean(child.querySelector('figcaption')?.textContent));
        else walk(child);
      } else {
        walk(child);
      }
    }
  };
  const pushImage = (img: Element, caption?: string) => {
    const candidates = [
      img.getAttribute('data-src'),
      img.getAttribute('data-actualsrc'),
      img.getAttribute('data-original'),
      img.getAttribute('data-lazy-src'),
      img.getAttribute('src'),
    ];
    const src = candidates.find((c) => c && !c.trim().startsWith('data:'))?.trim();
    if (!src) return;
    try {
      const abs = new URL(src, baseUrl);
      if (abs.protocol === 'https:' || abs.protocol === 'http:') blocks.push({ type: 'image', src: abs.toString(), alt: caption || clean(img.getAttribute('alt')) });
    } catch {
      /* ignore broken image urls */
    }
  };
  walk(document.getElementById('root')!);
  return blocks;
}

export function readingMinutes(blocks: ContentBlock[]): number {
  const full = blocks.map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : '')).join(' ');
  const cjk = (full.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const nonCjkWords = (full.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9_+#.-]+/g) ?? []).length;
  return Math.max(1, Math.round(cjk / 450 + nonCjkWords / 220));
}

function cleanAuthor(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || /^https?:\/\//i.test(v)) return null;
  if (/^(bilibili|哔哩哔哩|bilibili\.com|youtube|youtube\.com|小红书|xiaohongshu|xiaohongshu\.com|抖音|抖音短视频|douyin|douyin\.com|iesdouyin|iesdouyin\.com|x|x\.com|@x|twitter|twitter\.com|@twitter|微信公众平台|微信公众号|mp\.weixin\.qq\.com|知乎|知乎专栏|zhihu|zhihu\.com|知乎盐选|盐选专栏|知乎小管家)$/i.test(v)) return null;
  return v;
}

function cleanBilibiliTitle(raw: string | null | undefined, finalUrl?: string, html?: string): string | null {
  let v = clean(raw);
  if (!v) return null;
  v = v.replace(/(?:[-_－—|｜\s]+)?哔哩哔哩(?:[_-]?bilibili)?$/i, '').trim();
  if (!v || /^(哔哩哔哩|bilibili)$/i.test(v)) return null;
  if (finalUrl) {
    try {
      const pRaw = new URL(finalUrl).searchParams.get('p')?.trim() ?? '';
      if (/^[1-9]\d*$/.test(pRaw) && pRaw !== '1' && !new RegExp(`(?:\\bP${pRaw}\\b|第\\s*${pRaw}\\s*[P集讲期节])`, 'i').test(v)) {
        let partName: string | null = null;
        if (html && html.includes('__INITIAL_STATE__')) {
          const partRegex = new RegExp(`"page"\\s*:\\s*${pRaw}\\b[^{}]*?"part"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`, 'i');
          const m = partRegex.exec(html);
          if (m?.[1]) {
            try {
              partName = clean(JSON.parse(`"${m[1]}"`));
            } catch {
              partName = clean(m[1]);
            }
          }
        }
        v = partName && partName !== v ? `${v}（P${pRaw} · ${partName}）` : `${v}（P${pRaw}）`;
      }
    } catch {
      /* ignore invalid finalUrl */
    }
  }
  return v;
}

const GENERIC_BILIBILI_SUMMARY = /^(?:[-—_#\s]*$|bilibili是国内知名的视频弹幕网站|哔哩哔哩[（(]bilibili\.com[）)]是国内知名的视频弹幕网站|哔哩哔哩_bilibili$)/i;

function cleanBilibiliSummary(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || GENERIC_BILIBILI_SUMMARY.test(v)) return null;
  // Bilibili meta[name="description"] often appends ", 视频播放量 ..., 弹幕量 ...,点赞数 ...,投硬币枚数 ...,收藏人数 ...,转发人数 ..., 视频作者 ..., 作者简介 ..."
  const stripped = v.replace(/[,，]\s*视频播放量\s*\d+[\s\S]*$/i, '').trim();
  v = stripped;
  if (!v || GENERIC_BILIBILI_SUMMARY.test(v)) return null;
  return v;
}

function extractBilibiliMetaAuthor(rawDesc: string | null | undefined): string | null {
  const v = clean(rawDesc);
  if (!v) return null;
  const m = /[,，]\s*视频作者\s+([^,，]+)/.exec(v);
  return cleanAuthor(m?.[1]);
}

function extractBilibiliDurationSec(doc: Document, html: string, finalUrl: string): number | null {
  const fromMeta = isoDurationToSec(meta(doc, 'video:duration', 'og:video:duration', 'duration'));
  if (fromMeta && fromMeta > 0) return fromMeta;
  for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    const text = script.textContent ?? '';
    const durMatch = /"duration"\s*:\s*"([^"]+)"/i.exec(text) ?? /"duration"\s*:\s*(\d+)/i.exec(text);
    const parsed = isoDurationToSec(durMatch?.[1] ?? null);
    if (parsed && parsed > 0) return parsed;
  }
  // Bilibili SSR __INITIAL_STATE__ embeds pages:[{page:1,...,duration:123}] or videoData:{...,duration:456}
  if (html.includes('__INITIAL_STATE__')) {
    let targetPage = 1;
    try {
      const pRaw = new URL(finalUrl).searchParams.get('p')?.trim() ?? '';
      if (/^[1-9]\d*$/.test(pRaw)) targetPage = Number(pRaw);
    } catch {
      targetPage = 1;
    }
    const pageRegex = new RegExp(`"page"\\s*:\\s*${targetPage}\\b[^{}]*?"duration"\\s*:\\s*(\\d+)`, 'i');
    const pageMatch = pageRegex.exec(html);
    if (pageMatch?.[1]) {
      const sec = Number(pageMatch[1]);
      if (Number.isFinite(sec) && sec > 0) return sec;
    }
    if (targetPage === 1) {
      const videoDataMatch = /"videoData"\s*:\s*\{[\s\S]{0,2000}?"duration"\s*:\s*(\d+)/.exec(html);
      if (videoDataMatch?.[1]) {
        const sec = Number(videoDataMatch[1]);
        if (Number.isFinite(sec) && sec > 0) return sec;
      }
    }
  }
  return null;
}

const GENERIC_YOUTUBE_SUMMARY = /^(?:[-—_#\s]*$|youtube$|enjoy the videos and music you love,\s*upload original content|在\s*youtube\s*上[畅暢][享盡]|在\s*youtube\s*上盡情享受|share your videos with friends,\s*family,\s*and the world)/i;

function decodeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

function cleanYoutubeTitle(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v) return null;
  v = v.replace(/(?:[-—–|｜\s]+)?YouTube$/i, '').trim();
  if (!v || /^[-—–|｜\s]*$/.test(v)) return null;
  if (/^(Before you continue to YouTube|在继续使用\s*YouTube\s*之前|Sign in|Video unavailable|Private video|此视频不能观看|视频无法播放|此视频为私享视频)$/i.test(v)) {
    return null;
  }
  return v;
}

function cleanYoutubeSummary(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || GENERIC_YOUTUBE_SUMMARY.test(v)) return null;
  return v;
}

interface JsonLdVideo {
  name: string | null;
  description: string | null;
  author: string | null;
  duration: string | null;
}

function extractJsonLdVideo(doc: Document): JsonLdVideo {
  const out: JsonLdVideo = { name: null, description: null, author: null, duration: null };
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) visit(obj['@graph']);
    const typeVal = obj['@type'];
    const types = Array.isArray(typeVal) ? typeVal : typeVal ? [typeVal] : [];
    const isVideo = !types.length || types.some((t) => typeof t === 'string' && /video/i.test(t));
    if (isVideo) {
      if (!out.name && typeof obj.name === 'string') out.name = clean(obj.name) || null;
      if (!out.description && typeof obj.description === 'string') out.description = clean(obj.description) || null;
      if (!out.duration && (typeof obj.duration === 'string' || typeof obj.duration === 'number')) {
        out.duration = String(obj.duration);
      }
      if (!out.author && obj.author) {
        const a = Array.isArray(obj.author) ? obj.author[0] : obj.author;
        if (typeof a === 'string') out.author = cleanAuthor(a);
        else if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string') {
          out.author = cleanAuthor((a as Record<string, unknown>).name as string);
        }
      }
    }
  };
  for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    const raw = script.textContent?.trim();
    if (!raw) continue;
    try {
      visit(JSON.parse(raw));
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  return out;
}

function extractYoutubeAuthor(doc: Document, html: string, ldAuthor: string | null): string | null {
  const fromMeta = cleanAuthor(meta(doc, 'author', 'article:author'));
  if (fromMeta) return fromMeta;
  const microAuthor = doc.querySelector('[itemprop="author"] [itemprop="name"]')?.getAttribute('content')
    ?? doc.querySelector('link[itemprop="name"]')?.getAttribute('content');
  const fromMicro = cleanAuthor(microAuthor);
  if (fromMicro) return fromMicro;
  if (ldAuthor) return ldAuthor;
  const playerAuthor = /"videoDetails"\s*:\s*\{[\s\S]{0,2000}?"author"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(html)
    ?? /"ownerChannelName"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(html);
  if (playerAuthor?.[1]) return cleanAuthor(decodeJsonString(playerAuthor[1]));
  return null;
}

function extractYoutubeDurationSec(doc: Document, html: string, ldDuration: string | null): number | null {
  const fromItemprop = isoDurationToSec(doc.querySelector('meta[itemprop="duration"]')?.getAttribute('content') ?? null);
  if (fromItemprop) return fromItemprop;
  const fromMeta = isoDurationToSec(meta(doc, 'video:duration', 'og:video:duration', 'duration'));
  if (fromMeta) return fromMeta;
  const fromLd = isoDurationToSec(ldDuration);
  if (fromLd) return fromLd;
  const lenMatch = /"lengthSeconds"\s*:\s*"?(\d+)"?/.exec(html);
  if (lenMatch?.[1]) {
    const sec = Number(lenMatch[1]);
    if (Number.isFinite(sec) && sec > 0) return sec;
  }
  return null;
}

function isYoutubeGateHost(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === 'consent.youtube.com' || h === 'consent.google.com' || h === 'accounts.google.com';
  } catch {
    return false;
  }
}

const YOUTUBE_UNAVAILABLE_TEXT = /(?:Video unavailable|This video isn['’]t available anymore|This video is unavailable|This video has been removed|Private video|This video is private|此视频不能观看|视频无法播放|此视频为私享视频|该视频已被移除|视频已被删除)/i;
const YOUTUBE_CONSENT_OR_LOGIN_TEXT = /(?:Before you continue to YouTube|在继续使用\s*YouTube\s*之前|Sign in to confirm you['’]re not a bot|Sign in to confirm your age|请登录，以便我们确认你不是聊天机器人)/i;

function detectYoutubeRestriction(doc: Document, html: string, finalUrl: string, title: string | null): string | null {
  if (isYoutubeGateHost(finalUrl)) {
    return '需要同意 Cookie 或登录 YouTube，已仅保存链接';
  }
  const playabilityBlock = /"playabilityStatus"\s*:\s*\{([\s\S]{0,1200})/.exec(html)?.[1];
  if (playabilityBlock) {
    const status = /"status"\s*:\s*"([A-Z_]+)"/.exec(playabilityBlock)?.[1];
    if (status && ['ERROR', 'LOGIN_REQUIRED', 'UNPLAYABLE', 'CONTENT_CHECK_REQUIRED', 'AGE_CHECK_REQUIRED'].includes(status)) {
      const reasonRaw = /"reason"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(playabilityBlock)?.[1];
      const reasonText = reasonRaw ? decodeJsonString(reasonRaw) : '';
      if (/private|私享|unavailable|removed|不能观看|无法播放|移除|删除/i.test(reasonText) || status === 'ERROR') {
        return '视频已移除、设为私密或暂不可访问，已仅保存链接';
      }
      if (status === 'LOGIN_REQUIRED' || status === 'AGE_CHECK_REQUIRED' || status === 'CONTENT_CHECK_REQUIRED' || /sign in|bot|age|登录|机器人|年龄/i.test(reasonText)) {
        return '需要登录或年龄验证才能查看该 YouTube 视频，已仅保存链接';
      }
      return '该 YouTube 视频受地区、会员或权限限制，已仅保存链接';
    }
  }
  const rawTitle = clean(doc.querySelector('title')?.textContent);
  const bodyText = clean(doc.body?.textContent);
  if (YOUTUBE_CONSENT_OR_LOGIN_TEXT.test(rawTitle) || YOUTUBE_CONSENT_OR_LOGIN_TEXT.test(bodyText)) {
    return '需要同意 Cookie 或登录 YouTube，已仅保存链接';
  }
  if (!title && (YOUTUBE_UNAVAILABLE_TEXT.test(rawTitle) || YOUTUBE_UNAVAILABLE_TEXT.test(bodyText))) {
    return '视频已移除、设为私密或暂不可访问，已仅保存链接';
  }
  if (bodyText.length < 3000 && YOUTUBE_UNAVAILABLE_TEXT.test(bodyText)) {
    return '视频已移除、设为私密或暂不可访问，已仅保存链接';
  }
  return null;
}

const XHS_GENERIC_OR_GATE_TITLE = /^(?:小红书(?:网页版|App)?|你的生活(?:指南|兴趣社区)|标记我的生活|安全限制.*|安全验证.*|访问受限.*|请?登录.*|扫码登录.*|账号登录.*|页面不见了.*|当前笔记暂时无法浏览.*|笔记不见了.*|内容不存在.*|404(?:\s*Not\s*Found)?|打开小红书\s*App.*|下载小红书\s*App.*|小红书\s*[-—–_·|｜]\s*(?:你的生活(?:指南|兴趣社区)|标记我的生活|网页版))$/i;
const XHS_HARD_GATE_TITLE = /^(?:安全限制.*|安全验证.*|访问受限.*|请?登录.*|扫码登录.*|账号登录.*|页面不见了.*|当前笔记暂时无法浏览.*|笔记不见了.*|内容不存在.*|404(?:\s*Not\s*Found)?|打开小红书\s*App.*|下载小红书\s*App.*)$/i;
const GENERIC_XIAOHONGSHU_SUMMARY = /^(?:[-—_#\s]*$|小红书(?:，|,|\s*[-—–]\s*)?(?:标记我的生活|你的生活指南|你的生活兴趣社区)|2亿人的生活经验[，,]?都在小红书|小红书网页版)$/i;
const XHS_SECURITY_OR_LOGIN_BODY = /(?:安全限制|访问频次异常|请通过安全验证|滑块验证|人机验证|验证码|环境异常|请?登录后(?:查看|阅读|浏览|查看更多)|扫码登录|请先登录)/i;
const XHS_UNAVAILABLE_BODY = /(?:当前笔记暂时无法浏览|你访问的页面不见了|该笔记已被删除|笔记已被作者删除|作者已设置私密|该内容已被发布者删除)/i;
const XHS_APP_PROMPT_BODY = /(?:打开小红书\s*App|打开【小红书】App|前往小红书\s*App|在小红书\s*App\s*中打开|App\s*内打开查看)/i;

function cleanXiaohongshuTitle(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || XHS_GENERIC_OR_GATE_TITLE.test(v)) return null;
  v = v.replace(/(?:[-—–_·|｜\s]+)?小红书(?:网页版)?$/i, '').trim();
  if (!v || /^[-—–_·|｜\s]*$/.test(v) || XHS_GENERIC_OR_GATE_TITLE.test(v)) return null;
  return v;
}

function cleanXiaohongshuSummary(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || GENERIC_XIAOHONGSHU_SUMMARY.test(v)) return null;
  return v;
}

function isXiaohongshuGateUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (!/(^|\.)xiaohongshu\.com$/.test(h)) return false;
    return /(?:^|\/|-)(?:login|passport|captcha|404|sec_error)(?:\/|$|\b)/i.test(u.pathname);
  } catch {
    return false;
  }
}

function detectXiaohongshuRestriction(doc: Document, finalUrl: string, rawTitle: string | null): string | null {
  if (isXiaohongshuGateUrl(finalUrl)) {
    return '小红书需要登录或通过安全验证，正文暂不可读，已仅保存链接';
  }
  const docTitle = clean(doc.querySelector('title')?.textContent);
  for (const candidate of [rawTitle, docTitle]) {
    const stripped = clean(candidate).replace(/(?:[-—–_·|｜\s]+)?小红书(?:网页版)?$/i, '').trim();
    if (stripped && XHS_HARD_GATE_TITLE.test(stripped)) {
      if (/页面不见了|暂时无法浏览|笔记不见了|内容不存在|404/i.test(stripped)) {
        return '该小红书笔记暂时无法浏览或已删除，已仅保存链接';
      }
      return '小红书需要登录或在 App 内查看，正文暂不可读，已仅保存链接';
    }
  }
  const bodyText = clean(doc.body?.textContent);
  if (bodyText.length < 3000) {
    if (XHS_UNAVAILABLE_BODY.test(bodyText)) {
      return '该小红书笔记暂时无法浏览或已删除，已仅保存链接';
    }
    if (XHS_SECURITY_OR_LOGIN_BODY.test(bodyText)) {
      return '小红书触发安全限制或需要登录查看，正文暂不可读，已仅保存链接';
    }
    if (XHS_APP_PROMPT_BODY.test(bodyText) && bodyText.length < 400) {
      return '小红书需要在 App 内打开查看，正文暂不可读，已仅保存链接';
    }
  }
  return null;
}

const DOUYIN_GENERIC_OR_GATE_TITLE = /^(?:抖音(?:短视频|网页版|App)?|记录美好生活|抖音\s*[-—–_·|｜]\s*(?:记录美好生活|短视频|网页版)|验证码(?:中间页)?.*|安全验证.*|安全校验.*|滑动验证.*|人机验证.*|安全中心.*|访问受限.*|请?登录.*|扫码登录.*|账号登录.*|抖音登录.*|视频已下架.*|视频不存在.*|该?视频已被删除.*|作品不见了.*|作品已删除.*|内容不存在.*|页面不存在.*|页面不见了.*|404(?:\s*Not\s*Found)?|打开抖音.*|下载抖音.*)$/i;
const DOUYIN_HARD_GATE_TITLE = /^(?:验证码(?:中间页)?.*|安全验证.*|安全校验.*|滑动验证.*|人机验证.*|安全中心.*|访问受限.*|请?登录.*|扫码登录.*|账号登录.*|抖音登录.*|视频已下架.*|视频不存在.*|该?视频已被删除.*|作品不见了.*|作品已删除.*|内容不存在.*|页面不存在.*|页面不见了.*|404(?:\s*Not\s*Found)?|打开抖音.*|下载抖音.*)$/i;
const GENERIC_DOUYIN_SUMMARY = /^(?:[-—_#\s]*$|抖音(?:短视频|网页版)?$|抖音(?:[，,。.\s]|[-—–·|｜\s]+)?记录美好生活[！!。.]?$|在抖音[，,]?记录美好生活[！!。.]?$|记录美好生活[！!。.]?$|抖音让每一个人看见并连接更大的世界|抖音为您提供短视频|打开抖音[，,]?(?:看|查看)更多)/i;
const DOUYIN_UNAVAILABLE_BODY = /(?:视频已下架|该视频已下架|作品不见了|视频不存在|该视频已被删除|作品已被删除|作品已删除|作者已设置私密|私密视频|当前视频暂不可看|视频因违规无法播放|无法查看该作品|内容不存在|该内容已被发布者删除)/i;
const DOUYIN_SECURITY_OR_LOGIN_BODY = /(?:验证码中间页|请完成安全验证|安全校验|滑块验证|滑动验证|人机验证|拖动滑块|验证码|环境异常|访问受限|请?登录后(?:查看|观看|浏览|查看更多)|扫码登录|请先登录)/i;
const DOUYIN_APP_ONLY_BODY = /(?:仅在抖音\s*App\s*中?可见|仅在\s*App\s*中?可见|请在抖音\s*App\s*中?(?:打开|查看|观看)|打开抖音\s*App\s*(?:查看|观看)|前往抖音\s*App|在抖音\s*App\s*内打开|App\s*内打开查看)/i;

function cleanDouyinTitle(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || DOUYIN_GENERIC_OR_GATE_TITLE.test(v)) return null;
  v = v.replace(/(?:[-—–_·|｜\s]+)?抖音(?:短视频|网页版)?$/i, '').trim();
  if (!v || /^[-—–_·|｜\s]*$/.test(v) || DOUYIN_GENERIC_OR_GATE_TITLE.test(v)) return null;
  return v;
}

function cleanDouyinSummary(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || GENERIC_DOUYIN_SUMMARY.test(v)) return null;
  return v;
}

function isDouyinGateHost(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === 'verify.snssdk.com'
      || h === 'rmc.bytedance.com'
      || h === 'passport.douyin.com'
      || h === 'sso.douyin.com'
      || h === 'login.douyin.com';
  } catch {
    return false;
  }
}

function isDouyinGateUrl(urlStr: string): boolean {
  if (isDouyinGateHost(urlStr)) return true;
  try {
    const u = new URL(urlStr);
    const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (!/(^|\.)douyin\.com$|(^|\.)iesdouyin\.com$/.test(h)) return false;
    return /(?:^|\/|-)(?:login|passport|verify|captcha|middle_page|404|error)(?:\/|$|\b)/i.test(u.pathname);
  } catch {
    return false;
  }
}

function detectDouyinRestriction(doc: Document, finalUrl: string, rawTitle: string | null, cleanedTitle: string | null, cleanedSummary: string | null): string | null {
  if (isDouyinGateUrl(finalUrl)) {
    return '抖音触发安全校验或需要登录查看，已仅保存链接';
  }
  const docTitle = clean(doc.querySelector('title')?.textContent);
  for (const candidate of [rawTitle, docTitle]) {
    const stripped = clean(candidate).replace(/(?:[-—–_·|｜\s]+)?抖音(?:短视频|网页版)?$/i, '').trim();
    if (stripped && DOUYIN_HARD_GATE_TITLE.test(stripped)) {
      if (/视频已下架|视频不存在|视频已被删除|作品不见了|作品已删除|内容不存在|页面不存在|页面不见了|404/i.test(stripped)) {
        return '该抖音视频已下架或暂不可访问，已仅保存链接';
      }
      if (/打开抖音|下载抖音/i.test(stripped)) {
        return '该抖音视频仅支持在 App 内查看，已仅保存链接';
      }
      return '抖音触发安全校验或需要登录查看，已仅保存链接';
    }
  }
  const bodyText = clean(doc.body?.textContent);
  if (bodyText.length < 3000 || !cleanedTitle) {
    if (DOUYIN_UNAVAILABLE_BODY.test(bodyText)) {
      return '该抖音视频已下架或暂不可访问，已仅保存链接';
    }
    if (DOUYIN_SECURITY_OR_LOGIN_BODY.test(bodyText)) {
      return '抖音触发安全校验或需要登录查看，已仅保存链接';
    }
    if (DOUYIN_APP_ONLY_BODY.test(bodyText) && (bodyText.length < 600 || !cleanedTitle)) {
      return '该抖音视频仅支持在 App 内查看，已仅保存链接';
    }
  }
  if (!cleanedTitle && !cleanedSummary) {
    return '未能读取到该抖音视频的公开信息，可能仅在 App 中可见，已仅保存链接';
  }
  return null;
}

const X_GENERIC_OR_GATE_TITLE = /^(?:X|Twitter|X\s*\/\s*\?|Home\s*\/\s*(?:X|Twitter)|Explore\s*\/\s*(?:X|Twitter)|Post\s*\/\s*(?:X|Twitter)|Profile\s*\/\s*(?:X|Twitter)|Log in to (?:X|Twitter)(?:\s*\/\s*(?:X|Twitter))?|Sign in to (?:X|Twitter)(?:\s*\/\s*(?:X|Twitter))?|Sign up for (?:X|Twitter).*|Page not found(?:\s*\/\s*(?:X|Twitter))?|Account suspended(?:\s*\/\s*(?:X|Twitter))?|JavaScript is not available\.?|Something went wrong\.?.*|403 Forbidden|404 Not Found|登录\s*(?:X|Twitter).*|页面不存在.*)$/i;
const X_HARD_GATE_TITLE = /^(?:Log in to (?:X|Twitter)(?:\s*\/\s*(?:X|Twitter))?|Sign in to (?:X|Twitter)(?:\s*\/\s*(?:X|Twitter))?|Sign up for (?:X|Twitter).*|Page not found(?:\s*\/\s*(?:X|Twitter))?|Account suspended(?:\s*\/\s*(?:X|Twitter))?|JavaScript is not available\.?|Something went wrong\.?.*|403 Forbidden|404 Not Found|登录\s*(?:X|Twitter).*|页面不存在.*)$/i;
const X_GENERIC_SUMMARY = /^(?:[-—_#\s]*$|From breaking news and entertainment to sports and politics,\s*get the full story|We['’]ve detected that JavaScript is disabled in this browser|JavaScript is not available|Something went wrong,?\s*but don['’]t fret|Something went wrong\.?\s*Try reloading|Don['’]t miss what['’]s happening|People on X are the first to know|See new posts|Log in to (?:X|Twitter)|Sign up for (?:X|Twitter)|These (?:posts|Tweets) are protected|Only approved followers can see|Hmm\.\.\.\s*this page doesn['’]t exist|This (?:Post|Tweet) (?:was deleted|is unavailable|is from a suspended account)|Age-restricted adult content)/i;
const X_PROTECTED_BODY = /(?:These (?:posts|Tweets) are protected|Only approved followers can see|You['’]re unable to view this (?:Post|Tweet) because this account owner limits who can view|此账号的帖子受保护|这些帖子受保护|仅已批准的关注者)/i;
const X_UNAVAILABLE_BODY = /(?:Hmm\.\.\.\s*this page doesn['’]t exist|This (?:Post|Tweet) was deleted by the (?:Post|Tweet) author|This (?:Post|Tweet) is unavailable|This (?:Post|Tweet) is from a suspended account|Account suspended|Age-restricted adult content|此页面不存在|该帖子已被删除|此帖子不可用|账号已被冻结)/i;
const X_SHELL_OR_LOGIN_BODY = /(?:JavaScript is not available|JavaScript is disabled in this browser|Please enable JavaScript|Something went wrong,?\s*but don['’]t fret|Something went wrong\.?\s*Try reloading|Don['’]t miss what['’]s happening|People on X are the first to know|Log in to X|Sign in to X|登录\s*X)/i;

function extractXHandleFromUrl(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const st = extractXStatus(u);
    if (st?.handle) return `@${st.handle}`;
    if (detectPlatform(u) === 'x') {
      const m = /^\/([A-Za-z0-9_]{1,32})\/?$/.exec(u.pathname);
      if (m?.[1] && !/^(?:i|web|home|explore|login|signup|search|notifications|messages|settings|compose|hashtag|intent|share|account|tos|privacy|about)$/i.test(m[1])) {
        return `@${m[1]}`;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

function isXGateUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (detectPlatform(u) !== 'x') return false;
    return /^\/(?:i\/flow\/(?:login|signup)|login|signup|account\/access|account\/suspended|suspended)(?:\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

function cleanXTitle(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || X_GENERIC_OR_GATE_TITLE.test(v)) return null;
  v = v.replace(/\s*(?:\/|\||-|—)\s*(?:X|Twitter)$/i, '').trim();
  if (!v || X_GENERIC_OR_GATE_TITLE.test(v)) return null;
  return v;
}

function cleanXSummary(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || X_GENERIC_SUMMARY.test(v)) return null;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('“') && v.endsWith('”'))) {
    v = v.slice(1, -1).trim();
  }
  if (!v || X_GENERIC_SUMMARY.test(v)) return null;
  return v;
}

function extractXAuthorFromTitle(rawTitle: string | null | undefined): string | null {
  const v = clean(rawTitle);
  if (!v) return null;
  const m = /^(.+?)\s+(?:on\s+(?:X|Twitter)|在\s*(?:X|Twitter)\s*上)\s*[:：]/i.exec(v);
  return cleanAuthor(m?.[1]);
}

function formatXAuthor(name: string | null, handle: string | null): string | null {
  const cleanName = cleanAuthor(name);
  const cleanHandle = handle && /^@[A-Za-z0-9_]{1,32}$/.test(handle) && !/^@(?:x|twitter)$/i.test(handle) ? handle : null;
  if (cleanName && cleanHandle) {
    if (cleanName.toLowerCase() === cleanHandle.slice(1).toLowerCase() || cleanName.toLowerCase().includes(cleanHandle.toLowerCase())) {
      return cleanName;
    }
    return `${cleanName} (${cleanHandle})`;
  }
  return cleanName ?? cleanHandle ?? null;
}

function buildXTitleFromBody(author: string | null, firstParagraph: string): string {
  const snippet = firstParagraph.length > 72 ? `${firstParagraph.slice(0, 72).trimEnd()}…` : firstParagraph;
  return author ? `${author}：${snippet}` : snippet;
}

function plainTextToParagraphBlocks(text: string): ContentBlock[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((line) => clean(line))
    .filter(Boolean)
    .map((line) => ({ type: 'paragraph' as const, text: line }));
}

export interface XOembedPayload {
  url?: unknown;
  author_name?: unknown;
  author_url?: unknown;
  html?: unknown;
  provider_name?: unknown;
}

/**
 * Parses X's official oEmbed JSON payload as untrusted input: strips scripts/active tags and
 * emits only safe plain-text paragraph blocks, preserving verifiable author attribution.
 */
export function extractXOembed(payload: XOembedPayload, fallbackUrl: string): Extraction | null {
  if (!payload || typeof payload !== 'object' || typeof payload.html !== 'string' || !payload.html.trim()) {
    return null;
  }
  const { document } = parseHTML(`<!doctype html><html><body><div id="oembed-root">${payload.html}</div></body></html>`);
  for (const el of Array.from(document.querySelectorAll('script, style, iframe, object, embed, noscript, svg, template, form'))) {
    el.remove();
  }
  const root = document.querySelector('blockquote') ?? document.getElementById('oembed-root');
  if (!root) return null;

  const paragraphs = Array.from(root.querySelectorAll('p'));
  const lines: string[] = [];
  if (paragraphs.length > 0) {
    for (const p of paragraphs) {
      for (const br of Array.from(p.querySelectorAll('br'))) {
        br.replaceWith('\n');
      }
      const rawText = (p.textContent ?? '').replace(/\r\n/g, '\n');
      for (const line of rawText.split(/\n+/)) {
        const cleaned = clean(line);
        if (cleaned) lines.push(cleaned);
      }
    }
  } else {
    for (const br of Array.from(root.querySelectorAll('br'))) {
      br.replaceWith('\n');
    }
    const cleaned = clean(root.textContent);
    if (cleaned) lines.push(cleaned);
  }

  const combined = lines.join(' ');
  if (!combined || X_PROTECTED_BODY.test(combined) || X_UNAVAILABLE_BODY.test(combined) || X_SHELL_OR_LOGIN_BODY.test(combined)) {
    return null;
  }

  const blocks: ContentBlock[] = lines.map((text) => ({ type: 'paragraph', text }));
  const authorName = typeof payload.author_name === 'string' ? cleanAuthor(payload.author_name) : null;
  const handle = extractXHandleFromUrl(typeof payload.author_url === 'string' ? payload.author_url : '')
    ?? extractXHandleFromUrl(typeof payload.url === 'string' ? payload.url : '')
    ?? extractXHandleFromUrl(fallbackUrl);
  const author = formatXAuthor(authorName, handle);
  const summary = combined.length > 280 ? `${combined.slice(0, 280).trimEnd()}…` : combined;
  const title = buildXTitleFromBody(authorName ?? handle, lines[0]!);

  return {
    status: 'ok',
    reason: null,
    platform: 'x',
    format: 'article',
    title,
    author,
    siteName: 'X',
    summary,
    durationSec: null,
    blocks,
    readMinutes: readingMinutes(blocks),
  };
}

function extractXFromDocument(
  document: Document,
  page: FetchedPage,
  rawTitle: string | null,
  cleanedTitle: string | null,
  cleanedSummary: string | null,
  author: string | null,
  siteName: string | null,
  base: Extraction,
): Extraction {
  const common = { ...base, title: cleanedTitle, summary: cleanedSummary, siteName: siteName || 'X', author };
  if (isXGateUrl(page.finalUrl)) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '需要登录 X 才能查看该帖文，正文暂不可读，已仅保存链接' };
  }
  const docTitle = clean(document.querySelector('title')?.textContent);
  const bodyText = clean(document.body?.textContent);
  const hasHardGateTitle = [rawTitle, docTitle].some((t) => {
    const v = clean(t);
    return Boolean(v && X_HARD_GATE_TITLE.test(v));
  });

  if (bodyText.length < 4000) {
    if (X_PROTECTED_BODY.test(bodyText)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该 X 帖文为受保护账号内容，正文暂不可读，已仅保存链接' };
    }
    if (X_UNAVAILABLE_BODY.test(bodyText)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该 X 帖文已删除、受限或暂不可访问，已仅保存链接' };
    }
  }
  if (hasHardGateTitle && !cleanedSummary) {
    if (/Page not found|Account suspended|页面不存在/i.test(`${rawTitle ?? ''} ${docTitle}`)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该 X 帖文已删除、受限或暂不可访问，已仅保存链接' };
    }
    if (/Log in|Sign in|Sign up|登录/i.test(`${rawTitle ?? ''} ${docTitle}`)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '需要登录 X 才能查看该帖文，正文暂不可读，已仅保存链接' };
    }
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: 'X 网页未返回可公开读取的正文（需要启用脚本或登录查看），已仅保存链接' };
  }

  // Try extracting structured content from <article> (works for short public tweets < 200 chars too).
  const articleEl = document.querySelector('article');
  if (articleEl) {
    const cloneHtml = articleEl.innerHTML;
    const { document: artDoc } = parseHTML(`<!doctype html><html><body><div id="art">${cloneHtml}</div></body></html>`);
    for (const el of Array.from(artDoc.querySelectorAll('script, style, iframe, object, embed, noscript, svg, template, form'))) {
      el.remove();
    }
    const blocks = htmlToBlocks(artDoc.getElementById('art')?.innerHTML ?? '', page.finalUrl);
    const joined = blocks.map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : '')).join(' ').trim();
    if (blocks.length > 0 && joined.length >= 5 && !X_PROTECTED_BODY.test(joined) && !X_UNAVAILABLE_BODY.test(joined) && !X_SHELL_OR_LOGIN_BODY.test(joined)) {
      const firstText = blocks.find((b) => 'text' in b);
      const derivedTitle = cleanedTitle ?? (firstText && 'text' in firstText ? buildXTitleFromBody(author, firstText.text) : null);
      const derivedSummary = cleanedSummary ?? (joined.length > 280 ? `${joined.slice(0, 280).trimEnd()}…` : joined);
      return {
        ...common,
        status: 'ok',
        format: 'article',
        title: derivedTitle,
        summary: derivedSummary,
        blocks,
        readMinutes: readingMinutes(blocks),
      };
    }
  }

  // Fallback to explicit clean og:description / twitter:description on public SSR pages.
  if (cleanedSummary && cleanedSummary.length >= 5 && !X_PROTECTED_BODY.test(cleanedSummary) && !X_UNAVAILABLE_BODY.test(cleanedSummary) && !X_SHELL_OR_LOGIN_BODY.test(cleanedSummary)) {
    const blocks = plainTextToParagraphBlocks(cleanedSummary);
    if (blocks.length > 0) {
      const derivedTitle = cleanedTitle ?? buildXTitleFromBody(author, blocks[0]!.type === 'paragraph' ? blocks[0]!.text : cleanedSummary);
      return {
        ...common,
        status: 'ok',
        format: 'article',
        title: derivedTitle,
        summary: cleanedSummary,
        blocks,
        readMinutes: readingMinutes(blocks),
      };
    }
  }

  if (bodyText.length < 4000 && X_SHELL_OR_LOGIN_BODY.test(bodyText)) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: 'X 网页未返回可公开读取的正文（需要启用脚本或登录查看），已仅保存链接' };
  }
  return { ...common, title: cleanedTitle, summary: null, format: 'link', status: 'restricted', reason: '未能从 X 公开页读取到可显示的正文，已仅保存链接' };
}

const WECHAT_GENERIC_OR_GATE_TITLE = /^(?:微信公众平台|微信公众号|微信|WeChat|验证|安全验证|环境异常.*|访问受限.*|内容已删除.*|此内容因违规无法查看.*|该内容已被发布者删除.*|此内容已被发布者删除.*|请在微信客户端打开(?:链接)?.*|参数错误.*|链接已过期.*|临时链接已失效.*|页面不存在.*|403\s*Forbidden|404(?:\s*Not\s*Found)?)$/i;
const WECHAT_GENERIC_SUMMARY = /^(?:[-—_#\s]*$|微信公众平台$|微信公众号$|环境异常.*|当前环境异常.*|请在微信客户端打开.*|此内容因违规无法查看.*|该内容已被发布者删除.*|此内容已被发布者删除.*|该内容暂时无法查看.*|关注公众号后.*)$/i;
const WECHAT_DELETED_BODY = /(?:此内容因违规无法查看|该内容已被发布者删除|此内容已被发布者删除|该公众号已被封禁|此账号已被屏蔽|内容已被删除|该文章不存在|涉嫌违规|相关查看功能已被停止|临时链接已失效|链接已过期|该内容暂时无法查看)/i;
const WECHAT_CAPTCHA_BODY = /(?:wappoc_appmsgcaptcha|当前?环境异常|环境异常[，,]?\s*完成验证|完成验证后即可继续访问|请在微信客户端打开(?:链接)?|去验证|安全验证|验证码)/i;
const WECHAT_FOLLOW_OR_LOGIN_BODY = /(?:关注公众号后(?:可|即可)?(?:查看|阅读)|关注后(?:可|即可)?(?:查看|阅读)|需关注公众号|仅关注者可见|请?登录后(?:查看|阅读)|付费阅读|付费内容|购买后阅读全文|试读结束|前往微信阅读全文)/i;

function isWechatGateUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (detectPlatform(u) !== 'wechat_mp') return false;
    return /^\/mp\/(?:wappoc_appmsgcaptcha|verify|sec_verify|appmsg_verify|login)(?:\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

function cleanWechatTitle(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || WECHAT_GENERIC_OR_GATE_TITLE.test(v)) return null;
  return v;
}

function cleanWechatSummary(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || WECHAT_GENERIC_SUMMARY.test(v)) return null;
  return v;
}

function extractWechatAuthor(doc: Document): string | null {
  const accountName = cleanAuthor(doc.querySelector('#js_name')?.textContent);
  const metaAuthor = cleanAuthor(meta(doc, 'author', 'article:author'));
  if (metaAuthor && accountName) {
    if (metaAuthor.toLowerCase() === accountName.toLowerCase()) return metaAuthor;
    return `${metaAuthor} · ${accountName}`;
  }
  return metaAuthor ?? accountName ?? null;
}

function visibleText(el: Element | null, skipEl?: Element | null): string {
  if (!el) return '';
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (skipEl && node === skipEl) return;
    if (node.nodeType === 3) {
      const t = node.textContent;
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType === 1) {
      const tag = (node as Element).tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return;
      for (const child of Array.from(node.childNodes)) walk(child);
    }
  };
  walk(el);
  return clean(parts.join(' '));
}

const WECHAT_BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, pre, p, blockquote, ul, ol, figure, section, div, table';

function wechatContentToBlocks(jsContent: Element, baseUrl: string): ContentBlock[] {
  const { document } = parseHTML(`<!doctype html><html><body><div id="root">${jsContent.innerHTML}</div></body></html>`);
  for (const el of Array.from(document.querySelectorAll('script, style, iframe, object, embed, noscript, svg, template, form'))) {
    el.remove();
  }
  const blocks: ContentBlock[] = [];
  const pushImage = (img: Element, caption?: string) => {
    const candidates = [
      img.getAttribute('data-src'),
      img.getAttribute('data-actualsrc'),
      img.getAttribute('data-original'),
      img.getAttribute('data-lazy-src'),
      img.getAttribute('src'),
    ];
    const src = candidates.find((c) => c && !c.trim().startsWith('data:'))?.trim();
    if (!src) return;
    try {
      const abs = new URL(src, baseUrl);
      if (abs.protocol === 'https:' || abs.protocol === 'http:') {
        blocks.push({ type: 'image', src: abs.toString(), alt: caption || clean(img.getAttribute('alt')) });
      }
    } catch {
      /* ignore broken image urls */
    }
  };
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      const cls = child.getAttribute('class') ?? '';
      if (/\b(gutter|linenos|line-numbers?)\b/i.test(cls)) continue;
      if (/^h[1-6]$/.test(tag)) {
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'heading', level: Math.min(4, Math.max(2, Number(tag[1]))), text });
      } else if (tag === 'pre') {
        const code = child.querySelector('code');
        const lang = detectCodeLanguage(code, child);
        const text = preText(code ?? child);
        if (text.trim()) blocks.push({ type: 'code', lang, text });
      } else if (tag === 'p') {
        const imgs = Array.from(child.querySelectorAll('img'));
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'paragraph', text });
        for (const img of imgs) pushImage(img);
      } else if (tag === 'blockquote') {
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'quote', text });
      } else if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(child.querySelectorAll(':scope > li')).map((li) => clean(li.textContent)).filter(Boolean);
        if (items.length) blocks.push({ type: 'list', ordered: tag === 'ol', items });
      } else if (tag === 'img') {
        pushImage(child);
      } else if (tag === 'figure') {
        const img = child.querySelector('img');
        if (img) pushImage(img, clean(child.querySelector('figcaption')?.textContent));
        else walk(child);
      } else if ((tag === 'section' || tag === 'div') && !child.querySelector(WECHAT_BLOCK_SELECTOR)) {
        const imgs = Array.from(child.querySelectorAll('img'));
        const text = clean(child.textContent);
        if (text) blocks.push({ type: 'paragraph', text });
        for (const img of imgs) pushImage(img);
      } else {
        walk(child);
      }
    }
  };
  walk(document.getElementById('root')!);
  return blocks;
}

function extractWechatFromDocument(
  document: Document,
  page: FetchedPage,
  rawTitle: string | null,
  cleanedTitle: string | null,
  cleanedSummary: string | null,
  author: string | null,
  base: Extraction,
): Extraction {
  const common = { ...base, title: cleanedTitle, summary: cleanedSummary, siteName: '微信公众号', author };
  if (isWechatGateUrl(page.finalUrl)) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '微信环境验证或限制公开访问，正文暂不可读，已仅保存链接' };
  }

  const jsContent = document.querySelector('#js_content');
  const outsideText = visibleText(document.body, jsContent);
  const fullVisibleText = visibleText(document.body);
  const docTitle = clean(document.querySelector('title')?.textContent);
  const hasPayOrFollowGateEl = Boolean(document.querySelector('#js_pay_area, .pay_area, .js_pay_btn, #js_follow_area'));

  if (jsContent) {
    const blocks = wechatContentToBlocks(jsContent, page.finalUrl);
    const joined = blocks.map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : '')).join(' ').trim();
    const hasImage = blocks.some((b) => b.type === 'image');
    const shortContentIsRestricted = joined.length < 300 && (
      WECHAT_DELETED_BODY.test(joined) || WECHAT_CAPTCHA_BODY.test(joined) || WECHAT_FOLLOW_OR_LOGIN_BODY.test(joined)
    );
    const gatedOutside = hasPayOrFollowGateEl || (outsideText.length < 2000 && WECHAT_FOLLOW_OR_LOGIN_BODY.test(outsideText));
    if (gatedOutside) {
      return {
        ...common,
        format: 'link',
        status: 'restricted',
        reason: '该微信公众号文章需要关注公众号、登录或付费后查看，正文暂不可读，已仅保存链接',
      };
    }
    if (!shortContentIsRestricted && blocks.length > 0 && (joined.length >= 20 || hasImage)) {
      return {
        ...common,
        status: 'ok',
        format: 'article',
        title: cleanedTitle,
        summary: cleanedSummary ?? (joined ? (joined.length > 200 ? `${joined.slice(0, 200).trimEnd()}…` : joined) : null),
        blocks,
        readMinutes: readingMinutes(blocks),
      };
    }
  }

  const checkText = `${rawTitle ?? ''} ${docTitle} ${fullVisibleText}`;
  if (WECHAT_DELETED_BODY.test(checkText)) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该微信公众号文章已删除、违规或链接已失效，已仅保存链接' };
  }
  if (WECHAT_CAPTCHA_BODY.test(checkText) || /wappoc_appmsgcaptcha/i.test(page.html ?? '')) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '微信环境验证或限制公开访问，正文暂不可读，已仅保存链接' };
  }
  if (hasPayOrFollowGateEl || WECHAT_FOLLOW_OR_LOGIN_BODY.test(checkText)) {
    return { ...common, format: 'link', status: 'restricted', reason: '该微信公众号文章需要关注公众号、登录或付费后查看，正文暂不可读，已仅保存链接' };
  }
  return { ...common, format: 'link', status: 'restricted', reason: '没有读取到可显示的微信公众号正文，已仅保存链接' };
}

const ZHIHU_GENERIC_OR_GATE_TITLE = /^(?:知乎|知乎专栏|知乎\s*[-—–·|｜]\s*(?:有问题[，,]?就会有答案|发现更大的世界)|有问题[，,]?就会有答案|登录知乎.*|请?登录.*|注册.*|安全验证.*|访问受限.*|你似乎来到了没有知识存在的荒原.*|页面不存在.*|内容不存在.*|40362.*|403\s*Forbidden|404(?:\s*Not\s*Found)?)$/i;
const ZHIHU_GENERIC_SUMMARY = /^(?:[-—_#\s]*$|知乎[，,]?\s*中文互联网高质量的问答社区|有问题[，,]?就会有答案|登录知乎.*|请?登录后(?:查看|阅读).*|安全验证.*|开通盐选会员.*|购买后(?:查看|阅读)全文.*|你似乎来到了没有知识存在的荒原.*)$/i;
const ZHIHU_SECURITY_BODY = /(?:安全验证|40362|系统监测到您的网络环境存在异常|请完成安全验证|点击完成验证|您当前请求存在异常|暂时限制本次访问|unhuman)/i;
const ZHIHU_DELETED_BODY = /(?:你似乎来到了没有知识存在的荒原|该回答已被删除|该文章已被删除|该问题已被删除|内容已被作者删除|因违反知乎社区管理规定|内容正在审核中)/i;
const ZHIHU_PAYWALL_BODY = /(?:开通盐选会员(?:即可)?(?:查看|阅读)(?:完整内容|全文)?|盐选会员(?:专享|免费看|查看完整|阅读全文)|成为盐选会员(?:即可)?(?:查看|阅读)|购买后(?:查看|阅读)全文|付费(?:查看|阅读|解锁)(?:完整内容|全文)|试读(?:已)?结束|免费试读[\s\S]{0,40}开通盐选|本(?:回答|文章|专栏)为付费内容|继续阅读剩余\s*\d+%|付费咨询)/i;
const ZHIHU_LOGIN_BODY = /(?:登录知乎|请?登录后(?:查看|阅读|即可查看|查看更多|查看全部)|登录即可查看|请先登录|请登录|扫码登录|密码登录|验证码登录)/i;

function isZhihuGateUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (detectPlatform(u) !== 'zhihu') return false;
    return /^\/(?:signin|signup|login|account\/unhuman|unhuman|404|403)(?:\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

function cleanZhihuTitle(raw: string | null | undefined): string | null {
  let v = clean(raw);
  if (!v || ZHIHU_GENERIC_OR_GATE_TITLE.test(v)) return null;
  v = v.replace(/\s*[-—–|｜]\s*知乎(?:专栏)?$/i, '').trim();
  if (!v || ZHIHU_GENERIC_OR_GATE_TITLE.test(v)) return null;
  return v;
}

function cleanZhihuSummary(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || ZHIHU_GENERIC_SUMMARY.test(v)) return null;
  return v;
}

function extractZhihuAuthorFromTitle(rawTitle: string | null | undefined): string | null {
  const v = clean(rawTitle);
  if (!v) return null;
  const m = /[-—–|｜]\s*([^\s-][^-\n|｜]{0,30}?)的回答(?:\s*[-—–|｜]\s*知乎)?$/.exec(v);
  return cleanAuthor(m?.[1]);
}

function extractZhihuAuthor(doc: Document, rawTitle: string | null): string | null {
  const fromMeta = cleanAuthor(meta(doc, 'author', 'article:author'));
  if (fromMeta) return fromMeta;
  const domCandidates = [
    doc.querySelector('.AuthorInfo meta[itemprop="name"]')?.getAttribute('content'),
    doc.querySelector('.AuthorInfo-name .UserLink-link')?.textContent,
    doc.querySelector('.AuthorInfo-name')?.textContent,
    doc.querySelector('.Post-Author .UserLink-link')?.textContent,
    doc.querySelector('.ContentItem-meta [itemprop="name"]')?.getAttribute('content'),
    doc.querySelector('.ContentItem-meta [itemprop="name"]')?.textContent,
  ];
  for (const c of domCandidates) {
    const cleaned = cleanAuthor(c);
    if (cleaned) return cleaned;
  }
  return extractZhihuAuthorFromTitle(rawTitle) ?? extractZhihuAuthorFromTitle(doc.querySelector('title')?.textContent);
}

function extractZhihuFromDocument(
  document: Document,
  page: FetchedPage,
  rawTitle: string | null,
  cleanedTitle: string | null,
  cleanedSummary: string | null,
  author: string | null,
  base: Extraction,
): Extraction {
  const common = { ...base, title: cleanedTitle, summary: cleanedSummary, siteName: '知乎', author };
  if (isZhihuGateUrl(page.finalUrl)) {
    if (/unhuman/i.test(page.finalUrl)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '知乎触发安全验证，正文暂不可读，已仅保存链接' };
    }
    if (/\/404(?:\/|$)/i.test(page.finalUrl)) {
      return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该知乎内容已删除、不存在或暂不可访问，已仅保存链接' };
    }
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '需要登录知乎才能查看该内容，正文暂不可读，已仅保存链接' };
  }

  const docTitle = clean(document.querySelector('title')?.textContent);
  const contentEl =
    document.querySelector('.Post-RichTextContainer .RichText')
    ?? document.querySelector('.Post-RichText')
    ?? document.querySelector('.QuestionAnswer-content .RichContent-inner .RichText')
    ?? document.querySelector('.AnswerCard .RichContent-inner .RichText')
    ?? document.querySelector('.AnswerItem .RichContent-inner .RichText')
    ?? document.querySelector('[itemprop="text"].RichText')
    ?? document.querySelector('.RichContent-inner .RichText')
    ?? document.querySelector('.RichText.ztext');
  const fullVisibleText = visibleText(document.body);
  const outsideText = visibleText(document.body, contentEl);
  const titleText = `${rawTitle ?? ''} ${docTitle}`;

  if (
    ZHIHU_SECURITY_BODY.test(titleText)
    || (!contentEl && ZHIHU_SECURITY_BODY.test(fullVisibleText))
    || (fullVisibleText.length < 3000 && ZHIHU_SECURITY_BODY.test(fullVisibleText))
  ) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '知乎触发安全验证（如 40362），正文暂不可读，已仅保存链接' };
  }
  if (
    ZHIHU_DELETED_BODY.test(titleText)
    || (!contentEl && ZHIHU_DELETED_BODY.test(fullVisibleText))
    || (fullVisibleText.length < 2000 && ZHIHU_DELETED_BODY.test(fullVisibleText))
  ) {
    return { ...common, title: null, summary: null, format: 'link', status: 'restricted', reason: '该知乎内容已删除、不存在或暂不可访问，已仅保存链接' };
  }

  const hasPaywallEl = Boolean(
    document.querySelector('.Paywall, .PaywallBanner, .PaidAnswer, .YanxuanPaywall, .KfeCollection-Paywall, .RichContent-Paywall, .Post-Paywall, .ColumnPaywall'),
  );
  const contentVisibleText = contentEl ? visibleText(contentEl) : '';
  if (
    hasPaywallEl
    || ZHIHU_PAYWALL_BODY.test(outsideText)
    || (contentEl && ZHIHU_PAYWALL_BODY.test(contentVisibleText))
    || ZHIHU_PAYWALL_BODY.test(fullVisibleText)
  ) {
    return {
      ...common,
      summary: null,
      format: 'link',
      status: 'restricted',
      reason: '该知乎内容为盐选会员或付费内容（仅含试读摘要），正文暂不可读，已仅保存链接',
    };
  }

  if (contentEl) {
    const { document: contentDoc } = parseHTML(`<!doctype html><html><body><div id="zh-root">${contentEl.innerHTML}</div></body></html>`);
    for (const el of Array.from(contentDoc.querySelectorAll('script, style, iframe, object, embed, noscript, svg, template, form'))) {
      el.remove();
    }
    const blocks = htmlToBlocks(contentDoc.getElementById('zh-root')?.innerHTML ?? '', page.finalUrl);
    const joined = blocks.map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : '')).join(' ').trim();
    const hasImage = blocks.some((b) => b.type === 'image');
    const shortContentIsRestricted = joined.length < 300 && (
      ZHIHU_LOGIN_BODY.test(joined) || ZHIHU_SECURITY_BODY.test(joined) || ZHIHU_DELETED_BODY.test(joined)
    );
    if (!shortContentIsRestricted && blocks.length > 0 && (joined.length >= 20 || hasImage)) {
      return {
        ...common,
        status: 'ok',
        format: 'article',
        title: cleanedTitle,
        summary: cleanedSummary ?? (joined ? (joined.length > 200 ? `${joined.slice(0, 200).trimEnd()}…` : joined) : null),
        blocks,
        readMinutes: readingMinutes(blocks),
      };
    }
  }

  if (fullVisibleText.length < 3000 && ZHIHU_LOGIN_BODY.test(fullVisibleText)) {
    return { ...common, summary: null, format: 'link', status: 'restricted', reason: '需要登录知乎才能查看该内容，正文暂不可读，已仅保存链接' };
  }

  const article = new Readability(document as unknown as Document, { charThreshold: 300, keepClasses: true }).parse();
  if (article?.content && (article.textContent ?? '').trim().length >= 200) {
    const blocks = htmlToBlocks(article.content, page.finalUrl);
    const joined = blocks.map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : '')).join(' ').trim();
    if (
      blocks.length > 0
      && !ZHIHU_PAYWALL_BODY.test(joined)
      && !(joined.length < 300 && (ZHIHU_LOGIN_BODY.test(joined) || ZHIHU_SECURITY_BODY.test(joined) || ZHIHU_DELETED_BODY.test(joined)))
    ) {
      return {
        ...common,
        status: 'ok',
        format: 'article',
        title: cleanZhihuTitle(article.title) || cleanedTitle,
        author: cleanAuthor(article.byline) || author,
        siteName: '知乎',
        summary: cleanedSummary ?? (cleanZhihuSummary(article.excerpt) || null),
        blocks,
        readMinutes: readingMinutes(blocks),
      };
    }
  }

  if (ZHIHU_LOGIN_BODY.test(`${titleText} ${fullVisibleText}`)) {
    return { ...common, summary: null, format: 'link', status: 'restricted', reason: '需要登录知乎才能查看该内容，正文暂不可读，已仅保存链接' };
  }
  return { ...common, summary: null, format: 'link', status: 'restricted', reason: '没有读取到可显示的知乎正文，已仅保存链接' };
}

/** Classifies a fetched page. Never fabricates text: anything not actually read is「仅保存链接」. */
export function extract(page: FetchedPage): Extraction {
  const finalPlatform = detectPlatform(new URL(page.finalUrl));
  let requestedPlatform: Platform = 'web';
  try {
    requestedPlatform = detectPlatform(new URL(page.requestedUrl));
  } catch {
    requestedPlatform = 'web';
  }
  const youtubeGatedRedirect = requestedPlatform === 'youtube' && isYoutubeGateHost(page.finalUrl);
  const douyinGatedRedirect = requestedPlatform === 'douyin' && isDouyinGateHost(page.finalUrl);
  const platform: Platform = youtubeGatedRedirect
    ? 'youtube'
    : douyinGatedRedirect
      ? 'douyin'
      : requestedPlatform === 'xiaohongshu' && finalPlatform === 'web'
        ? 'xiaohongshu'
        : requestedPlatform === 'douyin' && finalPlatform === 'web'
          ? 'douyin'
          : finalPlatform;
  const base: Extraction = {
    status: 'failed',
    reason: null,
    platform,
    format: VIDEO_PLATFORMS.includes(platform) ? 'video' : 'link',
    title: null,
    author: null,
    siteName: PLATFORM_NAME[platform] === '网页' ? null : PLATFORM_NAME[platform],
    summary: null,
    durationSec: null,
    blocks: [],
    readMinutes: null,
  };
  if (youtubeGatedRedirect) {
    return { ...base, format: 'video', status: 'restricted', reason: '需要同意 Cookie 或登录 YouTube，已仅保存链接' };
  }
  if (douyinGatedRedirect) {
    return { ...base, format: 'video', status: 'restricted', reason: '抖音触发安全校验或需要登录查看，已仅保存链接' };
  }
  if ([401, 402, 403, 451].includes(page.status)) {
    let title: string | null = null;
    let summary: string | null = null;
    let siteName = base.siteName;
    let author: string | null = null;
    if (page.html) {
      const { document } = parseHTML(page.html);
      // Only trust explicit social/meta tags on restricted status pages (avoid generic "403 Forbidden" <title>).
      const rawTitle = clean(meta(document, 'og:title', 'twitter:title')) || null;
      const rawSummary = clean(meta(document, 'og:description', 'twitter:description')) || null;
      title = platform === 'bilibili'
        ? cleanBilibiliTitle(rawTitle, page.finalUrl, page.html)
        : platform === 'youtube'
          ? cleanYoutubeTitle(rawTitle)
          : platform === 'xiaohongshu'
            ? cleanXiaohongshuTitle(rawTitle)
            : platform === 'douyin'
              ? cleanDouyinTitle(rawTitle)
              : platform === 'x'
                ? cleanXTitle(rawTitle)
                : platform === 'wechat_mp'
                  ? (cleanWechatTitle(document.querySelector('#activity-name')?.textContent) ?? cleanWechatTitle(rawTitle))
                  : platform === 'zhihu'
                    ? (cleanZhihuTitle(document.querySelector('h1.Post-Title')?.textContent) ?? cleanZhihuTitle(rawTitle))
                    : rawTitle;
      summary = platform === 'bilibili'
        ? cleanBilibiliSummary(rawSummary)
        : platform === 'youtube'
          ? cleanYoutubeSummary(rawSummary)
          : platform === 'xiaohongshu'
            ? cleanXiaohongshuSummary(rawSummary)
            : platform === 'douyin'
              ? cleanDouyinSummary(rawSummary)
              : platform === 'x'
                ? cleanXSummary(rawSummary)
                : platform === 'wechat_mp'
                  ? cleanWechatSummary(rawSummary)
                  : platform === 'zhihu'
                    ? cleanZhihuSummary(rawSummary)
                    : rawSummary;
      siteName = platform === 'wechat_mp'
        ? '微信公众号'
        : platform === 'zhihu'
          ? '知乎'
          : (clean(meta(document, 'og:site_name')) || siteName);
      author = platform === 'x'
        ? formatXAuthor(
          cleanAuthor(meta(document, 'author', 'article:author')) ?? extractXAuthorFromTitle(rawTitle),
          cleanAuthor(meta(document, 'twitter:creator')) ?? extractXHandleFromUrl(page.finalUrl) ?? extractXHandleFromUrl(page.requestedUrl),
        )
        : platform === 'wechat_mp'
          ? extractWechatAuthor(document)
          : platform === 'zhihu'
            ? extractZhihuAuthor(document, rawTitle)
            : cleanAuthor(meta(document, 'author', 'article:author')) ?? (platform === 'bilibili' ? extractBilibiliMetaAuthor(rawSummary) : null);
    } else if (platform === 'x') {
      author = extractXHandleFromUrl(page.finalUrl) ?? extractXHandleFromUrl(page.requestedUrl);
    }
    return {
      ...base,
      title,
      summary,
      siteName,
      author,
      status: 'restricted',
      reason: platform === 'x'
        ? '该 X 帖文为受保护账号内容或需要登录查看，已仅保存链接'
        : platform === 'wechat_mp'
          ? '该微信公众号文章需要关注、登录或权限验证，正文暂不可读，已仅保存链接'
          : platform === 'zhihu'
            ? '知乎需要登录、安全验证或付费会员，正文暂不可读，已仅保存链接'
            : '需要登录或付费，正文暂不可读',
    };
  }
  if (platform === 'youtube' && (page.status === 404 || page.status === 410)) {
    return { ...base, format: 'video', status: 'restricted', reason: '视频已移除、设为私密或暂不可访问，已仅保存链接' };
  }
  if (platform === 'xiaohongshu' && (page.status === 404 || page.status === 410)) {
    return { ...base, format: 'link', status: 'restricted', reason: '该小红书笔记暂时无法浏览或已删除，已仅保存链接' };
  }
  if (platform === 'douyin' && (page.status === 404 || page.status === 410)) {
    return { ...base, format: 'video', status: 'restricted', reason: '该抖音视频已下架或暂不可访问，已仅保存链接' };
  }
  if (platform === 'x' && (page.status === 404 || page.status === 410)) {
    return {
      ...base,
      format: 'link',
      author: extractXHandleFromUrl(page.finalUrl) ?? extractXHandleFromUrl(page.requestedUrl),
      status: 'restricted',
      reason: '该 X 帖文已删除、不存在或暂不可访问，已仅保存链接',
    };
  }
  if (platform === 'wechat_mp' && (page.status === 404 || page.status === 410)) {
    return {
      ...base,
      format: 'link',
      siteName: '微信公众号',
      status: 'restricted',
      reason: '该微信公众号文章已删除、不存在或链接已失效，已仅保存链接',
    };
  }
  if (platform === 'zhihu' && (page.status === 404 || page.status === 410)) {
    return {
      ...base,
      format: 'link',
      siteName: '知乎',
      status: 'restricted',
      reason: '该知乎内容已删除、不存在或暂不可访问，已仅保存链接',
    };
  }
  if (page.status >= 400) return { ...base, status: 'failed', reason: `原网页返回 ${page.status}` };
  if (!page.html) return { ...base, status: 'failed', reason: '不是网页内容' };

  const { document } = parseHTML(page.html);
  try {
    const baseHref = document.querySelector('base[href]')?.getAttribute('href');
    const resolvedBase = baseHref ? new URL(baseHref, page.finalUrl).toString() : page.finalUrl;
    Object.defineProperty(document, 'documentURI', { value: resolvedBase, configurable: true });
    Object.defineProperty(document, 'baseURI', { value: resolvedBase, configurable: true });
  } catch {
    /* ignore invalid base href */
  }
  const ytLd = platform === 'youtube' || platform === 'douyin' ? extractJsonLdVideo(document) : null;
  const rawTitle = clean(meta(document, 'og:title', 'twitter:title') ?? document.querySelector('title')?.textContent) || null;
  const rawSummary = clean(meta(document, 'og:description', 'description', 'twitter:description')) || null;
  const title = platform === 'bilibili'
    ? cleanBilibiliTitle(rawTitle, page.finalUrl, page.html)
    : platform === 'youtube'
      ? (cleanYoutubeTitle(meta(document, 'og:title', 'twitter:title', 'title'))
        ?? cleanYoutubeTitle(ytLd?.name)
        ?? cleanYoutubeTitle(document.querySelector('title')?.textContent))
      : platform === 'xiaohongshu'
        ? (cleanXiaohongshuTitle(meta(document, 'og:title', 'twitter:title'))
          ?? cleanXiaohongshuTitle(document.querySelector('title')?.textContent))
        : platform === 'douyin'
          ? (cleanDouyinTitle(meta(document, 'og:title', 'twitter:title'))
            ?? cleanDouyinTitle(ytLd?.name)
            ?? cleanDouyinTitle(document.querySelector('title')?.textContent))
          : platform === 'x'
            ? (cleanXTitle(meta(document, 'og:title', 'twitter:title'))
              ?? cleanXTitle(document.querySelector('title')?.textContent))
            : platform === 'wechat_mp'
              ? (cleanWechatTitle(document.querySelector('#activity-name')?.textContent)
                ?? cleanWechatTitle(meta(document, 'og:title', 'twitter:title'))
                ?? cleanWechatTitle(document.querySelector('title')?.textContent))
              : platform === 'zhihu'
                ? (cleanZhihuTitle(document.querySelector('h1.Post-Title')?.textContent)
                  ?? cleanZhihuTitle(meta(document, 'og:title', 'twitter:title'))
                  ?? cleanZhihuTitle(document.querySelector('title')?.textContent)
                  ?? cleanZhihuTitle(document.querySelector('h1.QuestionHeader-title')?.textContent))
                : rawTitle;
  const summary = platform === 'bilibili'
    ? cleanBilibiliSummary(rawSummary)
    : platform === 'youtube'
      ? (cleanYoutubeSummary(meta(document, 'og:description'))
        ?? cleanYoutubeSummary(meta(document, 'description'))
        ?? cleanYoutubeSummary(meta(document, 'twitter:description'))
        ?? cleanYoutubeSummary(ytLd?.description))
      : platform === 'xiaohongshu'
        ? (cleanXiaohongshuSummary(meta(document, 'og:description'))
          ?? cleanXiaohongshuSummary(meta(document, 'description'))
          ?? cleanXiaohongshuSummary(meta(document, 'twitter:description')))
        : platform === 'douyin'
          ? (cleanDouyinSummary(meta(document, 'og:description'))
            ?? cleanDouyinSummary(meta(document, 'description'))
            ?? cleanDouyinSummary(meta(document, 'twitter:description'))
            ?? cleanDouyinSummary(ytLd?.description))
          : platform === 'x'
            ? (cleanXSummary(meta(document, 'og:description'))
              ?? cleanXSummary(meta(document, 'twitter:description'))
              ?? cleanXSummary(meta(document, 'description')))
            : platform === 'wechat_mp'
              ? (cleanWechatSummary(meta(document, 'og:description'))
                ?? cleanWechatSummary(meta(document, 'description'))
                ?? cleanWechatSummary(meta(document, 'twitter:description')))
              : platform === 'zhihu'
                ? (cleanZhihuSummary(meta(document, 'og:description'))
                  ?? cleanZhihuSummary(meta(document, 'description'))
                  ?? cleanZhihuSummary(meta(document, 'twitter:description')))
                : rawSummary;
  const siteName = platform === 'wechat_mp'
    ? '微信公众号'
    : platform === 'zhihu'
      ? '知乎'
      : (clean(meta(document, 'og:site_name')) || base.siteName);
  const author = platform === 'youtube'
    ? extractYoutubeAuthor(document, page.html, ytLd?.author ?? null)
    : platform === 'x'
      ? formatXAuthor(
        cleanAuthor(meta(document, 'author', 'article:author'))
          ?? extractXAuthorFromTitle(meta(document, 'og:title', 'twitter:title'))
          ?? extractXAuthorFromTitle(document.querySelector('title')?.textContent),
        cleanAuthor(meta(document, 'twitter:creator'))
          ?? extractXHandleFromUrl(page.finalUrl)
          ?? extractXHandleFromUrl(page.requestedUrl),
      )
      : platform === 'wechat_mp'
        ? extractWechatAuthor(document)
        : platform === 'zhihu'
          ? extractZhihuAuthor(document, rawTitle)
          : (cleanAuthor(meta(document, 'author', 'article:author'))
            ?? (platform === 'bilibili' ? extractBilibiliMetaAuthor(meta(document, 'description', 'og:description')) : null)
            ?? (platform === 'douyin' ? ytLd?.author ?? null : null));
  const common = { ...base, title, summary, siteName, author };

  if (platform === 'x') {
    return extractXFromDocument(document, page, rawTitle, title, summary, author, siteName, base);
  }
  if (platform === 'wechat_mp') {
    return extractWechatFromDocument(document, page, rawTitle, title, summary, author, base);
  }
  if (platform === 'zhihu') {
    return extractZhihuFromDocument(document, page, rawTitle, title, summary, author, base);
  }

  if (platform === 'xiaohongshu') {
    const xhsRestricted = detectXiaohongshuRestriction(document, page.finalUrl, rawTitle);
    if (xhsRestricted) {
      return { ...common, format: 'link', status: 'restricted', reason: xhsRestricted };
    }
  }

  if (base.format === 'video' || /video/.test(meta(document, 'og:type') ?? '')) {
    if (platform === 'youtube') {
      const ytRestricted = detectYoutubeRestriction(document, page.html, page.finalUrl, title);
      if (ytRestricted) {
        return { ...common, format: 'video', status: 'restricted', reason: ytRestricted, durationSec: null };
      }
      return {
        ...common,
        format: 'video',
        status: 'not_applicable',
        durationSec: extractYoutubeDurationSec(document, page.html, ytLd?.duration ?? null),
      };
    }
    if (platform === 'douyin') {
      const dyRestricted = detectDouyinRestriction(document, page.finalUrl, rawTitle, title, summary);
      if (dyRestricted) {
        return { ...common, format: 'video', status: 'restricted', reason: dyRestricted, durationSec: null };
      }
      return {
        ...common,
        format: 'video',
        status: 'not_applicable',
        durationSec: isoDurationToSec(meta(document, 'video:duration', 'og:video:duration', 'duration'))
          ?? isoDurationToSec(ytLd?.duration ?? null),
      };
    }
    const bodyText = clean(document.body?.textContent);
    if (!title && RESTRICTED_MARKERS.some((r) => r.test(bodyText)) && bodyText.length < 3000) {
      return { ...common, format: 'video', status: 'restricted', reason: '原平台限制访问或需要验证，已仅保存链接' };
    }
    return {
      ...common,
      format: 'video',
      status: 'not_applicable',
      durationSec: platform === 'bilibili'
        ? extractBilibiliDurationSec(document, page.html, page.finalUrl)
        : isoDurationToSec(meta(document, 'video:duration', 'og:video:duration', 'duration')),
    };
  }

  const bodyText = clean(document.body?.textContent);
  if (RESTRICTED_MARKERS.some((r) => r.test(bodyText)) && bodyText.length < 3000) {
    return { ...common, status: 'restricted', reason: '原文需要在来源 App 内或登录后查看，正文暂不可读' };
  }
  const article = new Readability(document as unknown as Document, { charThreshold: 300, keepClasses: true }).parse();
  if (!article?.content || (article.textContent ?? '').trim().length < 200) {
    return { ...common, status: 'restricted', reason: '没有读取到可显示的正文，已保存链接与备注' };
  }
  const blocks = htmlToBlocks(article.content, page.finalUrl);
  if (!blocks.length) return { ...common, status: 'restricted', reason: '没有读取到可显示的正文，已保存链接与备注' };
  return {
    ...common,
    status: 'ok',
    format: /blog|博客|post/i.test(`${siteName ?? ''} ${page.finalUrl}`) ? 'blog' : 'article',
    title: (platform === 'xiaohongshu' ? cleanXiaohongshuTitle(article.title) : clean(article.title)) || title,
    author: cleanAuthor(article.byline) || author,
    siteName: clean(article.siteName) || siteName,
    summary: summary ?? (clean(article.excerpt) || null),
    blocks,
    readMinutes: readingMinutes(blocks),
  };
}
