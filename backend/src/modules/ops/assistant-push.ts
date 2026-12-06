import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { assistantDeliveryLeaseMs, claimableNotices, morningNotice } from '../personal-agent/quiet-deliveries.js';
import { reminderNotice } from '../personal-agent/quiet.js';

// A separate opt-in keeps older workbench/monitor releases from treating an assistant-only
// registration as permission to send outage alerts. Both topics use the same browser subscription.
export const assistantPushMigration = { id: 'assistant_push_deliveries_v1', sql: `
  CREATE TABLE ops_assistant_devices (
    endpoint_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE, sealed TEXT
  );
  CREATE TABLE ops_assistant_deliveries (
    id TEXT PRIMARY KEY, outbox_id TEXT NOT NULL REFERENCES personal_agent_outbox(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER NOT NULL DEFAULT 0, lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
    accepted_at INTEGER, opened_at INTEGER, UNIQUE(outbox_id, device_id)
  );
  CREATE INDEX ops_assistant_pending ON ops_assistant_deliveries(state,due_at,lease_until);
  CREATE TRIGGER ops_assistant_fanout AFTER INSERT ON personal_agent_outbox BEGIN
    INSERT INTO ops_assistant_deliveries(id,outbox_id,device_id)
    SELECT lower(hex(randomblob(16))), NEW.id, id FROM ops_assistant_devices
    WHERE owner_id=NEW.owner_id AND sealed IS NOT NULL;
  END;
  CREATE TRIGGER ops_assistant_revoke AFTER UPDATE ON ops_assistant_devices
    WHEN OLD.sealed IS NOT NULL AND (NEW.sealed IS NULL OR NEW.id!=OLD.id) BEGIN
    UPDATE ops_assistant_deliveries SET state='revoked',lease_until=0
      WHERE device_id=OLD.id AND state='pending';
  END;
  CREATE TRIGGER ops_assistant_finish AFTER UPDATE OF state ON ops_assistant_deliveries
    WHEN NEW.state!='pending' BEGIN
    UPDATE personal_agent_outbox SET delivered_at=(SELECT MAX(accepted_at) FROM ops_assistant_deliveries WHERE outbox_id=NEW.outbox_id)
      WHERE id=NEW.outbox_id AND NOT EXISTS (SELECT 1 FROM ops_assistant_deliveries WHERE outbox_id=NEW.outbox_id AND state='pending');
  END;
` };

// This topic crosses the private tunnel. Never include task text, filenames, or model output.
const notices = new Set([
  '助手已把成果放回你的待办。', '原待办的成果已修订。', '有一项长期委托建议，等你决定。',
  '待办里有一项操作等你确认。', '助手需要你补充这条待办的信息。', '助手发现了一件值得处理的事。', '这项委托已暂停，请打开待办查看。',
  '打开待办查看更新。', '打开 HouseBot 查看更新。', morningNotice, reminderNotice,
]);
export const isNeutralAssistantNotice = (message: string): boolean => notices.has(message);
const deliveryId = z.string().regex(/^[a-f0-9]{32}$/);
const machine = { public: true, idempotency: false as const };

