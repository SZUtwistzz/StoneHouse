import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import {
  FromSourceSchema,
  TaskInputSchema,
  TaskPatchSchema,
  TaskViewSchema,
  createTask,
  deleteTask,
  getTaskRow,
  listTasks,
  patchTask,
  taskFromSource,
  toTaskView,
} from './service.js';

export function registerTaskRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/tasks', {
    schema: {
      tags: ['tasks'],
      summary: '待办（04）：今天 / 即将到期 / 已完成',
      response: {
        200: z.object({
          today: z.array(TaskViewSchema).describe('includes overdue, not completed'),
          upcoming: z.array(TaskViewSchema),
          someday: z.array(TaskViewSchema),
          completed: z.array(TaskViewSchema),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const all = listTasks(ctx, req.ownerId);
      const open = all.filter((t) => !t.completed);
      return {
        today: open.filter((t) => t.due.bucket === 'today' || t.due.bucket === 'overdue'),
        upcoming: open.filter((t) => t.due.bucket === 'upcoming'),
        someday: open.filter((t) => t.due.bucket === 'someday'),
        completed: all.filter((t) => t.completed),
      };
    },
  });

  r.get('/v1/tasks/:id', {
    schema: { tags: ['tasks'], summary: '待办详情（05）', params: IdParams, response: { 200: TaskViewSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const t = toTaskView(ctx, getTaskRow(ctx, req.ownerId, req.params.id));
      setEtag(reply, t.version);
      return t;
    },
  });

  r.post('/v1/tasks', {
    schema: { tags: ['tasks'], summary: '新建待办（05 空表单）', body: TaskInputSchema, response: { 201: TaskViewSchema, ...errorResponses } },
    handler: async (req, reply) => reply.status(201).send(createTask(ctx, req.ownerId, req.body)),
  });

  r.post('/v1/tasks/from-source', {
    schema: {
      tags: ['tasks'],
      summary: '转待办（02/07/10/15）。按原消息/邮件/作业去重：201 新建，200 返回已有待办',
      body: FromSourceSchema,
      response: { 200: z.object({ task: TaskViewSchema, created: z.boolean() }), 201: z.object({ task: TaskViewSchema, created: z.boolean() }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const out = taskFromSource(ctx, req.ownerId, req.body);
      return reply.status(out.created ? 201 : 200).send(out);
    },
  });

  r.patch('/v1/tasks/:id', {
    schema: {
      tags: ['tasks'],
      summary: '编辑 / 完成 / 撤销完成。If-Match = version',
      params: IdParams,
      body: TaskPatchSchema,
      response: { 200: TaskViewSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const t = patchTask(ctx, req.ownerId, req.params.id, req.body, ifMatchVersion(req));
      setEtag(reply, t.version);
      return t;
    },
  });

  r.delete('/v1/tasks/:id', {
    schema: { tags: ['tasks'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) => {
      deleteTask(ctx, req.ownerId, req.params.id, ifMatchVersion(req));
      return { ok: true as const };
    },
  });
}
