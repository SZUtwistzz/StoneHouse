import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, invalidate, invalidateQqRead, LiveContext, RecentChatImages, localSimulation, read, write, type Get } from './api';
import { PrivateDrafts, purgeStoredDraftContent, type DraftSession } from './MessagingDraft';
import { ConnectingScreen, LoginScreen, OfflineScreen, SetupScreen } from './SessionScreens';
import { OwnerProfile } from './ownerProfile';

type Session = Get<'/v1/auth/session'>;
const changes = [
  'assignment.created','assignment.updated','assignment.personal_updated','course.personal_updated','timetable.imported','timetable.term_configured',
  'sync.completed','connection.updated','message.received','message.status','draft.updated','conversation.read',
  'task.created','task.updated','task.deleted','inbox.added','inbox.updated','mail.read','mail.removed','mail.updated','settings.updated',
  'collection.created','collection.updated','collection.deleted','collection.position','collection.category_created','collection.category_renamed','collection.category_deleted',
  'portfolio.created','portfolio.updated','portfolio.deleted','portfolio.reordered','journal.created','journal.updated','journal.deleted',
  'footprint.created','health.updated','ledger.created','ledger.updated','ledger.deleted','ledger.imported',
  'subscription.created','subscription.updated','subscription.deleted','subscription.reminder_updated',
  'homelab.device','homelab.event','homelab.network',
];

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
  const counter = useRef(0);
  const simulation = localSimulation;
  const check = useCallback(async () => {
    const generation = ++counter.current;
    try {
      const current = await read<Session>('/v1/auth/session');
      if (generation !== counter.current) return;
      setSession(current); setNeedsLogin(false); setNeedsSetup(false); setFailure('');
    } catch (error) {
      if (generation !== counter.current) return;
      const firstUse = error instanceof ApiError && error.code === 'MAIL_OWNER_SETUP_REQUIRED';
      setNeedsSetup(firstUse);
      if (firstUse) {
        setSession(null); setNeedsLogin(false); setFailure('');
      } else if (error instanceof ApiError && error.status === 401) {
        setSession(null); setNeedsLogin(true); setFailure('');
      } else {
        setFailure(error instanceof Error ? error.message : '无法连接到工作台');
      }
    } finally {
      if (generation === counter.current) setChecking(false);
    }
  }, []);
  useEffect(() => {
    void check();
    function expired() {
      ++counter.current;
      setSession(null); setNeedsLogin(true); setFailure(''); setPassword(''); invalidate();
    }
    window.addEventListener('stonehouse-session-expired', expired);
    return () => { ++counter.current; window.removeEventListener('stonehouse-session-expired', expired); };
  }, [check]);
  const ownerId = session?.owner.id;
  useEffect(() => {
    if (!ownerId) return;
    let timer: number | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; invalidate(); }, 40);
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
      refresh();
    };
    changes.forEach(name => {
      if (name === 'message.status') events?.addEventListener(name, messageStatus);
      else if (name === 'conversation.read') events?.addEventListener(name, (event: MessageEvent<string>) => {
        try {
          if (JSON.parse(event.data).payload?.channel === 'qq') { invalidateQqRead(); return; }
        } catch { /* Older versions send an unscoped receipt. */ }
        refresh();
      });
      else events?.addEventListener(name, refresh);
    });
    events?.addEventListener('open', refresh);
    const visible = () => {
      if (document.visibilityState !== 'hidden') { void check(); refresh(); }
    };
    window.addEventListener('focus', visible);
    window.addEventListener('online', visible);
    document.addEventListener('visibilitychange', visible);
    const fallback = window.setInterval(() => {
      if (document.visibilityState !== 'hidden' && (!events || events.readyState !== 1)) visible();
    }, 15000);
    return () => {
      clearInterval(fallback); clearTimeout(timer); events?.close();
      window.removeEventListener('focus', visible); window.removeEventListener('online', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [ownerId, check]);

  async function login(chosen: string) {
    if (busy) return;
    setBusy(true); setFailure('');
    try {
      await write('POST', '/v1/auth/login', { password: chosen, otp: requireCode ? otp : undefined, deviceName: 'Stone House 浏览器', mode: 'cookie' });
      setPassword(''); setOtp(''); setRequireCode(false); await check();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SECOND_FACTOR_REQUIRED') {
        setRequireCode(true); setOtp('');
        if (requireCode) setFailure('验证码已过期或已使用，请输入手机上最新的验证码。');
      } else { setFailure(error instanceof Error ? error.message : '登录失败'); }
    }
    finally { setBusy(false); }
  }
  if (session) return <SignedInWorkspace key={session.owner.id} ownerId={session.owner.id} simulation={simulation}>
    <OwnerProfile value={{ displayName: session.owner.displayName ?? null }}>{children}</OwnerProfile>
  </SignedInWorkspace>;
  if (needsSetup) return <SetupScreen onContinue={() => void check()} />;
  if (checking) return <ConnectingScreen />;
  if (needsLogin) return <LoginScreen simulation={simulation} password={password} onPassword={setPassword}
    otp={otp} onOtp={setOtp} requireCode={requireCode} busy={busy} failure={failure}
    onSubmit={chosen => void login(chosen)}
    onBack={() => { setRequireCode(false); setOtp(''); setFailure(''); }} />;
  return <OfflineScreen message={failure} onRetry={check} />;
}
