import { AskHouseBot } from '../components/assistant';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useChatViewport } from './useChatViewport';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowUp, Bell, ChevronLeft, Clock, ExternalLink, MoreHorizontal, Search, SlidersHorizontal, Wifi } from 'lucide-react';
import type { paths } from '../../../contracts/api-types';
import { ChatAvatarImage } from '../components/ChatMediaImage';
import { FeishuAttachments, MessageParts, observePendingImages } from './MessagingMedia';
import { AvatarWithChannel, ChannelDotIcon } from '../components/ChannelBadge';
import { actionKey, ApiError, invalidateQqRead, read, useLocalSimulation, useOwnerId, useResource, write, type Get } from './api';
import { DraftSession, PrivateDrafts, bufferKey, errorMessage, loadBuffer, type Message, type PendingSend, type SendRequest, type Thread } from './MessagingDraft';
import { AddMailButton, MailAccountActions, MailCallbackNotice, MailConnectionForm, mailFilterLabel, mailProviderName, supportsMail, type MailEditor } from './MailConnections';
import { AddFeishuButton, ChatCallbackNotice, FeishuAccountActions, FeishuAccountDetails, FeishuConnectionForm, FeishuReadScope, FeishuReplyScope, officialFeishuConversation, type ChatEditor, type ChatSetup } from './ChatConnections';
import { Badge, EmptyState, PageHeader, Segmented, Skeleton, SourceLine } from '../components/ui';
import { CalendsConnection } from './CalendsConnection';
import { SavedConnections } from './SavedConnections';
import './Messaging.css';

type List = Get<'/v1/conversations'>;
type Filter = List['filter'];
type ChannelTab = 'all' | 'qq' | 'feishu' | 'wechat';
type SingleChannel = Exclude<ChannelTab, 'all'>;
type Connection = Get<'/v1/connections/{id}'>;
type Suggestion = paths['/v1/ai/reply-suggestions']['post']['responses'][200]['content']['application/json'];
type Conversion = paths['/v1/tasks/from-source']['post']['responses'][200]['content']['application/json'];
const filters: Record<Filter, string> = { attention: '需要看', all: '全部', unread: '未读', mentions: '@我', direct: '私聊', group: '群聊' };
const channelTabs: ReadonlyArray<{ value: ChannelTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'qq', label: 'QQ' },
  { value: 'feishu', label: '飞书' },
  { value: 'wechat', label: '微信' },
];
const channelLabelMap: Record<SingleChannel, string> = { qq: 'QQ', feishu: '飞书', wechat: '微信' };
const parseChannelTab = (raw: string | null): ChannelTab | null =>
  raw === 'all' || raw === 'qq' || raw === 'feishu' || raw === 'wechat' ? raw : null;
const channelIcon = (s: string) => s === 'wechat' || s === 'feishu' || s === 'qq' ? s : undefined;
const unavailableChats = [{ id: 'conn_wechat', name: '微信', channel: 'wechat' }, { id: 'conn_qq', name: 'QQ', channel: 'qq' }] as const;
const channelConnectHref: Record<SingleChannel, string> = {
  feishu: '/connections?add=feishu',
  qq: '/connections?focus=conn_qq',
  wechat: '/connections?focus=conn_wechat',
};

function useChatActivity(conversationId: string | undefined) {
  const simulation = useLocalSimulation();
  const workspace = useRef<HTMLDivElement>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    if (simulation) return;
    let pending = false;
    let active = true;
    let last = '';
    let debounce: number | undefined;
    const pictures = workspace.current && typeof IntersectionObserver === 'function'
      ? observePendingImages(workspace.current, schedule) : null;
    const activity = () => pictures?.activity(conversationId) ?? (conversationId ? {conversationId} : {});
    function schedule() {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => ping(true), 120);
    }
    function ping(onlyChanges = false) {
      if (!active || pending || document.visibilityState === 'hidden' || !navigator.onLine) return;
      const body = activity();
      const signature = JSON.stringify(body);
      if (onlyChanges && signature === last) return;
      pending = true;
      last = signature;
      void write('POST', '/v1/chat/activity', body, { refresh: false })
        .catch(() => { /* Retry on the next visible heartbeat. */ })
        .finally(() => {
          pending = false;
          if (active && JSON.stringify(activity()) !== last) schedule();
        });
    }
    function heartbeat() { ping(); }
    function connected() { setOnline(true); heartbeat(); }
    function disconnected() { setOnline(false); }
    ping();
    const timer = window.setInterval(heartbeat, 10000);
    window.addEventListener('focus', heartbeat);
    window.addEventListener('online', connected);
    window.addEventListener('offline', disconnected);
    document.addEventListener('visibilitychange', heartbeat);
    return () => {
      active = false;
      pictures?.disconnect();
      window.clearTimeout(debounce);
      window.clearInterval(timer);
      window.removeEventListener('focus', heartbeat);
      window.removeEventListener('online', connected);
      window.removeEventListener('offline', disconnected);
      document.removeEventListener('visibilitychange', heartbeat);
    };
  }, [conversationId, simulation]);
  return {online, workspace};
}

function subscribeVisibility(changed: () => void) {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}
const pageIsVisible = () => document.visibilityState !== 'hidden';

function RetryNotice({ error, retry }: { error: string; retry: () => void }) {
  return <div className="msg-notice" role="alert">{error} <button className="btn btn-sm" onClick={retry}>重新读取</button></div>;
}

export function LiveMessages() {
  const owner = useOwnerId();
  return <MessageWorkspace key={owner} owner={owner} />;
}

