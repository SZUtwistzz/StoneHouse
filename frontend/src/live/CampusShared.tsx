import { useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { ApiError } from './api';
import { toBeijingParts } from '../utils/dateTime';
import { PageHeader, Skeleton } from '../components/ui';
import './Campus.css';

/** Page header for campus/search pages; wraps PageHeader (no icon box). `icon` is kept for callers. */
export function CampusHeader({ title, subtitle, children }: { title: string; icon?: LucideIcon; subtitle?: ReactNode; children?: ReactNode }) {
  return <PageHeader title={title} subtitle={subtitle} actions={children} />;
}

/** Loading → skeleton (keeps a readable status); failure → one line plus retry. */
export function CampusPending({ error, reload }: { error: string | null; reload: () => void }) {
  if (!error) return <Skeleton lines={3} />;
  return <div className="card-subtle campus-panel" role="alert">
    {error} <button className="btn" onClick={reload}>重新读取</button>
  </div>;
}

export function useCampusAction(reload?: () => void) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  async function run(action: () => Promise<void>, message = '') {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setNotice('');
    try {
      await action();
      setNotice(message);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '请求失败，请重试');
      if (err instanceof ApiError && err.status === 412) reload?.();
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { run, pending, notice };
}

export function CampusBack({ fallback, children }: { fallback: string; children: ReactNode }) {
  const location = useLocation();
  const origin = location.state?.returnTo;
  const path = typeof origin === 'string' && /^\/(?!\/)/.test(origin) ? origin : fallback;
  const name = path.split('?')[0];
  const label = name === '/today' ? '返回今天' : name === '/search' ? '返回搜索' : name.startsWith('/courses/') ? '返回课程详情' : name.startsWith('/timetable/') ? '返回课表' : children;
  return <Link className="link-muted campus-back" to={path}>← {label}</Link>;
}

export function beijingTime(value?: string | null) {
  return toBeijingParts(value)?.displayFull ?? '尚无记录';
}
