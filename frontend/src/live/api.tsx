import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { paths } from '../../../contracts/api-types';

export type Get<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { 'application/json': infer Data } } } }
} ? Data : never;

export type ResourceDomain =
  | 'today'
  | 'inbox'
  | 'messaging'
  | 'mail'
  | 'campus'
  | 'calendar'
  | 'tasks'
  | 'collections'
  | 'portfolio'
  | 'life'
  | 'ledger'
  | 'homelab'
  | 'homelab_events'
  | 'settings'
  | 'connections'
  | 'ai'
  | 'assistant'
  | 'chrome'
  | 'search'
  | 'other';

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown, public code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

const scope = createContext<{ ownerId: string; localSimulation: boolean } | null>(null);
export const LiveContext = scope.Provider;
export const RecentChatImages = createContext<Map<string, number> | null>(null);
export const useLive = () => useContext(scope) !== null;
export const useOwnerId = () => useContext(scope)?.ownerId ?? '';
export const useLocalSimulation = () => useContext(scope)?.localSimulation ?? false;

const MAX_CACHE_ENTRIES = 64;

interface CacheEntry {
  data: unknown;
  epoch: number;
}

let globalRevision = 0;
let qqReadRevision = 0;
let readReceiptTimer: number | undefined;
const domainRevisions = new Map<ResourceDomain, number>();
const listeners = new Set<() => void>();
const pendingReads = new Map<string, Promise<unknown>>();
/** Pure in-memory SWR cache (never written to disk/storage; cleared on sign-out/expiry). */
const resourceCache = new Map<string, CacheEntry>();

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};

export function domainsForPath(path: string): ResourceDomain[] {
  const pathname = path.split('?')[0] ?? path;
  if (pathname === '/v1/today') return ['today', 'campus', 'calendar', 'tasks', 'messaging', 'ledger'];
  if (pathname.startsWith('/v1/calendar')) return ['calendar', 'campus', 'tasks'];
  if (pathname === '/v1/workbench/chrome') return ['chrome', 'inbox', 'messaging', 'homelab_events', 'settings', 'ai'];
  if (pathname.startsWith('/v1/inbox')) return ['inbox', 'mail', 'messaging'];
  if (pathname.startsWith('/v1/conversations') || pathname.startsWith('/v1/messages') || pathname.startsWith('/v1/chat/')) return ['messaging'];
  if (pathname.startsWith('/v1/mail')) return ['mail'];
  if (pathname.startsWith('/v1/campus/')) return ['campus'];
  if (pathname.startsWith('/v1/tasks')) return ['tasks'];
  if (pathname.startsWith('/v1/collections')) return ['collections'];
  if (pathname.startsWith('/v1/portfolio')) return ['portfolio'];
  if (pathname.startsWith('/v1/life/') || pathname.startsWith('/v1/journal') || pathname.startsWith('/v1/footprints') || pathname.startsWith('/v1/health')) return ['life'];
  if (pathname.startsWith('/v1/ledger') || pathname.startsWith('/v1/finance') || pathname.startsWith('/v1/subscriptions')) return ['ledger'];
  if (pathname.startsWith('/v1/homelab/events')) return ['homelab_events', 'homelab'];
  if (pathname.startsWith('/v1/homelab/')) return ['homelab'];
  if (pathname.startsWith('/v1/settings')) return ['settings'];
  if (pathname === '/v1/bridge/edges') return ['connections'];
  if (pathname.startsWith('/v1/connections')) return ['connections', 'campus', 'mail', 'messaging', 'collections', 'portfolio', 'ledger'];
  if (pathname.startsWith('/v1/assistant/')) return ['assistant'];
  if (pathname.startsWith('/v1/ai/')) return ['ai', 'settings'];
  if (pathname.startsWith('/v1/search')) return ['search'];
  return ['other'];
}

function epochFor(domains: ResourceDomain[], skipQqRead: boolean): number {
  let sum = globalRevision;
  for (const domain of domains) sum += domainRevisions.get(domain) ?? 0;
  if (!skipQqRead && (domains.includes('messaging') || domains.includes('chrome'))) sum += qqReadRevision;
  return sum;
}