function MessageWorkspace({ owner }: { owner: string }) {
  const location = useLocation();
  const { threadId } = useParams<{threadId: string}>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const simulation = useLocalSimulation();
  const sessionDrafts = useContext(PrivateDrafts);
  const [localDrafts] = useState(() => new Map<string, DraftSession>());
  const privateDrafts = sessionDrafts ?? localDrafts;
  const listKey = `stone-house.msg-list.${encodeURIComponent(owner)}`;
  const channelKey = `stonehouse.ui.msg.channel.${encodeURIComponent(owner)}`;
  const [savedFilter, setFilter] = useState<Filter>(() => {
    const saved = sessionStorage.getItem(`${listKey}.filter`);
    return saved && Object.hasOwn(filters, saved) ? saved as Filter : 'attention';
  });
  const [savedChannel, setSavedChannel] = useState<ChannelTab | null>(() => parseChannelTab(sessionStorage.getItem(channelKey)));
  const [autoChannel, setAutoChannel] = useState<ChannelTab | null>(null);
  const requestedFilter = params.get('filter');
  const requestedChannel = parseChannelTab(params.get('channel'));
  const filter = requestedFilter && Object.hasOwn(filters, requestedFilter) ? requestedFilter as Filter : savedFilter;
  const channel: ChannelTab = requestedChannel ?? savedChannel ?? (autoChannel ?? 'all');
  useEffect(() => {
    if (requestedFilter === filter) { sessionStorage.setItem(`${listKey}.filter`, filter); setFilter(filter); }
  }, [requestedFilter, filter, listKey]);
  useEffect(() => {
    if (requestedChannel) { sessionStorage.setItem(channelKey, requestedChannel); setSavedChannel(requestedChannel); }
  }, [requestedChannel, channelKey]);
  const listUrl = channel === 'all' ? `/v1/conversations?filter=${filter}` : `/v1/conversations?filter=${filter}&channel=${channel}`;
  const list = useResource<List>(listUrl);
  const lastList = useRef<List | null>(null);
  if (list.data) lastList.current = list.data;
  // Avoid unmounting already-loaded rows during the brief transition from initial 'all' to the auto-selected channel.
  const listData: List | null = list.data ?? (
    lastList.current && lastList.current.filter === filter && !lastList.current.channel && channel !== 'all'
      ? { ...lastList.current, channel, items: lastList.current.items.filter(item => item.channel === channel) }
      : null
  );
  useEffect(() => {
    if (threadId || requestedChannel || savedChannel !== null || autoChannel !== null || !list.data?.channelCounts) return;
    const cc = list.data.channelCounts;
    const rememberedId = sessionStorage.getItem(`${listKey}.selected`);
    const remembered = rememberedId ? list.data.items.find(c => c.id === rememberedId) : undefined;
    const rememberedCh = remembered ? channelIcon(remembered.channel) : undefined;
    const unconfirmedCh = channelIcon(list.data.items.find(c => c.hasUnconfirmedSend)?.channel ?? '');
    const order: SingleChannel[] = ['qq', 'feishu', 'wechat'];
    const mentionPick = (['feishu', 'qq', 'wechat'] as SingleChannel[]).find(ch => cc[ch].mentions > 0);
    const unreadPick = order.find(ch => cc[ch].unread > 0);
    const activePick = order.find(ch => cc[ch].all > 0);
    const picked = rememberedCh ?? unconfirmedCh ?? mentionPick ?? unreadPick ?? activePick;
    if (picked) setAutoChannel(picked);
  }, [threadId, requestedChannel, savedChannel, autoChannel, listKey, list.data?.channelCounts, list.data?.items]);
  const [mobileFilters, setMobileFilters] = useState(false);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const firstSelection = listData?.items.find(c => c.id === sessionStorage.getItem(`${listKey}.selected`)) ?? listData?.items.find(c => c.mentionsMe) ?? listData?.items[0];
  const selected = threadId ?? firstSelection?.id;
  const {online, workspace} = useChatActivity(selected);
  const realQq = listData?.channels.filter(ch => ch.channel === 'qq' && 'historyNote' in ch && typeof ch.historyNote === 'string') ?? [];
  const focusMessage = params.get('highlightMessage');
  const selectedSummary = listData?.items.find(c => c.id === selected);
  const thread = useResource<Thread>(selected ? `/v1/conversations/${encodeURIComponent(selected)}?limit=30` : null, {viewKey:location.key, skipQqRead:true});
  const active = thread.data?.conversation.id === selected ? thread.data : null;
  const unavailableDraft = !active && selected && (simulation ? loadBuffer(bufferKey(owner, selected)) : privateDrafts.get(selected)?.state);
  const scrollKey = `${listKey}.scroll.${channel}.${filter}`;
  useLayoutEffect(() => {
    if (listRef.current && listData?.filter === filter) listRef.current.scrollTop = Number(sessionStorage.getItem(scrollKey)) || 0;
  }, [scrollKey, listData?.filter, filter, Boolean(threadId)]);
  useEffect(() => {
    if (threadId && active) sessionStorage.setItem(`${listKey}.selected`, threadId);
  }, [threadId, active?.conversation.id, listKey]);

  // §6.3: channels only speak up when something is wrong; normal status lives in each thread's source details.
  const shownChannels = listData?.channels.filter(ch => simulation ? ch.channel !== 'qq' || ch.status !== 'unverified' || listData?.items.some(item => item.channel === 'qq') : ch.channel === 'feishu' || realQq.includes(ch)) ?? [];
  const allChannelIssues = shownChannels.flatMap(ch => {
    const name = ch.name + (ch.accountLabel ? ` · ${ch.accountLabel}` : '');
    if (ch.status !== 'ok') return [{ ch, text: `${name}：${ch.statusLabel}` }];
    if (ch.coverage?.failed.length) return [{ ch, text: `${name}：部分会话暂未更新` }];
    if (!simulation && realQq.includes(ch)) return [{ ch, text: `${name}：历史可能不完整` }];
    return [];
  });
  const channelIssues = channel === 'all' ? allChannelIssues : allChannelIssues.filter(issue => issue.ch.channel === channel);
  const channelConnected = (ch: SingleChannel) => {
    if (!listData) return true;
    if (simulation) return ch !== 'qq' || listData.channels.some(item => item.channel === 'qq' && item.status === 'ok') || (listData.channelCounts?.qq.all ?? 0) > 0;
    if (ch === 'qq') return realQq.length > 0;
    return listData.channels.some(item => item.channel === ch);
  };
  const threadChannel = active ? listData?.channels.find(ch => ch.connectionId === active.permission.connectionId) : undefined;

  function buildListHref(nextFilter: Filter, nextChannel: ChannelTab) {
    const nextParams = new URLSearchParams({ filter: nextFilter });
    if (nextChannel !== 'all') nextParams.set('channel', nextChannel);
    return `/messages?${nextParams}`;
  }

  function chooseChannel(value: ChannelTab) {
    setSavedChannel(value);
    sessionStorage.setItem(channelKey, value);
    navigate(buildListHref(filter, value), { replace: !threadId });
  }

  function chooseFilter(value: Filter) {
    if (mobileFilters) filterTrigger.current?.focus();
    setMobileFilters(false);
    setFilter(value);
    sessionStorage.setItem(`${listKey}.filter`, value);
    navigate(buildListHref(value, channel), { replace: !threadId });
  }

  const singleUnconnected = channel !== 'all' && listData && !channelConnected(channel) && listData.items.length === 0;

  return <div className="msg-workspace" ref={workspace}>
    <header className={`msg-page-head ${threadId ? 'desktop-only' : ''}`}>
      <div className="msg-title"><h1 className="ui-page-title">消息</h1><div className="msg-title-actions mobile-only"><Link to="/search" className="touch-target-btn" aria-label="搜索"><Search size={20}/></Link></div></div>
      <div className="msg-channel-bar">
        <Segmented
          label="消息渠道"
          size="sm"
          value={channel}
          onChange={chooseChannel}
          options={channelTabs.map(tab => {
            const unread = listData?.channelCounts?.[tab.value]?.unread ?? 0;
            const hasAlert = tab.value !== 'all' && allChannelIssues.some(i => i.ch.channel === tab.value && i.ch.status !== 'ok');
            return {
              value: tab.value,
              label: <span className="msg-channel-tab">{tab.value !== 'all' && <ChannelDotIcon channel={tab.value} size={14} />}<span>{tab.label}</span></span>,
              count: unread > 0 ? unread : undefined,
              alert: hasAlert,
              alertLabel: hasAlert ? `${tab.label}连接异常` : undefined,
            };
          })}
        />
      </div>
      <nav className="filter-bar msg-filters" aria-label="消息筛选" onKeyDown={e => {
        if (mobileFilters && e.key === 'Escape') { setMobileFilters(false); filterTrigger.current?.focus(); }
      }}>
        {(Object.keys(filters) as Filter[]).map(f => <button key={f} aria-pressed={filter === f} className={`filter-chip ${filter === f ? 'active' : ''} ${['all','direct','group'].includes(f) ? 'msg-advanced-filter' : ''} ${mobileFilters ? 'msg-filter-open' : ''}`} onClick={() => chooseFilter(f)}>{filters[f]} {listData && (f === 'attention' || f === 'mentions' || f === 'unread') && <span className="tabular">{listData.counts[f]}</span>}</button>)}
        <Link className={`filter-chip msg-advanced-filter ${mobileFilters ? 'msg-filter-open' : ''}`} to="/messages/alerts"><Bell size={15}/>线上告警</Link>
        <button className="touch-target-btn msg-filter-trigger" ref={filterTrigger} aria-expanded={mobileFilters} onClick={() => setMobileFilters(!mobileFilters)}><SlidersHorizontal size={16}/>{!mobileFilters && ['all','direct','group'].includes(filter) ? filters[filter] : '筛选'}</button>
      </nav>
      {channelIssues.length > 0 && <div className="msg-source-issues" aria-label="消息来源">{channelIssues.map(({ ch, text }) =>
        <Link key={ch.connectionId} to={`/connections?focus=${encodeURIComponent(ch.connectionId)}`}>
          <i className="msg-dot-warn" aria-hidden="true"/><span>{text}</span><span className="msg-source-action">查看</span>
        </Link>)}</div>}
    </header>
    {!simulation && !online && <div className="msg-notice" role="status">{listData || active ? '已离线，显示的是刚才的内容' : '已离线'}</div>}
    <div className="split-pane">
      <div ref={listRef} className={`split-list msg-list ${threadId ? 'desktop-only' : ''}`} onScroll={e => sessionStorage.setItem(scrollKey, String(e.currentTarget.scrollTop))}>
        {list.error && <RetryNotice error={list.error} retry={list.reload}/>}
        {!listData && list.loading && <Skeleton label="正在读取会话…" lines={5} />}
        {singleUnconnected && <EmptyState
          title={`${channelLabelMap[channel]}暂未接入`}
          description={`完成接入后，即可在这里查看${channelLabelMap[channel]}会话与图片。`}
          action={<Link className="btn btn-primary btn-sm" to={channelConnectHref[channel]}>前往连接管理</Link>}
        />}
        {!singleUnconnected && listData?.items.length === 0 && <div className="msg-empty"><p>{channel === 'all' ? '当前筛选没有会话' : `${channelLabelMap[channel]}当前筛选没有会话`}</p>{!simulation && <Link className="btn btn-sm" to="/connections">查看连接状态</Link>}</div>}
        {listData?.items.map(c => <div key={c.id} className={`msg-row ${selected === c.id ? 'conv-row-selected-desktop' : ''}`}>
          <Link className="msg-row-main" to={c.href}>
            <AvatarWithChannel avatarUrl={c.avatarUrl} char={c.avatarChar} color={c.avatarColor} channel={channelIcon(c.channel)} size={46}/>
            <div className="msg-row-text"><div><strong>{c.title}</strong><time>{c.timeLabel}</time></div><p>{c.connectionLabel && `${c.connectionLabel} · `}{c.thread && (c.chatTitle ? `话题 · ${c.chatTitle} · ` : '话题 · ')}{c.preview}</p></div>
          </Link>
          {c.canSendAsSelf && c.mentionsMe && <Link aria-label={`回复 ${c.title}`} className="mobile-only touch-target-btn" to={`${c.href}?compose=1`}>回复</Link>}
          {c.hasUnconfirmedSend ? <Clock size={16} aria-label="发送待确认"/> : c.unreadCount > 0 && <span className="msg-unread" aria-label={`未读 ${c.unreadCount} 条`}>{c.unreadCount}</span>}
        </div>)}
      </div>
      <section className={`split-detail ${threadId ? '' : 'desktop-only'}`} aria-label="会话详情">
        {thread.error && <RetryNotice error={thread.error} retry={thread.reload}/>}
        {selected && !active && (thread.error ? <div className="msg-empty">
          <h2>会话暂时不可用</h2>{unavailableDraft && unavailableDraft.dirty && <><p>{simulation ? '本机暂存草稿' : '当前标签页的未同步草稿'}</p><blockquote>{unavailableDraft.text}</blockquote></>}
          <Link className="btn" to="/messages">返回消息列表</Link></div> : <>{selectedSummary && <header className="msg-thread-head"><h2>{selectedSummary.title}</h2></header>}<Skeleton label="正在读取会话…" lines={4} variant="text" /></>)}
        {active && <ThreadPane key={`${owner}:${active.conversation.id}:${active.conversation.channel === 'qq' && !!threadId}`} owner={owner} thread={active} explicit={!!threadId} highlight={focusMessage} focusEditor={params.get('compose') === '1'} reload={thread.reload} online={online} channel={threadChannel} privateDrafts={!simulation && active.conversation.channel === 'feishu' ? privateDrafts : undefined}/>}
      </section>
    </div>
  </div>;
}

