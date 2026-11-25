import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { paths } from '../../../contracts/api-types';

export type Get<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { 'application/json': infer Data } } } }
} ? Data : never;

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

let revision = 0;
let contentRevision = 0;
let readReceiptTimer: number | undefined;
const listeners = new Set<() => void>();
const pendingReads = new Map<string, Promise<unknown>>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};
export function invalidate() {
  contentRevision++;
  if (readReceiptTimer !== undefined) window.clearTimeout(readReceiptTimer);
  readReceiptTimer = undefined;
  revision++;
  pendingReads.clear();
  listeners.forEach(notify => notify());
}

// The local acknowledgement and its SSE echo both update unread counters.
export function invalidateQqRead() {
  if (readReceiptTimer !== undefined) return;
  readReceiptTimer = window.setTimeout(() => {
    readReceiptTimer = undefined;
    revision++;
    listeners.forEach(notify => notify());
  }, 60);
}

export function actionKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

export let localSimulation = false;

async function request<T>(path: string, init: RequestInit): Promise<T> {
  if (!path.startsWith('/v1/')) throw new Error('需要同源工作台接口');
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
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
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/v1/auth/')) {
      window.dispatchEvent(new Event('stonehouse-session-expired'));
    }
    throw new ApiError(response.status, payload?.error?.message ?? '请求未完成', payload?.error?.details, payload?.error?.code);
  }
  return payload as T;
}

export const read = <T,>(path: string) => request<T>(path, { method: 'GET' });
export async function write<T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, options: { key?: string; version?: number; refresh?: boolean } = {}) {
  const headers: Record<string, string> = { 'Idempotency-Key': options.key ?? actionKey() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.version !== undefined) headers['If-Match'] = '"' + options.version + '"';
  const result = await request<T>(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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

export function useResource<T>(path: string | null, options: { freshOnly?: boolean; viewKey?: string; skipQqRead?: boolean } = {}) {
  const owner = useOwnerId();
  const epoch = useSyncExternalStore(subscribe, () => options.skipQqRead ? contentRevision : revision);
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry(n => n + 1), []);
  // Sensitive views can require a fresh snapshot after an account, permission or sync event.
  const identity = path ? JSON.stringify([owner, path, options.viewKey, options.freshOnly ? [epoch, retry] : null]) : null;
  const [state, setState] = useState<{ key: string; epoch: number; data: T | null; error: Error | null } | null>(null);
  useEffect(() => {
    if (!path || !identity) return;
    let active = true;
    const requestKey = JSON.stringify([identity, epoch, retry]);
    sharedRead<T>(requestKey, path).then(data => {
      if (active) setState({ key: identity, epoch, data, error: null });
    }, (e: Error) => {
      if (active) setState(previous => ({
        key: identity, epoch, data: previous?.key === identity && !(e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) ? previous.data : null,
        error: e,
      }));
    });
    return () => {
      active = false;
      if (options.viewKey) pendingReads.delete(requestKey);
    };
  }, [identity, path, epoch, retry, options.viewKey]);
  if (state && state.key !== identity) setState(null);
  const current = state?.key === identity ? state : null;
  return {
    data: current?.data ?? null, error: current?.error?.message ?? null,
    apiError: current?.error instanceof ApiError ? current.error : null,
    currentSnapshot: current?.epoch === epoch && !current.error, loading: !!path && !current, reload,
  };
}
