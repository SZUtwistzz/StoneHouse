/**
 * 高德地图 (AMap JS API 2.0) for the 足迹 maps.
 *
 * - The JS key is public by design and is handed to the logged-in page.
 * - The security code (安全密钥) never leaves the server: the page points
 *   AMap's `serviceHost` at this proxy, which adds `jscode` and forwards to
 *   高德's own hosts only.
 * Keys come from AMAP_JS_KEY / AMAP_JS_SECURITY_CODE and are never logged.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';

export const AMAP_SERVICE = '/v1/life/amap-service';
const SAFE_PATH = /^[A-Za-z0-9/_.-]{1,200}$/;
const ipv4 = new Agent({ connect: { family: 4, timeout: 6_000 } });
const connectionErrors = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);
const IPV4_CACHE_TTL_MS = 10 * 60_000;
const FIRST_ATTEMPT_MS = 2_500;
const ipv4PreferredUntil = new Map<string, number>();

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function isRetryableDialError(error: unknown, outerAborted: boolean): boolean {
  if (outerAborted) return false;
  if (error instanceof DOMException && error.name === 'TimeoutError') return true;
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  const cause = error instanceof TypeError ? error.cause : null;
  if (cause instanceof Error && 'code' in cause && connectionErrors.has(String(cause.code))) return true;
  return false;
}

export async function fetchAmap(url: URL, options: { signal: AbortSignal }, firstAttemptMs = FIRST_ATTEMPT_MS) {
  const host = url.hostname;
  const now = Date.now();
  if (!isLoopbackHost(host) && (ipv4PreferredUntil.get(host) ?? 0) > now) {
    return undiciFetch(url, { ...options, dispatcher: ipv4 });
  }
  const firstAttempt = new AbortController();
  const headerDeadline = setTimeout(() => {
    firstAttempt.abort(new DOMException('AMap response headers timed out', 'TimeoutError'));
  }, firstAttemptMs).unref();
  const initialSignal = AbortSignal.any([options.signal, firstAttempt.signal]);
  try {
    return await fetch(url, { ...options, signal: initialSignal });
  } catch (error) {
    if (!isRetryableDialError(error, options.signal.aborted)) throw error;
    if (!isLoopbackHost(host)) ipv4PreferredUntil.set(host, Date.now() + IPV4_CACHE_TTL_MS);
    // A blackholed IPv6 route can burn undici's entire 10s connect timeout and race the outer deadline.
    // Fail fast on the dual-stack attempt and retry over IPv4 with the remaining deadline.
    return undiciFetch(url, { ...options, dispatcher: ipv4 });
  } finally {
    clearTimeout(headerDeadline);
  }
}

/** Which 高德 host serves a proxied path (from 高德's own serviceHost guide). */
export function upstreamFor(path: string): string | null {
  if (!SAFE_PATH.test(path) || path.includes('..')) return null;
  if (path.startsWith('v4/map/styles')) return `https://webapi.amap.com/${path}`;
  if (path.startsWith('v3/vectormap')) return `https://fmap01.amap.com/${path}`;
  return `https://restapi.amap.com/${path}`;
}

export function registerAmapRoutes(app: FastifyInstance, _ctx: AppContext, fetcher = fetchAmap): void {
  // The SDK loads its initialization callback as a classic script. The opaque frame asks its
  // signed-in parent to make this single request through the existing private signing proxy.
  app.get('/_AMapService/v3/log/init', { schema: { hide: true } }, (_req, reply) =>
    reply.header('access-control-allow-origin', '*').header('cache-control', 'no-store').type('application/javascript')
      .send("if (self.origin === 'null' && document.currentScript) window.dispatchEvent(new CustomEvent('stonehouse-map-init', { detail: document.currentScript.src }));"),
  );
  app.withTypeProvider<ZodTypeProvider>().get('/v1/life/map', {
    schema: {
      tags: ['life'],
      summary: '足迹地图配置：有高德 Key 时用高德标准底图，否则只画路线',
      response: {
        200: z.object({
          provider: z.enum(['amap', 'none']),
          key: z.string().nullable(),
          serviceHost: z.string(),
          style: z.string(),
        }),
        ...errorResponses,
      },
    },
    handler: async (_req, reply) => {
      reply.header('cache-control', 'private, no-store');
      const key = process.env.AMAP_JS_KEY ?? null;
      const ready = !!key && !!process.env.AMAP_JS_SECURITY_CODE;
      return { provider: ready ? ('amap' as const) : ('none' as const), key: ready ? key : null, serviceHost: AMAP_SERVICE, style: 'amap://styles/normal' };
    },
  });

  app.route<{ Params: { '*': string } }>({
    method: 'GET',
    url: `${AMAP_SERVICE}/*`,
    schema: { hide: true },
    handler: async (req, reply) => {
      const code = process.env.AMAP_JS_SECURITY_CODE;
      const target = upstreamFor(req.params['*'] ?? '');
      if (!code || !target) return reply.status(404).send();
      const query = req.raw.url?.split('?')[1] ?? '';
      const url = new URL(target);
      url.search = query;
      url.searchParams.set('jscode', code);
      const res = await fetcher(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res) return reply.status(502).send();
      const body = Buffer.from(await res.arrayBuffer());
      return reply
        .status(res.status)
        .header('content-type', res.headers.get('content-type') ?? 'application/octet-stream')
        .header('cache-control', 'private, max-age=300')
        .send(body);
    },
  });
}
