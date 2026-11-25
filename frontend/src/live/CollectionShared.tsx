import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { actionKey, ApiError, type Get } from './api';

export type Collection = Get<'/v1/collections/{id}'>;
export type CollectionList = Get<'/v1/collections'>;
export type Category = Get<'/v1/collections/categories'>['items'][number];
export type Project = Get<'/v1/portfolio/{id}'>;

export const collectionPath = (id: string) => '/v1/collections/' + encodeURIComponent(id);
export const projectPath = (id: string) => '/v1/portfolio/' + encodeURIComponent(id);

export function useCollectionOrigin() {
  const { state } = useLocation();
  const list = state?.list;
  return typeof list === 'string' && (list === '/collection' || list.startsWith('/collection?'))
    ? list : '/collection';
}

export function BackLink({ to, children, state }: { to: string; children: ReactNode; state?: object }) {
  return <Link to={to} state={state} className="link-muted"><ArrowLeft size={15} />{children}</Link>;
}

export function SourceBackLink({ fallback, children }: { fallback: string; children: ReactNode }) {
  const { state } = useLocation();
  const origin = state?.returnTo;
  if (typeof origin === 'string' && /^\/(search|inbox|today)(?:\?|$)/.test(origin)) {
    const label = origin.startsWith('/search') ? '返回搜索' : origin.startsWith('/inbox') ? '返回收件箱' : '返回今天';
    return <BackLink to={origin}>{label}</BackLink>;
  }
  return <BackLink to={fallback} state={state}>{children}</BackLink>;
}

export function SourceLink({ url, children }: { url?: string | null; children: ReactNode }) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return <a className="btn btn-sm" href={url} target="_blank" rel="noreferrer"><ExternalLink size={14} />{children}</a>;
}

export function ResourceStatus({ error, reload }: { error: string | null; reload: () => void }) {
  return error
    ? <div className="card-subtle" role="alert">{error} <button className="btn btn-sm" onClick={reload}>重新加载</button></div>
    : <p role="status">正在读取…</p>;
}

export function useMutation<T = never>() {
  const [conflict, setConflict] = useState<T | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) {
      if (e instanceof ApiError && e.status === 412 && e.details && typeof e.details === 'object' && 'current' in e.details) {
        setConflict(e.details.current as T);
      }
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    }
    finally { busyRef.current = false; setBusy(false); }
  }
  return { busy, error, run, conflict, clearConflict: () => { setError(''); setConflict(null); } };
}

export function useRequestKey() {
  const previous = useRef<{ signature: string; key: string } | null>(null);
  return (body: unknown) => {
    const signature = JSON.stringify(body);
    if (previous.current?.signature !== signature) {
      previous.current = { signature, key: actionKey() };
    }
    return previous.current.key;
  };
}

export function TopicPicker({ categories, selected, toggle, labelFor }: {
  categories: Category[]; selected: string[]; toggle: (name: string) => void; labelFor?: (name: string) => string;
}) {
  return <div className="filter-bar">{categories.map(({ id, name }) =>
    <button key={id} type="button" className={'filter-chip' + (selected.includes(name) ? ' active' : '')}
      aria-label={labelFor ? labelFor(name) : undefined}
      aria-pressed={selected.includes(name)} onClick={() => toggle(name)}>{name}</button>)}</div>;
}
