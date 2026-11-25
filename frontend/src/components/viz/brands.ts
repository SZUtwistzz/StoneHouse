/// <reference types="vite/client" />
/**
 * Subscription brand recognition: subscription name → bundled official app logo.
 *
 * Logos live in `src/assets/brands/` (provenance in that folder's README) and are bundled with the app, never fetched from
 * another site at run time. Two kinds of file:
 *   - `<key>.svg`: the brand glyph alone, drawn on the brand's plate colour (`--plate`);
 *   - `<key>.webp` / `<key>.app.svg`: the complete app icon, drawn edge to edge with rounded corners.
 * A brand is only recognised once its logo file is in the repo, so names without a logo keep the monogram tile.
 * Colours per brand live in `brands.css` (`[data-brand="<key>"]`).
 */

interface Brand { key: string; aliases: string[] }

/**
 * Order matters: the first brand with a matching alias wins, so specific products come before their parent brand
 * (GitHub Copilot before GitHub, Apple Music before Apple One, YouTube Music before YouTube).
 */
export const BRANDS: Brand[] = [
  // AI
  { key: 'chatgpt', aliases: ['chatgpt', 'openai'] },
  { key: 'claude', aliases: ['claude', 'anthropic'] },
  { key: 'gemini', aliases: ['gemini', 'google ai', 'bard'] },
  { key: 'perplexity', aliases: ['perplexity'] },
  { key: 'cursor', aliases: ['cursor'] },
  { key: 'github-copilot', aliases: ['github copilot', 'copilot pro+', 'copilot individual'] },
  { key: 'microsoft-copilot', aliases: ['microsoft copilot', 'copilot pro', 'copilot'] },
  { key: 'midjourney', aliases: ['midjourney'] },
  { key: 'grok', aliases: ['grok', 'supergrok'] },
  { key: 'poe', aliases: ['poe'] },
  { key: 'kimi', aliases: ['kimi', '月之暗面'] },
  { key: 'doubao', aliases: ['豆包', 'doubao'] },
  { key: 'qwen', aliases: ['通义', '千问', 'qwen', 'tongyi'] },
  { key: 'zhipu', aliases: ['智谱', '清言', 'chatglm', 'zhipu'] },
  { key: 'coze', aliases: ['扣子', 'coze'] },
  { key: 'kling', aliases: ['可灵', 'kling'] },
  { key: 'suno', aliases: ['suno'] },
  { key: 'ideogram', aliases: ['ideogram'] },
  { key: 'devin', aliases: ['devin'] },
  { key: 'windsurf', aliases: ['windsurf', 'codeium'] },
  { key: 'trae', aliases: ['trae'] },
  { key: 'manus', aliases: ['manus'] },
  { key: 'runway', aliases: ['runway'] },
  { key: 'elevenlabs', aliases: ['elevenlabs', 'eleven labs'] },
  { key: 'lovable', aliases: ['lovable'] },
  { key: 'v0', aliases: ['v0'] },
  { key: 'replit', aliases: ['replit'] },
  // Video & music
  { key: 'netflix', aliases: ['netflix', '奈飞', '网飞'] },
  { key: 'disney-plus', aliases: ['disney+', 'disney plus', 'disney'] },
  { key: 'youtube-music', aliases: ['youtube music', 'yt music'] },
  { key: 'youtube', aliases: ['youtube', '油管'] },
  { key: 'spotify', aliases: ['spotify'] },
  { key: 'apple-music', aliases: ['apple music'] },
  { key: 'apple-tv', aliases: ['apple tv', 'appletv'] },
  { key: 'apple-arcade', aliases: ['apple arcade'] },
  { key: 'max', aliases: ['hbo max', 'hbo'] },
  { key: 'prime-video', aliases: ['prime video', 'amazon prime'] },
  { key: 'bilibili', aliases: ['bilibili', '哔哩哔哩', 'b站'] },
  { key: 'iqiyi', aliases: ['iqiyi', '爱奇艺'] },
  { key: 'tencent-video', aliases: ['腾讯视频', 'tencent video'] },
  { key: 'youku', aliases: ['youku', '优酷'] },
  { key: 'mango-tv', aliases: ['芒果tv', 'mango tv', 'mgtv'] },
  { key: 'netease-music', aliases: ['网易云', 'netease cloud music', 'netease music'] },
  { key: 'qq-music', aliases: ['qq音乐', 'qq music'] },
  { key: 'kugou', aliases: ['酷狗', 'kugou'] },
  { key: 'ximalaya', aliases: ['喜马拉雅', 'ximalaya'] },
  { key: 'tencent-comic', aliases: ['腾讯动漫'] },
  { key: 'qidian', aliases: ['起点', 'qidian'] },
  // Apple & storage
  { key: 'apple-developer', aliases: ['apple developer', 'apple 开发者', '开发者计划'] },
  { key: 'apple-one', aliases: ['apple one'] },
  { key: 'icloud', aliases: ['icloud'] },
  { key: 'google-one', aliases: ['google one'] },
  { key: 'baidu-netdisk', aliases: ['百度网盘', '百度云盘', 'baidu netdisk'] },
  { key: 'aliyun-drive', aliases: ['阿里云盘', 'aliyun drive', 'alipan'] },
  { key: 'quark', aliases: ['夸克', 'quark'] },
  { key: '115', aliases: ['115网盘', '115会员'] },
  { key: 'weiyun', aliases: ['微云', 'weiyun'] },
  { key: 'mi-cloud', aliases: ['小米云', 'mi cloud', 'micloud'] },
  { key: 'dropbox', aliases: ['dropbox'] },
  { key: 'onedrive', aliases: ['onedrive'] },
  // Development & productivity
  { key: 'github', aliases: ['github'] },
  { key: 'notion', aliases: ['notion'] },
  { key: 'figma', aliases: ['figma'] },
  { key: '1password', aliases: ['1password'] },
  { key: 'microsoft-365', aliases: ['microsoft 365', 'office 365', 'm365'] },
  { key: 'jetbrains', aliases: ['jetbrains', 'intellij', 'pycharm', 'webstorm', 'clion', 'goland'] },
  { key: 'adobe-cc', aliases: ['creative cloud', 'adobe', 'photoshop', 'lightroom'] },
  { key: 'canva', aliases: ['canva', '可画'] },
  { key: 'obsidian', aliases: ['obsidian'] },
  { key: 'todoist', aliases: ['todoist'] },
  { key: 'evernote', aliases: ['evernote', '印象笔记'] },
  { key: 'linear', aliases: ['linear'] },
  { key: 'vercel', aliases: ['vercel'] },
  { key: 'cloudflare', aliases: ['cloudflare'] },
  { key: 'wps', aliases: ['wps'] },
  { key: 'shimo', aliases: ['石墨文档', '石墨', 'shimo'] },
  { key: 'mubu', aliases: ['幕布', 'mubu'] },
  { key: 'processon', aliases: ['processon'] },
  { key: 'termius', aliases: ['termius'] },
  { key: 'setapp', aliases: ['setapp'] },
  // Everyday
  { key: 'jd-plus', aliases: ['京东plus', '京东', 'jd plus'] },
  { key: 'yhd', aliases: ['1号会员店', '一号会员店', 'yhd'] },
  { key: 'taobao', aliases: ['88vip', '淘宝', 'taobao'] },
  { key: 'meituan', aliases: ['美团', 'meituan'] },
  { key: 'eleme', aliases: ['饿了么', 'eleme'] },
  { key: 'keep', aliases: ['keep'] },
  { key: 'weread', aliases: ['微信读书', 'weread'] },
  { key: 'zhihu', aliases: ['知乎', '盐选', 'zhihu'] },
  { key: 'dedao', aliases: ['得到app', '得到会员', 'dedao'] },
  { key: 'baidu-wenku', aliases: ['百度文库', 'wenku'] },
  { key: 'qq-vip', aliases: ['qq会员', 'qq超级会员', 'qqvip'] },
  { key: 'leigod', aliases: ['雷神加速器', 'leigod'] },
  { key: 'kindle', aliases: ['kindle'] },
  { key: 'duolingo', aliases: ['duolingo', '多邻国'] },
  { key: 'nintendo', aliases: ['nintendo', 'switch online', '任天堂'] },
  { key: 'playstation', aliases: ['playstation', 'ps plus', 'psn'] },
  { key: 'xbox', aliases: ['xbox', 'game pass'] },
  { key: 'telegram', aliases: ['telegram'] },
  { key: 'x', aliases: ['x premium', 'twitter'] },
  { key: 'discord', aliases: ['discord'] },
  { key: 'medium', aliases: ['medium'] },
  { key: 'coursera', aliases: ['coursera'] },
];

