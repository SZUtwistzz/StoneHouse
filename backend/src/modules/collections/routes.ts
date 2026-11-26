import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { IdParams } from '../shared.js';
import {
  COLLECTION_SUMMARY_COLUMNS,
  CollectionDetailSchema,
  CollectionSummarySchema,
  PatchSchema,
  PositionInputSchema,
  SaveSchema,
  UNCATEGORIZED,
  deleteItem,
  ensureDefaultCategories,
  getItemRow,
  patchItem,
  requestExtraction,
  resolveUserUrl,
  saveItem,
  saveReadingPosition,
  suggestCategories,
  toDetail,
  toSummaries,
  toSummary,
  type CollectionSummaryRow,
} from './service.js';
import { registerSearchResolver } from '../search/routes.js';
import { AutoOrganizeResponseSchema, enqueueAutoOrganize } from './enrichment.js';
import { PLATFORM_NAME, VIDEO_PLATFORMS, cleanXStatusUrl, extractWechatArticle, extractZhihuItem } from './url.js';

export const CategorySchema = z.object({ id: z.string(), name: z.string(), count: z.number().int(), isSystem: z.boolean() });

export function listCategories(ctx: AppContext, ownerId: string) {
  ensureDefaultCategories(ctx, ownerId);
  return ctx.db
    .all<{ id: string; name: string; is_system: number; n: number }>(
      `SELECT c.id, c.name, c.is_system, COUNT(ic.item_id) AS n FROM collection_categories c
         LEFT JOIN collection_item_categories ic ON ic.category_id = c.id
        WHERE c.owner_id = ? GROUP BY c.id ORDER BY c.sort_order, c.name`,
      [ownerId],
    )
    .map((c) => ({ id: c.id, name: c.name, count: c.n, isSystem: c.is_system === 1 }));
}


function versionTaggedItems(ctx: AppContext, categoryId: string) {
  ctx.db.run(
    'UPDATE collection_items SET version = version + 1, updated_at = ? WHERE id IN (SELECT item_id FROM collection_item_categories WHERE category_id = ?)',
    [Date.now(), categoryId],
  );
}

registerSearchResolver('collection', (ctx, ownerId, id) => {
  const v = toSummary(ctx, getItemRow(ctx, ownerId, id));
  return { type: 'collection', id, title: v.title, subtitle: `${v.sourceName} · ${v.formatLabel}`, meta: v.categories.join(' · '), href: v.href };
});

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

