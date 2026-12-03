import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { FetchBlockedError, HttpContentFetcher, isForbiddenAddress } from '../../connectors/web/fetcher.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime, agoLabel, parseJson } from '../shared.js';
import { ContentBlockSchema, extract, extractXOembed, type ContentBlock, type XOembedPayload } from './extract.js';
import { enqueueCollectionEnrichment, suggestCategoriesByRules } from './enrichment.js';
import { InvalidUrlError, PLATFORM_NAME, VIDEO_PLATFORMS, canonicalUrl, cleanXStatusUrl, detectPlatform, extractDouyinItem, extractWechatArticle, extractXStatus, extractXiaohongshuNoteId, extractZhihuItem, isShortLink, parseUserUrl, stripTrackingParams, type Platform } from './url.js';

export const UNCATEGORIZED = '未分类';
export const DEFAULT_CATEGORIES = [
  '娱乐', '技术', 'AI', '理财',
  '产品', '设计', '商业', '成长', '学习', '健康', '生活',
  UNCATEGORIZED,
];
export const EXTRACT_JOB = 'collection.extract';

export interface ItemRow {
  id: string;
  owner_id: string;
  url: string;
  canonical_url: string;
  title: string;
  title_from_owner: number;
  format_from_owner: number;
  categories_from_owner: number;
  description_from_owner: number;
  source_name: string;
  platform: Platform;
  format: 'article' | 'blog' | 'video' | 'link';
  extraction_status: 'pending' | 'ok' | 'restricted' | 'failed' | 'not_applicable';
  extraction_error: string | null;
  author: string | null;
  site_summary: string;
  personal_note: string;
  description: string;
  ai_description: string;
  auto_enriched_at: number | null;
  duration_sec: number | null;
  read_minutes: number | null;
  content: string | null;
  extracted_at: number | null;
  saved_at: number;
  version: number;
  updated_at: number;
}

export type CollectionSummaryRow = Omit<ItemRow, 'content'>;

export const COLLECTION_SUMMARY_COLUMNS = `id, owner_id, url, canonical_url, title, title_from_owner, format_from_owner,
  categories_from_owner, description_from_owner, source_name, platform, format, extraction_status,
  extraction_error, author, site_summary, personal_note, description, ai_description, auto_enriched_at,
  duration_sec, read_minutes, extracted_at, saved_at, version, updated_at`;

const FORMAT_LABEL = { article: '文章', blog: '博客', video: '视频', link: '链接' } as const;
const EXTRACTION_LABEL = {
  pending: '正在读取正文',
  ok: '正文可读',
  restricted: '仅保存链接',
  failed: '读取失败',
  not_applicable: '视频 · 在原平台观看',
} as const;

const durationLabel = (s: number | null) =>
  s == null ? null : s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export const CollectionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().describe('Original link as saved'),
  canonicalUrl: z.string(),
  platform: z.string(),
  sourceName: z.string(),
  format: z.enum(['article', 'blog', 'video', 'link']),
  formatLabel: z.string(),
  categories: z.array(z.string()),
  savedAt: IsoTime,
  savedLabel: z.string().nullable(),
  author: z.string().nullable(),
  summary: z.string().describe('Summary taken from the source page (may be empty)'),
  personalNote: z.string(),
  description: z.string().describe("Owner's own one-line description"),
  aiDescription: z.string().describe('Concise one-line Chinese description distilled by AI (may be empty)'),
  displayDescription: z.string().describe('Best available description: owner description > AI description > source summary'),
  descriptionHint: z.string().nullable().describe('「添加一句描述」when neither description, AI description nor source summary exists'),
  durationSec: z.number().int().nullable(),
  durationLabel: z.string().nullable(),
  readMinutes: z.number().int().nullable(),
  extraction: z.object({
    status: z.enum(['pending', 'ok', 'restricted', 'failed', 'not_applicable']),
    label: z.string(),
    reason: z.string().nullable(),
    canRetry: z.boolean(),
  }),
  readingProgress: z.number().nullable().describe('0..1'),
  version: z.number().int(),
  href: z.string(),
});

export const ReadingPositionSchema = z.object({
  blockIndex: z.number().int().min(0),
  blockOffset: z.number().min(0).max(1),
  progress: z.number().min(0).max(1),
  deviceName: z.string().nullable(),
  updatedAt: IsoTime,
});

export const CollectionDetailSchema = CollectionSummarySchema.extend({
  blocks: z.array(ContentBlockSchema).describe('Native reader content; empty unless extraction.status = ok'),
  readingPosition: ReadingPositionSchema.nullable(),
  extractedAt: IsoTime.nullable(),
});

