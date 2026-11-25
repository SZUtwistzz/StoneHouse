import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { TOTP } from 'otpauth';
import { ownerTotpForHost } from '../../config.js';
import type { AppContext } from '../../context.js';
import { hashPassword, sha256, verifyPassword } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { SESSION_COOKIE, errorResponses } from '../../platform/http.js';
import { newId, randomToken } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams } from '../shared.js';

const SESSION_TTL_MS = 180 * 24 * 60 * 60_000;

const SessionViewSchema = z.object({
  owner: z.object({ id: z.string(), displayName: z.string() }),
  session: z.object({ id: z.string(), kind: z.enum(['cookie', 'device']), deviceName: z.string() }).nullable(),
  devAutoLogin: z.boolean().describe('true when the request was authenticated by the development bypass'),
});

const DeviceSchema = z.object({
  id: z.string(),
  kind: z.enum(['cookie', 'device']),
  deviceName: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  current: z.boolean(),
});

/** Creates a session and returns the raw token (shown once; only its hash is stored). */
export function createSession(ctx: AppContext, ownerId: string, kind: 'cookie' | 'device', deviceName: string, secondFactor = false): { id: string; token: string } {
  const token = randomToken(32);
  const id = newId('ses');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO sessions (id, owner_id, token_hash, kind, device_name, created_at, last_seen_at, expires_at, second_factor_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, sha256(token), kind, deviceName, now, now, kind === 'cookie' ? now + SESSION_TTL_MS : null, secondFactor],
  );
  return { id, token };
}

export async function setOwnerPassword(ctx: AppContext, ownerId: string, password: string): Promise<void> {
  ctx.db.run('UPDATE owners SET password_hash = ? WHERE id = ?', [await hashPassword(password), ownerId]);
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext, cookieName = SESSION_COOKIE): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const limiter = new RateLimiter(10, 15 * 60_000);

  r.post('/v1/auth/login', {
    config: { public: true, idempotency: false },
    schema: {
      tags: ['auth'],
      summary: '登录。mode=cookie 给浏览器（httpOnly Cookie）；mode=token 给 iPhone 快捷指令/脚本（只返回一次）',
      body: z.object({
        password: z.string().min(1).max(200),
        otp: z.string().regex(/^\d{6}$/).optional(),
        deviceName: z.string().min(1).max(80),
        mode: z.enum(['cookie', 'token']).default('cookie'),
      }),
      response: { 200: z.object({ sessionId: z.string(), token: z.string().nullable() }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const wait = limiter.check(`login:${req.ip}`);
      if (wait > 0) throw Errors.rateLimited(wait);
      const owner = ctx.db.get<{ id: string; password_hash: string | null }>('SELECT id, password_hash FROM owners ORDER BY created_at LIMIT 1');
      // Always run the KDF so response timing does not reveal whether an owner exists.
      const ok = await verifyPassword(req.body.password, owner?.password_hash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
      if (!owner || !owner.password_hash || !ok) throw Errors.invalidCredentials();
      const totpSecret = ownerTotpForHost(ctx.config, req.headers.host);
      const secondFactorError = () => new AppError(401, 'SECOND_FACTOR_REQUIRED', '请输入手机验证器上当前的 6 位验证码。');
      let verifiedStep: number | undefined;
      if (totpSecret) {
        if (!req.body.otp) throw secondFactorError();
        const timestamp = Date.now();
        const totp = new TOTP({ secret: totpSecret });
        const delta = totp.validate({ token: req.body.otp, timestamp, window: 1 });
        if (delta === null) throw secondFactorError();
        verifiedStep = Math.floor(timestamp / (1000 * totp.period)) + delta;
      }
      const kind = req.body.mode === 'token' ? 'device' : 'cookie';
      const s = ctx.db.tx(() => {
        if (verifiedStep !== undefined && !ctx.db.run(
          'UPDATE owners SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?',
          [verifiedStep, owner.id, verifiedStep],
        ).changes) throw secondFactorError();
        return createSession(ctx, owner.id, kind, req.body.deviceName, verifiedStep !== undefined);
      });
      limiter.reset(`login:${req.ip}`);
      req.log.info({ sessionId: s.id, kind }, 'login');
      if (kind === 'cookie') {
        reply.setCookie(cookieName, s.token, {
          httpOnly: true,
          secure: ctx.config.cookieSecure || !!totpSecret,
          sameSite: 'lax',
          path: '/',
          maxAge: SESSION_TTL_MS / 1000,
        });
        return { sessionId: s.id, token: null };
      }
      return { sessionId: s.id, token: s.token };
    },
  });

  r.post('/v1/auth/logout', {
    config: { idempotency: false },
    schema: { tags: ['auth'], response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req, reply) => {
      if (req.sessionId) ctx.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND owner_id = ?', [Date.now(), req.sessionId, req.ownerId]);
      reply.clearCookie(cookieName, { path: '/' });
      return { ok: true as const };
    },
  });

  r.get('/v1/auth/session', {
    schema: { tags: ['auth'], summary: '当前身份', response: { 200: SessionViewSchema, ...errorResponses } },
    handler: async (req) => {
      const owner = ctx.db.get<{ id: string; display_name: string }>('SELECT id, display_name FROM owners WHERE id = ?', [req.ownerId])!;
      const s = req.sessionId
        ? ctx.db.get<{ id: string; kind: 'cookie' | 'device'; device_name: string }>('SELECT id, kind, device_name FROM sessions WHERE id = ?', [req.sessionId])
        : undefined;
      return {
        owner: { id: owner.id, displayName: owner.display_name },
        session: s ? { id: s.id, kind: s.kind, deviceName: s.device_name } : null,
        devAutoLogin: !req.sessionId,
      };
    },
  });

  r.get('/v1/auth/devices', {
    schema: { tags: ['auth'], summary: '已登录的设备', response: { 200: z.object({ items: z.array(DeviceSchema) }), ...errorResponses } },
    handler: async (req) => ({
      items: ctx.db
        .all<{ id: string; kind: 'cookie' | 'device'; device_name: string; created_at: number; last_seen_at: number }>(
          'SELECT id, kind, device_name, created_at, last_seen_at FROM sessions WHERE owner_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC',
          [req.ownerId],
        )
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          deviceName: s.device_name,
          createdAt: toBjIso(s.created_at),
          lastSeenAt: toBjIsoOrNull(s.last_seen_at)!,
          current: s.id === req.sessionId,
        })),
    }),
  });

  r.delete('/v1/auth/devices/:id', {
    config: { idempotency: false },
    schema: { tags: ['auth'], summary: '撤销某台设备', params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) => {
      const r2 = ctx.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL', [Date.now(), req.params.id, req.ownerId]);
      if (r2.changes === 0) throw Errors.notFound('设备');
      return { ok: true as const };
    },
  });
}
