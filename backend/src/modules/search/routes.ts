import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import type { SearchEntityType } from '../../platform/search.js';
import { findListedAssignment, toAssignmentSummary } from '../campus/assignments.js';
import { getCourseRow, meetingsOf, toMeetingView } from '../campus/courses.js';
import { getMessageRow, toMessageView } from '../messaging/service.js';
import { expireMail } from '../mail/retention.js';
import { getTaskRow, toTaskView } from '../tasks/service.js';

const TYPES = ['assignment', 'course', 'email', 'message', 'task', 'collection', 'portfolio', 'journal', 'transaction'] as const;
const TYPE_LABEL: Record<SearchEntityType, string> = {
  assignment: '作业',
  course: '课程',
  email: '邮件',
  message: '消息',
  task: '待办',
  collection: '收藏',
  portfolio: '作品',
  journal: '日记',
  transaction: '账单',
};

const HitSchema = z.object({
  type: z.enum(TYPES),
  id: z.string(),
  title: z.string(),
  subtitle: z.string(),
  meta: z.string().nullable().describe('Live value, e.g. the current deadline 11 月 19 日 13:50'),
  href: z.string(),
});
export type SearchHit = z.infer<typeof HitSchema>;

const SearchResponseSchema = z.object({
  query: z.string().describe('Echo of the query so 49「无结果」can keep the user’s words'),
  types: z.array(z.enum(TYPES)),
  total: z.number().int(),
  groups: z.array(z.object({ type: z.enum(TYPES), label: z.string(), items: z.array(HitSchema) })),
});

/** Resolvers turn an index hit into a hit built from live data. Modules register theirs. */
export type HitResolver = (ctx: AppContext, ownerId: string, id: string) => SearchHit | null;
const resolvers = new Map<SearchEntityType, HitResolver>();
export function registerSearchResolver(type: SearchEntityType, r: HitResolver): void {
  resolvers.set(type, r);
}

export function resolveSearchHit(ctx:AppContext,ownerId:string,type:SearchEntityType,id:string):SearchHit|null {
  try { return resolvers.get(type)?.(ctx,ownerId,id) ?? null; }
  catch { return null; } // A stale index entry can outlive the owning record.
}

registerSearchResolver('assignment', (ctx, ownerId, id) => {
  const row = findListedAssignment(ctx, ownerId, id);
  if (!row) return null;
  const s = toAssignmentSummary(ctx, row);
  return {
    type: 'assignment',
    id,
    title: s.title,
    subtitle: `${s.course.name} · ${s.platformStatusLabel}`,
    meta: s.deadline.label + (s.deadlineAdjusted ? ' · 截止已调整' : ''),
    href: s.href,
  };
});
registerSearchResolver('course', (ctx, ownerId, id) => {
  const c = getCourseRow(ctx, ownerId, id);
  const m = meetingsOf(ctx, id).map(toMeetingView)[0];
  return { type: 'course', id, title: c.name, subtitle: c.teacher || '课程', meta: m ? `${m.timeLabel} · ${m.room}` : null, href: `/courses/${id}` };
});

export function registerSearchRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.withTypeProvider<ZodTypeProvider>().get('/v1/search', {
    schema: {
      tags: ['search'],
      summary: '全局搜索（03 / 49）',
      querystring: z.object({
        q: z.string().max(200).default(''),
        types: z
          .string()
          .optional()
          .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []))
          .pipe(z.array(z.enum(TYPES))),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      }),
      response: { 200: SearchResponseSchema, ...errorResponses },
    },
    handler: async (req) => {
      const { q, types, limit } = req.query;
      if (!types.length || types.includes('email')) expireMail(ctx, req.ownerId);
      // FTS5 alone unless an embedding provider is configured; every hit is re-read below.
      const raw = await ctx.hybrid.query(req.ownerId, q, types.length ? types : null, limit * 3);
      const groups = new Map<SearchEntityType, SearchHit[]>();
      for (const h of raw) {
        const hit=resolveSearchHit(ctx,req.ownerId,h.entityType,h.entityId);
        if (!hit) continue;
        const arr = groups.get(h.entityType) ?? [];
        if (arr.length < limit) arr.push(hit);
        groups.set(h.entityType, arr);
      }
      const ordered = TYPES.filter((t) => groups.has(t)).map((t) => ({ type: t, label: TYPE_LABEL[t], items: groups.get(t)! }));
      return { query: q, types, total: ordered.reduce((n, g) => n + g.items.length, 0), groups: ordered };
    },
  });
}


registerSearchResolver('message', (ctx, ownerId, id) => {
  const m = getMessageRow(ctx, ownerId, id);
  const conv = ctx.db.get<{ title: string }>('SELECT title FROM conversations WHERE id = ?', [m.conversation_id])!;
  const v = toMessageView(m, ctx.clock.now());
  return { type: 'message', id, title: m.text.slice(0, 60), subtitle: `${conv.title} · ${m.author_name}`, meta: v.timeLabel, href: v.href };
});
registerSearchResolver('email', (ctx, ownerId, id) => {
  const m = ctx.db.get<{ subject: string; from_name: string; connection_id: string }>(
    'SELECT subject, from_name, connection_id FROM mail_messages WHERE id = ? AND owner_id = ?',
    [id, ownerId],
  );
  if (!m) return null;
  const c = ctx.db.get<{ display_name: string }>('SELECT display_name FROM connections WHERE id = ?', [m.connection_id])!;
  return { type: 'email', id, title: m.subject, subtitle: `${m.from_name} · ${c.display_name}`, meta: null, href: `/email/${id}` };
});
registerSearchResolver('task', (ctx, ownerId, id) => {
  const t = toTaskView(ctx, getTaskRow(ctx, ownerId, id));
  return { type: 'task', id, title: t.title, subtitle: t.completed ? '已完成' : '待办', meta: t.due.label, href: t.href };
});
