import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRANDS, matchBrandKey, parseLogoFile } from './brands';

// Paths are relative to frontend/, where the test runner starts.
const assets = 'src/assets/brands/';
const css = readFileSync('src/components/viz/brands.css', 'utf8');
const logos = existsSync(assets) ? readdirSync(assets).filter(f => /\.(svg|webp)$/.test(f)) : [];
const keys = new Set(BRANDS.map(b => b.key));

describe('订阅名 → 品牌', () => {
  it.each([
    ['ChatGPT Pro', 'chatgpt'], ['ChatGPT Plus', 'chatgpt'], ['Claude Pro', 'claude'], ['Claude Max', 'claude'],
    ['Google AI Pro', 'gemini'], ['Gemini Advanced', 'gemini'], ['Google One', 'google-one'], ['Google One AI Premium', 'google-one'],
    ['GitHub Copilot', 'github-copilot'], ['GitHub Pro', 'github'], ['Microsoft 365 家庭版', 'microsoft-365'],
    ['B站大会员', 'bilibili'], ['哔哩哔哩', 'bilibili'], ['网易云音乐黑胶 VIP', 'netease-music'], ['ＱＱ音乐 豪华绿钻', 'qq-music'],
    ['Apple Music', 'apple-music'], ['Apple One 个人', 'apple-one'], ['iCloud+ 200GB', 'icloud'], ['YouTube Premium', 'youtube'],
    ['YouTube Music', 'youtube-music'], ['Disney+', 'disney-plus'], ['HBO Max', 'max'], ['淘宝 88VIP', 'taobao'],
    ['Nintendo Switch Online', 'nintendo'], ['X Premium', 'x'],
    ['豆包', 'doubao'], ['通义千问', 'qwen'], ['知乎盐选会员', 'zhihu'], ['WPS 超级会员', 'wps'], ['夸克网盘 SVIP', 'quark'],
    ['QQ 超级会员', 'qq-vip'], ['QQ音乐绿钻', 'qq-music'], ['Apple Developer Program', 'apple-developer'], ['Cursor Pro', 'cursor'],
    ['Perplexity Pro', 'perplexity'], ['Windsurf Pro', 'windsurf'], ['v0 Premium', 'v0'], ['1号会员店', 'yhd'], ['腾讯动漫 VIP', 'tencent-comic'],
  ])('%s → %s', (name, key) => { expect(matchBrandKey(name)).toBe(key); });

  it.each(['健身房年卡', '云存储', '音乐会员', '', '3dsMax', 'Xcode Cloud', 'Netflixy', '网盘超级会员', 'Kv0', '得到的'])('%s 认不出，保持首字母', name => {
    expect(matchBrandKey(name)).toBeNull();
  });
});

describe('logo 文件名', () => {
  it.each([
    ['chatgpt.svg', { key: 'chatgpt', app: false }], ['grok.app.svg', { key: 'grok', app: true }],
    ['netflix.webp', { key: 'netflix', app: true }], ['115.webp', { key: '115', app: true }], ['README.md', null],
  ])('%s', (file, parsed) => { expect(parseLogoFile(file)).toEqual(parsed); });
});

describe('品牌素材与配色一致', () => {
  it('每个品牌都有配色', () => {
    for (const key of keys) expect(css, key).toContain(`[data-brand="${key}"]`);
  });

  it('每个 logo 文件都对应一个已注册品牌，且每个品牌只有一个文件', () => {
    const seen = new Set();
    for (const file of logos) {
      const { key } = parseLogoFile(file);
      expect(keys.has(key), file).toBe(true);
      expect(seen.has(key), file).toBe(false);
      seen.add(key);
    }
  });

  it('SVG 干净且体积小', () => {
    for (const file of logos.filter(f => f.endsWith('.svg'))) {
      const path = assets + file;
      const svg = readFileSync(path, 'utf8');
      expect(statSync(path).size, file).toBeLessThanOrEqual(12 * 1024);
      expect(svg, file).toMatch(/^\s*<svg[\s>]/);
      expect(svg, file).not.toMatch(/<script|<foreignObject|<!ENTITY|<!DOCTYPE|\son[a-z]+\s*=|href\s*=\s*["']\s*(?:https?:|\/\/|javascript:)/i);
    }
  });

  it('WebP 是真的 WebP 且体积可控', () => {
    for (const file of logos.filter(f => f.endsWith('.webp'))) {
      const bytes = readFileSync(assets + file);
      expect(bytes.length, file).toBeLessThanOrEqual(32 * 1024);
      expect(bytes.subarray(0, 4).toString('latin1') + bytes.subarray(8, 12).toString('latin1'), file).toBe('RIFFWEBP');
    }
  });
});