function categoriesOf(ctx: AppContext, itemId: string): string[] {
  return ctx.db
    .all<{ name: string }>(
      `SELECT c.name FROM collection_item_categories ic JOIN collection_categories c ON c.id = ic.category_id WHERE ic.item_id = ? ORDER BY c.sort_order`,
      [itemId],
    )
    .map((r) => r.name);
}

export function hrefFor(row: Pick<CollectionSummaryRow, 'id' | 'format' | 'extraction_status'>): string {
  if (row.format === 'video') return `/collection/video/${row.id}`;
  if (row.extraction_status === 'ok') return `/collection/article/${row.id}`;
  return `/collection/link/${row.id}`;
}

function fromSavedAccount(ctx: AppContext, id: string): boolean {
  return !!ctx.db.get(
    'SELECT 1 FROM saved_managed_items WHERE item_id=? UNION ALL SELECT 1 FROM saved_members WHERE item_id=? LIMIT 1',
    [id, id],
  );
}

interface SummaryRelations {
  categories: string[];
  readingProgress: number | null;
  fromSavedAccount: boolean;
}

export function toSummary(ctx: AppContext, row: CollectionSummaryRow, relations?: SummaryRelations): z.infer<typeof CollectionSummarySchema> {
  const readingProgress = relations ? relations.readingProgress
    : ctx.db.get<{ progress: number }>('SELECT progress FROM reading_positions WHERE item_id = ?', [row.id])?.progress ?? null;
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    canonicalUrl: row.canonical_url,
    platform: row.platform,
    sourceName: row.source_name,
    format: row.format,
    formatLabel: FORMAT_LABEL[row.format],
    categories: relations?.categories ?? categoriesOf(ctx, row.id),
    savedAt: toBjIso(row.saved_at),
    savedLabel: agoLabel(row.saved_at, ctx.clock.now()),
    author: row.author,
    summary: row.site_summary,
    personalNote: row.personal_note,
    description: row.description,
    aiDescription: row.ai_description,
    displayDescription: row.description || row.ai_description || row.site_summary,
    descriptionHint: row.format === 'video' && !row.description && !row.ai_description && !row.site_summary ? '添加一句描述' : null,
    durationSec: row.duration_sec,
    durationLabel: durationLabel(row.duration_sec),
    readMinutes: row.read_minutes,
    extraction: {
      status: row.extraction_status,
      label: EXTRACTION_LABEL[row.extraction_status],
      reason: row.extraction_error,
      canRetry: (row.extraction_status === 'restricted' || row.extraction_status === 'failed') && !(relations?.fromSavedAccount ?? fromSavedAccount(ctx, row.id)),
    },
    readingProgress,
    version: row.version,
    href: hrefFor(row),
  };
}

export function toSummaries(ctx: AppContext, ownerId: string, rows: CollectionSummaryRow[]) {
  const categoriesByItem = new Map<string, string[]>();
  for (const { item_id, name } of ctx.db.all<{ item_id: string; name: string }>(
    `SELECT ic.item_id, c.name FROM collection_item_categories ic
       JOIN collection_categories c ON c.id = ic.category_id
      WHERE c.owner_id = ? ORDER BY ic.item_id, c.sort_order, ic.category_id`, [ownerId],
  )) {
    const names = categoriesByItem.get(item_id);
    if (names) names.push(name);
    else categoriesByItem.set(item_id, [name]);
  }
  const progressByItem = new Map(ctx.db.all<{ item_id: string; progress: number }>(
    'SELECT item_id, progress FROM reading_positions WHERE owner_id = ?', [ownerId],
  ).map((pos) => [pos.item_id, pos.progress]));
  const savedItems = new Set(ctx.db.all<{ item_id: string }>(
    `SELECT m.item_id FROM saved_managed_items m JOIN collection_items i ON i.id = m.item_id
      WHERE i.owner_id = ?
      UNION ALL SELECT item_id FROM saved_members WHERE owner_id = ?`, [ownerId, ownerId],
  ).map((item) => item.item_id));

  return rows.map((row) => toSummary(ctx, row, {
    categories: categoriesByItem.get(row.id) ?? [],
    readingProgress: progressByItem.get(row.id) ?? null,
    fromSavedAccount: savedItems.has(row.id),
  }));
}

