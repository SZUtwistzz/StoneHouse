import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ExternalLink, type LucideIcon } from 'lucide-react';
import { toBeijingParts } from '../../utils/dateTime';

/** "刚刚 / 3 分钟前 / 2 小时前 / 昨天 21:10 / 11 月 18 日" in Beijing time. Display-only formatting. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  const parts = toBeijingParts(iso);
  if (!parts || !iso) return '';
  const diff = Math.round((now - new Date(iso).getTime()) / 60000);
  if (diff >= 0 && diff < 1) return '刚刚';
  if (diff >= 0 && diff < 60) return `${diff} 分钟前`;
  const today = toBeijingParts(new Date(now).toISOString());
  if (today && today.dateKey === parts.dateKey) return diff >= 0 ? `${Math.floor(diff / 60)} 小时前` : `今天 ${parts.hhmm}`;
  const yesterday = toBeijingParts(new Date(now - 86400000).toISOString());
  if (yesterday && yesterday.dateKey === parts.dateKey) return `昨天 ${parts.hhmm}`;
  return `${parts.month} 月 ${parts.day} 日`;
}

/**
 * L-源 layer (plan §6.3): a quiet "source · relative time" line. Details (full time, permission,
 * cache, open in original app) live in a popover. An `issue` is always shown inline as one line.
 */
export function SourceLine({ source, icon: Icon, updatedAt, updatedLabel, permission, cached, openHref, openLabel = '在原应用中打开', issue, extra }: {
  source: string; icon?: LucideIcon; updatedAt?: string | null; updatedLabel?: string; permission?: string;
  cached?: boolean; openHref?: string | null; openLabel?: string; issue?: ReactNode; extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  // Prefer a relative time from the ISO value; otherwise show the backend's own label as-is.
  const relative = relativeTime(updatedAt) || updatedLabel || '';
  const full = updatedLabel ?? toBeijingParts(updatedAt)?.displayFull;

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  const hover = (next: boolean) => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setOpen(next), next ? 260 : 160);
  };

  return <span className={`ui-source${issue ? ' has-issue' : ''}`} ref={root}
    onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}
    onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
    <button type="button" className="ui-source-trigger" aria-expanded={open} aria-controls={id}
      aria-label={`来源详情：${source}${relative ? ' · ' + relative : ''}`} onClick={() => setOpen(v => !v)}>
      {Icon && <Icon size={13} aria-hidden="true" />}
      <span>{source}</span>
      {relative && <span className="ui-source-time">· {relative}</span>}
    </button>
    {issue && <span className="ui-source-issue"><AlertCircle size={13} aria-hidden="true" />{issue}</span>}
    {open && <span className="ui-source-pop" id={id} role="dialog" aria-label="来源详情">
      <span className="ui-source-pop-row"><span>来源</span><strong>{source}</strong></span>
      {full && <span className="ui-source-pop-row"><span>更新</span><strong>{full}</strong></span>}
      {permission && <span className="ui-source-pop-row"><span>权限</span><strong>{permission}</strong></span>}
      {cached !== undefined && <span className="ui-source-pop-row"><span>内容</span><strong>{cached ? '上次保存的内容' : '最新'}</strong></span>}
      {extra}
      {openHref && <a className="ui-source-pop-link" href={openHref} target="_blank" rel="noreferrer">{openLabel}<ExternalLink size={12} aria-hidden="true" /></a>}
    </span>}
  </span>;
}
