import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import {
  CalendarViewSchema,
  CategoryInputSchema,
  CategoryPatchSchema,
  CategorySchema,
  EditScopeSchema,
  EventInputSchema,
  EventPatchSchema,
  EventViewSchema,
  UndoSchema,
  buildCalendar,
  createCategory,
  createEvent,
  deleteCategory,
  deleteEvent,
  getEvent,
  listCategories,
  patchCategory,
  patchEvent,
  restoreEvent,
} from './service.js';

const DateQuery = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function registerCalendarRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/calendar', {
    schema: {
      tags: ['calendar'],
      summary: '日程：日 / 3 日 / 周 / 月。课程、我的日程、作业与待办截止按北京时间展开',
      querystring: z.object({
        view: z.enum(['day', '3day', 'week', 'month']).default('week'),
        date: DateQuery.optional().describe('Any day inside the wanted range; default today'),
      }),
      response: { 200: CalendarViewSchema, ...errorResponses },
    },
    handler: async (req) => buildCalendar(ctx, req.ownerId, req.query.view, req.query.date),
  });

  r.get('/v1/calendar/categories', {
    schema: { tags: ['calendar'], summary: '日程分类', response: { 200: z.object({ items: z.array(CategorySchema) }), ...errorResponses } },
    handler: async (req) => ({ items: listCategories(ctx, req.ownerId) }),
  });

  r.post('/v1/calendar/categories', {
    schema: { tags: ['calendar'], summary: '新建日程分类', body: CategoryInputSchema, response: { 201: CategorySchema, ...errorResponses } },
    handler: async (req, reply) => reply.status(201).send(createCategory(ctx, req.ownerId, req.body)),
  });

  r.patch('/v1/calendar/categories/:id', {
    schema: { tags: ['calendar'], summary: '改分类名称或颜色', params: IdParams, body: CategoryPatchSchema, response: { 200: CategorySchema, ...errorResponses } },
    handler: async (req) => patchCategory(ctx, req.ownerId, req.params.id, req.body),
  });

  r.delete('/v1/calendar/categories/:id', {
    schema: {
      tags: ['calendar'],
      summary: '删除分类；其下日程归入「其他」',
      params: IdParams,
      response: { 200: z.object({ ok: z.literal(true), movedEvents: z.number().int() }), ...errorResponses },
    },
    handler: async (req) => ({ ok: true as const, ...deleteCategory(ctx, req.ownerId, req.params.id) }),
  });

  r.get('/v1/calendar/events/:id', {
    schema: { tags: ['calendar'], summary: '日程详情（ETag = version）', params: IdParams, response: { 200: EventViewSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const e = getEvent(ctx, req.ownerId, req.params.id);
      setEtag(reply, e.version);
      return e;
    },
  });

  r.post('/v1/calendar/events', {
    schema: { tags: ['calendar'], summary: '新建日程', body: EventInputSchema, response: { 201: EventViewSchema, ...errorResponses } },
    handler: async (req, reply) => reply.status(201).send(createEvent(ctx, req.ownerId, req.body)),
  });

  r.patch('/v1/calendar/events/:id', {
    schema: {
      tags: ['calendar'],
      summary: '修改日程。重复日程按 scope 改这一次 / 这一次及以后 / 全部；返回被修改（或新拆出）的日程。If-Match = version',
      params: IdParams,
      body: EventPatchSchema,
      response: { 200: z.object({ event: EventViewSchema }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const event = patchEvent(ctx, req.ownerId, req.params.id, req.body, ifMatchVersion(req));
      setEtag(reply, event.version);
      return { event };
    },
  });

  r.delete('/v1/calendar/events/:id', {
    schema: {
      tags: ['calendar'],
      summary: '删除日程；返回撤销所需的 undo，交给 /restore 即可恢复。If-Match = version',
      params: IdParams,
      querystring: z.object({ scope: EditScopeSchema.default('all'), occurrence: DateQuery.optional() }),
      response: { 200: z.object({ ok: z.literal(true), undo: UndoSchema }), ...errorResponses },
    },
    handler: async (req) => ({ ok: true as const, undo: deleteEvent(ctx, req.ownerId, req.params.id, req.query.scope, req.query.occurrence, ifMatchVersion(req)) }),
  });

  r.post('/v1/calendar/events/:id/restore', {
    schema: { tags: ['calendar'], summary: '撤销删除', params: IdParams, body: UndoSchema, response: { 200: z.object({ event: EventViewSchema }), ...errorResponses } },
    handler: async (req) => ({ event: restoreEvent(ctx, req.ownerId, req.params.id, req.body) }),
  });
}
