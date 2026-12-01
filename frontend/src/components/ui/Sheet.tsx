import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { m, useIsPresent } from 'motion/react';
import { X } from 'lucide-react';
import { IconButton } from './Controls';
import { SHORTCUT_PRIORITY, useShortcut } from '../shortcuts';
import { MotionScope, PHONE_QUERY, PRESENCE, fade, sheetBottom, sheetCentered, sheetSide, sheetStart, useMediaQuery } from './motion';

/**
 * Modal sheet: centred panel on desktop (or docked to the right edge with `placement="side"`, leaving the
 * page visible beside it), bottom sheet on phones. `placement="start"` is a drawer from the left edge on every width. Esc goes through the shortcut registry
 * (above menus, below search); focus moves in on open, stays inside with Tab, and returns to the opener on close.
 * Render it inside `<Presence>` so it can slide away before unmounting; without one it still animates in.
 */
export function Sheet({ title, onClose, children, footer, size = 'md', placement = 'center' }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; size?: 'md' | 'lg'; placement?: 'center' | 'side' | 'start';
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement | null>(null);
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);
  const present = useIsPresent();
  const phone = useMediaQuery(PHONE_QUERY);
  // While leaving, the sheet no longer owns Esc or the pointer, so the layer underneath reacts at once.
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.sheet }, () => { onClose(); }, present);

  useEffect(() => {
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('input, textarea, button');
    first?.focus();
  }, []);

  useEffect(() => {
    const back = opener.current;
    const restore = () => { if (back instanceof HTMLElement && back.isConnected) back.focus(); };
    if (!present) { restore(); return; }
    return restore;
  }, [present]);

  function trap(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || !panel.current) return;
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]'));
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return <MotionScope><m.div className={`ui-sheet-backdrop${placement === 'center' ? '' : ' ui-sheet-backdrop--' + placement}${present ? '' : ' is-leaving'}`} variants={fade} {...PRESENCE}
    onPointerDown={e => { if (present && e.target === e.currentTarget) onClose(); }}>
    <m.div ref={panel} className={`ui-sheet ui-sheet--${size}${placement === 'center' ? '' : ' ui-sheet--' + placement}`} role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={trap}
      variants={placement === 'start' ? sheetStart : phone ? sheetBottom : placement === 'side' ? sheetSide : sheetCentered} {...PRESENCE}>
      <div className="ui-sheet-head">
        <h2 id={id} className="ui-sheet-title">{title}</h2>
        <IconButton size="sm" icon={X} label="关闭" tooltip={false} onClick={onClose} />
      </div>
      <div className="ui-sheet-body">{children}</div>
      {footer && <div className="ui-sheet-foot">{footer}</div>}
    </m.div>
  </m.div></MotionScope>;
}
