import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { m } from 'motion/react';
import type { LucideIcon } from 'lucide-react';
import { MotionScope, PRESENCE, Presence, popAbove, popBelow } from './motion';

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: ReactNode;
}

/**
 * Disclosure menu: arrow keys move between items, Esc and outside clicks close it and
 * return focus to the trigger.
 */
export function Menu({ trigger, triggerLabel, items, align = 'start', placement = 'below', header, className = '' }: {
  trigger: (props: { open: boolean; toggle: () => void; id: string }) => ReactNode;
  triggerLabel?: string; items: Array<MenuItem | 'separator'>; align?: 'start' | 'end'; placement?: 'below' | 'above';
  header?: ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) window.requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', outside);
    window.requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus());
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const entries = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
    const index = entries.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); entries[(index + 1) % entries.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); entries[(index - 1 + entries.length) % entries.length]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); entries[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); entries[entries.length - 1]?.focus(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') close(false);
  }

  return <div className={`ui-menu-root${className ? ' ' + className : ''}`} ref={root}>
    {trigger({ open, toggle: () => setOpen(v => !v), id })}
    <MotionScope><Presence>{open && <m.div key="menu" className={`ui-menu ui-menu--${align} ui-menu--${placement}`} role="menu" id={id} aria-label={triggerLabel} ref={list} onKeyDown={onKeyDown}
      variants={placement === 'above' ? popAbove : popBelow} {...PRESENCE}>
      {header && <div className="ui-menu-header">{header}</div>}
      {items.map((item, i) => item === 'separator' ? <div key={`sep-${i}`} className="ui-menu-separator" role="separator" /> :
        <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
          className={`ui-menu-item${item.danger ? ' is-danger' : ''}`}
          onClick={() => { close(false); item.onSelect(); }}>
          {item.icon && <item.icon size={15} aria-hidden="true" />}
          <span className="ui-menu-item-label">{item.label}</span>
          {item.hint && <span className="ui-menu-item-hint">{item.hint}</span>}
        </button>)}
    </m.div>}</Presence></MotionScope>
  </div>;
}