function ThreadPane({ owner, thread, explicit, highlight, focusEditor, reload, online, channel, privateDrafts }: {
  owner: string; thread: Thread; explicit: boolean; highlight: string | null; focusEditor: boolean; reload: () => void;
  online: boolean; channel?: List['channels'][number]; privateDrafts?: Map<string, DraftSession>;
}) {
  const { conversation: c, permission, messages } = thread;
  const path = `/v1/conversations/${encodeURIComponent(c.id)}`;
  const [draft] = useState(() => privateDrafts?.get(c.id) ?? new DraftSession(bufferKey(owner, c.id), path, thread.draft, !!privateDrafts));
  useSyncExternalStore(draft.subscribe, draft.snapshot);
  const heading = useRef<HTMLHeadingElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const composing = useRef(false);
  const compositionEnd = useRef(-Infinity);
  const requestedRead = useRef<string | null>(null);
  const qq = c.channel === 'qq';
  const pageVisible = useSyncExternalStore(subscribeVisibility, pageIsVisible);
  const [entryBoundary] = useState(() => explicit && qq && !highlight ? thread.unreadBoundary : null);
  const [unreadId, setUnreadId] = useState(entryBoundary?.firstMessageId ?? null);
  const [unreadVisited, setUnreadVisited] = useState(false);
  const [hideDivider, setHideDivider] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pane = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const ai = useResource<Get<'/v1/ai/status'>>('/v1/ai/status');
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const inThread = highlight && messages.some(m => m.id === highlight);
  const anchor = useResource<Message>(highlight && !inThread ? `/v1/messages/${encodeURIComponent(highlight)}` : null);
  const older = anchor.data?.id === highlight && anchor.data.conversationId === c.id && !inThread ? anchor.data : null;
  const [historyPage, setHistoryPage] = useState<{ messages: Message[]; olderCursor: string | null; newerCursor?: string | null } | null>(null);
  const updateHistoricalMessage = useCallback((updated: Message) => {
    setHistoryPage(page => page && { ...page, messages: page.messages.map(m => m.id === updated.id ? updated : m) });
  }, []);
  const [recalledIds, setRecalledIds] = useState<ReadonlySet<string>>(() => new Set());
  useLayoutEffect(() => {
    if (!qq) return;
    const recall = (event: Event) => {
      const {conversationId, messageId} = (event as CustomEvent).detail;
      if (conversationId !== c.id) return;
      // Cover delayed pagination and media reads as well as rows already on screen.
      setRecalledIds(ids => ids.has(messageId) ? ids : new Set([...ids, messageId]));
    };
    window.addEventListener('stonehouse-chat-recall', recall);
    return () => window.removeEventListener('stonehouse-chat-recall', recall);
  }, [qq, c.id]);
  const olderCursor = historyPage ? historyPage.olderCursor : thread.olderCursor;
  const recentIds = new Set(messages.map(m => m.id));
  const detached = Boolean(historyPage?.newerCursor && !historyPage.messages.some(m => recentIds.has(m.id)));
  const newerCursor = detached ? historyPage?.newerCursor : null;
  const history = historyPage?.messages.filter(m => detached || !recentIds.has(m.id)) ?? [];
  const timeline = detached ? history : [...history, ...messages];
  const positioned = older && !timeline.some(m => m.id === older.id) ? [older, ...timeline] : timeline;
  const visible = recalledIds.size ? positioned.map(m => recalledIds.has(m.id)
    ? {...m, text:'消息已撤回', parts:undefined, sourceKey:null} : m) : positioned;
  const viewport = useChatViewport(qq, highlight, bufferKey(owner, c.id) + '.scroll', unreadId, detached);
  useEffect(() => {
    if (!unreadId || viewport.unreadAbove || !explicit) return;
    const timer = window.setTimeout(() => setHideDivider(true), 4500);
    return () => clearTimeout(timer);
  }, [unreadId, viewport.unreadAbove, explicit, unreadVisited]);
  // Keep the reading anchor in the DOM when live arrivals push it out of the latest page.
  const [previousMessages, setPreviousMessages] = useState(messages);
  if (previousMessages !== messages) {
    setPreviousMessages(messages);
    if (qq && !viewport.following && !detached) {
      const old = historyPage?.messages ?? [];
      const displaced = previousMessages.filter(m => !recentIds.has(m.id) && !old.some(item => item.id === m.id));
      if (displaced.length) setHistoryPage({...historyPage, olderCursor:historyPage ? historyPage.olderCursor : previousMessages[0]?.id ?? null,
        messages:[...old, ...displaced]});
    }
  }
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyFocus = useRef<string | null>(null);
  const lastScrollInput = useRef(-Infinity);
  const rememberScrollInput = () => { lastScrollInput.current = performance.now(); };
  const replyTargetId = draft.state.replyToMessageId;
  const replyTarget = visible.find(m => m.id === replyTargetId);
  const replyOrigin = replyTargetId ? `${c.href}?highlightMessage=${encodeURIComponent(replyTargetId)}` : null;
  const connectionHref = `/connections?focus=${encodeURIComponent(permission.connectionId)}`;
  const platformUrl = officialFeishuConversation(c.platformChatUrl);
  const versionAlreadySent = !draft.state.dirty && (messages.some(m => m.mine && m.draftVersion === draft.state.version) || draft.state.sends.some(s => s.draftVersion === draft.state.version));
  const canSubmit = permission.canSendAsSelf && !!draft.state.text.trim() && !draft.conflict && !versionAlreadySent && !busy;

  useEffect(() => {
    mounted.current = true;
    draft.active = true;
    privateDrafts?.set(c.id, draft);
    const resume = () => { if (draft.state.dirty && !draft.conflict) void draft.flush().catch(() => {}); };
    // First reconcile the restored save operation against the server's latest snapshot.
    const timer = setTimeout(resume, 0);
    window.addEventListener('online', resume);
    return () => {
      mounted.current = false;
      clearTimeout(timer);
      window.removeEventListener('online', resume);
      if (privateDrafts && navigator.onLine) resume();
      draft.stop();
      if (privateDrafts) {
        // A save already in flight can resolve after the conversation closes.
        void draft.flush().catch(() => {}).finally(() => {
          if (!draft.active && !draft.state.dirty && privateDrafts.get(c.id) === draft) privateDrafts.delete(c.id);
        });
      }
    };
  }, [draft, c.id, privateDrafts]);
  useEffect(() => { draft.receive(thread.draft, messages); }, [draft, thread.draft, messages]);
  useEffect(() => {
    if (!c.unreadCount && !c.mentionsMe) { requestedRead.current = null; return; }
    if (!explicit || (qq && (!pageVisible || !viewport.following || highlight))) return;
    const through = qq ? thread.readThroughMessageId : null;
    if (qq && thread.readThroughMessageId === null) return;
    const key = through ?? String(c.unreadCount) + '-' + c.mentionsMe;
    if (requestedRead.current === key) return;
    requestedRead.current = key;
    void write('POST', path + '/read', through ? {throughMessageId:through} : undefined, {refresh:!qq})
      .then(() => { if (qq && mounted.current) invalidateQqRead(); })
      .catch(e => {
        if (requestedRead.current === key) requestedRead.current = null;
        if (mounted.current) setNotice(errorMessage(e));
      });
  }, [explicit, path, c.unreadCount, c.mentionsMe, qq, pageVisible, highlight, viewport.following, thread.readThroughMessageId]);
  useEffect(() => {
    if (focusEditor) textarea.current?.focus({preventScroll:true});
    else if (explicit && window.matchMedia?.('(max-width: 899px)').matches) heading.current?.focus({preventScroll:true});
  }, [explicit, focusEditor]);
  useLayoutEffect(() => {
    if (!historyFocus.current) return;
    document.getElementById(`live-msg-${historyFocus.current}`)?.focus({preventScroll:qq});
    historyFocus.current = null;
  }, [historyPage]);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const update = () => pane.current?.style.setProperty('--msg-keyboard-inset', Math.max(0, window.innerHeight - view.height - view.offsetTop) + 'px');
    update(); view.addEventListener('resize', update); view.addEventListener('scroll', update);
    return () => { view.removeEventListener('resize', update); view.removeEventListener('scroll', update); };
  }, []);

  async function act(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNotice('');
    try { await fn(); }
    catch (e) { if (mounted.current) { setNotice(errorMessage(e)); reload(); } }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }
  async function submit(request: SendRequest) {
    try {
      await write<Message>('POST', `${path}/messages`, request, {key: request.clientMessageId});
    } catch (e) {
      if (mounted.current && e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429 && e.code !== 'IDEMPOTENCY_IN_PROGRESS') draft.forgetSend(request);
      throw e;
    }
    if (mounted.current) reload();
  }
  async function recoverSend(send: PendingSend) {
    if (!draft.privateDraft) {
      const request = draft.recoverRequest(send);
      if (request) await submit(request);
      return;
    }
    try {
      const message = await read<Get<'/v1/conversations/{id}/messages/{clientMessageId}'>>(`${path}/messages/${encodeURIComponent(send.clientMessageId)}`);
      if (mounted.current) {
        navigate(message.href, { replace: true });
        draft.forgetSend(send);
        reload();
      }
      return;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }
    const current = await read<Thread>(path + '?limit=30');
    if (!mounted.current) return;
    const request = draft.recoverRequest(send, current.draft);
    if (!request) {
      setNotice('原草稿版本已更新。请在飞书原会话核对此次发送。');
      return;
    }
    await submit(request);
  }
  function send() {
    if (!canSubmit || composing.current) return;
    const { text, replyToMessageId } = draft.state;
    void act(async () => {
      await draft.flush();
      if (!mounted.current || draft.state.text !== text || (draft.state.replyToMessageId ?? null) !== (replyToMessageId ?? null)) return;
      await submit(draft.rememberSend(text.trim(), draft.state.version));
    });
  }
  function loadOlder() {
    if (!olderCursor || busyRef.current) return;
    void act(async () => {
      const page = await read<Thread>(`${path}?beforeMessageId=${encodeURIComponent(olderCursor)}&limit=30`);
      if (!mounted.current) return;
      if (document.activeElement === historyButton.current || (!qq && document.activeElement === document.body)) {
        historyFocus.current = page.messages.at(-1)?.id ?? olderCursor;
      }
      setHistoryPage(current => ({...current, messages:[...page.messages, ...(current?.messages ?? [])], olderCursor:page.olderCursor ?? null}));
    });
  }
  function jumpUnread() {
    if (!entryBoundary || !unreadId) return;
    void act(async () => {
      const query = new URLSearchParams({fromMessageId:unreadId, unreadThroughMessageId:entryBoundary.throughMessageId, limit:'30'});
      if (entryBoundary.firstArrivalMessageId) query.set('unreadFirstArrivalMessageId', entryBoundary.firstArrivalMessageId);
      const page = await read<Thread>(path + '?' + query);
      if (!mounted.current) return;
      const target = page.resolvedUnreadMessageId;
      setUnreadVisited(true);
      setHideDivider(false);
      setUnreadId(target ?? null);
      if (!target) return;
      viewport.locate(target);
      setHistoryPage({messages:page.messages, olderCursor:page.olderCursor, newerCursor:page.newerCursor});
    });
  }
  function loadNewer() {
    if (!newerCursor || busyRef.current) return;
    void act(async () => {
      const page = await read<Thread>(path + '?afterMessageId=' + encodeURIComponent(newerCursor) + '&limit=30');
      if (!mounted.current) return;
      setHistoryPage(current => current && {...current, messages:[...current.messages, ...page.messages], newerCursor:page.newerCursor});
    });
  }
  async function checkOrRetry(m: Message, operation: 'reconcile' | 'retry') {
    if (operation === 'reconcile' && draft.privateDraft) {
      const current = await read<Message>(`/v1/messages/${encodeURIComponent(m.id)}`);
      if (!mounted.current) return;
      setHistoryPage(page => page && { ...page, messages: page.messages.map(item => item.id === current.id ? current : item) });
      if (highlight === current.id) anchor.reload();
      reload();
      return;
    }
    const keyName = `${bufferKey(owner, c.id)}.${m.id}.${operation}`;
    const key = sessionStorage.getItem(keyName) ?? actionKey();
    sessionStorage.setItem(keyName, key);
    try {
      await write('POST', `/v1/messages/${encodeURIComponent(m.id)}/${operation}`, undefined, {key});
      sessionStorage.removeItem(keyName);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) sessionStorage.removeItem(keyName);
      throw e;
    }
  }
  function convert(m: Message) {
    void act(async () => {
      const result = await write<Conversion>('POST', '/v1/tasks/from-source', {source: {type: 'message', id: m.id}});
      if (mounted.current) navigate(result.task.href);
    });
  }
  function applySuggestion() {
    const { text, replyToMessageId } = draft.state;
    void act(async () => {
      await draft.flush();
      if (!mounted.current || !suggestion?.id || text !== draft.state.text || (replyToMessageId ?? null) !== (draft.state.replyToMessageId ?? null)) return;
      const saved = await write<Thread['draft']>('POST', `/v1/ai/reply-suggestions/${encodeURIComponent(suggestion.id)}/apply`, {baseVersion: draft.state.version});
      if (mounted.current) { draft.receive(saved, messages); setSuggestion(null); textarea.current?.focus(); }
    });
  }

  return <div className="msg-thread" ref={pane}>
    <header className="msg-thread-head">{explicit && <Link to="/messages" aria-label="返回消息列表" className="mobile-only touch-target-btn"><ChevronLeft size={20}/></Link>}
      <AvatarWithChannel avatarUrl={c.avatarUrl} char={c.avatarChar} color={c.avatarColor} channel={channelIcon(c.channel)} size={42}/><div><h2 tabIndex={-1} ref={heading}>{c.title}</h2><p>{c.thread ? `话题${c.chatTitle ? ` · ${c.chatTitle}` : ''}` : c.chatTypeLabel}</p>
        <SourceLine source={c.channelLabel} updatedAt={channel?.lastSuccessAt} updatedLabel={channel?.lastSuccessLabel ?? undefined}
          permission={permission.canSendAsSelf ? `可以本人回复${permission.accountLabel ? `（${permission.accountLabel}）` : ''}` : '只能查看'}
          openHref={platformUrl} openLabel="在飞书中打开" /></div>
      <div className="msg-thread-actions">
        {platformUrl && <a href={platformUrl} target="_blank" rel="noreferrer noopener" className="btn btn-sm"><ExternalLink size={15}/>打开飞书原会话</a>}
        {(!permission.canSendAsSelf || messages.some(m => m.canReconcile)) && <Link to={connectionHref} className="btn btn-sm"><Wifi size={15}/>查看连接状态</Link>}
      </div>
      <AskHouseBot record={{ type: 'message', id: c.id }} />
    </header>
    {!permission.canSendAsSelf && <div role="status" className="msg-notice">{permission.reason || '这个会话只能在原应用里回复'}{draft.state.text && ' · 草稿已保留'}</div>}
    {notice && <div className="msg-notice" role="alert">{notice}</div>}
    {messages.some(m => m.canReconcile) && <div className="msg-notice" role="status"><Clock size={14}/> {draft.privateDraft ? '飞书发送结果待确认，请在原会话核对。' : '发送结果待确认 · 正在核对原会话'}</div>}
    <div className={qq ? 'msg-timeline msg-qq-timeline' : 'msg-timeline'}>
    <div className="msg-history" ref={viewport.scroll} onWheel={rememberScrollInput} onTouchMove={rememberScrollInput}
      onPointerDown={rememberScrollInput} onKeyDown={e => {
        if (['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key)) rememberScrollInput();
      }} onScroll={e => {
      viewport.onScroll();
      const el = e.currentTarget;
      if (!qq || !el.clientHeight || el.scrollHeight <= el.clientHeight || performance.now() - lastScrollInput.current > 800) return;
      if (el.scrollTop < 48 && olderCursor && !viewport.following) loadOlder();
      else if (newerCursor && el.scrollHeight - el.scrollTop - el.clientHeight < 48) loadNewer();
    }}><div className="msg-history-content" ref={viewport.content}>
      {olderCursor && <button ref={historyButton} type="button" className="btn btn-sm" aria-disabled={busy} onClick={loadOlder}>加载更早消息</button>}
      {highlight && !inThread && !older && !anchor.loading && <p role="status">{anchor.error || '在此会话中找不到来源消息'}</p>}
      {!visible.length && <p>此会话还没有消息</p>}
      {visible.map(m => {
        const hasParts = Boolean(m.parts?.length);
        const hasInlineImages = Boolean(m.parts?.some(p => p.type === 'image'));
        const showMineAvatar = m.mine && (Boolean(m.authorAvatarUrl) || c.channel === 'qq');
        return <article key={m.id} id={`live-msg-${m.id}`} tabIndex={-1} data-message-id={m.id} data-client-message-id={m.clientMessageId ?? undefined} data-sender={m.mine ? 'me' : 'other'} data-status={m.status} className={`msg-item ${m.mine ? 'msg-mine' : ''} ${showMineAvatar ? 'msg-mine-avatar' : ''}`}>
          {m.id === unreadId && !hideDivider && <span className="msg-unread-divider">以下为进入前未读</span>}
          {(!m.mine || showMineAvatar) && <span className="msg-author-avatar" aria-hidden="true"><ChatAvatarImage
            url={m.authorAvatarUrl} fallback={Array.from(m.authorName)[0] || '我'}/></span>}
          <div className="msg-author">{m.authorName} · {m.timeLabel}
            {m.authorType === 'app' && <span className="pill">应用消息</span>}
            {draft.privateDraft && m.mine && m.clientMessageId && m.status === 'sent' && m.confirmedAt && <span className="pill">应用代发</span>}
            {m.id === highlight && <span className="pill pill-accent">已定位来源消息</span>}
          </div>
          <div className={`${hasParts ? 'msg-parts' : 'msg-bubble'} ${m.id === highlight ? 'message-bubble-highlighted' : ''}`}>
            {hasParts
              ? <MessageParts message={m} channel={c.channel} platformUrl={platformUrl} paginated={!recentIds.has(m.id) && m.id !== older?.id} updateHistoricalMessage={updateHistoricalMessage}/>
              : m.text}
            {c.channel === 'feishu' && m.feishuAttachments?.length ? <FeishuAttachments message={m} platformUrl={platformUrl} skipImages={hasInlineImages}/> : null}
          </div>
          <div className="msg-actions">{m.status && <span>{m.statusLabel}{m.canReconcile && (draft.privateDraft ? ' · 请在飞书核对' : ' · 正在核对原会话')}</span>}
            {m.canReconcile && <button className="btn btn-sm" disabled={busy} onClick={() => void act(() => checkOrRetry(m, 'reconcile'))}>{draft.privateDraft ? '刷新发送状态' : '核对原会话'}</button>}
            {m.canRetry && <button className="btn btn-sm" disabled={busy || !permission.canSendAsSelf} onClick={() => void act(() => checkOrRetry(m, 'retry'))}>重试发送</button>}
            {m.canReplyInThread && permission.canSendAsSelf && <button className="link-muted" disabled={busy || !!draft.conflict} onClick={() => {
              draft.setReplyTarget(m.id);
              textarea.current?.focus();
            }}>在话题中回复</button>}
            {m.sourceKey && <button className="link-muted" disabled={busy} onClick={() => convert(m)}>转待办</button>}
            {m.linkedEventId && <Link className="link-muted" to={`/events/${encodeURIComponent(m.linkedEventId)}`}>查看告警原文</Link>}
          </div>{m.failure && <small>{m.failure.message}</small>}
        </article>;
      })}
      {draft.state.sends.filter(s => !messages.some(m => m.clientMessageId === s.clientMessageId)).map(s => <article className="msg-item msg-mine" key={s.clientMessageId}>{s.text && <p className="msg-bubble">{s.text}</p>}<div className="msg-actions"><span>{s.replyToMessageId && '话题回复 · '}发送请求待核对</span><button disabled={busy} className="btn btn-sm" onClick={() => void act(() => recoverSend(s))}>核对此次请求</button></div></article>)}
      {newerCursor && <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={loadNewer}>加载后续消息</button>}
    </div></div>
    {unreadId && !unreadVisited && viewport.unreadAbove && <button type="button" className="msg-jump-unread" aria-label="回到未读" aria-disabled={busy} onClick={jumpUnread}><span><ArrowUp size={14} aria-hidden="true"/>回到未读</span></button>}
    </div>
    <div className="msg-composer">
      {draft.conflict && <div role="alert" className="msg-notice"><strong>其他设备已修改草稿</strong><p>服务器草稿（{draft.conflict.replyToMessageId || c.thread ? '话题回复' : '原会话'}）{draft.conflict.text || '（空）'}</p><button className="btn btn-sm" onClick={() => draft.resolve(true)}>保留我的草稿</button> <button className="btn btn-sm" onClick={() => draft.resolve(false)}>采用服务器草稿</button></div>}
      {draft.error && !draft.conflict && <div role="alert" className="msg-notice">草稿还没保存：{draft.error} <button className="btn btn-sm" onClick={() => void draft.flush().catch(() => {})}>重新同步草稿</button></div>}
      {draft.privateDraft && draft.state.dirty && (!online || draft.error) && <p className="msg-notice" role="status">这些修改只在当前标签页，刷新或关闭会丢失。</p>}
      {draft.storageError && <div role="alert" className="msg-notice">{draft.privateDraft ? '浏览器没能记下发送编号，草稿仍可编辑和同步。' : '浏览器暂存不可用，离开前请先同步草稿。'}</div>}
      {suggestion && <aside className="msg-notice"><p>{suggestion.result?.text || suggestion.reason}</p>{suggestion.result?.missingInfo && <p>{suggestion.result.missingInfo}</p>}
        {suggestion.result?.basedOnMessageIds.map((id, i) => <Link key={id} className="link-muted" to={`${c.href}?highlightMessage=${encodeURIComponent(id)}`}>查看依据 {i + 1} </Link>)}
        {suggestion.result && <button className="btn btn-sm" disabled={busy || !!draft.conflict} onClick={applySuggestion}>采用为草稿</button>}
        <button className="btn btn-sm" onClick={() => setSuggestion(null)}>关闭建议</button></aside>}
      {replyOrigin && <div className="msg-notice msg-reply-target" id="message-reply-target">
        <Link className="link-muted" to={replyOrigin}>在话题中回复{replyTarget ? ` · ${replyTarget.authorName}` : ''} · 查看原消息</Link>
        <button type="button" className="btn btn-sm" disabled={busy || !!draft.conflict} onClick={() => { draft.setReplyTarget(null); textarea.current?.focus(); }}>取消话题回复</button>
      </div>}
      <textarea className="msg-reply-input" ref={textarea} autoComplete={draft.privateDraft ? 'off' : undefined} aria-label="回复输入框" aria-describedby={replyOrigin ? 'message-reply-target' : undefined} maxLength={4000} rows={2} placeholder={replyOrigin || c.thread ? '回复此话题…' : '回复原会话…'} value={draft.state.text} onChange={e => draft.edit(e.target.value)} onBlur={() => { if (!draft.conflict && draft.state.dirty) void draft.flush().catch(() => {}); }}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; compositionEnd.current = Date.now(); }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current && e.nativeEvent.keyCode !== 229 && Date.now() - compositionEnd.current > 80) { e.preventDefault(); send(); } }}/>
      <div className="msg-compose-tools"><small role="status" className={!draft.state.dirty && (draft.state.text || replyOrigin) ? 'msg-saved' : undefined}>{draft.state.dirty ? online ? '正在保存…' : '离线，联网后自动保存' : draft.state.text || replyOrigin ? '已保存' : ''}</small>
        {ai.data?.enabled && <button className="btn btn-sm" disabled={busy} onClick={() => void act(async () => { const s = await write<Suggestion>('POST', '/v1/ai/reply-suggestions', {conversationId: c.id}); if (mounted.current) setSuggestion(s); })}>建议回复</button>}
        <button className="btn btn-send" disabled={!canSubmit} onClick={send}>发送</button>
      </div>
    </div>
  </div>;
}