export function toDetail(ctx: AppContext, row: ItemRow): z.infer<typeof CollectionDetailSchema> {
  const pos = ctx.db.get<{ block_index: number; block_offset: number; progress: number; device_name: string | null; updated_at: number }>(
    'SELECT * FROM reading_positions WHERE item_id = ?',
    [row.id],
  );
  return {
    ...toSummary(ctx, row),
    blocks: row.extraction_status === 'ok' ? parseJson<ContentBlock[]>(row.content, []) : [],
    readingPosition: pos
      ? { blockIndex: pos.block_index, blockOffset: pos.block_offset, progress: pos.progress, deviceName: pos.device_name, updatedAt: toBjIso(pos.updated_at) }
      : null,
    extractedAt: toBjIsoOrNull(row.extracted_at),
  };
}

export function getItemRow(ctx: AppContext, ownerId: string, id: string): ItemRow {
  const row = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('收藏');
  return row;
}

// ---------- categories ----------

export function ensureDefaultCategories(ctx: AppContext, ownerId: string): void {
  // The protected system category survives renames and deletions of the owner's starter topics.
  if (ctx.db.get('SELECT 1 FROM collection_categories WHERE owner_id = ? AND is_system = 1', [ownerId])) return;
  DEFAULT_CATEGORIES.forEach((name, i) =>
    ctx.db.run(
      `INSERT INTO collection_categories (id, owner_id, name, sort_order, is_system) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_id, name) DO NOTHING`,
      [newId('cat'), ownerId, name, name === UNCATEGORIZED ? 1000 : i, name === UNCATEGORIZED ? 1 : 0],
    ),
  );
}

function categoryIds(ctx: AppContext, ownerId: string, names: string[]): string[] {
  ensureDefaultCategories(ctx, ownerId);
  const wanted = names.length ? [...new Set(names.map((n) => n.trim()).filter(Boolean))] : [UNCATEGORIZED];
  const real = wanted.filter((n) => n !== UNCATEGORIZED);
  const final = real.length ? real : [UNCATEGORIZED];
  return final.map((name) => {
    const row = ctx.db.get<{ id: string }>('SELECT id FROM collection_categories WHERE owner_id = ? AND name = ?', [ownerId, name]);
    if (!row) throw new AppError(400, 'UNKNOWN_CATEGORY', `分类「${name}」不存在`, { nextAction: { kind: 'fix_input' } });
    return row.id;
  });
}

export function setCategories(ctx: AppContext, ownerId: string, itemId: string, names: string[]): void {
  const ids = categoryIds(ctx, ownerId, names);
  ctx.db.run('DELETE FROM collection_item_categories WHERE item_id = ?', [itemId]);
  for (const id of ids) ctx.db.run('INSERT INTO collection_item_categories (item_id, category_id) VALUES (?, ?)', [itemId, id]);
}

export function suggestCategories(text: string, availableCategories?: string[]): string[] {
  return suggestCategoriesByRules(text, availableCategories);
}

// ---------- save / update ----------

export const SaveSchema = z.object({
  url: z.string().min(4).max(2000),
  title: z.string().trim().max(300).optional(),
  format: z.enum(['article', 'blog', 'video', 'link']).optional(),
  categories: z.array(z.string().max(40)).max(20).default([]),
  personalNote: z.string().max(5000).default(''),
  description: z.string().max(500).default(''),
});

function canonicalOrThrow(url: string): { canonical: string; parsed: URL } {
  try {
    const parsed = parseUserUrl(url);
    return { parsed, canonical: canonicalUrl(parsed) };
  } catch (err) {
    if (err instanceof InvalidUrlError) throw new AppError(400, 'INVALID_URL', err.message, { nextAction: { kind: 'fix_input' } });
    throw err;
  }
}

