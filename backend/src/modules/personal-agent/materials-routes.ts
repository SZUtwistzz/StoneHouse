import { materialRefs } from './materials-access.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppConfig } from '../../config.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId, randomToken } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams } from '../shared.js';
import { pollGrant, retireRequests, saveRequestedSnapshot, updateCatalog } from './materials-files.js';
import { reviewMaterialNames } from './materials-permission.js';
import { materialRun, rerunMaterialScript, retainedMaterial } from './materials-runs.js';
import { FILE_BYTES, Grant, GrantInput, Hash, Inventory, MaterialId, MaterialRun } from './materials-schema.js';

const grants = '/v1/assistant/file-grants';
const ingress = '/v1/ingest/assistant-files';
const grantSchema = { tags: ['assistant-files'] };
const grantId = z.object({ id: MaterialId });
const Revision = z.object({ revision: z.number().int() });
const Snapshot = z.object({ snapshotId: MaterialId });
type GrantAuth = { id: string; owner_id: string; revision: number };

export function installMaterialsIngress(app: FastifyInstance, config: AppConfig) {
  const hosts = new Set(['localhost:5175', '127.0.0.1:5174']);
  if (config.env !== 'production') {
    for (const port of ['5173', '8787'])
      for (const host of ['localhost', '127.0.0.1', '[::1]']) hosts.add(host + ':' + port);
  }
  app.addHook('onRequest', async (req) => {
    const route = req.routeOptions.url ?? req.url.split('?')[0]!;
    if (
      (route === grants || route.startsWith(grants + '/') || route.startsWith(ingress + '/')) &&
      !hosts.has(req.headers.host ?? '')
    ) {
      throw Errors.notFound('私有入口');
    }
  });
}

