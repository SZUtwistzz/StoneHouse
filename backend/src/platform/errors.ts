import { z } from 'zod';

/**
 * What the client should offer the user after a failure. `href` is an app route
 * (frontend path) or API path the UI can link to; `kind` drives the button copy.
 */
export const NextActionSchema = z.object({
  kind: z.enum([
    'none',
    'retry',
    'retry_later',
    'refresh',
    'reconcile',
    'open_connection',
    'reauthorize',
    'login',
    'fix_input',
    'use_new_idempotency_key',
  ]),
  href: z.string().optional(),
  label: z.string().optional(),
});
export type NextAction = z.infer<typeof NextActionSchema>;

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    nextAction: NextActionSchema,
    requestId: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly opts: { retryable?: boolean; nextAction?: NextAction; details?: unknown } = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
  get retryable(): boolean {
    return this.opts.retryable ?? false;
  }
  get nextAction(): NextAction {
    return this.opts.nextAction ?? { kind: this.retryable ? 'retry' : 'none' };
  }
}

export const Errors = {
  unauthenticated: () =>
    new AppError(401, 'UNAUTHENTICATED', '需要登录', { nextAction: { kind: 'login', href: '/login' } }),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', '密码不正确', { nextAction: { kind: 'fix_input' } }),
  rateLimited: (retryAfterSec: number) =>
    new AppError(429, 'RATE_LIMITED', `尝试过于频繁，请 ${retryAfterSec} 秒后再试`, {
      retryable: true,
      nextAction: { kind: 'retry_later' },
      details: { retryAfterSec },
    }),
  notFound: (what: string) => new AppError(404, 'NOT_FOUND', `${what}不存在或无权访问`),
  validation: (details: unknown) =>
    new AppError(400, 'VALIDATION_FAILED', '请求字段不合法', { nextAction: { kind: 'fix_input' }, details }),
  idempotencyKeyRequired: () =>
    new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', '写操作需要 Idempotency-Key 请求头', {
      nextAction: { kind: 'fix_input' },
    }),
  idempotencyMismatch: () =>
    new AppError(409, 'IDEMPOTENCY_KEY_REUSED', '同一个 Idempotency-Key 被用于不同的请求内容', {
      nextAction: { kind: 'use_new_idempotency_key' },
    }),
  idempotencyInProgress: () =>
    new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', '同一请求正在处理中', {
      retryable: true,
      nextAction: { kind: 'retry_later' },
    }),
  versionConflict: (current: unknown) =>
    new AppError(412, 'VERSION_CONFLICT', '内容已在其他设备更新，请基于最新版本修改', {
      nextAction: { kind: 'refresh' },
      details: { current },
    }),
  conflict: (code: string, message: string, details?: unknown) =>
    new AppError(409, code, message, { nextAction: { kind: 'refresh' }, details }),
};
