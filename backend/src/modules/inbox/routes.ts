import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { listTimeLabel, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { expireInboxSources, inboxAtTime } from './query.js';
import { IdParams, IsoTime } from '../shared.js';
import { SourceRefSchema, type SourceRef } from '../tasks/sources.js';

interface InboxRow {
  id: string;
  owner_id: string;
  source_key: string;
  source: string;
  title: string;
  subtitle: string;
  body_preview: string;
  attachment_label: string | null;
  received_at: number;
  status: 'pending' | 'snoozed' | 'done';
  snoozed_until: number | null;
  task_id: string | null;
  version: number;
}

export const InboxItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string(),
  bodyPreview: z.string(),
  attachmentLabel: z.string().nullable(),
  receivedAt: IsoTime,
  timeLabel: z.string(),
  status: z.enum(['pending', 'snoozed', 'done']),
  snoozedUntil: IsoTime.nullable(),
  taskId: z.string().nullable().describe('Linked task; converting again returns this same task'),
  source: SourceRefSchema,
});

function toView(ctx: AppContext, r: InboxRow): z.infer<typeof InboxItemSchema> {
  return {
    id: r.id,
    title: r.title,
    subtitle: r.subtitle,
    bodyPreview: r.body_preview,
    attachmentLabel: r.attachment_label,
    receivedAt: toBjIso(r.received_at),
    timeLabel: listTimeLabel(r.received_at, ctx.clock.now()),
    status: r.status,
    snoozedUntil: toBjIsoOrNull(r.snoozed_until),
    taskId: r.task_id,
    source: JSON.parse(r.source) as SourceRef,
  };
}

export function registerInboxRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const get = (ownerId: string, id: string) => {
    const row = ctx.db.get<InboxRow>('SELECT * FROM priority_inbox_items WHERE id = ? AND owner_id = ?', [id, ownerId]);
    if (!row) throw Errors.notFound('收件箱条目');
    return row;
  };

  r.get('/v1/inbox', {
    schema: {
      tags: ['inbox'],
      summary: '收件箱（02）：按时间列出新邮件、直接 @我的消息及手动保留的提醒。稍后处理到期后自动回到待分拣',
      querystring: z.object({ status: z.enum(['pending', 'snoozed', 'done']).default('pending') }),
      response: {
        200: z.object({ items: z.array(InboxItemSchema), counts: z.object({ pending: z.number(), snoozed: z.number(), done: z.number() }) }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      expireInboxSources(ctx, req.ownerId);
      const now = ctx.clock.now();
      const counts = { pending: 0, snoozed: 0, done: 0 };
      for (const row of ctx.db.all<{ effective_status: InboxRow['status']; total: number }>(
        `SELECT effective_status, COUNT(*) AS total FROM ${inboxAtTime} WHERE owner_id = ? GROUP BY effective_status`, [now, req.ownerId],
      )) counts[row.effective_status] = row.total;
      const rows = ctx.db.all<InboxRow>(
        `SELECT * FROM ${inboxAtTime} WHERE owner_id = ? AND effective_status = ? ORDER BY received_at DESC`,
        [now, req.ownerId, req.query.status],
      );
      return { items: rows.map((row) => toView(ctx, { ...row, status: req.query.status })), counts };
    },
  });

  // The shared idempotency preHandler may replay a previous full inbox response.
  // Expire copied mail previews before that lookup, even between maintenance sweeps.
  r.post('/v1/inbox/:id/snooze', {
    preValidation: async (req) => expireInboxSources(ctx, req.ownerId),
    schema: {
      tags: ['inbox'],
      summary: '稍后处理',
      params: IdParams,
      body: z.object({ until: z.string().datetime({ offset: true }).optional().describe('default: 3 hours later') }).default({}),
      response: { 200: InboxItemSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const row = get(req.ownerId, req.params.id);
        const until = req.body.until ? Date.parse(req.body.until) : ctx.clock.now() + 3 * 60 * 60_000;
        ctx.db.run(`UPDATE inbox_items SET status = 'snoozed', snoozed_until = ?, version = version + 1 WHERE id = ?`, [until, row.id]);
        ctx.events.record(req.ownerId, 'inbox.updated', 'inbox_item', row.id, { status: 'snoozed' });
        return toView(ctx, get(req.ownerId, row.id));
      }),
  });

  r.post('/v1/inbox/:id/done', {
    preValidation: async (req) => expireInboxSources(ctx, req.ownerId),
    schema: { tags: ['inbox'], summary: '标记已处理（不建待办）', params: IdParams, response: { 200: InboxItemSchema, ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const row = get(req.ownerId, req.params.id);
        ctx.db.run(`UPDATE inbox_items SET status = 'done', version = version + 1 WHERE id = ?`, [row.id]);
        ctx.events.record(req.ownerId, 'inbox.updated', 'inbox_item', row.id, { status: 'done' });
        return toView(ctx, get(req.ownerId, row.id));
      }),
  });
}