function cacheGet<T>(key: string): CacheEntry & { data: T } | undefined {
  const entry = resourceCache.get(key);
  if (!entry) return undefined;
  resourceCache.delete(key);
  resourceCache.set(key, entry);
  return entry as CacheEntry & { data: T };
}

function cacheSet(key: string, entry: CacheEntry) {
  resourceCache.delete(key);
  resourceCache.set(key, entry);
  while (resourceCache.size > MAX_CACHE_ENTRIES) {
    const oldest = resourceCache.keys().next().value;
    if (oldest !== undefined) resourceCache.delete(oldest);
    else break;
  }
}

export function clearResourceCache() {
  resourceCache.clear();
  pendingReads.clear();
}

export function invalidate(domains?: ResourceDomain | ResourceDomain[]) {
  if (domains === undefined) {
    if (readReceiptTimer !== undefined) window.clearTimeout(readReceiptTimer);
    readReceiptTimer = undefined;
    globalRevision++;
    pendingReads.clear();
  } else {
    const list = Array.isArray(domains) ? domains : [domains];
    if (!list.length) return;
    for (const domain of list) {
      domainRevisions.set(domain, (domainRevisions.get(domain) ?? 0) + 1);
    }
    if (list.includes('messaging')) {
      if (readReceiptTimer !== undefined) window.clearTimeout(readReceiptTimer);
      readReceiptTimer = undefined;
    }
    for (const key of [...pendingReads.keys()]) {
      const pendingDomains = domainsForPath(key.split('\u0000')[1] ?? '');
      if (pendingDomains.some(d => list.includes(d))) pendingReads.delete(key);
    }
  }
  listeners.forEach(notify => notify());
}

// The local acknowledgement and its SSE echo both update unread counters.
export function invalidateQqRead() {
  if (readReceiptTimer !== undefined) return;
  readReceiptTimer = window.setTimeout(() => {
    readReceiptTimer = undefined;
    qqReadRevision++;
    listeners.forEach(notify => notify());
  }, 60);
}

export function actionKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

export let localSimulation = false;

export function apiResponseError(path: string, status: number, error?: { code?: string; message?: string; details?: unknown }) {
  if (status === 401 && !path.startsWith('/v1/auth/')) {
    clearResourceCache();
    window.dispatchEvent(new Event('stonehouse-session-expired'));
  }
  return new ApiError(status, error?.message ?? '请求未完成', error?.details, error?.code);
}

// theme-init.js starts the session check while this bundle downloads; the first check adopts it.
function takeEarlySession(): Promise<Response> | undefined {
  const boot = window as { stonehouseSession?: Promise<Response> };
  const early = boot.stonehouseSession;
  delete boot.stonehouseSession;
  return early;
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  if (!path.startsWith('/v1/')) throw new Error('需要同源工作台接口');
  let response: Response;
  try {
    response = await ((path === '/v1/auth/session' && init.method === 'GET' ? takeEarlySession() : undefined)
      ?? fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init }));
  } catch {
    init.signal?.throwIfAborted();
    throw new ApiError(0, '网络中断，请恢复连接后重试。');
  }
  if (path === '/v1/auth/session') localSimulation = response.headers.get('x-stonehouse-mode') === 'local-simulation';
  if (response.status === 204) return undefined as T;
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(response.status, '工作台接口没有返回有效数据，请检查本地服务。');
  }
  if (!response.ok) throw apiResponseError(path, response.status, payload?.error);
  return payload as T;
}

export const read = <T,>(path: string) => request<T>(path, { method: 'GET' });
export async function write<T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, options: { key?: string; version?: number; refresh?: boolean; referrerPolicy?: ReferrerPolicy; signal?: AbortSignal } = {}) {
  const headers: Record<string, string> = { 'Idempotency-Key': options.key ?? actionKey() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.version !== undefined) headers['If-Match'] = '"' + options.version + '"';
  const result = await request<T>(path, { method, headers, signal: options.signal, referrerPolicy: options.referrerPolicy, body: body === undefined ? undefined : JSON.stringify(body) });
  if (options.refresh !== false) invalidate();
  return result;
}