export async function resolveUserUrl(ctx: AppContext, rawUrl: string): Promise<{ parsed: URL; canonical: string; platform: Platform }> {
  const { parsed, canonical } = canonicalOrThrow(rawUrl);
  let platform = detectPlatform(parsed);
  if (isShortLink(parsed)) {
    try {
      let page;
      try {
        page = await ctx.fetcher.fetchPage(canonical);
      } catch (err) {
        if (err instanceof FetchBlockedError && err.code === 'NETWORK') {
          const stripped = stripTrackingParams(parsed);
          if (stripped !== canonical) page = await ctx.fetcher.fetchPage(stripped);
          else throw err;
        } else {
          throw err;
        }
      }
      if (page.finalUrl) {
        const finalParsed = parseUserUrl(page.finalUrl);
        const finalPlatform = detectPlatform(finalParsed);
        const finalCanonical = canonicalUrl(finalParsed);
        const hasResolvedXhsNote = finalPlatform === 'xiaohongshu' && extractXiaohongshuNoteId(finalParsed) !== null;
        const hasResolvedDouyinItem = finalPlatform === 'douyin' && extractDouyinItem(finalParsed) !== null;
        if (
          (page.status < 400 || hasResolvedXhsNote || hasResolvedDouyinItem)
          && finalCanonical !== canonical
          && !/(?:^|\/|-)(login|passport|verify|captcha|middle_page|error|404)\b/i.test(finalParsed.pathname)
        ) {
          return {
            // Preserve the original short share link for Xiaohongshu so users can still re-open it even when web tokens expire.
            parsed: hasResolvedXhsNote ? parsed : finalParsed,
            canonical: finalCanonical,
            platform: finalPlatform,
          };
        }
      }
    } catch {
      /* Short-link resolution is best-effort at preview/save time; background extraction or fallback retains original link. */
    }
  }
  return { parsed, canonical, platform };
}

