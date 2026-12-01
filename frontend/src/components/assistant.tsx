import { createContext, useCallback, useContext, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { HouseBotMark } from './HouseBotMark';
import { Button } from './ui';
import { refForRoute, type RecordRef } from '../live/housebotContext';
import { SHORTCUT_PRIORITY, useShortcut } from './shortcuts';
import { purgeAssistantConversations } from '../live/assistantChatState';

// Sign-out can happen before the chat UI finishes lazy loading.
if (typeof window !== 'undefined') window.addEventListener('stonehouse-session-expired', purgeAssistantConversations);

type HouseBotChatProps = {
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
}

interface AssistantState {
  available: boolean;
  setAvailable: (available: boolean) => void;
  enter: (contextRef?: RecordRef, question?: string) => void;
  pending: { id: number; text: string; contextRef?: RecordRef } | null;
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
}

const Ctx = createContext<AssistantState | null>(null);
export const useAssistant = () => useContext(Ctx);

/** The shell-owned chat moves here on the HouseBot page, retaining its draft and outstanding requests. */
export function HouseBotChatSlot({ focusTaskId, focusTitle, onOpenTask }: HouseBotChatProps) {
  const setHomeSlot = useAssistant()?.setHomeSlot;
  const openTask = useRef(onOpenTask);
  openTask.current = onOpenTask;
  const hasTaskOpener = Boolean(onOpenTask);
  const register = useCallback((node: HTMLDivElement | null) => {
    if (!node || !setHomeSlot) return;
    setHomeSlot({
      node, focusTaskId, focusTitle,
      onOpenTask: hasTaskOpener ? id => openTask.current?.(id) : undefined,
    });
    return () => setHomeSlot(null);
  }, [setHomeSlot, focusTaskId, focusTitle, hasTaskOpener]);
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

export function AssistantProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [available, setAvailable] = useState(false);
  const [homeSlot, setHomeSlot] = useState<ChatSlot | null>(null);
  const [homeRail, setHomeRail] = useState<HistorySlot | null>(null);
  const [homeChat, setHomeChatState] = useState<HomeChatState | null>(null);
  const homeSignals = useRef<HomeSignals>({ focused: false, typingAt: 0 });
  const setHomeChat = useCallback((next: HomeChatState | null) => setHomeChatState(previous =>
    previous && next && previous.empty === next.empty && previous.title === next.title && previous.perchNode === next.perchNode ? previous : next), []);
  const [sending, setSending] = useState(false);
  const [delegationDraft, setDelegationDraft] = useState('');
  const [pending, setPending] = useState<AssistantState['pending']>(null);
  const sequence = useRef(0);
  const enter = useCallback((contextRef?: RecordRef, question?: string) => {
    if (question?.trim()) setPending({ id: ++sequence.current, text: question.trim(), contextRef });
    else setPending(null);
    if (pathname === '/housebot' && !question && !contextRef) {
      homeSlot?.node.querySelector<HTMLTextAreaElement>('[data-assistant-composer]')?.focus();
      return;
    }
    navigate('/housebot', { state: contextRef ? { housebotRef: contextRef } : null });
  }, [navigate, pathname, homeSlot]);
  const takePending = useCallback((id: number) => setPending(p => p?.id === id ? null : p), []);
  useShortcut({ key: 'j', mod: true, priority: SHORTCUT_PRIORITY.base }, () => enter(refForRoute(pathname + search)), available);
  const value = useMemo<AssistantState>(() => ({
    available, setAvailable, enter, pending, takePending,
    homeSlot, setHomeSlot, homeRail, setHomeRail, homeChat, setHomeChat, homeSignals,
    sending, setSending, delegationDraft, setDelegationDraft,
  }), [available, enter, pending, takePending, homeSlot, homeRail, homeChat, setHomeChat, sending, delegationDraft]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function AskHouseBot({ record, question }: { record: RecordRef; question?: string }) {
  const assistant = useAssistant();
  const enter = () => assistant?.enter(record, question);
  useShortcut({ key: 'j', mod: true, priority: SHORTCUT_PRIORITY.detail }, enter, !!assistant?.available);
  if (!assistant?.available) return null;
  return <Button size="sm" onClick={enter}><HouseBotMark size={16} />问 HouseBot</Button>;
}
