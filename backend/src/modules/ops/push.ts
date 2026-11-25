import { ECDH, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { WORKBENCH_DOMAIN } from '../../config.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';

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

export function registerPushRoutes(app: FastifyInstance, ctx: AppContext, getConfig: () => PushConfig | null): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const db = ctx.db;
  const root = '/v1/ops/push';
  const domainConfig = (req: FastifyRequest) => req.headers.host === WORKBENCH_DOMAIN && ctx.config.domainTotp ? getConfig() : null;
  const machineAuth = async (req: FastifyRequest) => {
    const config = req.headers.host === 'localhost:5175' && getConfig();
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
  r.put(root+'/subscription', {
    schema: { tags:['ops'], body:subscription, response:{ 200:z.object({ registered:z.literal(true) }) } },
    handler: async req => {
      if (!domainConfig(req)) throw new AppError(503,'PUSH_DISABLED','请先配置域名入口和广州告警节点。');
      const hash = sha256(req.body.endpoint);
      db.tx(() => {
        const existing = db.get<{ owner_id:string; sealed:string|null }>('SELECT owner_id,sealed FROM ops_push_devices WHERE endpoint_hash=?', [hash]);
        if (existing && existing.owner_id !== req.ownerId) throw new AppError(409,'PUSH_CONFLICT','此订阅已登记。');
        if (existing && !existing.sealed) throw new AppError(410,'PUSH_SUBSCRIPTION_EXPIRED','设备订阅已失效，请重新开启推送。');
        const encoded = JSON.stringify(req.body);
        if (existing?.sealed && ctx.secrets.open(existing.sealed) === encoded) return;
        if (!existing && db.get<{n:number}>('SELECT COUNT(*) AS n FROM ops_push_devices WHERE sealed IS NOT NULL')!.n >= 32)
          throw new AppError(409,'PUSH_DEVICE_LIMIT','已达到 32 台设备上限。');
        db.run(`INSERT INTO ops_push_devices(endpoint_hash,owner_id,id,sealed) VALUES(?,?,?,?)
          ON CONFLICT(endpoint_hash) DO UPDATE SET id=excluded.id,sealed=excluded.sealed`,
          [hash,req.ownerId,randomUUID(),ctx.secrets.seal(encoded)]);
        changed();
      });
      return { registered:true as const };
    },
  });
  r.delete(root+'/subscription', {
    schema: { tags:['ops'], body:z.object({ endpoint }), response:{ 200:z.object({ registered:z.literal(false) }) } },
    handler: async req => {
      if (req.headers.host !== WORKBENCH_DOMAIN || !ctx.config.domainTotp) {
        throw new AppError(403,'PUSH_DOMAIN_REQUIRED','请在已登录的公网工作台管理本机通知。');
      }
      db.tx(() => {
        // Keep only an opaque tombstone so an older in-flight confirmation cannot undo an opt-out.
        if (db.run(`INSERT INTO ops_push_devices(endpoint_hash,owner_id,id,sealed) VALUES(?,?,?,NULL)
          ON CONFLICT(endpoint_hash) DO UPDATE SET sealed=NULL
          WHERE owner_id=excluded.owner_id AND sealed IS NOT NULL`,
          [sha256(req.body.endpoint),req.ownerId,randomUUID()]).changes) changed();
      });
      return { registered:false as const };
    },
  });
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
