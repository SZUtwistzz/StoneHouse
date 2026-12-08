import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import {
  ApiError,
  clearResourceCache,
  invalidate,
  invalidateQqRead,
  LiveContext,
  RecentChatImages,
  localSimulation,
  prefetchResource,
  readShared,
  write,
  type Get,
  type ResourceDomain,
} from './api';
import { PrivateDrafts, purgeStoredDraftContent, type DraftSession } from './MessagingDraft';
import { ConnectingScreen, LoginExitCurtain, LoginScreen, OfflineScreen, SetupScreen } from './SessionScreens';
import { OwnerProfile } from './ownerProfile';
import {
  EntryTransitionContext,
  prefersReducedMotion,
  type EntryTransitionState,
} from './sessionTransition';

type Session = Get<'/v1/auth/session'>;

const EVENT_DOMAINS: Record<string, ResourceDomain[]> = {
  'assignment.created': ['campus', 'today', 'search'],
  'assignment.updated': ['campus', 'today', 'search'],
  'assignment.personal_updated': ['campus', 'today', 'search'],
  'course.personal_updated': ['campus', 'today', 'search'],
  'timetable.imported': ['campus', 'today', 'search'],
  'timetable.term_configured': ['campus', 'today'],
  'calendar.created': ['calendar', 'today'],
  'calendar.updated': ['calendar', 'today'],
  'calendar.deleted': ['calendar', 'today'],
  'calendar.category_updated': ['calendar', 'today'],
  'sync.completed': ['connections', 'campus', 'mail', 'messaging', 'collections', 'portfolio', 'ledger', 'today', 'chrome'],
  'connection.updated': ['connections', 'campus', 'mail', 'messaging', 'collections', 'portfolio', 'ledger', 'today', 'chrome'],
  'message.received': ['messaging', 'inbox', 'today', 'chrome'],
  'message.status': ['messaging', 'inbox', 'today', 'chrome'],
  'draft.updated': ['messaging'],
  'conversation.read': ['messaging', 'today', 'chrome'],
  'assistant.updated': ['assistant', 'tasks', 'chrome'],
  'assistant.conversation.updated': ['ai'],
  // HouseBot's one conversation: 小石 spoke on its own, or another device read up to the latest line.
  'assistant.stream.appended': ['ai'],
  'assistant.stream.read': ['ai'],
  'assistant.conversation.deleted': ['ai'],
  'task.created': ['tasks', 'today', 'search'],
  'task.updated': ['tasks', 'today', 'search'],
  'task.deleted': ['tasks', 'today', 'search'],
  'inbox.added': ['inbox', 'chrome'],
  'inbox.updated': ['inbox', 'chrome'],
  'mail.read': ['mail', 'inbox', 'chrome'],
  'mail.removed': ['mail', 'inbox', 'chrome', 'search'],
  'mail.updated': ['mail', 'inbox', 'chrome', 'search'],
  'settings.updated': ['settings', 'ai', 'chrome'],
  'collection.created': ['collections', 'search'],
  'collection.updated': ['collections', 'search'],
  'collection.deleted': ['collections', 'search'],
  'collection.position': ['collections'],
  'collection.category_created': ['collections'],
  'collection.category_renamed': ['collections'],
  'collection.category_deleted': ['collections'],
  'portfolio.created': ['portfolio', 'search'],
  'portfolio.updated': ['portfolio', 'search'],
  'portfolio.deleted': ['portfolio', 'search'],
  'portfolio.reordered': ['portfolio'],
  'journal.created': ['life', 'search'],
  'journal.updated': ['life', 'search'],
  'journal.deleted': ['life', 'search'],
  'footprint.created': ['life'],
  'footprint.places': ['life'],
  'footprint.points': ['life'],
  'footprint.trips': ['life'],
  'health.updated': ['life'],
  'ledger.created': ['ledger', 'today'],
  'ledger.updated': ['ledger', 'today'],
  'ledger.deleted': ['ledger', 'today'],
  'ledger.imported': ['ledger', 'today'],
  'subscription.created': ['ledger', 'today'],
  'subscription.updated': ['ledger', 'today'],
  'subscription.deleted': ['ledger', 'today'],
  'subscription.reminder_updated': ['ledger', 'today'],
  'homelab.device': ['homelab'],
  'homelab.event': ['homelab', 'homelab_events', 'chrome'],
  'homelab.network': ['homelab'],
  'homelab.proxy': ['homelab'],
};

