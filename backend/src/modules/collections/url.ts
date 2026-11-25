/**
 * Canonical URLs so「同一规范链接再次加入时定位已有条目」works across share sheets that append
 * tracking parameters (spm, share_source, vd_source, utm_*, …).
 */
const TRACKING = /^(utm_\w+|spm(_id_from)?|share_(source|medium|plat|session_id|from|from_user_hidden|tag|id|sign|version)|vd_source|si|feature|pp|ab_channel|is_story_h5|unique_k|bbid|timestamp|ts|from(_spmid|_aid|_ssr)?|mid|buvid|up_id|seid|plat_id|from_source|-Arouter|xhsshare|xsec_(source|token)|app_platform|app_version|author_share|apptime|appuid|tt_from|u_code|did|iid|with_sec_did|previous_page|enter_from|wxfrom|scene|clicktime|enterid|sessionid|subscene|chksm|mpshare|srcid|sharer_\w+|exportkey|pass_ticket|wx_header|nettype|ascene|devicetype|isappinstalled|poc_token|abtest_cookie|color_scheme|fontgear|fbclid|gclid|gbraid|wbraid|dclid|msclkid|twclid|yclid|igshid|ref_src|ref_url|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|mkt_tok|oly_enc_id|oly_anon_id|vero_id|s_cid)$/i;

export type Platform = 'bilibili' | 'douyin' | 'xiaohongshu' | 'x' | 'wechat_mp' | 'youtube' | 'zhihu' | 'web';

export const PLATFORM_NAME: Record<Platform, string> = {
  bilibili: '哔哩哔哩',
  douyin: '抖音',
  xiaohongshu: '小红书',
  x: 'X',
  wechat_mp: '微信公众号',
  youtube: 'YouTube',
  zhihu: '知乎',
  web: '网页',
};

export const VIDEO_PLATFORMS: Platform[] = ['bilibili', 'douyin', 'youtube'];

export function isShortLink(u: URL): boolean {
  const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (h === 'b23.tv') {
    return !/^\/(BV[0-9A-Za-z]{10}|av\d+)(?:\/|$)/i.test(u.pathname);
  }
  return h === 'xhslink.com' || h === 'v.douyin.com';
}

export function detectPlatform(u: URL): Platform {
  const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (/(^|\.)bilibili\.com$|^b23\.tv$/.test(h)) return 'bilibili';
  if (/(^|\.)douyin\.com$|(^|\.)iesdouyin\.com$/.test(h)) return 'douyin';
  if (/(^|\.)xiaohongshu\.com$|^xhslink\.com$/.test(h)) return 'xiaohongshu';
  if (/^(?:mobile\.)?(?:x|twitter)\.com$/.test(h)) return 'x';
  if (h === 'mp.weixin.qq.com') return 'wechat_mp';
  if (/(^|\.)youtube(?:-nocookie)?\.com$|^youtu\.be$/.test(h)) return 'youtube';
  if (/(^|\.)zhihu\.com$/.test(h)) return 'zhihu';
  return 'web';
}

export function extractYoutubeVideoId(u: URL): string | null {
  const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (h === 'youtu.be') {
    if (/^\/watch\/?$/i.test(u.pathname)) {
      const v = u.searchParams.get('v')?.trim() ?? '';
      return /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
    }
    const m = /^\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(u.pathname);
    return m?.[1] ?? null;
  }
  if (/(^|\.)youtube(?:-nocookie)?\.com$/.test(h)) {
    const v = u.searchParams.get('v')?.trim() ?? '';
    if (v && /^[A-Za-z0-9_-]+$/.test(v)) return v;
    const m = /^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/i.exec(u.pathname);
    if (m?.[1]) return m[1];
  }
  return null;
}

export function extractXiaohongshuNoteId(u: URL): string | null {
  const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!/(^|\.)xiaohongshu\.com$/.test(h)) return null;
  const m = /^\/(?:explore|discovery\/item|user\/profile\/[^/]+)\/([0-9A-Za-z]{8,64})(?:\/|$)/.exec(u.pathname);
  if (!m?.[1]) return null;
  if (/^(login|signin|error|404|index|home|notification|profile|captcha)$/i.test(m[1])) return null;
  return m[1];
}

export function extractDouyinItem(u: URL): { kind: 'video' | 'note'; id: string } | null {
  const h = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!/(^|\.)douyin\.com$|(^|\.)iesdouyin\.com$/.test(h) || h === 'v.douyin.com') return null;
  const pathMatch = /^\/(?:share\/)?(video|note)\/(\d{6,32})(?:\/|$)/i.exec(u.pathname);
  if (pathMatch?.[1] && pathMatch[2]) {
    return { kind: pathMatch[1].toLowerCase() === 'note' ? 'note' : 'video', id: pathMatch[2] };
  }
  const modalId = u.searchParams.get('modal_id')?.trim() ?? '';
  if (/^\d{6,32}$/.test(modalId)) {
    return { kind: 'video', id: modalId };
  }
  return null;
}