function persistItem(
  ctx: AppContext,
  ownerId: string,
  input: z.infer<typeof SaveSchema>,
  resolved: { canonical: string; parsed: URL; platform: Platform },
) {
  const { canonical, parsed, platform } = resolved;
  return ctx.db.tx(() => {
    const existing = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE owner_id = ? AND canonical_url = ?', [ownerId, canonical]);
    if (existing) {
      ctx.db.run('UPDATE saved_managed_items SET keep_local=1 WHERE item_id=?', [existing.id]);
      return { item: toDetail(ctx, existing), created: false };
    }
    const id = newId('col');
    const now = ctx.clock.now();
    const format = input.format ?? (VIDEO_PLATFORMS.includes(platform) ? 'video' : 'link');
    const xCleanUrl = platform === 'x' ? cleanXStatusUrl(parsed) : null;
    const wechatCleanUrl = platform === 'wechat_mp' ? extractWechatArticle(parsed)?.canonical ?? null : null;
    const zhihuCleanUrl = platform === 'zhihu' ? extractZhihuItem(parsed)?.canonical ?? null : null;
    const storedUrl = (platform === 'bilibili' && canonical.startsWith('https://www.bilibili.com/video/'))
      || (platform === 'youtube' && canonical.startsWith('https://www.youtube.com/watch?v='))
      || (platform === 'douyin' && /^https:\/\/www\.douyin\.com\/(?:video|note)\/\d{6,32}$/.test(canonical))
      ? canonical
      : zhihuCleanUrl ?? wechatCleanUrl ?? xCleanUrl ?? parsed.toString();
    const hasExplicitCategory = input.categories.some((c) => c.trim() && c.trim() !== UNCATEGORIZED);
    const hasExplicitDescription = Boolean(input.description.trim());
    ctx.db.run(
      `INSERT INTO collection_items (id, owner_id, url, canonical_url, title, title_from_owner, format_from_owner, categories_from_owner, description_from_owner, source_name, platform, format,
         extraction_status, personal_note, description, saved_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      [id, ownerId, storedUrl, canonical, input.title || parsed.hostname, input.title ? 1 : 0, input.format ? 1 : 0,
        hasExplicitCategory ? 1 : 0, hasExplicitDescription ? 1 : 0,
        PLATFORM_NAME[platform] === '网页' ? parsed.hostname.replace(/^www\./, '') : PLATFORM_NAME[platform], platform, format,
        input.personalNote, input.description, now, Date.now()],
    );
    setCategories(ctx, ownerId, id, input.categories);
    const row = getItemRow(ctx, ownerId, id);
    indexItem(ctx, row);
    ctx.jobs.enqueue(EXTRACT_JOB, { itemId: id }, { ownerId, dedupeKey: `extract:${id}`, maxAttempts: 1 });
    ctx.events.record(ownerId, 'collection.created', 'collection', id);
    return { item: toDetail(ctx, row), created: true };
  });
}

/** Validates and previews a URL synchronously (without network short-link expansion). */
export function parseCollectionUrlSync(rawUrl: string): { parsed: URL; canonical: string; platform: Platform } {
  const { parsed, canonical } = canonicalOrThrow(rawUrl);
  return { parsed, canonical, platform: detectPlatform(parsed) };
}

/** Synchronous save path for transactional tool commits; enqueues background extraction with SSRF guard. */
export function saveItemSync(ctx: AppContext, ownerId: string, input: z.infer<typeof SaveSchema>) {
  return persistItem(ctx, ownerId, input, parseCollectionUrlSync(input.url));
}

/** Saves a link. The same canonical link returns the existing item untouched (keeps the note). */
export async function saveItem(ctx: AppContext, ownerId: string, input: z.infer<typeof SaveSchema>) {
  const resolved = await resolveUserUrl(ctx, input.url);
  return persistItem(ctx, ownerId, input, resolved);
}

export const PatchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  format: z.enum(['article', 'blog', 'video', 'link']).optional(),
  categories: z.array(z.string().max(40)).max(20).optional(),
  personalNote: z.string().max(5000).optional(),
  description: z.string().max(500).optional(),
});

export function patchItem(ctx: AppContext, ownerId: string, id: string, patch: z.infer<typeof PatchSchema>, expected: number | null) {
  return ctx.db.tx(() => {
    const row = getItemRow(ctx, ownerId, id);
    if (expected !== null && row.version !== expected) throw Errors.versionConflict(toDetail(ctx, row));
    ctx.db.run('UPDATE saved_managed_items SET keep_local=1 WHERE item_id=?', [id]);
    const nextTitleFromOwner = patch.title !== undefined && patch.title !== row.title ? 1 : row.title_from_owner;
    const nextFormatFromOwner = patch.format !== undefined && patch.format !== row.format ? 1 : row.format_from_owner;
    const nextCategoriesFromOwner = patch.categories !== undefined ? 1 : row.categories_from_owner;
    const nextDescription = patch.description ?? row.description;
    const nextDescriptionFromOwner = patch.description !== undefined ? (nextDescription.trim() ? 1 : 0) : row.description_from_owner;
    ctx.db.run(
      `UPDATE collection_items SET title = ?, title_from_owner = ?, format = ?, format_from_owner = ?,
         categories_from_owner = ?, description_from_owner = ?, personal_note = ?, description = ?,
         version = version + 1, updated_at = ? WHERE id = ?`,
      [patch.title ?? row.title, nextTitleFromOwner, patch.format ?? row.format, nextFormatFromOwner,
        nextCategoriesFromOwner, nextDescriptionFromOwner,
        patch.personalNote ?? row.personal_note, nextDescription, Date.now(), id],
    );
    if (patch.categories) setCategories(ctx, ownerId, id, patch.categories);
    const fresh = getItemRow(ctx, ownerId, id);
    indexItem(ctx, fresh);
    ctx.events.record(ownerId, 'collection.updated', 'collection', id, { fields: Object.keys(patch) });
    return toDetail(ctx, fresh);
  });
}

export function indexItem(ctx: AppContext, row: ItemRow): void {
  const text = parseJson<ContentBlock[]>(row.content, [])
    .map((b) => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : ''))
    .join(' ');
  ctx.search.upsert(row.owner_id, 'collection', row.id, row.title, `${row.site_summary} ${row.ai_description} ${row.personal_note} ${row.description} ${text}`);
}

export function deleteItem(ctx: AppContext, ownerId: string, id: string): void {
  ctx.db.tx(() => {
    const item = getItemRow(ctx, ownerId, id);
    ctx.db.run(`INSERT OR IGNORE INTO saved_hidden_items(owner_id,provider,canonical_url)
      SELECT owner_id,provider,? FROM saved_members WHERE owner_id=? AND item_id=?`,[item.canonical_url,ownerId,id]);
    ctx.db.run('DELETE FROM collection_items WHERE id = ?', [id]);
    ctx.search.remove(ownerId, 'collection', id);
    ctx.events.record(ownerId, 'collection.deleted', 'collection', id);
  });
}

export function requestExtraction(ctx: AppContext, ownerId: string, id: string) {
  return ctx.db.tx(() => {
    const row = getItemRow(ctx, ownerId, id);
    if (fromSavedAccount(ctx, id) || row.extraction_status === 'pending') return toDetail(ctx, row);
    ctx.db.run(`UPDATE collection_items SET extraction_status = 'pending', extraction_error = NULL, updated_at = ? WHERE id = ?`, [Date.now(), id]);
    ctx.jobs.enqueue(EXTRACT_JOB, { itemId: id }, { ownerId, dedupeKey: `extract:${id}`, maxAttempts: 1 });
    return toDetail(ctx, getItemRow(ctx, ownerId, id));
  });
}

function extractionFailureReason(err: unknown): string {
  if (err instanceof FetchBlockedError) {
    if (err.code.startsWith('BLOCKED')) return '这个链接的地址不允许读取';
    if (err.code === 'TOO_LARGE') return '原网页体积超过抓取限制，已仅保留链接';
    if (err.code === 'TOO_MANY_REDIRECTS') return '原网页跳转次数过多，暂时无法读取';
    if (err.code === 'TIMEOUT') return '读取原网页超时，可稍后重新读取';
  }
  return '暂时无法访问原网页，可稍后重新读取';
}

const X_OEMBED_MAX_BYTES = 256 * 1024;

/**
 * Fetches X's official public oEmbed endpoint (https://publish.twitter.com/oembed) with
 * connect-time SSRF validation, no redirects, timeout, and size cap in production, and via
 * `ctx.fetcher` in offline/test environments.
 */
async function fetchXOembed(ctx: AppContext, targetUrl: string): Promise<{ status: number; body: string | null } | null> {
  const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(targetUrl)}&omit_script=true&dnt=true`;
  if (!(ctx.fetcher instanceof HttpContentFetcher)) {
    try {
      const res = await ctx.fetcher.fetchPage(oembedUrl);
      return { status: res.status, body: res.html };
    } catch {
      return null;
    }
  }
  const u = new URL(oembedUrl);
  if (u.protocol !== 'https:' || u.hostname !== 'publish.twitter.com' || u.pathname !== '/oembed' || u.port) {
    return null;
  }
  const agent = new Agent({
    connect: {
      lookup: (hostname, options, cb) => {
        dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) return cb(err, '', 4);
          const list = (Array.isArray(addresses) ? addresses : [addresses]) as unknown as LookupAddress[];
          const bad = list.find((a) => isForbiddenAddress(a.address, { allowFakeIp: ctx.config.fetchAllowFakeIp }));
          if (bad || !list.length) return cb(new FetchBlockedError('BLOCKED_ADDRESS', `refusing to connect to ${hostname}`), '', 4);
          if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
          cb(null, list[0]!.address, list[0]!.family);
        });
      },
    },
  });
  try {
    const res = await undiciFetch(u, {
      dispatcher: agent,
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
      headers: {
        'user-agent': 'StoneHouseReader/0.1',
        accept: 'application/json',
      },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      return null;
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      return { status: res.status, body: null };
    }
    const declaredLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > X_OEMBED_MAX_BYTES) {
      await res.body?.cancel();
      return null;
    }
    if (!res.body) return { status: 200, body: null };
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > X_OEMBED_MAX_BYTES) return null;
      chunks.push(chunk);
    }
    return { status: 200, body: Buffer.concat(chunks).toString('utf8') };
  } catch {
    return null;
  } finally {
    await agent.close();
  }
}

