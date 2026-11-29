import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { SHORTCUT_PRIORITY, useShortcut } from './shortcuts';
import { Kbd } from './ui';

/**
 * Shell-level state for the AI assistant (plan §5.3–5.4). The shell owns the entry points and the
 * panel slot; the live assistant registers itself as available and renders the panel.
 */
export type AssistantMode = 'docked' | 'overlay' | 'sheet';

export const ASSISTANT_OPEN_KEY = 'stonehouse.ui.assistant.open';
export const ASSISTANT_WIDTH_KEY = 'stonehouse.ui.assistant.width';
export const PANEL_MIN = 360;
export const PANEL_MAX = 560;
const PANEL_DEFAULT = 400;
const SIDEBAR = 248;
const MESSAGES_MIN_MAIN = 720;

interface AssistantState {
  available: boolean;
  setAvailable: (available: boolean) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Toggle from a control; remembers it so focus can return there on close. */
  toggle: (trigger?: HTMLElement | null) => void;
  close: () => void;
  /** Open the panel and send `text` as a question (from search, page actions). */
  ask: (text: string, contextLabel?: string) => void;
  pending: { id: number; text: string; contextLabel?: string } | null;
  takePending: (id: number) => void;
  delegationDraft: string;
  setDelegationDraft: (text: string) => void;
  mode: AssistantMode;
  width: number;
  setWidth: (width: number) => void;
  pageLabel: string;
}

const Ctx = createContext<AssistantState | null>(null);
export const useAssistant = () => useContext(Ctx);

/** The visible entry button (topbar on desktop, header icon on phones). */
function visibleTrigger() {
  const all = Array.from(document.querySelectorAll<HTMLElement>('[data-assistant-trigger]'));
  return all.find(el => el.offsetParent !== null) ?? all[0] ?? null;
}

function readNumber(key: string, fallback: number) {
  try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : fallback; } catch { return fallback; }
}
function readFlag(key: string) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* preference only */ }
}

function useViewportWidth() {
  const [width, setWidth] = useState(() => typeof window === 'undefined' ? 1440 : window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}

export function AssistantProvider({ children, pathname, pageLabel }: { children: ReactNode; pathname: string; pageLabel: string }) {
  const [available, setAvailable] = useState(false);
  const [open, setOpenState] = useState(() => readFlag(ASSISTANT_OPEN_KEY));
  const [width, setWidthState] = useState(() => Math.min(PANEL_MAX, Math.max(PANEL_MIN, readNumber(ASSISTANT_WIDTH_KEY, PANEL_DEFAULT))));
  const [delegationDraft, setDelegationDraft] = useState('');
  const [pending, setPending] = useState<AssistantState['pending']>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const viewport = useViewportWidth();

  // Docked beside the content only where the main area stays usable; otherwise overlay or a sheet.
  const mode: AssistantMode = viewport < 900 ? 'sheet'
    : viewport < 1180 ? 'overlay'
    : pathname.startsWith('/messages') && viewport - SIDEBAR - width < MESSAGES_MIN_MAIN ? 'overlay'
    : 'docked';

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    store(ASSISTANT_OPEN_KEY, next ? '1' : '0');
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    const back = trigger.current;
    window.requestAnimationFrame(() => {
      const target = back && back.isConnected && back.offsetParent !== null ? back : visibleTrigger() ?? back;
      target?.focus();
    });
  }, [setOpen]);
  const toggle = useCallback((from?: HTMLElement | null) => {
    if (open) { close(); return; }
    trigger.current = from ?? (document.activeElement as HTMLElement | null);
    setOpen(true);
  }, [open, close, setOpen]);
  const ask = useCallback((text: string, contextLabel?: string) => {
    if (!text.trim()) return;
    trigger.current = visibleTrigger();
    setPending({ id: Date.now(), text: text.trim(), contextLabel });
    setOpen(true);
  }, [setOpen]);
  const takePending = useCallback((id: number) => setPending(p => (p?.id === id ? null : p)), []);
  const setWidth = useCallback((next: number) => {
    const clamped = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, next)));
    setWidthState(clamped);
    store(ASSISTANT_WIDTH_KEY, String(clamped));
  }, []);

  useShortcut({ key: 'j', mod: true, priority: SHORTCUT_PRIORITY.base }, () => { toggle(); }, available);
  // In overlay and sheet modes Esc closes from anywhere; when docked the panel handles Esc itself.
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.aiOverlay }, () => {
    if (!open || mode === 'docked') return false;
    close();
  }, available);

  const value = useMemo<AssistantState>(() => ({
    available, setAvailable, open: available && open, setOpen, toggle, close, ask, pending, takePending, delegationDraft, setDelegationDraft, mode, width, setWidth, pageLabel,
  }), [available, open, setOpen, toggle, close, ask, pending, takePending, delegationDraft, mode, width, setWidth, pageLabel]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Topbar entry: ✦ 问助手 ⌘J (desktop). */
export function AssistantTopbarButton({ shortcut }: { shortcut: string }) {
  const assistant = useAssistant();
  if (!assistant?.available) return null;
  return <button type="button" className={`topbar-assistant${assistant.open ? ' is-active' : ''}`} data-assistant-trigger
    aria-label="打开 Stone House AI 助手" aria-expanded={assistant.open} aria-controls="stonehouse-assistant"
    onClick={e => assistant.toggle(e.currentTarget)}>
    <Sparkles size={15} strokeWidth={1.8} aria-hidden="true" />
    <span>问助手</span>
    <Kbd>{shortcut}</Kbd>
  </button>;
}

/** Phone header entry: a 44×44 icon button. */
export function AssistantHeaderButton() {
  const assistant = useAssistant();
  if (!assistant?.available) return null;
  return <button type="button" className="mobile-header-btn" data-assistant-trigger aria-label="打开 Stone House AI 助手"
    aria-expanded={assistant.open} aria-controls="stonehouse-assistant" onClick={e => assistant.toggle(e.currentTarget)}>
    <Sparkles size={20} strokeWidth={1.7} aria-hidden="true" />
  </button>;
}
