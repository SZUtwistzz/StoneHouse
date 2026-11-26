import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { addDays, bjParts, toBjIso } from '../../platform/time.js';
import { CategorySchema, listCategories } from './routes.js';
import { COLLECTION_SUMMARY_COLUMNS, UNCATEGORIZED, hrefFor, type CollectionSummaryRow } from './service.js';
import { PLATFORM_NAME } from './url.js';

const FORMAT_LABEL = { article: '文章', blog: '博客', video: '视频', link: '链接' } as const;
const WEEKS = 52;

/** Reading state is defined here and only here. */
export type ReadState = 'unread' | 'reading' | 'done' | 'linkOnly';
export function readState(row: Pick<CollectionSummaryRow, 'format' | 'extraction_status'>, progress: number | null): ReadState {
  if (row.format !== 'video' && (row.extraction_status === 'restricted' || row.extraction_status === 'failed')) return 'linkOnly';
  if (progress == null || progress <= 0) return 'unread';
  if (progress >= 0.95) return 'done';
  return 'reading';
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
export function minutesLabel(min: number): string {
  if (min <= 0) return '不到 1 分钟';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `约 ${h} 小时${m ? ` ${m} 分` : ''}` : `约 ${m} 分钟`;
}

const Count = z.number().int();
export const CollectionOverviewSchema = z.object({
  total: z.object({ items: Count, topics: Count }),
  topics: z.array(CategorySchema),
  cooccurrence: z.array(z.object({ a: z.string(), b: z.string(), count: Count })).describe('Pairs of topics sharing items (system category excluded), largest first'),
  reading: z.object({
    unread: Count, reading: Count, done: Count, linkOnly: Count,
    remainingMinutes: Count.describe('Unread + unfinished reading / watching time still ahead'),
    remainingLabel: z.string(),
    rule: z.string(),
  }),
  states: z.array(z.object({ id: z.string(), state: z.enum(['unread', 'reading', 'done', 'linkOnly']) })).describe('Per item, same order as GET /v1/collections'),
  continue: z.array(z.object({
    id: z.string(), title: z.string(), format: z.enum(['article', 'blog', 'video', 'link']), sourceName: z.string(),
    progress: z.number(), progressLabel: z.string(), deviceName: z.string().nullable(), updatedAt: z.string(), href: z.string(),
  })).describe('Started but unfinished, most recently read first (max 6)'),
  rhythm: z.object({
    weeks: z.array(z.object({ weekStart: z.string(), count: Count, byFormat: z.object({ article: Count, blog: Count, video: Count, link: Count }) })),
    thisWeek: Count,
    busiestWeek: z.object({ weekStart: z.string(), count: Count }).nullable(),
  }).describe(`Last ${WEEKS} weeks, Monday-based, Beijing time`),
  sources: z.array(z.object({ platform: z.string(), name: z.string(), count: Count })),
  formats: z.array(z.object({ format: z.enum(['article', 'blog', 'video', 'link']), label: z.string(), count: Count })),
});

export function collectionOverview(ctx: AppContext, ownerId: string): z.infer<typeof CollectionOverviewSchema> {
  const rows = ctx.db.all<CollectionSummaryRow>(
    `SELECT ${COLLECTION_SUMMARY_COLUMNS} FROM collection_items WHERE owner_id = ? ORDER BY saved_at DESC`,
    [ownerId],
  );
  const positions = new Map(ctx.db.all<{ item_id: string; progress: number; device_name: string | null; updated_at: number }>(
    'SELECT item_id, progress, device_name, updated_at FROM reading_positions WHERE owner_id = ?', [ownerId],
  ).map((p) => [p.item_id, p]));
  const topics = listCategories(ctx, ownerId);
  const categories = new Map<string, string[]>();
  for (const { item_id, name } of ctx.db.all<{ item_id: string; name: string }>(
    `SELECT ic.item_id, c.name FROM collection_categories c
       JOIN collection_item_categories ic ON ic.category_id = c.id
      WHERE c.owner_id = ? AND c.name <> ? ORDER BY ic.item_id, c.sort_order`, [ownerId, UNCATEGORIZED],
  )) {
    const names = categories.get(item_id);
    if (names) names.push(name);
    else categories.set(item_id, [name]);
  }
  const reading = { unread: 0, reading: 0, done: 0, linkOnly: 0 };
  let remaining = 0;
  const states: Array<{ id: string; state: ReadState }> = [];
  const pairs = new Map<string, number>();
  const started: Array<{ row: CollectionSummaryRow; pos: { progress: number; device_name: string | null; updated_at: number } }> = [];
  for (const row of rows) {
    const pos = positions.get(row.id);
    const state = readState(row, pos?.progress ?? null);
    reading[state]++;
    states.push({ id: row.id, state });
    if (state === 'unread' || state === 'reading') {
      const total = row.format === 'video' ? (row.duration_sec ?? 0) / 60 : row.read_minutes ?? 0;
      remaining += total * (1 - (pos?.progress ?? 0));
    }
    if (state === 'reading' && pos) started.push({ row, pos });
    const cats = (categories.get(row.id) ?? []).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    for (let i = 0; i < cats.length; i++) for (let j = i + 1; j < cats.length; j++) {
      const k = `${cats[i]}\u0000${cats[j]}`;
      pairs.set(k, (pairs.get(k) ?? 0) + 1);
    }
  }
  // Weeks: Monday of the current Beijing week, going back WEEKS - 1 weeks.
  const today = bjParts(ctx.clock.now());
  const monday = addDays(today.date, -((new Date(`${today.date}T00:00:00Z`).getUTCDay() + 6) % 7));
  const first = addDays(monday, -7 * (WEEKS - 1));
  const weeks = Array.from({ length: WEEKS }, (_, i) => ({ weekStart: addDays(first, i * 7), count: 0, byFormat: { article: 0, blog: 0, video: 0, link: 0 } }));
  for (const row of rows) {
    const d = bjParts(row.saved_at).date;
    if (d < first) continue;
    const idx = Math.floor((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / (7 * 86_400_000));
    const w = weeks[idx];
    if (!w) continue;
    w.count++;
    w.byFormat[row.format]++;
  }
  const busiest = weeks.reduce<(typeof weeks)[number] | null>((best, w) => (w.count > (best?.count ?? 0) ? w : best), null);
  const count = <K extends string>(keys: K[]) => [...keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<K, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const mins = Math.round(remaining);
  return {
    total: { items: rows.length, topics: topics.filter((t) => t.count > 0).length },
    topics,
    cooccurrence: [...pairs].map(([k, n]) => { const [a, b] = k.split('\u0000') as [string, string]; return { a, b, count: n }; }).sort((x, y) => y.count - x.count),
    reading: { ...reading, remainingMinutes: mins, remainingLabel: minutesLabel(mins), rule: '读到 95% 视为读完；无法读取正文的链接单独计为「仅链接」' },
    states,
    continue: started.sort((a, b) => b.pos.updated_at - a.pos.updated_at).slice(0, 6).map(({ row, pos }) => ({
      id: row.id,
      title: row.title,
      format: row.format,
      sourceName: row.source_name,
      progress: pos.progress,
      progressLabel: row.format === 'video' && row.duration_sec ? `${clock(row.duration_sec * pos.progress)} / ${clock(row.duration_sec)}` : `${Math.round(pos.progress * 100)}%`,
      deviceName: pos.device_name,
      updatedAt: toBjIso(pos.updated_at),
      href: hrefFor(row),
    })),
    rhythm: { weeks, thisWeek: weeks.at(-1)!.count, busiestWeek: busiest && busiest.count ? { weekStart: busiest.weekStart, count: busiest.count } : null },
    sources: count(rows.map((r) => r.platform)).map(([platform, n]) => ({ platform, name: PLATFORM_NAME[platform as keyof typeof PLATFORM_NAME] ?? platform, count: n })),
    formats: count(rows.map((r) => r.format)).map(([format, n]) => ({ format, label: FORMAT_LABEL[format], count: n })),
  };
}

export function registerCollectionOverviewRoute(app: FastifyInstance, ctx: AppContext): void {
  app.withTypeProvider<ZodTypeProvider>().get('/v1/collections/overview', {
    schema: {
      tags: ['collections'],
      summary: '收藏库概览：主题共现、阅读状态、接着读、近 52 周收藏节奏、来源与形式',
      response: { 200: CollectionOverviewSchema, ...errorResponses },
    },
    handler: async (req) => collectionOverview(ctx, req.ownerId),
  });
}