/** Fetch + extract. Never invents content: anything not actually read becomes「仅保存链接」. */
export async function runExtraction(ctx: AppContext, itemId: string): Promise<void> {
  const row = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ?', [itemId]);
  if (!row || fromSavedAccount(ctx, itemId)) return;
  const started = Date.now();
  let ex;
  let finalUrl = row.url;
  try {
    // Fetch the canonical link: share-sheet tracking parameters are never sent to the site.
    let page;
    try {
      page = await ctx.fetcher.fetchPage(row.canonical_url);
    } catch (err) {
      // Fallback only on network/TLS failure (e.g. www-only or http-only blogs) using tracking-stripped original URL.
      if (err instanceof FetchBlockedError && err.code === 'NETWORK') {
        let fallbackUrl: string | null = null;
        try {
          const stripped = stripTrackingParams(row.url);
          if (stripped !== row.canonical_url) fallbackUrl = stripped;
        } catch {
          fallbackUrl = null;
        }
        if (fromSavedAccount(ctx, itemId)) return;
        if (fallbackUrl) page = await ctx.fetcher.fetchPage(fallbackUrl);
        else throw err;
      } else {
        throw err;
      }
    }
    finalUrl = page.finalUrl;
    if (fromSavedAccount(ctx, itemId)) return;
    ex = extract(page);
    if (ex.platform === 'x' && !ex.author && !row.author) {
      try {
        const storedStatus = extractXStatus(new URL(row.url));
        if (storedStatus?.handle) ex = { ...ex, author: `@${storedStatus.handle}` };
      } catch {
        /* ignore invalid stored url */
      }
    }
    if (ex.platform === 'x' && ex.status !== 'ok') {
      let xStatus = null;
      let oembedTarget = row.canonical_url;
      try {
        xStatus = extractXStatus(new URL(row.canonical_url)) ?? extractXStatus(new URL(row.url));
        oembedTarget = cleanXStatusUrl(new URL(row.url)) ?? row.canonical_url;
      } catch {
        xStatus = null;
      }
      if (xStatus) {
        const oembed = await fetchXOembed(ctx, oembedTarget);
        if (oembed) {
          if (oembed.status === 200 && oembed.body) {
            try {
              const payload = JSON.parse(oembed.body) as XOembedPayload;
              const fromOembed = extractXOembed(payload, row.url);
              if (fromOembed) ex = fromOembed;
            } catch {
              /* ignore malformed oEmbed JSON */
            }
          } else if (oembed.status === 401 || oembed.status === 403) {
            ex = {
              ...ex,
              status: 'restricted',
              format: 'link',
              summary: null,
              blocks: [],
              readMinutes: null,
              reason: '该 X 帖文为受保护账号内容或需要登录查看，已仅保存链接',
            };
          } else if (oembed.status === 404 || oembed.status === 410) {
            ex = {
              ...ex,
              status: 'restricted',
              format: 'link',
              summary: null,
              blocks: [],
              readMinutes: null,
              reason: '该 X 帖文已删除、不存在或暂不可访问，已仅保存链接',
            };
          }
        }
      }
    }
    if (ex.platform === 'bilibili' && ex.status === 'not_applicable') {
      try {
        const requestedP = new URL(row.canonical_url).searchParams.get('p')?.trim() ?? '';
        const finalObj = new URL(finalUrl);
        const finalP = finalObj.searchParams.get('p')?.trim() ?? '';
        if (/^[1-9]\d*$/.test(requestedP) && requestedP !== '1' && !finalP && /\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i.test(finalObj.pathname)) {
          finalObj.searchParams.set('p', requestedP);
          finalUrl = finalObj.toString();
          ex = extract({ ...page, finalUrl });
        }
      } catch {
        /* ignore invalid url */
      }
    }
  } catch (err) {
    ex = null;
    ctx.db.tx(() => {
      if (fromSavedAccount(ctx, itemId)) return;
      ctx.db.run(`UPDATE collection_items SET extraction_status = 'failed', extraction_error = ?, extracted_at = ?, updated_at = ? WHERE id = ?`, [
        extractionFailureReason(err),
        ctx.clock.now(),
        Date.now(),
        itemId,
      ]);
      const failedRow = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ?', [itemId]);
      if (failedRow && (failedRow.categories_from_owner === 0 || (failedRow.description_from_owner === 0 && !failedRow.ai_description))) {
        enqueueCollectionEnrichment(ctx, failedRow.owner_id, itemId);
      }
      ctx.events.record(row.owner_id, 'collection.updated', 'collection', itemId, { extraction: 'failed' });
    });
    ctx.log.info({ itemId, code: (err as FetchBlockedError).code ?? 'ERROR', durationMs: Date.now() - started }, 'extraction failed');
    return;
  }
  ctx.db.tx(() => {
    if (fromSavedAccount(ctx, itemId)) return;
    const cur = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ?', [itemId]);
    if (!cur) return;
    const format = cur.format_from_owner ? cur.format : ex.format === 'link' ? cur.format : ex.format;
    const nextSummary = (ex.platform === 'x' || ex.platform === 'wechat_mp' || ex.platform === 'zhihu') && ex.status === 'restricted' && ex.summary === null ? '' : ex.summary;
    ctx.db.run(
      `UPDATE collection_items SET title = ?, author = COALESCE(?, author), site_summary = COALESCE(?, site_summary), source_name = COALESCE(?, source_name),
         format = ?, platform = ?, duration_sec = COALESCE(?, duration_sec), read_minutes = ?, content = ?, extraction_status = ?, extraction_error = ?,
         extracted_at = ?, updated_at = ? WHERE id = ?`,
      [cur.title_from_owner ? cur.title : (ex.title ?? cur.title), ex.author, nextSummary, ex.siteName, format, ex.platform, ex.durationSec, ex.readMinutes,
        ex.status === 'ok' ? JSON.stringify(ex.blocks) : null, ex.status, ex.reason, ctx.clock.now(), Date.now(), itemId],
    );
    // A short link (b23.tv, xhslink, v.douyin.com …) resolves to its real page; adopt that canonical on readable/video outcomes,
    // or when a Xiaohongshu/Douyin short link resolved to a concrete item ID (never login/error redirects).
    const canAdoptXhsResolvedNote =
      ex.platform === 'xiaohongshu'
      && ex.status === 'restricted'
      && (() => {
        try {
          return isShortLink(new URL(cur.canonical_url)) && extractXiaohongshuNoteId(new URL(finalUrl)) !== null;
        } catch {
          return false;
        }
      })();
    const canAdoptDouyinResolvedItem =
      ex.platform === 'douyin'
      && ex.status === 'restricted'
      && (() => {
        try {
          return isShortLink(new URL(cur.canonical_url)) && extractDouyinItem(new URL(finalUrl)) !== null;
        } catch {
          return false;
        }
      })();
    if (ex.status === 'ok' || ex.status === 'not_applicable' || canAdoptXhsResolvedNote || canAdoptDouyinResolvedItem) {
      try {
        const resolved = canonicalUrl(finalUrl);
        const curZhihu = ex.platform === 'zhihu' ? extractZhihuItem(new URL(cur.canonical_url)) : null;
        const resolvedZhihu = ex.platform === 'zhihu' ? extractZhihuItem(new URL(resolved)) : null;
        // Never collapse a specific Zhihu answer to a bare question or to a different answer.
        const preserveZhihuAnswer = curZhihu?.kind === 'answer'
          && (!resolvedZhihu || resolvedZhihu.kind !== 'answer' || resolvedZhihu.answerId !== curZhihu.answerId);
        if (!preserveZhihuAnswer && resolved !== cur.canonical_url && !ctx.db.get('SELECT 1 FROM collection_items WHERE owner_id = ? AND canonical_url = ?', [cur.owner_id, resolved])) {
          const nextUrl = (ex.platform === 'bilibili' && resolved.startsWith('https://www.bilibili.com/video/'))
            || (ex.platform === 'youtube' && resolved.startsWith('https://www.youtube.com/watch?v='))
            || (ex.platform === 'douyin' && /^https:\/\/www\.douyin\.com\/(?:video|note)\/\d{6,32}$/.test(resolved))
            || (ex.platform === 'wechat_mp' && extractWechatArticle(new URL(resolved)) !== null)
            || (ex.platform === 'zhihu' && resolvedZhihu !== null)
            ? resolved
            : cur.url;
          ctx.db.run('UPDATE collection_items SET canonical_url = ?, url = ? WHERE id = ?', [resolved, nextUrl, itemId]);
        }
      } catch {
        /* keep the original canonical */
      }
    }
    const updatedRow = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ?', [itemId])!;
    indexItem(ctx, updatedRow);
    if (updatedRow.categories_from_owner === 0 || (updatedRow.description_from_owner === 0 && !updatedRow.ai_description)) {
      enqueueCollectionEnrichment(ctx, updatedRow.owner_id, itemId);
    }
    ctx.events.record(row.owner_id, 'collection.updated', 'collection', itemId, { extraction: ex.status });
  });
  ctx.log.info({ itemId, status: ex.status, blocks: ex.blocks.length, durationMs: Date.now() - started }, 'extraction finished');
}

