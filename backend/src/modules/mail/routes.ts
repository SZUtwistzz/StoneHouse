import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { ErrorEnvelopeSchema, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { toBjIso } from '../../platform/time.js';
import { IdParams, IsoTime, ProvenanceSchema, agoLabel, parseJson } from '../shared.js';
import { messageTimeLabel } from '../messaging/service.js';
import { STATUS_LABEL, type ConnectionRow } from '../connections/repo.js';

import { mailById, type MailRow } from './store.js';
import { expireMail } from './retention.js';
import { readMailBody } from './sync.js';

const mailboxHomes: Record<string, string> = {
  gmail: 'https://mail.google.com/', qqmail: 'https://mail.qq.com/', netease: 'https://mail.163.com/', szu_exmail: 'https://exmail.qq.com/login',
};

const AttachmentSchema = z.object({ name: z.string(), size: z.string() });
const BodySchema = z.object({ body: z.string(), attachments: z.array(AttachmentSchema) });

const MailSummarySchema = z.object({
  id: z.string(),
  account: z.object({ connectionId: z.string(), provider: z.string(), name: z.string() }),
  fromName: z.string(),
  fromEmail: z.string(),
  subject: z.string(),
  preview: z.string(),
  receivedAt: IsoTime,
  timeLabel: z.string(),
  unread: z.boolean(),
  hasAttachments: z.boolean(),
  href: z.string(),
});

const MailDetailSchema = MailSummarySchema.extend({
  body: z.string(),
  attachments: z.array(AttachmentSchema),
  bodyState: z.enum(['unopened', 'cached', 'removed']),
  mailboxUrl: z.string().nullable(),
  linkedAssignmentId: z.string().nullable(),
  taskId: z.string().nullable().describe('Existing task for this mail (转待办 returns it)'),
  provenance: ProvenanceSchema,
});

export function insertMail(
  ctx: AppContext,
  ownerId: string,
  conn: Pick<ConnectionRow, 'id' | 'provider'>,
  m: { externalId: string; threadExternalId?: string; fromName: string; fromEmail: string; subject: string; preview: string; body: string; receivedAt: number; unread: boolean; attachments: { name: string; size: string }[]; linkedAssignmentId?: string | null },
): string {
  const key = `mail:${conn.provider}:${conn.id}:${m.externalId}`;
  const existing = ctx.db.get<{ id: string }>('SELECT id FROM mail_messages WHERE source_key = ?', [key]);
  if (existing) return existing.id;
  const id = newId('mail');
  ctx.db.run(
    `INSERT INTO mail_messages (id, owner_id, connection_id, external_id, thread_external_id, source_key, from_name, from_email, subject, preview, body, received_at, unread, attachments, linked_assignment_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, conn.id, m.externalId, m.threadExternalId ?? m.externalId, key, m.fromName, m.fromEmail, m.subject, m.preview, m.body, m.receivedAt,
      m.unread, JSON.stringify(m.attachments), m.linkedAssignmentId ?? null],
  );
  ctx.search.upsert(ownerId, 'email', id, m.subject, `${m.fromName} ${m.body}`);
  return id;
}

export function registerMailRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const conns = (ownerId: string) =>
    new Map(ctx.db.all<ConnectionRow>(`SELECT * FROM connections WHERE owner_id = ? AND category = 'email' ORDER BY created_at, rowid`, [ownerId]).map((c) => [c.id, c]));
  const summary = (m: MailRow, c: ConnectionRow) => ({
    id: m.id,
    account: { connectionId: c.id, provider: c.provider, name: c.display_name },
    fromName: m.from_name,
    fromEmail: m.from_email,
    subject: m.subject,
    preview: m.preview,
    receivedAt: toBjIso(m.received_at),
    timeLabel: messageTimeLabel(m.received_at, ctx.clock.now()),
    unread: m.unread === 1,
    hasAttachments: parseJson<unknown[]>(m.attachments, []).length > 0,
    href: `/email/${m.id}`,
  });

  r.get('/v1/mail', {
    schema: {
      tags: ['mail'],
      summary: '多账号邮箱（09）',
      querystring: z.object({ account: z.string().optional().describe('connection id; omit for 全部账号'), unread: z.coerce.boolean().optional() }),
      response: {
        200: z.object({
          items: z.array(MailSummarySchema),
          accounts: z.array(z.object({ connectionId: z.string(), provider: z.string(), accountLabel: z.string().nullable(), name: z.string(), unread: z.number(), status: z.string(), statusLabel: z.string(), lastSuccessLabel: z.string().nullable() })),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      expireMail(ctx, req.ownerId);
      const map = conns(req.ownerId);
      const rows = ctx.db.all<MailRow>(`SELECT id, connection_id, from_name, from_email, subject, preview, received_at, unread, attachments
        FROM mail_messages WHERE owner_id = ? AND body_state <> 'removed' ORDER BY received_at DESC`, [req.ownerId]);
      const now = ctx.clock.now();
      const unreadByConn = new Map<string, number>();
      const items: z.infer<typeof MailSummarySchema>[] = [];
      for (const m of rows) {
        if (m.unread === 1) unreadByConn.set(m.connection_id, (unreadByConn.get(m.connection_id) ?? 0) + 1);
        if ((!req.query.account || m.connection_id === req.query.account) && (!req.query.unread || m.unread === 1)) {
          items.push(summary(m, map.get(m.connection_id)!));
        }
      }
      return {
        items,
        accounts: [...map.values()].map((c) => ({
          connectionId: c.id,
          provider: c.provider,
          accountLabel: c.account_label,
          name: c.display_name,
          unread: unreadByConn.get(c.id) ?? 0,
          status: c.status,
          statusLabel: STATUS_LABEL[c.status],
          lastSuccessLabel: agoLabel(c.last_success_at, now),
        })),
      };
    },
  });

  r.get('/v1/mail/:id', {
    schema: { tags: ['mail'], summary: '邮件线程（10）', params: IdParams, response: { 200: MailDetailSchema, ...errorResponses } },
    handler: async (req) => {
      expireMail(ctx, req.ownerId);
      const m = mailById(ctx, req.ownerId, req.params.id);
      if (!m) throw Errors.notFound('邮件');
      const c = conns(req.ownerId).get(m.connection_id)!;
      const task = ctx.db.get<{ id: string }>('SELECT id FROM tasks WHERE owner_id = ? AND source_key = ?', [req.ownerId, m.source_key]);
      return {
        ...summary(m, c),
        body: m.body,
        bodyState: m.body_state,
        mailboxUrl: c.is_demo ? null : mailboxHomes[c.provider] ?? null,
        attachments: parseJson(m.attachments, []),
        linkedAssignmentId: m.linked_assignment_id,
        taskId: task?.id ?? null,
        provenance: {
          connectionId: c.id,
          provider: c.provider,
          sourceName: c.display_name,
          syncedAt: c.last_success_at ? toBjIso(c.last_success_at) : null,
          freshness: c.status === 'ok' && m.body_state !== 'removed' ? ('live' as const) : ('cached' as const),
          demo: c.is_demo === 1,
          sourceUrl: null,
        },
      };
    },
  });

  r.get('/v1/mail/:id/body', {
    schema: {
      tags: ['mail'], summary: '主动打开邮件后读取纯文本正文和附件名称', params: IdParams,
      response: { 200: BodySchema, ...errorResponses, 410: ErrorEnvelopeSchema, 413: ErrorEnvelopeSchema, 503: ErrorEnvelopeSchema },
    },
    handler: async (req) => readMailBody(ctx, req.ownerId, req.params.id),
  });

  r.post('/v1/mail/:id/read', {
    schema: { tags: ['mail'], params: IdParams, response: { 200: z.object({ unread: z.literal(false) }), ...errorResponses } },
    handler: async (req) => {
      expireMail(ctx, req.ownerId);
      return ctx.db.tx(() => {
        const r2 = ctx.db.run("UPDATE mail_messages SET unread = 0, local_read = 1 WHERE id = ? AND owner_id = ? AND body_state <> 'removed'", [req.params.id, req.ownerId]);
        if (!r2.changes) throw Errors.notFound('邮件');
        ctx.events.record(req.ownerId, 'mail.read', 'email', req.params.id);
        return { unread: false as const };
      });
    },
  });
}
