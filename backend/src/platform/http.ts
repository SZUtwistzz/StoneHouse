import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ownerTotpForHost, type AppConfig } from '../config.js';
import type { Db } from './db/db.js';
import { AppError, ErrorEnvelopeSchema, Errors, type ErrorEnvelope } from './errors.js';
import { sha256 } from './crypto.js';
import { newId } from './ids.js';

declare module 'fastify' {
  interface FastifyRequest {
    ownerId: string;
    sessionId: string | null;
    idem: { key: string; replayed: true } | { key: string; replayed: false; settle: (status: number, body?: string) => void } | null;
  }
  interface FastifyContextConfig {
    /** Route is reachable without a session. */
    public?: boolean;
    /** Opt a mutating route out of the Idempotency-Key requirement. */
    idempotency?: false;
    /** Persist only the result ID; materialize the currently authorized view on replay. */
    replayResource?: (owner: string, id: string) => unknown;
    /** Alternate representation of the same mutation and its receipt. */
    idempotencyAlias?: string;
    replaySuccess?: (req: FastifyRequest, reply: FastifyReply, body: string) => void;
  }
}

export const SESSION_COOKIE = 'sh_session';
const REQUEST_ID_RE = /^[A-Za-z0-9_.:-]{8,128}$/;
const IDEM_KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const IN_PROGRESS_STALE_MS = 2 * 60_000;

export function genRequestId(req: { headers: Record<string, string | string[] | undefined> }): string {
  const h = req.headers['x-request-id'];
  return typeof h === 'string' && REQUEST_ID_RE.test(h) ? h : newId('req');
}

/** Error responses shared by every route's OpenAPI description. */
export const errorResponses = {
  400: ErrorEnvelopeSchema,
  401: ErrorEnvelopeSchema,
  403: ErrorEnvelopeSchema,
  404: ErrorEnvelopeSchema,
  409: ErrorEnvelopeSchema,
  412: ErrorEnvelopeSchema,
  422: ErrorEnvelopeSchema,
  429: ErrorEnvelopeSchema,
  501: ErrorEnvelopeSchema,
} as const;

function envelope(req: FastifyRequest, err: AppError): ErrorEnvelope {
  return {
    error: {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      nextAction: err.nextAction,
      requestId: req.id,
      ...(err.opts.details !== undefined ? { details: err.opts.details } : {}),
    },
  };
}

export function installErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    let appErr: AppError;
    if (err instanceof AppError) {
      appErr = err;
    } else if (hasZodFastifySchemaValidationErrors(err)) {
      appErr = Errors.validation(
        err.validation.map((v) => ({ path: v.instancePath.replace(/^\//, '').replace(/\//g, '.'), message: v.message })),
      );
    } else if (err instanceof z.ZodError) {
      appErr = Errors.validation(err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    } else if (isResponseSerializationError(err)) {
      req.log.error({ route: req.routeOptions.url }, 'response failed schema');
      appErr = new AppError(500, 'INTERNAL', '服务内部错误', { retryable: true });
    } else if (typeof (err as { statusCode?: number }).statusCode === 'number' && (err as { statusCode: number }).statusCode < 500) {
      const e = err as { statusCode: number; code?: string; message: string };
      appErr = new AppError(e.statusCode, e.code ?? 'BAD_REQUEST', e.message, { nextAction: { kind: 'fix_input' } });
    } else {
      req.log.error({ route: req.routeOptions.url, type: err instanceof Error ? err.name : 'unknown' }, 'unhandled error');
      appErr = new AppError(500, 'INTERNAL', '服务内部错误', { retryable: true });
    }
    if (appErr.status >= 500) req.log.error({ code: appErr.code }, appErr.message);
    else req.log.info({ code: appErr.code, status: appErr.status }, 'request rejected');
    if (appErr.code === 'RATE_LIMITED') {
      reply.header('retry-after', String((appErr.opts.details as { retryAfterSec: number }).retryAfterSec));
    }
    return reply.status(appErr.status).send(envelope(req, appErr));
  });

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send(envelope(req, new AppError(404, 'ROUTE_NOT_FOUND', `没有这个接口：${req.method} ${req.url.split('?')[0]}`)));
  });
}

