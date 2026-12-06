import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { DaySettings, DaySettingsPatch, getDaySettings, updateDaySettings } from './day-settings.js';
import { MorningReport, ReportWindow, morningReport } from './morning-report.js';
import { forgetMemory, listMemory } from './memory.js';
import { forgetMemoryFile, listMemoryFiles, MemoryToolError } from './memory-files.js';
import { AppError } from '../../platform/errors.js';

const Entry = z.object({
  id: z.string(),
  kind: z.enum(['playbook', 'knowledge_link', 'lesson']),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
  sources: z.array(z.object({ label: z.string(), href: z.string() })),
  lastUsedAt: z.number().int().nullable(),
  updatedAt: z.number().int(),
});

const MemoryFileEntry = z.object({
  path: z.string(),
  title: z.string(),
  tier: z.union([z.literal(1), z.literal(2)]),
  content: z.string(),
  confidence: z.number().min(0).max(1),
  recallHits: z.number().int(),
  sources: z.array(z.object({ label: z.string(), href: z.string() })),
  lastUsedAt: z.number().int().nullable(),
  updatedAt: z.number().int(),
});

export function registerAssistantDay(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>(),
    tags = ['assistant'];
  r.get('/v1/assistant/day-settings', {
    schema: {
      tags,
      summary: '本人的夜间整理和免打扰时间（北京时间）',
      response: { 200: DaySettings, ...errorResponses },
    },
    handler: async (req, reply) => {
      const data = getDaySettings(ctx, req.ownerId);
      setEtag(reply, data.version);
      return data;
    },
  });
  r.patch('/v1/assistant/day-settings', {
    schema: {
      tags,
      summary: '保存本人的整理和免打扰时间',
      body: DaySettingsPatch,
      response: { 200: DaySettings, ...errorResponses },
    },
    handler: async (req, reply) => {
      const data = updateDaySettings(ctx, req.ownerId, req.body, ifMatchVersion(req));
      setEtag(reply, data.version);
      return data;
    },
  });
  r.get('/v1/assistant/memory', {
    schema: {
      tags,
      summary: '仍可核对来源的长期记忆',
      response: { 200: z.object({ items: z.array(Entry) }), ...errorResponses },
    },
    handler: async (req) => ({ items: listMemory(ctx, req.ownerId) }),
  });
  r.delete('/v1/assistant/memory/:id', {
    schema: {
      tags,
      summary: '忘记这条记忆与它的证据关联',
      params: z.object({ id: z.string().min(1).max(128) }),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => {
      forgetMemory(ctx, req.ownerId, req.params.id);
      return { ok: true as const };
    },
  });
  r.get('/v1/assistant/memory-files', {
    schema: {
      tags,
      summary: '长期记忆目录 /memories 中仍可核对来源的文件',
      response: { 200: z.object({ items: z.array(MemoryFileEntry) }), ...errorResponses },
    },
    handler: async (req) => ({ items: listMemoryFiles(ctx, req.ownerId) }),
  });
  r.delete('/v1/assistant/memory-files', {
    schema: {
      tags,
      summary: '忘记一个记忆文件，并阻止夜间整理把同样的内容写回',
      querystring: z.object({ path: z.string().min(1).max(200) }),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => {
      try {
        forgetMemoryFile(ctx, req.ownerId, req.query.path, (id) => forgetMemory(ctx, req.ownerId, id));
      } catch (err) {
        if (err instanceof MemoryToolError) throw new AppError(400, err.code, err.message);
        throw err;
      }
      return { ok: true as const };
    },
  });
  r.get('/v1/assistant/morning-report', {
    schema: {
      tags,
      summary: '本人最近夜间或二十四小时的后台活动和费用',
      querystring: z.object({ window: ReportWindow.optional() }),
      response: { 200: MorningReport, ...errorResponses },
    },
    handler: async (req) => morningReport(ctx, req.ownerId, req.query.window ?? 'night'),
  });
}
