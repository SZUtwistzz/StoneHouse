import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { SHORTCUT_PRIORITY, useShortcut } from './shortcuts';
import { Kbd } from './ui';
import { purgeAssistantConversations } from '../live/assistantChatState';

// Sign-out can happen before the chat UI finishes lazy loading.
if (typeof window !== 'undefined') window.addEventListener('stonehouse-session-expired', purgeAssistantConversations);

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

type HouseBotChatProps = {
  /** The page shows the conversation list itself (HouseBot's column or drawer), so the composer drops its history button. */
  historyElsewhere?: boolean;
  focusTaskId?: string | null;
  focusTitle?: string | null;
  onOpenTask?: (taskId: string) => void;
};

interface ChatSlot extends HouseBotChatProps {
  node: HTMLDivElement;
}

/** Where the HouseBot page shows the conversation list: a column on desktop, a drawer on phones. */
export interface HistorySlot {
  node: HTMLDivElement;
  /** Called after a conversation is picked or started (the phone drawer closes). */
  onPicked?: () => void;
}

/** What the home chat tells the HouseBot page, so 小石 can stand on the stage or sit on the composer. */
export interface HomeChatState {
  empty: boolean;
  title: string | null;
  perchNode: HTMLDivElement | null;
}

/** Live composer signals read by 小石's render loop; writing them never re-renders React. */
export interface HomeSignals {
  focused: boolean;
  typingAt: number;
  /** Where the open reply is: thinking, looking things up, writing, or waiting on a preview to confirm. */
  phase?: ConversationPhase;
}
export type ConversationPhase = 'thinking' | 'tool' | 'reply' | 'preview' | null;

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
  homeSlot: ChatSlot | null;
  setHomeSlot: (slot: ChatSlot | null) => void;
  homeRail: HistorySlot | null;
  setHomeRail: (slot: HistorySlot | null) => void;
  homeChat: HomeChatState | null;
  setHomeChat: (state: HomeChatState | null) => void;
  homeSignals: MutableRefObject<HomeSignals>;
  sending: boolean;
  setSending: (sending: boolean) => void;
  delegationDraft: string;
  setDelegationDraft: (text: string) => void;
  mode: AssistantMode;
  width: number;
  setWidth: (width: number) => void;
  pageLabel: string;
}

const Ctx = createContext<AssistantState | null>(null);
export const useAssistant = () => useContext(Ctx);

/** The shell-owned chat moves here on the HouseBot page, retaining its draft and outstanding requests. */
export function HouseBotChatSlot({ focusTaskId, focusTitle, onOpenTask, historyElsewhere }: HouseBotChatProps) {
  const setHomeSlot = useAssistant()?.setHomeSlot;
  const openTask = useRef(onOpenTask);
  openTask.current = onOpenTask;
  const hasTaskOpener = Boolean(onOpenTask);
  const register = useCallback((node: HTMLDivElement | null) => {
    if (!node || !setHomeSlot) return;
    setHomeSlot({
      node, focusTaskId, focusTitle, historyElsewhere,
      onOpenTask: hasTaskOpener ? id => openTask.current?.(id) : undefined,
    });
    return () => setHomeSlot(null);
  }, [setHomeSlot, focusTaskId, focusTitle, hasTaskOpener, historyElsewhere]);
  return <div className="ai-home-slot" ref={register} />;
}

/** The HouseBot page's conversation list; the shell-owned chat fills it so switching keeps drafts and pending replies. */
export function HouseBotHistorySlot({ onPicked, className }: { onPicked?: () => void; className?: string }) {
  const setHomeRail = useAssistant()?.setHomeRail;
  const picked = useRef(onPicked);
  picked.current = onPicked;
  const register = useCallback((node: HTMLDivElement | null) => {
    if (!node || !setHomeRail) return;
    setHomeRail({ node, onPicked: () => picked.current?.() });
    return () => setHomeRail(null);
  }, [setHomeRail]);
  return <div className={className ?? 'housebot-history-slot'} ref={register} />;
}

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
  const [homeSlot, setHomeSlot] = useState<ChatSlot | null>(null);
  const [homeRail, setHomeRail] = useState<HistorySlot | null>(null);
  const [homeChat, setHomeChatState] = useState<HomeChatState | null>(null);
  const homeSignals = useRef<HomeSignals>({ focused: false, typingAt: 0 });
  const setHomeChat = useCallback((next: HomeChatState | null) => setHomeChatState(previous =>
    previous && next && previous.empty === next.empty && previous.title === next.title && previous.perchNode === next.perchNode ? previous : next), []);
  const [sending, setSending] = useState(false);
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
    if (homeSlot) {
      homeSlot.node.querySelector<HTMLTextAreaElement>('[data-assistant-composer]')?.focus();
      return;
    }
    if (open) { close(); return; }
    trigger.current = from ?? (document.activeElement as HTMLElement | null);
    setOpen(true);
  }, [open, close, setOpen, homeSlot]);
  const ask = useCallback((text: string, contextLabel?: string) => {
    if (!text.trim()) return;
    trigger.current = visibleTrigger();
    setPending({ id: Date.now(), text: text.trim(), contextLabel });
    if (homeSlot) homeSlot.node.querySelector<HTMLTextAreaElement>('[data-assistant-composer]')?.focus();
    else setOpen(true);
  }, [setOpen, homeSlot]);
  const takePending = useCallback((id: number) => setPending(p => (p?.id === id ? null : p)), []);
  const setWidth = useCallback((next: number) => {
    const clamped = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, next)));
    setWidthState(clamped);
    store(ASSISTANT_WIDTH_KEY, String(clamped));
  }, []);

  useShortcut({ key: 'j', mod: true, priority: SHORTCUT_PRIORITY.base }, () => { toggle(); }, available);
  // In overlay and sheet modes Esc closes from anywhere; when docked the panel handles Esc itself.
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.aiOverlay }, () => {
    if (!open || homeSlot || mode === 'docked') return false;
    close();
  }, available);

  const value = useMemo<AssistantState>(() => ({
    available, setAvailable, open: available && open && !homeSlot, setOpen, toggle, close, ask, pending, takePending,
    homeSlot, setHomeSlot, homeRail, setHomeRail, homeChat, setHomeChat, homeSignals,
    sending, setSending, delegationDraft, setDelegationDraft, mode, width, setWidth, pageLabel,
  }), [available, open, setOpen, toggle, close, ask, pending, takePending, homeSlot, homeRail, homeChat, setHomeChat, sending, delegationDraft, mode, width, setWidth, pageLabel]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Topbar entry: ✦ 问助手 ⌘J (desktop). */
export function AssistantTopbarButton({ shortcut }: { shortcut: string }) {
  const assistant = useAssistant();
  if (!assistant?.available) return null;
  return <button type="button" className={`topbar-assistant${assistant.open ? ' is-active' : ''}`} data-assistant-trigger
    aria-label="打开 Stone House AI 助手" aria-expanded={!!assistant.homeSlot || assistant.open} aria-controls="stonehouse-assistant"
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
    aria-expanded={!!assistant.homeSlot || assistant.open} aria-controls="stonehouse-assistant" onClick={e => assistant.toggle(e.currentTarget)}>
    <Sparkles size={20} strokeWidth={1.7} aria-hidden="true" />
  </button>;
}