const X_RESERVED_HANDLES = new Set([
  'i', 'web', 'intent', 'share', 'home', 'explore', 'search',
  'notifications', 'messages', 'settings', 'compose', 'hashtag',
  'login', 'signup', 'account', 'tos', 'privacy', 'about',
]);

const X_ONLY_TRACKING = /^(?:s|t|cxt|src)$/i;
const ZHIHU_ONLY_TRACKING = /^(?:write|hb_prohibit_jump_to_app|share_code|s_r|hybrid_search_source|hybrid_search_extra|search_source|source_type|theme|entry_name|is_from_app|open_in_app)$/i;

export function extractXStatus(u: URL): { statusId: string; handle: string | null } | null {
  if (detectPlatform(u) !== 'x') return null;
  const iMatch = /^\/i\/(?:web\/)?status(?:es)?\/(\d{1,25})(?:\/|$)/i.exec(u.pathname);
  if (iMatch?.[1]) {
    return { statusId: iMatch[1], handle: null };
  }
  const userMatch = /^\/([A-Za-z0-9_]{1,32})\/status(?:es)?\/(\d{1,25})(?:\/|$)/i.exec(u.pathname);
  if (userMatch?.[1] && userMatch[2]) {
    const rawHandle = userMatch[1];
    const handle = X_RESERVED_HANDLES.has(rawHandle.toLowerCase()) ? null : rawHandle;
    return { statusId: userMatch[2], handle };
  }
  return null;
}

export function cleanXStatusUrl(u: URL): string | null {
  const st = extractXStatus(u);
  if (!st) return null;
  return st.handle
    ? `https://x.com/${st.handle}/status/${st.statusId}`
    : `https://x.com/i/status/${st.statusId}`;
}