interface SessionRow {
  id: string;
  owner_id: string;
  last_seen_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  second_factor_verified: number;
}

export function resolveSession(db: Db, token: string, requireSecondFactor = false): SessionRow | undefined {
  const row = db.get<SessionRow>(
    'SELECT id, owner_id, last_seen_at, expires_at, revoked_at, second_factor_verified FROM sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row || (requireSecondFactor && !row.second_factor_verified) || row.revoked_at || (row.expires_at && row.expires_at < Date.now())) return undefined;
  return row;
}

/**
 * Identity comes only from the server: a Bearer device token or the httpOnly session cookie.
 * Every module scopes its queries by `req.ownerId`; nothing trusts an owner id from the client.
 *
 * CSRF: cookies are SameSite=Lax, mutations require JSON bodies and a custom Idempotency-Key
 * header, so a cross-site form/image cannot issue an authenticated write.
 */
export function installAuth(app: FastifyInstance, db: Db, config: AppConfig, cookieName = SESSION_COOKIE): void {
  app.decorateRequest('ownerId', '');
  app.decorateRequest('sessionId', null);
  app.decorateRequest('idem', null);

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/v1/') || req.routeOptions.config?.public) return;

    const auth = req.headers.authorization;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const token = bearer ?? req.cookies?.[cookieName];
    if (token) {
      const s = resolveSession(db, token, !!ownerTotpForHost(config, req.headers.host));
      if (!s) throw Errors.unauthenticated();
      req.ownerId = s.owner_id;
      req.sessionId = s.id;
      const now = Date.now();
      if (now - s.last_seen_at > 60_000) db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', [now, s.id]);
      return;
    }
    if (config.devAutoLogin) {
      const owner = db.get<{ id: string }>('SELECT id FROM owners ORDER BY created_at LIMIT 1');
      if (owner) {
        req.ownerId = owner.id;
        return;
      }
    }
    if (cookieName === 'sh_mail_session' && req.routeOptions.url === '/v1/auth/session' && !db.get('SELECT 1 FROM owners LIMIT 1')) {
      throw new AppError(409, 'MAIL_OWNER_SETUP_REQUIRED', '首次使用，请在项目根目录的终端运行 npm --prefix backend run mail:setup 设置工作台密码，完成后点击重新连接。');
    }
    throw Errors.unauthenticated();
  });
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/**
 * Idempotency-Key for every mutating /v1 route (Stripe-style):
 * - first request: reserve the key, run the handler, store status + body (5xx are not stored so they can be retried)
 * - same key + same request: replay the stored response with `Idempotent-Replayed: true`
 * - same key + different request: 409 IDEMPOTENCY_KEY_REUSED
 * - same key while the first is still running: 409 IDEMPOTENCY_IN_PROGRESS (retryable)
 *
 * This protects every write against double taps and network retries. Domain-level keys
 * (clientMessageId, task source_key, ICS content hash) additionally protect against
 * duplicates that arrive with *different* idempotency keys.
 */