export function LiveConnections() {
  const query = useResource<Get<'/v1/connections'>>('/v1/connections');
  const [params, setParams] = useSearchParams();
  const simulation = useLocalSimulation();
  const [editor, setEditor] = useState<MailEditor | null>(null);
  const [feishuEditor, setFeishuEditor] = useState<ChatEditor | null>(null);
  const addFeishu = !simulation && params.get('add') === 'feishu';
  const [notice, setNotice] = useState('');
  const clearAdd = () => {
    if (addFeishu) {
      const next = new URLSearchParams(params);
      next.delete('add');
      setParams(next, { replace: true });
    }
  };
  const edit = (next: MailEditor) => { setNotice(''); setFeishuEditor(null); clearAdd(); setEditor(next); };
  const editFeishu = (next: ChatEditor) => { setNotice(''); setEditor(null); setFeishuEditor(next); };
  useEffect(() => {
    if (addFeishu && !feishuEditor) {
      const origin = document.getElementById('feishu-add');
      if (origin instanceof HTMLButtonElement) editFeishu({ origin });
    }
  }, [addFeishu, feishuEditor]);
  const close = (result?: string) => {
    editor?.origin.focus(); setEditor(null);
    if (result) { setNotice(result); setParams({}); }
  };
  const closeFeishu = () => {
    setFeishuEditor(null);
    feishuEditor?.origin.focus();
    clearAdd();
  };
  const focus = params.get('focus');
  const items = (query.data?.items ?? []).filter(c => c.category !== 'chat' || (simulation ? c.demo : (c.provider === 'feishu' || c.provider === 'qq') && !c.demo));
  const visible = focus ? items.filter(c => c.id === focus) : items;
  const feishu = simulation ? [] : visible.filter(c => c.category === 'chat' && c.provider === 'feishu');
  const otherRows = simulation ? visible : visible.filter(c => c.category !== 'chat' || c.provider !== 'feishu');
  const missingChats = unavailableChats.filter(source => !items.some(c => c.category === 'chat' && c.provider === source.channel));
  const unsupported = simulation ? [] : missingChats.filter(source => !focus || source.id === focus);
  const setup = useResource<ChatSetup>(!simulation && (feishuEditor || feishu.length > 0) ? '/v1/chat/setup' : null);
  return <div className="msg-connections">
    <PageHeader title="连接管理" subtitle="每个来源能读什么、能不能以你的身份回复、最近一次更新。"
      actions={<div className="msg-connection-toolbar">{!simulation && <AddFeishuButton open={editFeishu}/>}<AddMailButton open={edit} secondary={!simulation}/></div>} />
    <MailCallbackNotice result={params.get('mail')} ready={!query.loading} />
    {!simulation && <ChatCallbackNotice result={params.get('feishu')} ready={!query.loading} />}
    {editor && <MailConnectionForm key={editor.connection?.id || 'add'} editor={editor} close={close}/>}
    {feishuEditor && <FeishuConnectionForm key={feishuEditor.connection?.id || 'add'} editor={feishuEditor} setup={setup} close={closeFeishu}/>}
    {notice && <p className="msg-notice" role="status">{notice} <Link className="btn btn-sm" to="/email">查看邮箱</Link></p>}
    {query.error && <RetryNotice error={query.error} retry={query.reload}/>}
    {query.loading && <Skeleton label="正在读取连接…" lines={4} />}
    <nav aria-label="选择连接" className="filter-bar msg-filters">
      <button className={`filter-chip ${focus ? '' : 'active-soft'}`} aria-pressed={!focus} onClick={() => setParams({})}>全部</button>
      {!simulation && missingChats.map(source => <button key={source.id} className={`filter-chip ${focus === source.id ? 'active-soft' : ''}`} aria-pressed={focus === source.id} onClick={() => setParams({ focus: source.id })}>{source.name}</button>)}
      {items.map(c => {
        const repeated = items.some(other => other.id !== c.id && other.category === 'email' && other.provider === c.provider);
        const label = supportsMail(c) ? mailFilterLabel(c.provider, c.accountLabel, c.displayName, repeated) : c.displayName;
        return <button key={c.id} className={`filter-chip ${focus === c.id ? 'active-soft' : ''}`} title={c.displayName}
          aria-label={c.displayName} aria-pressed={focus === c.id} onClick={() => setParams({focus: c.id})}>{label}</button>;
      })}
    </nav>
    {query.data && !visible.length && !unsupported.length && <p>{focus ? '找不到指定连接。可切换到全部来源。' : '尚未添加连接。'}</p>}
    {(visible.length > 0 || unsupported.length > 0) && <div className="msg-connections-list">
      <div className="msg-connection-head" aria-hidden="true"><span>来源</span><span>读取权限</span><span>本人回复权限</span><span>最近同步</span><span>操作</span></div>
      {feishu.map(c => <ConnectionRow key={c.id} c={c} reload={query.reload} editMail={edit} editFeishu={editFeishu} setup={setup} focused={focus === c.id}/>)}
      {unsupported.map(source => <article className="msg-connection msg-connection-unavailable" key={source.id} aria-label={`${source.name}连接`}>
        <div><h2>{source.name}</h2><p>个人会话未接入</p></div>
        <dl><div><dt>读取权限</dt><dd>未接入</dd></div><div><dt>本人回复权限</dt><dd>未接入</dd></div><div><dt>最近同步</dt><dd>暂无记录</dd></div></dl>
      </article>)}
      {otherRows.map(c => <ConnectionRow key={c.id} c={c} reload={query.reload} editMail={edit} editFeishu={editFeishu} setup={setup} focused={focus === c.id}/>)}
    </div>}
    {(!focus || focus === 'calends') && <CalendsConnection />}
    {!focus && <SavedConnections />}
  </div>;
}