export function extractWechatArticle(u: URL): { kind: 'short'; id: string; canonical: string } | { kind: 'long'; canonical: string } | null {
  if (detectPlatform(u) !== 'wechat_mp') return null;
  const shortMatch = /^\/s\/([A-Za-z0-9_-]+)\/*$/.exec(u.pathname);
  if (shortMatch?.[1]) {
    return { kind: 'short', id: shortMatch[1], canonical: `https://mp.weixin.qq.com/s/${shortMatch[1]}` };
  }
  if (/^\/(?:s\/?|mp\/appmsg\/show\/?)$/i.test(u.pathname)) {
    const biz = u.searchParams.get('__biz')?.trim() ?? '';
    const mid = (u.searchParams.get('mid') ?? u.searchParams.get('appmsgid'))?.trim() ?? '';
    const idx = (u.searchParams.get('idx') ?? u.searchParams.get('itemidx'))?.trim() ?? '';
    const sn = u.searchParams.get('sn')?.trim() ?? '';
    if (biz || mid || sn) {
      const pairs: Array<[string, string]> = [];
      if (biz) pairs.push(['__biz', biz]);
      if (mid) pairs.push(['mid', mid]);
      if (idx) pairs.push(['idx', idx]);
      if (sn) pairs.push(['sn', sn]);
      return {
        kind: 'long',
        canonical: `https://mp.weixin.qq.com/s?${pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`,
      };
    }
  }
  return null;
}

export type ZhihuItem =
  | { kind: 'answer'; questionId: string; answerId: string; canonical: string }
  | { kind: 'answer_only'; answerId: string; canonical: string }
  | { kind: 'article'; articleId: string; canonical: string }
  | { kind: 'question'; questionId: string; canonical: string };

export function extractZhihuItem(u: URL): ZhihuItem | null {
  if (detectPlatform(u) !== 'zhihu') return null;
  const h = u.hostname.toLowerCase();
  if (/^(?:(?:zhuanlan|www|m)\.)?zhihu\.com$/.test(h)) {
    const pMatch = /^\/p\/(\d{1,24})(?:\/|$)/.exec(u.pathname);
    if (pMatch?.[1]) {
      return { kind: 'article', articleId: pMatch[1], canonical: `https://zhuanlan.zhihu.com/p/${pMatch[1]}` };
    }
  }
  if (/^(?:(?:www|m)\.)?zhihu\.com$/.test(h)) {
    const qaMatch = /^\/question\/(\d{1,24})\/answer\/(\d{1,24})(?:\/|$)/.exec(u.pathname);
    if (qaMatch?.[1] && qaMatch?.[2]) {
      return {
        kind: 'answer',
        questionId: qaMatch[1],
        answerId: qaMatch[2],
        canonical: `https://www.zhihu.com/question/${qaMatch[1]}/answer/${qaMatch[2]}`,
      };
    }
    const ansMatch = /^\/answer\/(\d{1,24})(?:\/|$)/.exec(u.pathname);
    if (ansMatch?.[1]) {
      return {
        kind: 'answer_only',
        answerId: ansMatch[1],
        canonical: `https://www.zhihu.com/answer/${ansMatch[1]}`,
      };
    }
    const qMatch = /^\/question\/(\d{1,24})\/?$/.exec(u.pathname);
    if (qMatch?.[1]) {
      return {
        kind: 'question',
        questionId: qMatch[1],
        canonical: `https://www.zhihu.com/question/${qMatch[1]}`,
      };
    }
  }
  return null;
}

export class InvalidUrlError extends Error {}

export function parseUserUrl(raw: string): URL {
  const trimmed = raw.trim();
  // Share sheets often paste「标题 https://…」; take the first URL.
  const m = /(https?:\/\/[^\s<>"'，。、；！？：）】》」』”’]+)/i.exec(trimmed);
  let candidate = m ? m[1]! : trimmed;
  // Keep balanced parentheses in article names and stop at a surrounding prose delimiter.
  let openParens = 0;
  for (const paren of candidate.matchAll(/[()]/g)) {
    if (paren[0] === ')' && openParens === 0) {
      candidate = candidate.slice(0, paren.index);
      break;
    }
    openParens += paren[0] === '(' ? 1 : -1;
  }
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
  } catch {
    throw new InvalidUrlError('不是有效的链接');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new InvalidUrlError('只支持 http/https 链接');
  return u;
}

/** Strips share-sheet tracking parameters & fragment while preserving original scheme and host. */
export function stripTrackingParams(raw: string | URL): string {
  const u = typeof raw === 'string' ? parseUserUrl(raw) : new URL(raw.toString());
  u.hash = '';
  const platform = detectPlatform(u);
  const isX = platform === 'x';
  const isWechat = platform === 'wechat_mp';
  const isZhihu = platform === 'zhihu';
  const params = [...u.searchParams.entries()]
    .filter(([k]) => (isWechat && /^mid$/i.test(k)) || (!TRACKING.test(k) && !(isX && X_ONLY_TRACKING.test(k)) && !(isZhihu && ZHIHU_ONLY_TRACKING.test(k))))
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  u.search = params.length ? `?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
  return u.toString();
}

export function canonicalUrl(raw: string | URL): string {
  const u = typeof raw === 'string' ? parseUserUrl(raw) : new URL(raw.toString());
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  const platform = detectPlatform(u);

  if (platform === 'bilibili') {
    const rawId = /\/(?:s\/)?video\/(BV[0-9A-Za-z]{10}|av\d+)/i.exec(u.pathname)?.[1]
      ?? (u.hostname === 'b23.tv' ? /^\/(BV[0-9A-Za-z]{10}|av\d+)(?:\/|$)/i.exec(u.pathname)?.[1] : undefined);
    if (rawId) {
      const id = /^bv/i.test(rawId) ? `BV${rawId.slice(2)}` : `av${rawId.slice(2)}`;
      const pRaw = u.searchParams.get('p')?.trim() ?? '';
      const p = /^[1-9]\d*$/.test(pRaw) && pRaw !== '1' ? pRaw : null;
      return `https://www.bilibili.com/video/${id}${p ? `?p=${p}` : ''}`;
    }
  }
  if (platform === 'youtube') {
    const id = extractYoutubeVideoId(u);
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (platform === 'xiaohongshu') {
    const noteId = extractXiaohongshuNoteId(u);
    if (noteId) return `https://www.xiaohongshu.com/explore/${noteId}`;
  }
  if (platform === 'douyin') {
    const item = extractDouyinItem(u);
    if (item) return `https://www.douyin.com/${item.kind}/${item.id}`;
  }
  if (platform === 'x') {
    const status = extractXStatus(u);
    if (status) return `https://x.com/i/status/${status.statusId}`;
    for (const k of ['s', 't', 'cxt', 'src']) u.searchParams.delete(k);
    if (u.hostname === 'twitter.com' || u.hostname === 'www.twitter.com' || u.hostname === 'm.twitter.com' || u.hostname === 'mobile.twitter.com' || u.hostname === 'm.x.com' || u.hostname === 'mobile.x.com') {
      u.hostname = 'x.com';
    }
  }
  if (platform === 'wechat_mp') {
    const wechat = extractWechatArticle(u);
    if (wechat) return wechat.canonical;
  }
  if (platform === 'zhihu') {
    const zhihu = extractZhihuItem(u);
    if (zhihu) return zhihu.canonical;
    for (const [k] of [...u.searchParams.entries()]) {
      if (ZHIHU_ONLY_TRACKING.test(k)) u.searchParams.delete(k);
    }
  }

  const params = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING.test(k))
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  u.search = params.length ? `?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
  if (u.hostname.startsWith('www.')) u.hostname = u.hostname.slice(4);
  if (u.pathname !== '/') u.pathname = u.pathname.replace(/\/+$/, '');
  let s = u.toString();
  if (u.pathname === '/' && !u.search) s = s.replace(/\/$/, '');
  return s.replace(/^http:\/\//, 'https://');
}