const changes = Object.keys(EVENT_DOMAINS);
const FOCUS_REVALIDATE_THROTTLE_MS = 10_000;

function SignedInWorkspace({ ownerId, simulation, children }: {
  ownerId: string; simulation: boolean; children: React.ReactNode;
}) {
  const [drafts] = useState(() => new Map<string, DraftSession>());
  // A ready event may arrive before the detail response mounts its image component.
  const [recentImages] = useState(() => new Map<string, number>());
  useLayoutEffect(() => {
    const remember = (event: Event) => {
      const {messageId} = (event as CustomEvent).detail;
      recentImages.delete(messageId);
      recentImages.set(messageId, Date.now());
      if (recentImages.size > 256) recentImages.delete(recentImages.keys().next().value!);
    };
    window.addEventListener('stonehouse-chat-image', remember, true);
    return () => window.removeEventListener('stonehouse-chat-image', remember, true);
  }, [recentImages]);
  useEffect(() => {
    if (simulation) return;
    purgeStoredDraftContent(ownerId);
    const warn = (event: BeforeUnloadEvent) => {
      if (Array.from(drafts.values()).some(draft => draft.state.dirty)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [ownerId, simulation, drafts]);
  useEffect(() => () => { clearResourceCache(); }, [ownerId]);
  return <LiveContext value={{ ownerId, localSimulation: simulation }}><RecentChatImages value={recentImages}><PrivateDrafts value={drafts}>{children}</PrivateDrafts></RecentChatImages></LiveContext>;
}

export function SessionGate({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [failure, setFailure] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [requireCode, setRequireCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [returnedFromSignOut, setReturnedFromSignOut] = useState(false);
  const [entry, setEntry] = useState<EntryTransitionState>({ mode: 'none', id: 0 });
  const counter = useRef(0);
  const entryCounter = useRef(0);
  const hadSessionRef = useRef(false);
  const curtainTimer = useRef<number | undefined>(undefined);
  const simulation = localSimulation;

  const check = useCallback(async (fromFreshLogin = false) => {
    const generation = ++counter.current;
    try {
      const current = await readShared<Session>('/v1/auth/session');
      if (generation !== counter.current) return null;
      if (!fromFreshLogin && !hadSessionRef.current) {
        setEntry({ mode: 'restored', id: ++entryCounter.current });
      }
      hadSessionRef.current = true;
      setSession(current); setNeedsLogin(false); setNeedsSetup(false); setFailure(''); setReturnedFromSignOut(false);
      return current;
    } catch (error) {
      if (generation !== counter.current) return null;
      const firstUse = error instanceof ApiError && error.code === 'MAIL_OWNER_SETUP_REQUIRED';
      setNeedsSetup(firstUse);
      if (firstUse) {
        clearResourceCache();
        hadSessionRef.current = false;
        setSession(null); setNeedsLogin(false); setFailure('');
      } else if (error instanceof ApiError && error.status === 401) {
        clearResourceCache();
        hadSessionRef.current = false;
        setSession(null); setNeedsLogin(true); setFailure('');
      } else {
        setFailure(error instanceof Error ? error.message : '无法连接到工作台');
      }
      return null;
    } finally {
      if (generation === counter.current) setChecking(false);
    }
  }, []);
  useEffect(() => {
    void check();
    function expired() {
      ++counter.current;
      if (curtainTimer.current !== undefined) window.clearTimeout(curtainTimer.current);
      setLeaving(false);
      setUnlocking(false);
      clearResourceCache();
      hadSessionRef.current = false;
      setReturnedFromSignOut(true);
      setSession(null); setNeedsLogin(true); setFailure(''); setPassword(''); setOtp(''); setRequireCode(false); invalidate();
    }
    window.addEventListener('stonehouse-session-expired', expired);
    return () => {
      ++counter.current;
      if (curtainTimer.current !== undefined) window.clearTimeout(curtainTimer.current);
      window.removeEventListener('stonehouse-session-expired', expired);
    };
  }, [check]);
  const ownerId = session?.owner.id;
  useEffect(() => {
    if (!ownerId) return;
    let timer: number | undefined;
    let pendingAll = false;
    const pendingDomains = new Set<ResourceDomain>();
    let hasOpenedOnce = false;
    let hadStreamError = false;
    let lastVisibleCheckAt = Date.now();

    const flush = () => {
      timer = undefined;
      if (pendingAll) {
        pendingAll = false;
        pendingDomains.clear();
        invalidate();
      } else if (pendingDomains.size) {
        const batch = [...pendingDomains];
        pendingDomains.clear();
        invalidate(batch);
      }
    };
    const scheduleRefresh = (domains?: ResourceDomain[]) => {
      if (!domains) pendingAll = true;
      else if (!pendingAll) domains.forEach(d => pendingDomains.add(d));
      if (timer !== undefined) return;
      timer = window.setTimeout(flush, 40);
    };
    const events = typeof EventSource === 'function' ? new EventSource('/v1/stream') : null;
    const messageStatus = (event: MessageEvent<string>) => {
      // A thumbnail becoming available only changes the message containing it.
      try {
        const frame = JSON.parse(event.data);
        if (frame.payload?.reason === 'media' && frame.payload.mediaKind === 'image' &&
          typeof frame.entityId === 'string' && typeof frame.payload.conversationId === 'string') {
          window.dispatchEvent(new CustomEvent('stonehouse-chat-image', {
            detail:{messageId:frame.entityId, conversationId:frame.payload.conversationId},
          }));
          return;
        }
        if (frame.payload?.reason === 'recalled' && typeof frame.entityId === 'string') {
          window.dispatchEvent(new CustomEvent('stonehouse-chat-recall', {
            detail:{messageId:frame.entityId, conversationId:frame.payload.conversationId},
          }));
        }
      } catch { /* Older event streams can omit details. Refresh them normally. */ }
      scheduleRefresh(EVENT_DOMAINS['message.status']);
    };
    changes.forEach(name => {
      if (name === 'message.status') events?.addEventListener(name, messageStatus);
      else if (name === 'conversation.read') events?.addEventListener(name, (event: MessageEvent<string>) => {
        try {
          if (JSON.parse(event.data).payload?.channel === 'qq') { invalidateQqRead(); return; }
        } catch { /* Older versions send an unscoped receipt. */ }
        scheduleRefresh(EVENT_DOMAINS['conversation.read']);
      });
      else events?.addEventListener(name, () => scheduleRefresh(EVENT_DOMAINS[name]));
    });
    // Initial EventSource open does not need to double-fetch resources that just mounted;
    // only refresh after a stream disconnect/reconnect so missed events are reconciled.
    events?.addEventListener('error', () => { hadStreamError = true; });
    events?.addEventListener('open', () => {
      if (hasOpenedOnce || hadStreamError) scheduleRefresh();
      hasOpenedOnce = true;
      hadStreamError = false;
    });
    // An open stream already delivered every change (it resumes from Last-Event-ID), so returning to
    // the tab only re-checks the session. Coming back online or running without a stream reconciles all.
    const visible = (reconcile: boolean) => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (!reconcile && now - lastVisibleCheckAt < FOCUS_REVALIDATE_THROTTLE_MS) return;
      lastVisibleCheckAt = now;
      void check();
      if (reconcile || events?.readyState !== 1) scheduleRefresh();
    };
    const onFocus = () => visible(false);
    const onOnline = () => visible(true);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onFocus);
    const fallback = window.setInterval(() => {
      if (document.visibilityState !== 'hidden' && (!events || events.readyState !== 1)) visible(true);
    }, 15000);
    return () => {
      clearInterval(fallback); clearTimeout(timer); events?.close();
      window.removeEventListener('focus', onFocus); window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [ownerId, check]);

  async function login(chosen: string) {
    if (busy || unlocking) return;
    setBusy(true); setFailure('');
    try {
      await write('POST', '/v1/auth/login', { password: chosen, otp: requireCode ? otp : undefined, deviceName: 'Stone House 浏览器', mode: 'cookie' });
      const skipMotion = Boolean(MotionGlobalConfig.skipAnimations) || prefersReducedMotion();
      if (skipMotion) {
        setPassword(''); setOtp(''); setRequireCode(false);
        setEntry({ mode: 'fresh-login', id: ++entryCounter.current });
        await check(true);
        return;
      }

      // Act 1 + Act 2 (0–620ms): terracotta confirmation + louver swing while silently warming Today cache.
      setUnlocking(true);
      const generation = ++counter.current;
      const minBeat = new Promise<void>(resolve => window.setTimeout(resolve, 620));
      const nextSession = await readShared<Session>('/v1/auth/session');
      if (generation !== counter.current) return;

      const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
      const warmList = [prefetchResource(nextSession.owner.id, '/v1/workbench/chrome')];
      if (pathname === '/' || pathname === '/today') warmList.push(prefetchResource(nextSession.owner.id, '/v1/today'));
      const warmCapped = Promise.race([
        Promise.allSettled(warmList),
        new Promise<void>(resolve => window.setTimeout(resolve, 420)),
      ]);
      await Promise.all([minBeat, warmCapped]);
      if (generation !== counter.current) return;

      // Act 3 + Act 4 (620–1340ms): mount primed workspace underneath while diagonal daylight veil dissolves.
      setPassword(''); setOtp(''); setRequireCode(false);
      setEntry({ mode: 'fresh-login', id: ++entryCounter.current });
      setLeaving(true);
      hadSessionRef.current = true;
      setSession(nextSession); setNeedsLogin(false); setNeedsSetup(false); setFailure(''); setReturnedFromSignOut(false);
      setUnlocking(false);

      if (curtainTimer.current !== undefined) window.clearTimeout(curtainTimer.current);
      curtainTimer.current = window.setTimeout(() => {
        curtainTimer.current = undefined;
        setLeaving(false);
      }, 760);
    } catch (error) {
      setUnlocking(false);
      if (error instanceof ApiError && error.code === 'SECOND_FACTOR_REQUIRED') {
        setRequireCode(true); setOtp('');
        if (requireCode) setFailure('验证码已过期或已使用，请输入手机上最新的验证码。');
      } else { setFailure(error instanceof Error ? error.message : '登录失败'); }
    }
    finally { setBusy(false); }
  }
  if (session) return (
    <EntryTransitionContext value={entry}>
      <SignedInWorkspace key={session.owner.id} ownerId={session.owner.id} simulation={simulation}>
        <OwnerProfile value={{ displayName: session.owner.displayName ?? null }}>{children}</OwnerProfile>
      </SignedInWorkspace>
      {leaving && <LoginExitCurtain />}
    </EntryTransitionContext>
  );
  if (needsSetup) return <SetupScreen onContinue={() => void check()} />;
  if (checking) return <ConnectingScreen />;
  if (needsLogin) return <LoginScreen
    simulation={simulation}
    unlocking={unlocking}
    returnedFromSignOut={returnedFromSignOut}
    password={password} onPassword={setPassword}
    otp={otp} onOtp={setOtp} requireCode={requireCode} busy={busy} failure={failure}
    onSubmit={chosen => void login(chosen)}
    onBack={() => { setRequireCode(false); setOtp(''); setFailure(''); }} />;
  return <OfflineScreen message={failure} onRetry={check} />;
}
