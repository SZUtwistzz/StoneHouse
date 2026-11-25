import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { listTimeLabel, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams, IsoTime } from '../shared.js';
import { expireMail } from '../mail/retention.js';
import { SourceRefSchema, resolveSource, type SourceRef } from '../tasks/sources.js';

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

/**
 * Adds a triage item for an original record. Idempotent per original. If a task already exists for
 * the same original (e.g. converted from the conversation), it is linked so converting here returns it.
 * Run in a tx.
 */
export function upsertInboxItem(
  ctx: AppContext,
  ownerId: string,
  src: { type: 'message' | 'email' | 'assignment'; id: string },
  item: { title: string; subtitle: string; bodyPreview: string; attachmentLabel?: string | null; receivedAt: number },
): string {
  const s = resolveSource(ctx, ownerId, src);
  const existing = ctx.db.get<{ id: string }>('SELECT id FROM inbox_items WHERE owner_id = ? AND source_key = ?', [ownerId, s.key]);
  if (existing) return existing.id;
  const id = newId('inb');
  const task = ctx.db.get<{ id: string }>('SELECT id FROM tasks WHERE owner_id = ? AND source_key = ?', [ownerId, s.key]);
  ctx.db.run(
    `INSERT INTO inbox_items (id, owner_id, source_key, source, title, subtitle, body_preview, attachment_label, received_at, status, task_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, s.key, JSON.stringify(s.ref), item.title, item.subtitle, item.bodyPreview, item.attachmentLabel ?? null, item.receivedAt,
      'pending', task?.id ?? null],
  );
  ctx.events.record(ownerId, 'inbox.added', 'inbox_item', id);
  return id;
}

export function registerInboxRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const get = (ownerId: string, id: string) => {
    const row = ctx.db.get<InboxRow>('SELECT * FROM inbox_items WHERE id = ? AND owner_id = ?', [id, ownerId]);
    if (!row) throw Errors.notFound('收件箱条目');
    return row;
  };

  r.get('/v1/inbox', {
    schema: {
      tags: ['inbox'],
      summary: '收件箱（02）：按来源混排待分拣通知。稍后处理到期后自动回到待分拣',
      querystring: z.object({ status: z.enum(['pending', 'snoozed', 'done']).default('pending') }),
      response: {
        200: z.object({ items: z.array(InboxItemSchema), counts: z.object({ pending: z.number(), snoozed: z.number(), done: z.number() }) }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      expireMail(ctx, req.ownerId);
      const now = ctx.clock.now();
      const rows = ctx.db
        .all<InboxRow>('SELECT * FROM inbox_items WHERE owner_id = ? ORDER BY received_at DESC', [req.ownerId])
        .map((x) => (x.status === 'snoozed' && x.snoozed_until != null && x.snoozed_until <= now ? { ...x, status: 'pending' as const } : x));
      const counts = { pending: 0, snoozed: 0, done: 0 };
      for (const x of rows) counts[x.status]++;
      return { items: rows.filter((x) => x.status === req.query.status).map((x) => toView(ctx, x)), counts };
    },
  });

  // The shared idempotency preHandler may replay a previous full inbox response.
  // Expire copied mail previews before that lookup, even between maintenance sweeps.
  r.post('/v1/inbox/:id/snooze', {
    preValidation: async (req) => expireMail(ctx, req.ownerId),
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
    preValidation: async (req) => expireMail(ctx, req.ownerId),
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