export function installIdempotency(app: FastifyInstance, db: Db): void {
  function receiptTable(req: FastifyRequest): string {
    const route = req.routeOptions.config?.idempotencyAlias ?? req.routeOptions.url ?? req.url;
    if (/^\/v1\/(?:conversations|messages|chat)(?:\/|$)/.test(route)) return db.chatTable('idempotency_keys');
    if (db.chatStorageReady && route.startsWith('/v1/connections/:id/')) {
      const { id } = req.params as { id: string };
      const chat = db.get("SELECT 1 FROM connections WHERE id=? AND owner_id=? AND adapter IN ('feishu-user','edge') AND is_demo=0", [id, req.ownerId]);
      if (chat) return db.chatTable('idempotency_keys');
    }
    return 'main.idempotency_keys';
  }
  app.addHook('preHandler', async (req, reply) => {
    if (!MUTATING.has(req.method) || !req.url.startsWith('/v1/')) return;
    if (req.routeOptions.config?.idempotency === false || !req.ownerId) return;

    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !IDEM_KEY_RE.test(key)) throw Errors.idempotencyKeyRequired();

    const route = req.routeOptions.config?.idempotencyAlias ?? req.routeOptions.url ?? req.url;
    const table = receiptTable(req);
    const path = req.routeOptions.config?.idempotencyAlias ?? req.url.split('?')[0];
    const hash = sha256(`${req.method} ${path} ${canonicalJson(req.body ?? null)}`);
    const now = Date.now();

    const outcome = db.tx(() => {
      const row = db.get<{ request_hash: string; status_code: number | null; response_body: string | null; created_at: number }>(
        `SELECT request_hash, status_code, response_body, created_at FROM ${table} WHERE owner_id = ? AND key = ?`,
        [req.ownerId, key],
      );
      if (!row) {
        db.run(
          `INSERT INTO ${table} (owner_id, key, method, route, request_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [req.ownerId, key, req.method, route, hash, now],
        );
        if (table === 'chat_data.idempotency_keys') {
          const resource = (req.params as { id?: string } | undefined)?.id;
          if (resource) db.run(`UPDATE ${table} SET resource_id=? WHERE owner_id=? AND key=?`, [resource, req.ownerId, key]);
        }
        return { kind: 'fresh' as const };
      }
      if (row.request_hash !== hash) return { kind: 'mismatch' as const };
      if (row.status_code === null) {
        if (now - row.created_at < IN_PROGRESS_STALE_MS) return { kind: 'in_progress' as const };
        db.run(`UPDATE ${table} SET created_at = ? WHERE owner_id = ? AND key = ?`, [now, req.ownerId, key]);
        return { kind: 'fresh' as const };
      }
      return { kind: 'replay' as const, status: row.status_code, body: row.response_body ?? '' };
    });

    if (outcome.kind === 'mismatch') throw Errors.idempotencyMismatch();
    if (outcome.kind === 'in_progress') throw Errors.idempotencyInProgress();
    if (outcome.kind === 'replay') {
      req.idem = { key, replayed: true };
      const replaySuccess = req.routeOptions.config?.replaySuccess;
      if (replaySuccess && outcome.status === 200) return replaySuccess(req, reply, outcome.body);
      reply.header('idempotent-replayed', 'true').header('content-type', 'application/json; charset=utf-8');
      const project = req.routeOptions.config?.replayResource;
      if (project && outcome.status===200) return reply.status(200).send(project(req.ownerId,JSON.parse(outcome.body).id));
      // Bypass the route serializer: the stored body is already serialized JSON.
      reply.serializer((p: unknown) => p as string);
      return reply.status(outcome.status).send(outcome.body);
    }
    req.idem = { key, replayed: false, settle(status, body) {
      if (body === undefined || status >= 500) {
        db.run(`DELETE FROM ${table} WHERE owner_id=? AND key=? AND created_at=? AND status_code IS NULL`, [req.ownerId, key, now]);
        return;
      }
      db.run(`UPDATE ${table} SET status_code=?,response_body=?,completed_at=? WHERE owner_id=? AND key=? AND created_at=? AND status_code IS NULL`,
        [status, body, Date.now(), req.ownerId, key, now]);
    } };
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (!req.idem || req.idem.replayed) return payload;
    let body = reply.statusCode >= 500 ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
    if (body !== undefined && reply.statusCode === 200 && req.routeOptions.config?.replayResource) body = JSON.stringify({ id: JSON.parse(body).id });
    req.idem.settle(reply.statusCode, body);
    return payload;
  });
}

export function purgeExpiredIdempotencyKeys(db: Db, olderThanMs = 24 * 60 * 60_000): number {
  const cutoff = Date.now() - olderThanMs;
  const main = db.run('DELETE FROM main.idempotency_keys WHERE created_at < ?', [cutoff]);
  const chat = db.chatStorageReady ? db.run('DELETE FROM chat_data.idempotency_keys WHERE created_at < ?', [cutoff]).changes : 0;
  return main.changes + chat;
}

/** Optimistic concurrency: `If-Match: "<version>"` (quotes optional). Missing header = no check. */
export function ifMatchVersion(req: FastifyRequest): number | null {
  const h = req.headers['if-match'];
  if (typeof h !== 'string' || !h.trim()) return null;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, '').trim());
  if (!Number.isInteger(v)) throw Errors.validation([{ path: 'If-Match', message: 'must be an integer version' }]);
  return v;
}

export function setEtag(reply: FastifyReply, version: number): void {
  reply.header('etag', `"${version}"`);
}
