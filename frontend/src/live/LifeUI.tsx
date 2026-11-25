import { actionKey, write } from './api';
import { useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PageHeader, Skeleton } from '../components/ui';
import './Life.css';

/** Page heading for life / assets / homelab pages: wraps PageHeader (no icon box). `icon` kept for callers. */
export function Heading({ title, detail, children }: {
  title: string; icon?: LucideIcon; detail?: ReactNode; children?: ReactNode;
}) {
  return <PageHeader title={title} subtitle={detail} actions={children} />;
}

export function ActionLink({ to, children, primary = false }: { to: string; children: ReactNode; primary?: boolean }) {
  return <Link className={primary ? 'btn btn-primary' : 'btn'} to={to}>{children}</Link>;
}

export function Result<T>({ resource, children }: {
  resource: { data: T | null; error: string | null; reload: () => void }; children: (value: T) => ReactNode;
}) {
  return <>{resource.error && <div className="card-subtle" role="alert">{resource.error} <button type="button" className="btn" onClick={resource.reload}>重新读取</button></div>}
    {resource.data ? children(resource.data) : !resource.error && <Skeleton lines={4} />}</>;
}

export function Field({ title, children }: { title: string; children: ReactNode }) {
  return <label className="field"><span className="field-label">{title}</span>{children}</label>;
}

export function useSubmit() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : '保存失败，请重试'); }
    finally { locked.current = false; setBusy(false); }
  }
  return { run, busy, error };
}

export function ErrorText({ text }: { text: string }) {
  return text ? <p role="alert" className="records-error">{text}</p> : null;
}

/** Retain a create request's identity across ambiguous failures and explicit retries. */
export function useCreate() {
  const last = useRef<{ signature: string; key: string } | null>(null);
  return async function create<T>(path: string, body: unknown): Promise<T> {
    const signature = JSON.stringify([path, body]);
    if (last.current?.signature !== signature) last.current = { signature, key: actionKey() };
    const value = await write<T>('POST', path, body, { key: last.current.key });
    last.current = null;
    return value;
  };
}