/** Lower case, full-width → half-width, punctuation (except "+") → single spaces. */
function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One regex per alias. Latin edges need a word boundary ("max" must not hit "3dsmax"); a space inside an alias may be
 * missing in the name ("YouTubePremium"). CJK aliases match anywhere.
 */
const MATCHERS: Array<{ key: string; re: RegExp }> = BRANDS.flatMap(b => b.aliases.map(alias => {
  // A space between Latin and CJK is optional too: "qq超级会员" matches "QQ 超级会员".
  const spaced = normalize(alias).replace(/([a-z0-9+])(?=[^\s\x00-\x7f])/g, '$1 ').replace(/([^\s\x00-\x7f])(?=[a-z0-9])/g, '$1 ');
  const words = spaced.split(' ').map(escape).join(' ?');
  const head = /^[a-z0-9]/.test(alias.toLowerCase()) ? '(?:^|[^a-z0-9])' : '';
  const tail = /[a-z0-9+]$/.test(alias.toLowerCase()) ? '(?=$|[^a-z0-9])' : '';
  return { key: b.key, re: new RegExp(head + words + tail, 'u') };
}));

/** Brand key for a subscription name, or null. Ignores whether a logo exists (see `subscriptionBrand`). */
export function matchBrandKey(name: string): string | null {
  const text = normalize(name);
  if (!text) return null;
  return MATCHERS.find(m => m.re.test(text))?.key ?? null;
}