export function registerCollectionJobs(ctx: AppContext): void {
  ctx.jobs.register<{ itemId: string }>(EXTRACT_JOB, async (job) => runExtraction(ctx, job.payload.itemId));
}

export const PositionInputSchema = z.object({
  blockIndex: z.number().int().min(0),
  blockOffset: z.number().min(0).max(1).default(0),
  progress: z.number().min(0).max(1),
  deviceName: z.string().max(80).optional(),
});

/** Last write wins: the latest position from any device is where every device resumes. */
export function saveReadingPosition(ctx: AppContext, ownerId: string, id: string, p: z.infer<typeof PositionInputSchema>) {
  return ctx.db.tx(() => {
    const row = getItemRow(ctx, ownerId, id);
    const blocks = parseJson<ContentBlock[]>(row.content, []);
    if (row.extraction_status !== 'ok' || p.blockIndex >= blocks.length) {
      throw new AppError(409, 'NO_READABLE_CONTENT', '这条收藏没有可定位的正文', { nextAction: { kind: 'refresh' } });
    }
    ctx.db.run(
      `INSERT INTO reading_positions (item_id, owner_id, block_index, block_offset, progress, device_name, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_id) DO UPDATE SET block_index = excluded.block_index, block_offset = excluded.block_offset, progress = excluded.progress,
         device_name = excluded.device_name, updated_at = excluded.updated_at`,
      [id, ownerId, p.blockIndex, p.blockOffset, p.progress, p.deviceName ?? null, Date.now()],
    );
    ctx.events.record(ownerId, 'collection.position', 'collection', id, { blockIndex: p.blockIndex });
    return toDetail(ctx, getItemRow(ctx, ownerId, id));
  });
}
