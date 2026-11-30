import { ECDH, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { WORKBENCH_DOMAIN } from '../../config.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { registerAssistantRelay } from './assistant-push.js';
export { assistantPushMigration } from './assistant-push.js';

const key = z.string().regex(/^[A-Za-z0-9_-]{87}$/).refine(s => {
  try {
    const bytes = Buffer.from(s, 'base64url');
    return bytes[0] === 4 && bytes.toString('base64url') === s &&
      ECDH.convertKey(bytes, 'prime256v1').length === 65;
  } catch { return false; }
});
const endpoint = z.string().max(2048).refine(s => {
  try {
    const url = new URL(s);
    return url.href === s && url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      !s.includes('#') && /^(?:[a-z0-9-]+\.)+push\.apple\.com$/.test(url.hostname) && url.pathname.length > 1;
  } catch { return false; }
});
const subscription = z.object({ endpoint, keys: z.object({ p256dh: key, auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/)
  .refine(s => Buffer.from(s, 'base64url').toString('base64url') === s) }) });
const settings = z.object({ publicKey: key, tokenHash: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export type PushConfig = z.infer<typeof settings>;

export function loadPushConfig(): PushConfig | null {
  try { return settings.parse(JSON.parse(readFileSync('/data/ops-push.json', 'utf8'))); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new AppError(503, 'PUSH_CONFIG_INVALID', '告警订阅配置需要检查。');
  }
}

export const pushMigration = { id: 'ops_push_registrations_v1', sql: `
  CREATE TABLE ops_push_devices(
    endpoint_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE, sealed TEXT
  );
  CREATE TABLE ops_push_version(singleton INTEGER PRIMARY KEY CHECK(singleton = 1), revision INTEGER NOT NULL);
  INSERT INTO ops_push_version VALUES(1,0);
` };

export function registerPushRoutes(app: FastifyInstance, ctx: AppContext, getConfig: () => PushConfig | null, labHost?: string): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const db = ctx.db;
  const root = '/v1/ops/push';
  const ownerDomain = (req: FastifyRequest) =>
    (req.headers.host === WORKBENCH_DOMAIN && !!ctx.config.domainTotp) ||
    (ctx.config.env === 'test' && !!ctx.config.ownerTotp && !ctx.config.devAutoLogin && !ctx.config.devRoutesEnabled &&
      !!labHost && req.headers.host === labHost);
  const domainConfig = (req: FastifyRequest) => ownerDomain(req) ? getConfig() : null;
  const machineAuth = async (req: FastifyRequest) => {
    if (req.headers.host !== 'localhost:5175') throw Errors.notFound('私有通知入口');
    const config = getConfig();
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!config || !token || !timingSafeEqual(Buffer.from(config.tokenHash), Buffer.from(sha256(token)))) throw Errors.unauthenticated();
  };
  const changed = () => db.run('UPDATE ops_push_version SET revision=revision+1');
  r.get(root+'/config', {
    schema: { tags:['ops'], response:{ 200:z.object({ enabled:z.boolean(), publicKey:z.string().nullable() }) } },
    handler: async req => {
      const config = domainConfig(req);
      return { enabled: !!config, publicKey: config?.publicKey ?? null };
    },
  });
  type Registration = { id: string; sealed: string | null; owner_id: string };
  const table = { outage: 'ops_push_devices', assistant: 'ops_assistant_devices' } as const;
  const registration = (topic: keyof typeof table, hash: string) => db.get<Registration>(
    `SELECT id,sealed,owner_id FROM ${table[topic]} WHERE endpoint_hash=?`, [hash]);
  function requireOwnerDomain(req: FastifyRequest) {
    if (!ownerDomain(req)) {
      throw new AppError(403,'PUSH_DOMAIN_REQUIRED','请在已登录的公网工作台管理本机通知。');
    }
  }
  // The endpoint stays in a POST body. Do not put it into a URL or a request log.
  r.post(root+'/assistant-subscription', {
    config: { idempotency: false },
    schema: { tags:['ops'], body:z.object({ endpoint }), response:{ 200:z.object({
      outage:z.boolean(), assistant:z.boolean(), outageRevision:z.uuid().nullable(), assistantRevision:z.uuid().nullable(),
      lastAcceptedAt:z.number().nullable(), lastOpenedAt:z.number().nullable(),
    }) } },
    handler: async req => {
      requireOwnerDomain(req);
      const hash = sha256(req.body.endpoint);
      const outage = registration('outage', hash);
      const assistant = registration('assistant', hash);
      if ((outage && outage.owner_id !== req.ownerId) || (assistant && assistant.owner_id !== req.ownerId)) throw new AppError(403,'PUSH_CONFLICT','此订阅属于其他账户。');
      const receipts = assistant && db.get<{accepted:number|null;opened:number|null}>(
        'SELECT MAX(accepted_at) AS accepted,MAX(opened_at) AS opened FROM ops_assistant_deliveries WHERE device_id=?',[assistant.id]);
      return { outage: !!outage?.sealed, assistant: !!assistant?.sealed, outageRevision: outage?.id ?? null,
        assistantRevision: assistant?.id ?? null, lastAcceptedAt: receipts?.accepted ?? null, lastOpenedAt: receipts?.opened ?? null };
    },
  });
  for (const topic of ['outage','assistant'] as const) {
    const path = root + (topic === 'outage' ? '/subscription' : '/assistant-subscription');
    const peer = topic === 'outage' ? 'assistant' : 'outage';
    r.put(path, {
      schema: { tags:['ops'], body:subscription.extend({ reactivate:z.uuid().optional() }), response:{ 200:z.object({ registered:z.literal(true) }) } },
      handler: async req => {
        if (!domainConfig(req)) throw new AppError(503,'PUSH_DISABLED','请先配置域名入口和广州通知节点。');
        const hash = sha256(req.body.endpoint);
        db.tx(() => {
          const existing = registration(topic, hash);
          const other = registration(peer, hash);
          if ((existing && existing.owner_id !== req.ownerId) || (other && other.owner_id !== req.ownerId))
            throw new AppError(409,'PUSH_CONFLICT','此订阅已登记。');
          // A topic can reuse a still-active sibling subscription only on a fresh, explicit
          // tap carrying the tombstone revision. Stale/background confirmations cannot opt back in.
          if (existing && !existing.sealed && !(other?.sealed && req.body.reactivate === existing.id))
            throw new AppError(410,'PUSH_SUBSCRIPTION_EXPIRED','设备订阅已失效，请重新开启推送。');
          const encoded = JSON.stringify({ endpoint:req.body.endpoint, keys:req.body.keys });
          if (existing?.sealed && ctx.secrets.open(existing.sealed) === encoded) return;
          if (!existing?.sealed && !other?.sealed && db.get<{n:number}>(`SELECT COUNT(*) AS n FROM (
              SELECT endpoint_hash FROM ops_push_devices WHERE sealed IS NOT NULL UNION
              SELECT endpoint_hash FROM ops_assistant_devices WHERE sealed IS NOT NULL)`)!.n >= 32)
            throw new AppError(409,'PUSH_DEVICE_LIMIT','已达到 32 台设备上限。');
          db.run(`INSERT INTO ${table[topic]}(endpoint_hash,owner_id,id,sealed) VALUES(?,?,?,?)
            ON CONFLICT(endpoint_hash) DO UPDATE SET id=excluded.id,sealed=excluded.sealed`,
            [hash,req.ownerId,randomUUID(),ctx.secrets.seal(encoded)]);
          if (topic === 'outage') changed();
        });
        return { registered:true as const };
      },
    });
    r.delete(path, {
      schema: { tags:['ops'], body:z.object({ endpoint }), response:{ 200:z.object({ registered:z.literal(false),keepSubscription:z.literal(true).optional() }) } },
      handler: async req => {
        requireOwnerDomain(req);
        const hash = sha256(req.body.endpoint);
        return db.tx(() => {
          // Keep an opaque tombstone so an older confirmation cannot undo an opt-out.
          const modified = db.run(`INSERT INTO ${table[topic]}(endpoint_hash,owner_id,id,sealed) VALUES(?,?,?,NULL)
            ON CONFLICT(endpoint_hash) DO UPDATE SET sealed=NULL,id=excluded.id
            WHERE owner_id=excluded.owner_id AND sealed IS NOT NULL`, [hash,req.ownerId,randomUUID()]);
          if (modified.changes && topic === 'outage') changed();
          const other = registration(peer, hash);
          return { registered:false as const, ...(other?.sealed && other.owner_id === req.ownerId ? { keepSubscription:true as const } : {}) };
        });
      },
    });
  }
  registerAssistantRelay(app, ctx, machineAuth, requireOwnerDomain);
  const machine = { public:true, idempotency:false as const };
  r.get(root+'/devices', {
    config:machine, onRequest:machineAuth, schema:{ hide:true,
      headers:z.object({ 'x-monitor-challenge':z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).passthrough() },
    handler:async req => db.tx(() => ({
      challenge:req.headers['x-monitor-challenge'],
      revision:db.get<{ revision:number }>('SELECT revision FROM ops_push_version')!.revision,
      devices:db.all<{id:string;sealed:string}>('SELECT id,sealed FROM ops_push_devices WHERE sealed IS NOT NULL ORDER BY id')
        .map(row => ({ id:row.id, subscription:JSON.parse(ctx.secrets.open(row.sealed)) })),
    })),
  });
  r.post(root+'/expired', {
    config:machine, onRequest:machineAuth, schema:{ hide:true, body:z.object({ id:z.uuid() }) },
    handler:async req => {
      db.tx(() => {
        if (db.run('UPDATE ops_push_devices SET sealed=NULL WHERE id=? AND sealed IS NOT NULL',[req.body.id]).changes) changed();
      });
      return { ok:true };
    },
  });
}