export function registerCollectionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/collections', {
    schema: {
      tags: ['collections'],
      summary: '收藏库（18）。categories 多选取交集（同时属于「技术」和「AI」）',
      querystring: z.object({
        categories: z.string().optional().describe('comma separated, AND semantics'),
        format: z.enum(['article', 'blog', 'video', 'link']).optional(),
        platform: z.string().optional(),
      }),
      response: {
        200: z.object({
          items: z.array(CollectionSummarySchema),
          facets: z.object({
            categories: z.array(CategorySchema),
            formats: z.array(z.object({ format: z.string(), label: z.string(), count: z.number() })),
            sources: z.array(z.object({ platform: z.string(), name: z.string(), count: z.number() })),
          }),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const wanted = (req.query.categories ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const rows = ctx.db.all<CollectionSummaryRow>(
        `SELECT ${COLLECTION_SUMMARY_COLUMNS} FROM collection_items WHERE owner_id = ? ORDER BY saved_at DESC`,
        [req.ownerId],
      );
      const items = toSummaries(ctx, req.ownerId, rows)
        .filter((i) => wanted.every((c) => i.categories.includes(c)))
        .filter((i) => !req.query.format || i.format === req.query.format)
        .filter((i) => !req.query.platform || i.platform === req.query.platform);
      const count = <K extends string>(arr: K[]) => arr.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<K, number>());
      const formats = count(rows.map((x) => x.format));
      const sources = count(rows.map((x) => x.platform));
      return {
        items,
        facets: {
          categories: listCategories(ctx, req.ownerId),
          formats: [...formats].map(([format, n]) => ({ format, label: { article: '文章', blog: '博客', video: '视频', link: '链接' }[format], count: n })),
          sources: [...sources].map(([platform, n]) => ({ platform, name: PLATFORM_NAME[platform], count: n })),
        },
      };
    },
  });

  r.post('/v1/collections/preview', {
    schema: {
      tags: ['collections'],
      summary: '保存前预览（19）：规范链接、来源、建议形式与分类；已收藏过则返回已有条目',
      body: z.object({ url: z.string().min(4).max(2000) }),
      response: {
        200: z.object({
          url: z.string(),
          canonicalUrl: z.string(),
          platform: z.string(),
          sourceName: z.string(),
          suggestedFormat: z.enum(['article', 'blog', 'video', 'link']),
          suggestedCategories: z.array(z.string()),
          existing: CollectionSummarySchema.nullable(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const { parsed, canonical, platform } = await resolveUserUrl(ctx, req.body.url);
      const existing = ctx.db.get<CollectionSummaryRow>(
        `SELECT ${COLLECTION_SUMMARY_COLUMNS} FROM collection_items WHERE owner_id = ? AND canonical_url = ?`,
        [req.ownerId, canonical],
      );
      const xCleanUrl = platform === 'x' ? cleanXStatusUrl(parsed) : null;
      const wechatCleanUrl = platform === 'wechat_mp' ? extractWechatArticle(parsed)?.canonical ?? null : null;
      const zhihuCleanUrl = platform === 'zhihu' ? extractZhihuItem(parsed)?.canonical ?? null : null;
      const displayUrl = (platform === 'bilibili' && canonical.startsWith('https://www.bilibili.com/video/'))
        || (platform === 'youtube' && canonical.startsWith('https://www.youtube.com/watch?v='))
        || (platform === 'douyin' && /^https:\/\/www\.douyin\.com\/(?:video|note)\/\d{6,32}$/.test(canonical))
        ? canonical
        : zhihuCleanUrl ?? wechatCleanUrl ?? xCleanUrl ?? parsed.toString();
      return {
        url: displayUrl,
        canonicalUrl: canonical,
        platform,
        sourceName: PLATFORM_NAME[platform] === '网页' ? parsed.hostname.replace(/^www\./, '') : PLATFORM_NAME[platform],
        suggestedFormat: VIDEO_PLATFORMS.includes(platform) ? ('video' as const) : ('article' as const),
        suggestedCategories: suggestCategories(
          `${req.body.url} ${safeDecodePath(parsed.pathname)}`,
          listCategories(ctx, req.ownerId).map((c) => c.name),
        ),
        existing: existing ? toSummary(ctx, existing) : null,
      };
    },
  });

  r.post('/v1/collections', {
    schema: {
      tags: ['collections'],
      summary: '保存收藏（19）。201 新建并开始读取正文；200 = 同一规范链接已收藏，返回原条目（保留个人备注）',
      body: SaveSchema,
      response: { 200: CollectionDetailSchema, 201: CollectionDetailSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const out = await saveItem(ctx, req.ownerId, req.body);
      return reply.status(out.created ? 201 : 200).send(out.item);
    },
  });

  r.post('/v1/collections/auto-organize', {
    schema: {
      tags: ['collections'],
      summary: '后台分批自动整理未分类或缺简介的收藏条目（绝不覆盖手工编辑）',
      response: { 200: AutoOrganizeResponseSchema, ...errorResponses },
    },
    handler: async (req) => enqueueAutoOrganize(ctx, req.ownerId),
  });

  r.get('/v1/collections/:id', {
    schema: { tags: ['collections'], summary: '文章阅读器（21）/ 视频（22）/ 受限链接（23）', params: IdParams, response: { 200: CollectionDetailSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const d = toDetail(ctx, getItemRow(ctx, req.ownerId, req.params.id));
      setEtag(reply, d.version);
      return d;
    },
  });

  r.patch('/v1/collections/:id', {
    schema: { tags: ['collections'], summary: '编辑收藏（19 编辑态）。If-Match', params: IdParams, body: PatchSchema, response: { 200: CollectionDetailSchema, ...errorResponses } },
    handler: async (req) => patchItem(ctx, req.ownerId, req.params.id, req.body, ifMatchVersion(req)),
  });

  r.delete('/v1/collections/:id', {
    schema: { tags: ['collections'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) => {
      deleteItem(ctx, req.ownerId, req.params.id);
      return { ok: true as const };
    },
  });

  r.post('/v1/collections/:id/extract', {
    schema: { tags: ['collections'], summary: '重新读取正文（23）', params: IdParams, response: { 200: CollectionDetailSchema, ...errorResponses } },
    handler: async (req) => requestExtraction(ctx, req.ownerId, req.params.id),
  });

  r.put('/v1/collections/:id/reading-position', {
    schema: {
      tags: ['collections'],
      summary: '记录阅读位置（段落锚点）。跨设备以最后一次为准',
      params: IdParams,
      body: PositionInputSchema,
      response: { 200: CollectionDetailSchema, ...errorResponses },
    },
    handler: async (req) => saveReadingPosition(ctx, req.ownerId, req.params.id, req.body),
  });

  // ---------- 20 分类管理 ----------
  r.get('/v1/collections/categories', {
    schema: { tags: ['collections'], summary: '分类（20）', response: { 200: z.object({ items: z.array(CategorySchema) }), ...errorResponses } },
    handler: async (req) => ({ items: listCategories(ctx, req.ownerId) }),
  });

  const Name = z.object({ name: z.string().trim().min(1).max(20) });
  r.post('/v1/collections/categories', {
    schema: { tags: ['collections'], body: Name, response: { 201: CategorySchema, ...errorResponses } },
    handler: async (req, reply) =>
      ctx.db.tx(() => {
        ensureDefaultCategories(ctx, req.ownerId);
        if (ctx.db.get('SELECT 1 FROM collection_categories WHERE owner_id = ? AND name = ?', [req.ownerId, req.body.name])) {
          throw new AppError(409, 'CATEGORY_EXISTS', `已有分类「${req.body.name}」`, { nextAction: { kind: 'fix_input' } });
        }
        const max = ctx.db.get<{ m: number }>('SELECT MAX(sort_order) AS m FROM collection_categories WHERE owner_id = ? AND is_system = 0', [req.ownerId])!.m ?? 0;
        const id = newId('cat');
        ctx.db.run('INSERT INTO collection_categories (id, owner_id, name, sort_order) VALUES (?, ?, ?, ?)', [id, req.ownerId, req.body.name, max + 1]);
        ctx.events.record(req.ownerId, 'collection.category_created', 'category', id);
        return reply.status(201).send({ id, name: req.body.name, count: 0, isSystem: false });
      }),
  });

  r.patch('/v1/collections/categories/:id', {
    schema: { tags: ['collections'], summary: '重命名分类', params: IdParams, body: Name, response: { 200: CategorySchema, ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const c = ctx.db.get<{ id: string; is_system: number; name: string }>('SELECT * FROM collection_categories WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
        if (!c) throw Errors.notFound('分类');
        if (c.is_system) throw new AppError(409, 'CATEGORY_SYSTEM', `「${UNCATEGORIZED}」不能重命名`);
        if (c.name !== req.body.name && ctx.db.get('SELECT 1 FROM collection_categories WHERE owner_id = ? AND name = ?', [req.ownerId, req.body.name])) {
          throw new AppError(409, 'CATEGORY_EXISTS', `已有分类「${req.body.name}」`, { nextAction: { kind: 'fix_input' } });
        }
        if (c.name !== req.body.name) versionTaggedItems(ctx, c.id);
        ctx.db.run('UPDATE collection_categories SET name = ? WHERE id = ?', [req.body.name, c.id]);
        ctx.events.record(req.ownerId, 'collection.category_renamed', 'category', c.id);
        return listCategories(ctx, req.ownerId).find((x) => x.id === c.id)!;
      }),
  });

  r.delete('/v1/collections/categories/:id', {
    schema: { tags: ['collections'], summary: '删除分类；只属于该分类的收藏归入「未分类」', params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const c = ctx.db.get<{ id: string; is_system: number }>('SELECT * FROM collection_categories WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
        if (!c) throw Errors.notFound('分类');
        if (c.is_system) throw new AppError(409, 'CATEGORY_SYSTEM', `「${UNCATEGORIZED}」不能删除`);
        const orphans = ctx.db.all<{ item_id: string }>(
          `SELECT item_id FROM collection_item_categories WHERE category_id = ? AND item_id NOT IN
             (SELECT item_id FROM collection_item_categories WHERE category_id <> ?)`,
          [c.id, c.id],
        );
        versionTaggedItems(ctx, c.id);
        ctx.db.run('DELETE FROM collection_categories WHERE id = ?', [c.id]);
        const uncategorized = ctx.db.get<{ id: string }>('SELECT id FROM collection_categories WHERE owner_id = ? AND is_system = 1', [req.ownerId])!;
        for (const o of orphans) ctx.db.run('INSERT OR IGNORE INTO collection_item_categories (item_id, category_id) VALUES (?, ?)', [o.item_id, uncategorized.id]);
        ctx.events.record(req.ownerId, 'collection.category_deleted', 'category', c.id);
        return { ok: true as const };
      }),
  });
}
