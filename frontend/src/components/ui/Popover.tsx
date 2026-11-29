import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { m, useDragControls, useIsPresent, type PanInfo } from 'motion/react';
import { SHORTCUT_PRIORITY, useShortcut } from '../shortcuts';
import { MotionScope, PHONE_QUERY, PRESENCE, Presence, fade, popAbove, popBelow, sheetBottom, useMediaQuery } from './motion';

export interface PopoverProps {
  open: boolean;
  /** The element the panel hangs from; also counts as "inside" for outside clicks. */
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Accessible name; also the drawer heading on phones. */
  label: string;
  children: ReactNode;
  id?: string;
  /** 'none' when the panel only wraps a list that carries its own role and name (a combobox's listbox). */
  role?: 'dialog' | 'none';
  className?: string;
  /** Move focus into the panel on open (dialogs). Comboboxes keep focus in their input. */
  focusInside?: boolean;
  /** Be at least as wide as the anchor (dropdown lists under a field). */
  matchWidth?: boolean;
}

/**
 * Floating panel for pickers. Desktop: anchored under its trigger (flips above when there is no room),
 * portalled into the open sheet or the page so scrolling containers never clip it.
 * Phone: a bottom drawer that can be pulled down to close. Esc closes it before any sheet underneath.
 */
export function Popover(props: PopoverProps) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (props.open) setHost(props.anchor.current?.closest<HTMLElement>('.ui-sheet') ?? document.body);
  }, [props.open, props.anchor]);
  if (!host) return null;
  return createPortal(<MotionScope><Presence>{props.open && <Panel key="pop" {...props} />}</Presence></MotionScope>, host);
}

function Panel({ anchor, onClose, label, children, id, role = 'dialog', className = '', focusInside = true, matchWidth = false }: PopoverProps) {
  const phone = useMediaQuery(PHONE_QUERY);
  const present = useIsPresent();
  const panel = useRef<HTMLDivElement | null>(null);
  const [above, setAbove] = useState(false);
  const drag = useDragControls();
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.popover }, () => { onClose(); }, present);

  // Anchor the desktop panel to its trigger and follow it through scrolls and resizes.
  useLayoutEffect(() => {
    if (phone) return;
    const place = () => {
      const el = panel.current; const a = anchor.current;
      if (!el || !a) return;
      const r = a.getBoundingClientRect();
      if (matchWidth) el.style.minWidth = `${Math.round(r.width)}px`;
      const h = el.offsetHeight; const w = el.offsetWidth;
      const below = window.innerHeight - r.bottom - 8;
      const flip = h > below && r.top - 8 > below;
      setAbove(flip);
      el.style.left = `${Math.round(Math.min(Math.max(8, r.left), window.innerWidth - w - 8))}px`;
      el.style.top = `${Math.round(flip ? r.top - h - 6 : r.bottom + 6)}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [phone, anchor, matchWidth]);

  // Outside presses close the desktop panel; the drawer has its own backdrop.
  useEffect(() => {
    if (phone || !present) return;
    const outside = (event: PointerEvent) => {
      // The event path is fixed at dispatch, so a press stays "inside" even if what was pressed re-renders away.
      const path = event.composedPath();
      const inside = (el: Element | null) => !!el && path.includes(el);
      if (!inside(panel.current) && !inside(anchor.current)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [phone, present, anchor, onClose]);

  useEffect(() => {
    if (!focusInside) return;
    const el = panel.current;
    requestAnimationFrame(() => (el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('button:not(:disabled), input'))?.focus());
  }, [focusInside]);

  // Leaving: if focus was inside, hand it back to the trigger.
  useEffect(() => {
    if (present) return;
    if (panel.current?.contains(document.activeElement)) {
      const a = anchor.current;
      (a?.matches('button, input') ? a : a?.querySelector<HTMLElement>('button, input'))?.focus();
    }
  }, [present, anchor]);

  // Close when focus has really moved to something else on the page (Tab away, a click elsewhere).
  // Decided a frame later from where focus actually landed: Safari reports focus changes inside the
  // panel differently (clicked buttons take no focus, a re-rendered day drops focus), which must not close it.
  const leaveOnBlur = (event: React.FocusEvent) => {
    if (phone) return;
    const next = event.relatedTarget as Node | null;
    if (next && (panel.current?.contains(next) || anchor.current?.contains(next))) return;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !panel.current) return;
      if (!panel.current.contains(now) && !anchor.current?.contains(now)) onClose();
    });
  };

  if (phone) {
    const release = (_: unknown, info: PanInfo) => { if (info.offset.y > 80 || info.velocity.y > 450) onClose(); };
    return <>
      <m.div className="ui-popover-backdrop" variants={fade} {...PRESENCE} onPointerDown={() => { if (present) onClose(); }} />
      <m.div ref={panel} className={`ui-drawer ${className}`} role={role} aria-label={label} id={id} variants={sheetBottom} {...PRESENCE}
        drag="y" dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.7 }} onDragEnd={release}>
        <div className="ui-drawer-grip" onPointerDown={e => drag.start(e)}>
          <span className="ui-drawer-handle" aria-hidden="true" />
          <span className="ui-drawer-title">{label}</span>
        </div>
        <div className="ui-drawer-body">{children}</div>
      </m.div>
    </>;
  }

  return <m.div ref={panel} className={`ui-popover ${className}`} role={role === 'none' ? 'presentation' : role} aria-label={role === 'none' ? undefined : label} id={id}
    variants={above ? popAbove : popBelow} {...PRESENCE} onBlur={leaveOnBlur}>
    {children}
  </m.div>;
}
