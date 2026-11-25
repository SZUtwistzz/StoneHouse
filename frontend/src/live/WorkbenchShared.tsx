import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { actionKey, ApiError, type Get, write } from './api';
import { Skeleton } from '../components/ui';
import './Workbench.css';

export type Task = Get<'/v1/tasks/{id}'>;

/** Serif page title (PR-4: no icon box). `icon` is kept for existing callers. */
export function PageTitle({ title }: { icon?: LucideIcon; title: string }) {
  return <h1 className="ui-page-title">{title}</h1>;
}

export function Filter({ active, onClick, children, title, accessibleName }: {
  active: boolean; onClick: () => void; children: ReactNode; title?: string; accessibleName?: string;
}) {
  return <button type="button" className={'filter-chip' + (active ? ' active-soft' : '')} aria-pressed={active} title={title} aria-label={accessibleName} onClick={onClick}>{children}</button>;
}

export function LoadNotice({ error, loading, reload }: { error: string | null; loading: boolean; reload: () => void }) {
  if (error) return <div role="alert" className="card-subtle">{error} <button type="button" className="btn" onClick={reload}>重新读取</button></div>;
  return loading ? <Skeleton lines={4} /> : null;
}

// Filters and the selected record survive opening a detail page, Back and refresh.
export function useListLocation() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const select = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('selected', id);
    setParams(next, { replace: true });
  };
  const filter = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('filter', value);
    next.delete('selected');
    setParams(next, { replace: true });
  };
  const open = (href: string, selected?: string) => {
    const next = new URLSearchParams(params);
    if (selected) next.set('selected', selected);
    const search = next.toString();
    navigate(href, { state: { returnTo: location.pathname + (search ? '?' + search : '') } });
  };
  return { params, select, filter, open };
}

export function useReturnTo(fallback: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const origin: unknown = location.state?.returnTo;
  return () => navigate(typeof origin === 'string' && /^\/(?!\/)/.test(origin) ? origin : fallback);
}

export function useWorkbenchAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const mounted = useRef(false);
  const attempt = useRef<{ signature: string; key: string } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function run<T>(
    signature: string, send: (key: string) => Promise<T>, accept?: (result: T) => void,
    onError?: (cause: unknown) => void,
  ) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: actionKey() };
    try {
      const result = await send(attempt.current.key);
      attempt.current = null;
      if (mounted.current) accept?.(result);
    } catch (cause) {
      // Ambiguous transport failures keep this action's key for a retry.
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.code !== 'IDEMPOTENCY_IN_PROGRESS') attempt.current = null;
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : '操作未完成，请重试');
        onError?.(cause);
      }
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { busy, error, run, clearError: () => setError('') };
}

export const fromSource = (type: 'email' | 'inbox', id: string, key: string) =>
  write<{ task: Task; created: boolean }>('POST', '/v1/tasks/from-source', { source: { type, id } }, { key });