function sharedRead<T>(key: string, path: string) {
  const existing = pendingReads.get(key);
  if (existing) return existing as Promise<T>;
  const pending = read<T>(path).finally(() => {
    if (pendingReads.get(key) === pending) pendingReads.delete(key);
  });
  pendingReads.set(key, pending);
  return pending;
}

/** Callers asking for the same path while a read is in flight share that one request. */
export const readShared = <T,>(path: string) => sharedRead<T>(`\u0000${path}`, path);

/**
 * Best-effort silent cache primer used during the brief login unlock beat so the first workspace frame
 * renders real data with zero skeleton flash. Never dispatches `stonehouse-session-expired` on non-200.
 */
export async function prefetchResource(ownerId: string, path: string): Promise<void> {
  if (!ownerId || !path.startsWith('/v1/') || typeof fetch !== 'function') return;
  const cacheKey = JSON.stringify([ownerId, path]);
  if (cacheGet(cacheKey)) return;
  const epoch = epochFor(domainsForPath(path), false);
  try {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    cacheSet(cacheKey, { data, epoch });
  } catch { /* silent best-effort prefetch */ }
}

export function useResource<T>(path: string | null, options: { freshOnly?: boolean; viewKey?: string; skipQqRead?: boolean } = {}) {
  const owner = useOwnerId();
  const domains = path ? domainsForPath(path) : [];
  const skipQqRead = !!options.skipQqRead;
  const epoch = useSyncExternalStore(subscribe, () => path ? epochFor(domains, skipQqRead) : 0);
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry(n => n + 1), []);
  // Sensitive views can require a fresh snapshot after an account, permission or sync event.
  const canCache = !!path && !options.freshOnly && !options.viewKey;
  const cacheKey = canCache ? JSON.stringify([owner, path]) : null;
  const identity = path ? JSON.stringify([owner, path, options.viewKey, options.freshOnly ? [epoch, retry] : null]) : null;
  const [state, setState] = useState<{ key: string; epoch: number; data: T | null; error: Error | null } | null>(() => {
    if (!cacheKey || !identity) return null;
    const hit = cacheGet<T>(cacheKey);
    return hit ? { key: identity, epoch: hit.epoch, data: hit.data, error: null } : null;
  });

  useEffect(() => {
    if (!path || !identity) return;
    let active = true;
    const requestKey = `${identity}\u0000${path}\u0000${epoch}\u0000${retry}`;
    sharedRead<T>(requestKey, path).then(data => {
      if (cacheKey) cacheSet(cacheKey, { data, epoch });
      if (active) setState({ key: identity, epoch, data, error: null });
    }, (e: Error) => {
      const hardClear = e instanceof ApiError && [401, 403, 404, 410].includes(e.status);
      if (hardClear && cacheKey) resourceCache.delete(cacheKey);
      if (active) setState(previous => {
        const cachedData = !hardClear && cacheKey ? cacheGet<T>(cacheKey)?.data ?? null : null;
        const retained = previous?.key === identity && !hardClear ? previous.data : cachedData;
        return { key: identity, epoch, data: retained, error: e };
      });
    });
    return () => {
      active = false;
      if (options.viewKey) pendingReads.delete(requestKey);
    };
  }, [identity, cacheKey, path, epoch, retry, options.viewKey]);

  if (state && state.key !== identity) {
    const hit = cacheKey ? cacheGet<T>(cacheKey) : undefined;
    setState(hit && identity ? { key: identity, epoch: hit.epoch, data: hit.data, error: null } : null);
  }
  const current = state?.key === identity
    ? state
    : (cacheKey && identity ? (() => {
        const hit = cacheGet<T>(cacheKey);
        return hit ? { key: identity, epoch: hit.epoch, data: hit.data, error: null } : null;
      })() : null);

  return {
    data: current?.data ?? null,
    error: current?.error?.message ?? null,
    apiError: current?.error instanceof ApiError ? current.error : null,
    currentSnapshot: current?.epoch === epoch && !current.error,
    loading: !!path && !current,
    reload,
  };
}
