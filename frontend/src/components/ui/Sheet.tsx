import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './Controls';
import { SHORTCUT_PRIORITY, useShortcut } from '../shortcuts';

/**
 * Modal sheet: centred panel on desktop (or docked to the right edge with `placement="side"`, leaving the
 * page visible beside it), bottom sheet on phones. Esc goes through the shortcut registry
 * (above menus, below search); focus moves in on open, stays inside with Tab, and returns to the opener on close.
 */
export function Sheet({ title, onClose, children, footer, size = 'md', placement = 'center' }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; size?: 'md' | 'lg'; placement?: 'center' | 'side';
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement | null>(null);
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.sheet }, () => { onClose(); });

  useEffect(() => {
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('input, textarea, button');
    first?.focus();
    const back = opener.current;
    return () => { if (back instanceof HTMLElement && back.isConnected) back.focus(); };
  }, []);

  function trap(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || !panel.current) return;
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]'));
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return <div className={'ui-sheet-backdrop' + (placement === 'side' ? ' ui-sheet-backdrop--side' : '')} onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={panel} className={`ui-sheet ui-sheet--${size}${placement === 'side' ? ' ui-sheet--side' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={trap}>
      <div className="ui-sheet-head">
        <h2 id={id} className="ui-sheet-title">{title}</h2>
        <IconButton size="sm" icon={X} label="关闭" tooltip={false} onClick={onClose} />
      </div>
      <div className="ui-sheet-body">{children}</div>
      {footer && <div className="ui-sheet-foot">{footer}</div>}
    </div>
  </div>;
}