export function registerMaterialsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const limiter = new RateLimiter(240, 60_000);
  const device = { public: true, idempotency: false as const };
  function authenticate(req: FastifyRequest): GrantAuth {
    const token = /^Bearer (shi_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    const grant =
      token &&
      ctx.db.get<GrantAuth>(
        'SELECT id,owner_id,revision FROM agent_file_grants WHERE token_hash=? AND revoked_at IS NULL',
        [sha256(token)],
      );
    if (!grant) throw Errors.unauthenticated();
    return grant;
  }
  async function deviceRequest(req: FastifyRequest) {
    const wait = limiter.check(authenticate(req).id);
    if (wait) throw Errors.rateLimited(wait);
  }
  async function ownerSession(req: FastifyRequest) {
    if (
      req.headers.authorization ||
      !req.sessionId ||
      !ctx.db.get("SELECT 1 FROM sessions WHERE id=? AND owner_id=? AND kind='cookie'", [req.sessionId, req.ownerId])
    )
      throw Errors.unauthenticated();
    const site = req.headers['sec-fetch-site'];
    if (
      (site && site !== 'same-origin' && site !== 'none') ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
    )
      throw new AppError(403, 'ORIGIN_FORBIDDEN', '请从私有工作台打开');
  }

  r.post(grants, {
    onRequest: ownerSession,
    schema: {
      ...grantSchema,
      summary: '授权单个普通项目或课程文件夹，令牌仅显示一次',
      body: GrantInput,
      response: {
        200: grantId,
        201: grantId.extend({ token: z.string() }),
        ...errorResponses,
      },
    },
    handler: async (req, reply) => {
      const key = req.idem!.key;
      const result = ctx.db.tx(() => {
        const old = ctx.db.get<{ id: string; label: string; kind: string }>(
          'SELECT id,label,kind FROM agent_file_grants WHERE owner_id=? AND creation_key=?',
          [req.ownerId, key],
        );
        if (old) {
          if (old.kind !== req.body.kind || old.label !== req.body.label) throw Errors.idempotencyMismatch();
          return { id: old.id };
        }
        const id = newId('fg');
        const token = 'shi_' + randomToken(32);
        const now = ctx.clock.now();
        reviewMaterialNames(ctx, req.ownerId, [req.body.label]);
        ctx.db.run(
          'INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,?,?,?,?,?)',
          [id, req.ownerId, req.body.label, req.body.kind, sha256(token), key, now],
        );
        ctx.db.run(
          'UPDATE idempotency_keys SET status_code=200,response_body=?,completed_at=? WHERE owner_id=? AND key=?',
          [JSON.stringify({ id }), Date.now(), req.ownerId, key],
        );
        return { id, token };
      });
      reply.header('cache-control', 'private, no-store');
      if ('token' in result && result.token) return reply.code(201).send({ id: result.id, token: result.token });
      return reply.code(200).send({ id: result.id });
    },
  });
  r.get(grants, {
    onRequest: ownerSession,
    schema: { ...grantSchema, response: { 200: z.object({ items: z.array(Grant) }), ...errorResponses } },
    handler: async (req) => ({
      items: ctx.db
        .all<{
          id: string;
          label: string;
          kind: 'course' | 'project';
          created_at: number;
          seen_at: number | null;
          revoked_at: number | null;
        }>(
          'SELECT id,label,kind,created_at,seen_at,revoked_at FROM agent_file_grants WHERE owner_id=? ORDER BY created_at DESC,id DESC',
          [req.ownerId],
        )
        .map((g) => ({
          id: g.id,
          label: g.label,
          kind: g.kind,
          createdAt: toBjIso(g.created_at),
          lastSeenAt: toBjIsoOrNull(g.seen_at),
          revoked: g.revoked_at !== null,
        })),
    }),
  });
  r.delete(grants + '/:id', {
    onRequest: ownerSession,
    schema: {
      ...grantSchema,
      params: IdParams,
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const grant = ctx.db.get<{ revoked_at: number | null }>(
          'SELECT revoked_at FROM agent_file_grants WHERE owner_id=? AND id=?',
          [req.ownerId, req.params.id],
        );
        if (!grant) throw Errors.notFound('文件夹授权');
        if (grant.revoked_at === null) {
          ctx.db.run('UPDATE agent_file_grants SET revoked_at=? WHERE id=?', [ctx.clock.now(), req.params.id]);
          const files = ctx.db.all<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [
            req.params.id,
          ]);
          for (const file of files) retireRequests(ctx, req.ownerId, file.id);
          ctx.events.record(req.ownerId, 'assistant.material.changed', 'material_grant', req.params.id, {
            revoked: true,
          });
        }
        return { ok: true as const };
      }),
  });
  r.get(ingress + '/pending', {
    config: device,
    onRequest: deviceRequest,
    schema: {
      ...grantSchema,
      response: {
        200: Revision.extend({
          grantId: MaterialId,
          requests: z.array(z.object({ id: MaterialId, key: Hash, sha256: Hash })),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => pollGrant(ctx, authenticate(req)),
  });
  r.post(ingress + '/inventory', {
    config: device,
    onRequest: deviceRequest,
    bodyLimit: 2 * 1024 * 1024,
    schema: { ...grantSchema, body: Inventory, response: { 200: Revision, ...errorResponses } },
    handler: async (req) => updateCatalog(ctx, authenticate(req), req.body.revision, req.body.files),
  });
  r.post(ingress + '/snapshot', {
    config: device,
    onRequest: deviceRequest,
    bodyLimit: 4 * Math.ceil(FILE_BYTES / 3) + 512,
    schema: {
      ...grantSchema,
      body: z.object({ requestId: MaterialId, data: z.string().max(4 * Math.ceil(FILE_BYTES / 3)) }).strict(),
      response: { 200: Snapshot, ...errorResponses },
    },
    handler: async (req) => saveRequestedSnapshot(ctx, authenticate(req), req.body.requestId, req.body.data),
  });
  r.get('/v1/assistant/runs/:id', {
    schema: { ...grantSchema, params: IdParams, response: { 200: MaterialRun, ...errorResponses } },
    handler: async (req) => {
      const run = materialRun(ctx, req.ownerId, req.params.id);
      // Opening an older manifest on the Web side also screens its original captions.
      if (!materialRefs(ctx, req.ownerId, run.id, 'material').length)
        ctx.db.tx(() => reviewMaterialNames(ctx, req.ownerId, [run.name, ...run.inputs.map((input) => input.name)]));
      return run;
    },
  });
  r.post('/v1/assistant/runs/:id/rerun', {
    config: { replayResource: (owner, id) => materialRun(ctx, owner, id) },
    schema: { ...grantSchema, params: IdParams, response: { 200: MaterialRun, ...errorResponses } },
    handler: async (req) => {
      const prior = materialRun(ctx, req.ownerId, req.params.id);
      return rerunMaterialScript(ctx, req.ownerId, prior.taskId, prior.id, req.idem!.key);
    },
  });
  r.get('/v1/assistant/materials/:id/download', {
    schema: {
      ...grantSchema,
      params: IdParams,
      description: '下载所有者保存的不可变原件或脚本产物',
      produces: ['application/octet-stream'],
      response: { 200: z.any().meta({ type: 'string', format: 'binary' }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const item = retainedMaterial(ctx, req.ownerId, req.params.id);
      const name = encodeURIComponent(item.name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16));
      return reply
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "sandbox; default-src 'none'")
        .header('content-disposition', 'attachment; filename="material"; filename*=UTF-8\'\'' + name)
        .type('application/octet-stream')
        .send(item.bytes);
    },
  });
}