export function registerAssistantRelay(app: FastifyInstance, ctx: AppContext, machineAuth: (req: FastifyRequest) => Promise<void>,
  requireOwnerDomain: (req: FastifyRequest) => void) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const db = ctx.db;
  const openedBody = z.object({ deliveryId });
  const openedResponse = { 200: z.object({ recorded: z.literal(true) }), ...errorResponses };
  const recordOpen = (req: FastifyRequest, id: string, task: string | null) => {
    requireOwnerDomain(req);
    const result = db.run(`UPDATE ops_assistant_deliveries SET opened_at=COALESCE(opened_at,?)
      WHERE id=? AND attempts>0 AND outbox_id IN
        (SELECT id FROM personal_agent_outbox WHERE owner_id=? AND task_id IS ?)`, [Date.now(),id,req.ownerId,task]);
    if (!result.changes) throw Errors.notFound('本次助手通知');
    return { recorded: true as const };
  };
  r.post('/v1/assistant/tasks/:id/notification-opened', {
    config: { idempotency: false },
    schema: { tags: ['assistant'], summary: '登记 iPhone 从本次通知打开原待办的时间',
      params: z.object({ id: z.string().min(1).max(100) }), body: openedBody, response: openedResponse },
    handler: async req => recordOpen(req,req.body.deliveryId,req.params.id),
  });
  r.post('/v1/assistant/housebot/notification-opened', {
    config: { idempotency: false },
    schema: { tags: ['assistant'], summary: '登记 iPhone 从本次通知打开 HouseBot 的时间', body: openedBody, response: openedResponse },
    handler: async req => recordOpen(req,req.body.deliveryId,null),
  });
  r.post('/v1/ops/push/assistant-claim', {
    config: machine, onRequest: machineAuth,
    schema: { hide: true, body: z.object({ challenge: z.string().regex(/^[A-Za-z0-9_-]{32}$/), protocol:z.literal(2).optional() }) },
    handler: async req => db.tx(() => {
      const now = Date.now();
      const businessNow = ctx.clock.now();
      const pending = claimableNotices(ctx,businessNow,now,req.body.protocol === 2);
      return { challenge: req.body.challenge, deliveries: pending.map(row => {
        const lease = randomUUID();
        db.run('UPDATE ops_assistant_deliveries SET lease=?,lease_until=?,attempts=attempts+1 WHERE id=?', [lease,now+assistantDeliveryLeaseMs,row.id]);
        if (row.urgent) db.run('UPDATE personal_agent_outbox SET urgent_at=COALESCE(urgent_at,?) WHERE id=?',[businessNow,row.outbox_id]);
        const target = row.task_id ? {taskId:row.task_id} : {target:'housebot' as const};
        const fallback = row.task_id ? '打开待办查看更新。' : '打开 HouseBot 查看更新。';
        return { id: row.id, lease, ...target, sendBefore: row.sendBefore, immediateOnly:row.urgent || undefined, message: isNeutralAssistantNotice(row.message) ? row.message : fallback,
          subscription: JSON.parse(ctx.secrets.open(row.sealed)) };
      }) };
    }),
  });
  r.post('/v1/ops/push/assistant-receipt', {
    config: machine, onRequest: machineAuth,
    schema: { hide: true, body: z.object({ id: deliveryId, lease: z.uuid(), status: z.int().min(0).max(599),
      retryMs: z.int().min(0).max(86_400_000).optional(), acceptedAt: z.int().nonnegative().optional() }) },
    handler: async req => db.tx(() => {
      const { id, lease, status, retryMs, acceptedAt } = req.body;
      const job = db.get<{ device_id: string; attempts: number; state: string }>(
        "SELECT device_id,attempts,state FROM ops_assistant_deliveries WHERE id=? AND lease=? AND state IN ('pending','scheduled','revoked','withdrawn')", [id,lease]);
      if (!job) return { ok: true }; // Already completed or reclaimed with a new lease.
      const accepted = status >= 200 && status < 300;
      // Opting out cancels future work. Preserve genuine Apple acceptance for a send already in flight.
      if ((job.state === 'revoked' || job.state === 'withdrawn') && !accepted) return { ok: true };
      const now = Date.now();
      if (accepted) {
        const acknowledgedAt = Math.min(now,acceptedAt ?? now);
        db.run(`UPDATE ops_assistant_deliveries SET digest_id=NULL,digest_joined_in_flight_at=NULL
          WHERE digest_id=? AND digest_joined_in_flight_at>?`, [id,acknowledgedAt]);
        db.run(`UPDATE ops_assistant_deliveries SET state='accepted',accepted_at=?,lease=NULL,lease_until=0
          WHERE (id=? OR digest_id=?) AND state IN ('pending','scheduled','revoked','withdrawn')`, [acknowledgedAt,id,id]);
      } else if (status === 404 || status === 410) {
        db.run('UPDATE ops_assistant_devices SET sealed=NULL WHERE id=?', [job.device_id]);
      } else {
        const backoff = Math.min(3_600_000, 30_000 * 2 ** Math.min(job.attempts - 1, 7));
        db.run('UPDATE ops_assistant_deliveries SET due_at=?,lease=NULL,lease_until=0 WHERE id=?', [now+Math.max(backoff,retryMs ?? 0),id]);
      }
      return { ok: true };
    }),
  });
}