export interface BrandLogo { src: string; /** complete app icon (edge to edge) rather than a glyph on a plate */ app: boolean }

/** `chatgpt.svg` → chatgpt (glyph); `grok.app.svg`, `netflix.webp` → app icon. */
export function parseLogoFile(file: string): { key: string; app: boolean } | null {
  const m = /^(.+?)(\.app)?\.(svg|webp)$/.exec(file);
  return m ? { key: m[1]!, app: m[3] === 'webp' || !!m[2] } : null;
}

// Each logo stays its own hashed file (see `assetsInlineLimit` in vite.config.ts) and loads only when shown.
const LOGOS: Record<string, BrandLogo> = {};
for (const [path, src] of Object.entries(import.meta.glob<string>('../../assets/brands/*.{svg,webp}', { eager: true, query: '?url', import: 'default' }))) {
  const parsed = parseLogoFile(path.slice(path.lastIndexOf('/') + 1));
  if (parsed) LOGOS[parsed.key] = { src, app: parsed.app };
}

/** Bundled logo for a brand key, if any. */
export const brandLogo = (key: string): BrandLogo | undefined => LOGOS[key];

/** Brand key for a subscription name, only when its logo is bundled; otherwise null (monogram tile). */
export function subscriptionBrand(name: string): string | null {
  const key = matchBrandKey(name);
  return key && LOGOS[key] ? key : null;
}
