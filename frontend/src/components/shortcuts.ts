import { useEffect, useRef } from 'react';

/**
 * One window-level keydown listener for workspace shortcuts.
 *
 * ⌘K / Ctrl+K → search, ⌘J / Ctrl+J → AI panel, ⌘\ / Ctrl+\ → sidebar, Esc → topmost overlay.
 * Handlers run from the highest priority down; the first one that returns anything other
 * than `false` consumes the event. Key events fired while an IME is composing are ignored,
 * so choosing a Chinese candidate with Enter or a modifier never triggers a shortcut.
 */
export interface ShortcutSpec {
  /** `KeyboardEvent.key`, compared case-insensitively (e.g. 'k', 'j', '\\', 'Escape'). */
  key: string;
  /** Require ⌘ on macOS or Ctrl elsewhere (either is accepted). */
  mod?: boolean;
  /** Higher runs first. Overlays that sit above others should use a higher value. */
  priority?: number;
}

type Handler = (event: KeyboardEvent) => boolean | void;
interface Entry extends Required<ShortcutSpec> { handler: Handler; order: number }

const entries = new Set<Entry>();
let sequence = 0;
let installed = false;

function matches(entry: Entry, event: KeyboardEvent) {
  if (event.key.toLowerCase() !== entry.key.toLowerCase()) return false;
  const mod = event.metaKey || event.ctrlKey;
  return entry.mod ? mod && !event.altKey : !mod;
}

function dispatch(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const ordered = Array.from(entries)
    .filter(entry => matches(entry, event))
    .sort((a, b) => b.priority - a.priority || b.order - a.order);
  for (const entry of ordered) {
    if (entry.handler(event) !== false) {
      if (entry.mod) event.preventDefault();
      return;
    }
  }
}

export function registerShortcut(spec: ShortcutSpec, handler: Handler): () => void {
  const entry: Entry = { key: spec.key, mod: spec.mod ?? false, priority: spec.priority ?? 0, handler, order: ++sequence };
  entries.add(entry);
  if (!installed && typeof window !== 'undefined') {
    window.addEventListener('keydown', dispatch);
    installed = true;
  }
  return () => {
    entries.delete(entry);
    if (entries.size === 0 && installed) {
      window.removeEventListener('keydown', dispatch);
      installed = false;
    }
  };
}

/** Register a shortcut for the lifetime of a component; the latest handler is always used. */
export function useShortcut(spec: ShortcutSpec, handler: Handler, enabled = true) {
  const latest = useRef(handler);
  latest.current = handler;
  const { key, mod, priority } = spec;
  useEffect(() => {
    if (!enabled) return;
    return registerShortcut({ key, mod, priority }, event => latest.current(event));
  }, [key, mod, priority, enabled]);
}

/** Display label for a mod shortcut on the current platform. */
export function modLabel(key: string, mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
  return mac ? `⌘${key.toUpperCase()}` : `Ctrl ${key.toUpperCase()}`;
}

export const SHORTCUT_PRIORITY = { search: 30, popover: 27, sheet: 25, aiOverlay: 20, menu: 10, base: 0 } as const;