function ConnectionRow({ c, reload, editMail, editFeishu, setup, focused = false }: {
  c: Connection; reload: () => void; editMail: (editor: MailEditor) => void; editFeishu: (editor: ChatEditor) => void;
  setup: { data: ChatSetup | null; error: string | null; reload: () => void }; focused?: boolean;
}) {
  // §6.3: actions live behind "···"; they are already shown when something needs fixing or this source was opened directly.
  const [actionsOpen, setActionsOpen] = useState(focused || c.status !== 'ok');
  const actionsId = useId();
  const moreButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const lock = useRef(false);
  const isFeishu = c.category === 'chat' && c.provider === 'feishu' && !c.demo;
  const isChangke = !c.demo && c.category === 'campus' && c.provider === 'changke';
  const isRealQq = !c.demo && c.category === 'chat' && c.provider === 'qq';
  const edges = useResource<Get<'/v1/bridge/edges'>>(
    isRealQq && actionsOpen && c.status !== 'disconnected' ? '/v1/bridge/edges' : null,
    { freshOnly: true, skipQqRead: true },
  );
  const qqEdge = edges.data?.items?.find(edge => !edge.revoked && edge.connections?.some(source =>
    source.id === c.id && source.channel === 'qq' && !source.qqAccountRole));
  const qq = qqEdge?.connections.find(source => source.id === c.id);
  const replyEnabled = qq ? qq.canSendAsSelf || !!qq.allowedSendKinds?.length : c.canSendAsSelf;
  const grant = !setup.error ? setup.data?.accounts.find(account => account.connectionId === c.id) : undefined;
  const known = !!setup.data && !setup.error;
  const readScope = isFeishu ? <FeishuReadScope grant={grant} known={known}/> : (c.canRead ? c.readScope : '未授权读取');
  let replyScope: ReactNode = c.replyScope;
  if (isFeishu) replyScope = <FeishuReplyScope connection={c} grant={grant} known={known}/>;
  else if ((c.demo || c.provider === 'qq') && c.category === 'chat') {
    if (!c.canSendAsSelf) replyScope = '不能回复';
    else if (isRealQq) replyScope = c.replyScope;
    else replyScope = c.status === 'ok' ? '允许本人回复' : `已授权，${c.statusLabel}`;
  }
  async function retryChangke() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setStatus('');
    try {
      await write('POST', '/v1/campus/changke/retry');
      setStatus('已安排重试同步，稍后刷新查看最新结果');
      reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SZU_RETRY_COOLDOWN') {
        setStatus('距离上次尝试未满 10 分钟，请稍后再试');
      } else if (e instanceof ApiError && e.code === 'SZU_RETRY_NOT_NEEDED') {
        setStatus('当前连接状态无需手动重试，已刷新最新进度');
      } else {
        setStatus(errorMessage(e));
      }
      reload();
    } finally { lock.current = false; setBusy(false); }
  }
  async function update(action: 'permission' | 'reauthorize' | 'sync') {
    if (lock.current) return;
    lock.current = true; setBusy(true); setStatus('');
    const path = `/v1/connections/${encodeURIComponent(c.id)}`;
    try {
      if (action === 'permission') {
        const permission = qq && !replyEnabled
          ? {canSendAsSelf: true, allowedSendKinds: ['direct']}
          : {canSendAsSelf: !replyEnabled};
        const saved = await write<Connection>('PUT', `${path}/permissions`, permission, {version: qq?.version ?? c.version});
        setStatus(saved.canSendAsSelf ? (qq ? '已开启已有私聊回复' : '已开启本人回复权限') : '已关闭本人回复');
      } else if (action === 'reauthorize') {
        await write('POST', `${path}/reauthorize`); setStatus('已更新模拟授权');
      } else {
        await write('POST', `${path}/sync`); setStatus('同步已排队');
      }
    } catch (e) {
      setStatus(e instanceof ApiError && e.status === 412 ? '连接已在其他设备更新，请核对最新权限后再操作。' : errorMessage(e)); reload();
    } finally { lock.current = false; setBusy(false); }
  }
  const unifiedCoverageError = !!c.coverage && c.coverage.ok === 0 && !!c.lastErrorCode &&
    c.coverage.failed.length > 1 && c.coverage.failed.every(s => s.lastErrorCode === c.lastErrorCode);
  return <article className="msg-connection" aria-label={`${c.displayName}连接`}>
    <div><h2>{supportsMail(c) && c.accountLabel ? mailProviderName(c.provider) : c.displayName} <Badge tone={c.status === 'ok' ? 'ok' : 'warn'}>{c.statusLabel}</Badge> {c.demo && <Badge>模拟数据</Badge>}</h2><small>{c.accountLabel}</small>{c.note && <p>{c.note}</p>}
      {isFeishu && <FeishuAccountDetails connection={c} grant={grant} setupError={!!setup.error} reload={setup.reload}/>}
      {c.coverage && <p>{unifiedCoverageError
        ? `${c.coverage.label} · 诊断代码 ${c.lastErrorCode}`
        : `${c.coverage.label}${c.coverage.failed.map(s => ` · ${s.label}（${s.lastErrorCode ?? '同步失败'}）`).join('')}`
      }</p>}
      {!c.coverage && isChangke && c.status === 'error' && c.lastErrorCode && <p>诊断代码 · {c.lastErrorCode}</p>}</div>
    <dl>
      <div><dt>读取权限</dt><dd>{readScope}</dd></div>
      <div><dt>本人回复权限</dt><dd>{replyScope}</dd></div>
      <div><dt>最近同步</dt><dd>{c.lastSuccessAt ? <time dateTime={c.lastSuccessAt} title={c.lastSuccessAt}>{c.lastSuccessLabel || c.lastSuccessAt}</time> : '暂无记录'}</dd></div>
    </dl>
    <div className="msg-connection-more">
      <button type="button" ref={moreButton} className="ui-icon-btn msg-more-btn" aria-label={`${c.displayName} 的更多操作`}
        aria-expanded={actionsOpen} aria-controls={actionsId} data-tooltip="更多操作" onClick={() => setActionsOpen(v => !v)}>
        <MoreHorizontal size={17} aria-hidden="true" />
      </button>
      {c.category === 'code' && c.status === 'disconnected' && <Link className="btn btn-sm" to="/portfolio">前往作品集连接</Link>}
      {status && <span role="status">{status}</span>}
    </div>
    {/* Kept mounted while hidden so confirm steps, notices and focus return in the action components survive. */}
    <div id={actionsId} className="msg-actions msg-action-panel" hidden={!actionsOpen} role="group" aria-label={`${c.displayName} 的操作`}
      onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); setActionsOpen(false); moreButton.current?.focus(); } }}>
      {supportsMail(c) && <MailAccountActions connection={c} open={editMail} />}
      {isFeishu && <FeishuAccountActions connection={c} grant={grant} open={editFeishu} reload={reload}/>}
      {isChangke && c.status === 'error' && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void retryChangke()}>重试同步</button>}
      {isChangke && <Link className="btn btn-sm" to="/campus">前往校园来源</Link>}
      {edges.error && isRealQq && <RetryNotice error={edges.error} retry={edges.reload}/>}
      {qq && <button type="button" className="btn btn-sm"
        disabled={busy || (!replyEnabled && (!qqEdge?.online || !qq.canRead || qq.status !== 'ok' || qq.channelState !== 'online'))}
        onClick={() => void update('permission')}>{replyEnabled ? '关闭本人回复' : '开启已有私聊回复'}</button>}
      {c.demo && c.category === 'chat' && <button className="btn btn-sm" disabled={busy} onClick={() => void update('permission')}>{c.canSendAsSelf ? '关闭回复' : '开放回复'}</button>}
      {c.demo && c.status !== 'disconnected' && <button className="btn btn-sm" disabled={busy} onClick={() => void update('reauthorize')}>重新授权</button>}
      {c.demo && (c.category === 'campus' || c.category === 'code') && c.status !== 'disconnected' && <button className="btn btn-sm" disabled={busy} onClick={() => void update('sync')}>立即同步</button>}
    </div>
  </article>;
}
