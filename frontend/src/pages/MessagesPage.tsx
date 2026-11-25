import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  MessageCircle,
  Paperclip,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Wifi,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import { AvatarWithChannel, CHANNEL_LABEL, ChannelInlineIcon } from '../components/ChannelBadge';
import { LiveMessages } from '../live/Messaging';
import { useLive } from '../live/api';
import type { ChatMessage, Conversation } from '../types/models';

type MsgFilter = 'attention' | 'all' | 'unread' | 'mentions' | 'direct' | 'group';

export const MessagesPage: React.FC<{ alertsMode?: boolean }> = (props) => {
  const live = useLive();
  return live && !props.alertsMode ? <LiveMessages /> : <DemoMessagesPage {...props} />;
};

const DemoMessagesPage: React.FC<{ alertsMode?: boolean }> = ({ alertsMode = false }) => {
  const { threadId } = useParams<{ threadId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const {
    conversations,
    connections,
    drafts,
    setDraft,
    sendReply,
    sendingThreads,
    confirmPendingMessage,
    retryFailedMessage,
    ensurePendingDemoMessage,
    markThreadRead,
    convertToTask,
    events,
    viewFilters,
    setViewFilter,
    scrollPositions,
    demoSimulateTimeout,
    setPageIndexOpen,
    getChannelConnection,
  } = useAppStore();

  const savedFilter = (viewFilters['messages'] as MsgFilter) || 'attention';
  const [filter, setFilterState] = useState<MsgFilter>(savedFilter);
  const [mobileFilterSheetOpen, setMobileFilterSheetOpen] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string>('evt-api-gateway');
  const [alertTab, setAlertTab] = useState<'all' | 'pending'>('all');
  const [viewportBottomInset, setViewportBottomInset] = useState(0);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  // P0-1: Chinese IME composition tracking
  const isComposingRef = useRef(false);
  const compositionEndedAtRef = useRef(0);

  const setFilter = (next: MsgFilter) => {
    setFilterState(next);
    setViewFilter('messages', next);
  };

  const demoState = searchParams.get('demoState');
  const highlightMessageId = searchParams.get('highlightMessage');
  const activeThreadId = threadId ?? 'conv-design';

  useEffect(() => {
    if (demoState === 'pending') {
      ensurePendingDemoMessage(activeThreadId);
    }
  }, [demoState, activeThreadId, ensurePendingDemoMessage]);

  // P0-4: Scroll highlighted source message bubble into view
  useEffect(() => {
    if (!highlightMessageId) return;
    const el = document.querySelector(`[data-message-id="${highlightMessageId}"]`);
    if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
      (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightMessageId, activeThreadId]);

  // P1-6: Restore inner conversation list scroll position
  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    el.scrollTop = scrollPositions.current['messages-list'] ?? 0;
    const onScroll = () => {
      scrollPositions.current['messages-list'] = el.scrollTop;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollPositions, alertsMode, threadId]);

  // Keep mobile composer visible above software keyboard via visualViewport API
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setViewportBottomInset(offset);
    };
    vv.addEventListener('resize', onResize);
    vv.addEventListener('scroll', onResize);
    return () => {
      vv.removeEventListener('resize', onResize);
      vv.removeEventListener('scroll', onResize);
    };
  }, []);

  // P1-5: Dynamic, truthful filter collections and counts from single store
  const attentionCount = useMemo(
    () => conversations.filter((c) => c.needsAttention).length,
    [conversations]
  );
  const unreadCount = useMemo(
    () => conversations.filter((c) => c.unreadCount > 0).length,
    [conversations]
  );
  const mentionsCount = useMemo(
    () => conversations.filter((c) => c.mentionsMe).length,
    [conversations]
  );

  const filteredConversations = useMemo(() => {
    return conversations.filter((c) => {
      if (filter === 'all') return true;
      if (filter === 'attention') return c.needsAttention;
      if (filter === 'unread') return c.unreadCount > 0;
      if (filter === 'mentions') return c.mentionsMe;
      if (filter === 'direct') return c.chatType === 'direct';
      if (filter === 'group') return c.chatType === 'group';
      return true;
    });
  }, [conversations, filter]);

  // P0-A: When an explicit :threadId param is provided and does not exist, NEVER fall back to conversations[0]!
  const isExplicitThreadMissing = Boolean(
    threadId && !conversations.some((c) => c.id === threadId)
  );
  const activeConv: Conversation | undefined = isExplicitThreadMissing
    ? undefined
    : conversations.find((c) => c.id === activeThreadId) ?? conversations[0];

  // P0-2: Live channel connection status & reply permission from single connections store
  const wechatConn = connections.find((c) => c.id === 'conn-wechat');
  const feishuConn = connections.find((c) => c.id === 'conn-feishu');
  const activeChannelConn = activeConv ? getChannelConnection(activeConv.channel) : undefined;
  const canReplyInActiveChannel = Boolean(
    activeChannelConn && activeChannelConn.canReplyAsSelf && activeChannelConn.status === '正常'
  );

  const pendingMessages =
    activeConv?.messages.filter((m) => m.status === 'pending_confirmation') ?? [];
  const hasPending = pendingMessages.length > 0;
  const currentDraft = activeConv ? drafts[activeConv.id] ?? '' : '';
  const isSending = activeConv ? Boolean(sendingThreads[activeConv.id]) : false;

  // P0-1: Check if current draft matches an already-pending/sending message to block duplicate send
  const hasDuplicatePendingForDraft = Boolean(
    activeConv &&
      currentDraft.trim() &&
      activeConv.messages.some(
        (m) =>
          m.sender === 'me' &&
          (m.status === 'pending_confirmation' || m.status === 'sending') &&
          m.content.trim() === currentDraft.trim()
      )
  );

  const pendingAlertsCount = events.filter((e) => e.status === 'pending').length;
  const visibleAlertEvents = useMemo(
    () => (alertTab === 'pending' ? events.filter((e) => e.status === 'pending') : events),
    [events, alertTab]
  );
  const selectedAlert =
    visibleAlertEvents.find((e) => e.id === selectedEventId) ?? visibleAlertEvents[0];

  const handleSend = async () => {
    if (!activeConv || isSending || !currentDraft.trim()) return;
    if (!canReplyInActiveChannel || hasDuplicatePendingForDraft) return;
    await sendReply(activeConv.id);
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // P0-4: Message-level convert-to-task with account + threadId + messageId + anchor route
  const handleConvertMessageToTask = (conv: Conversation, msg: ChatMessage) => {
    const channelName = CHANNEL_LABEL[conv.channel];
    const cleanSnippet = msg.content.replace(/^@你\s*/, '').slice(0, 24);
    const defaultTitle =
      msg.id === 'm-d-1' ? '看新版首页稿' : `${conv.title}：${cleanSnippet}`;
    const res = convertToTask({
      title: defaultTitle,
      dueLabel: '11 月 19 日 17:00',
      sourceRef: {
        type: 'message',
        id: msg.id,
        account: channelName,
        threadId: conv.id,
        messageId: msg.id,
        label: `${conv.title} · ${msg.content.slice(0, 28)}`,
        route: `/messages/${conv.id}?highlightMessage=${msg.id}`,
      },
    });
    navigate(`/tasks/${res.task.id}/edit`);
  };

  const isMobileThreadRoute = Boolean(threadId) && !alertsMode;

  const renderChannelStatusText = (conn: typeof wechatConn) => {
    if (!conn) return '未配置';
    if (conn.status !== '正常') return `${conn.status}`;
    if (!conn.canReplyAsSelf) return `仅读 · ${conn.lastSyncAt}`;
    return `正常 · ${conn.lastSyncAt}`;
  };

  const renderChannelDotColor = (conn: typeof wechatConn) => {
    if (!conn || conn.status !== '正常') return 'var(--accent)';
    if (!conn.canReplyAsSelf) return 'var(--status-warn)';
    return 'var(--status-ok)';
  };

  return (
    <div className="demo-msg-1">
      {/* HEADER + FILTERS */}
      <div
        className={[isMobileThreadRoute ? 'desktop-only' : undefined, 'demo-msg-2'].filter(Boolean).join(' ')}
      >
        {/* DESKTOP HEADER (06-messages-desktop.png) */}
        <div className="desktop-only demo-msg-3">
          <div className="demo-msg-4">
            <div className="page-icon-box">
              <MessageCircle size={24} strokeWidth={1.7} />
            </div>
            <div>
              <h1 className="page-title demo-msg-5">
                消息
              </h1>
              <p className="page-subtitle demo-msg-6">
                微信、飞书的会话在一处；线上告警单独一栏
              </p>
            </div>
          </div>

          <div className="filter-bar demo-msg-7">
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'attention' ? 'active' : ''}`}
              onClick={() => {
                setFilter('attention');
                if (alertsMode) navigate('/messages');
              }}
            >
              <span>需要看</span>
              <span className="tabular demo-msg-8">
                {attentionCount}
              </span>
            </button>
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setFilter('all');
                if (alertsMode) navigate('/messages');
              }}
            >
              全部
            </button>
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'unread' ? 'active' : ''}`}
              onClick={() => {
                setFilter('unread');
                if (alertsMode) navigate('/messages');
              }}
            >
              <span>未读</span>
              {unreadCount > 0 && <span className="filter-chip-count">{unreadCount}</span>}
            </button>
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'mentions' ? 'active' : ''}`}
              onClick={() => {
                setFilter('mentions');
                if (alertsMode) navigate('/messages');
              }}
            >
              <span>@我</span>
              <span className="filter-chip-count">{mentionsCount}</span>
            </button>
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'direct' ? 'active' : ''}`}
              onClick={() => {
                setFilter('direct');
                if (alertsMode) navigate('/messages');
              }}
            >
              私聊
            </button>
            <button
              type="button"
              className={`filter-chip ${!alertsMode && filter === 'group' ? 'active' : ''}`}
              onClick={() => {
                setFilter('group');
                if (alertsMode) navigate('/messages');
              }}
            >
              群聊
            </button>

            <span className="demo-msg-9"
            />

            <button
              type="button"
              className={`filter-chip ${alertsMode ? 'active-soft' : ''}`}
              onClick={() => navigate('/messages/alerts')}
            >
              <Bell size={15} color="var(--accent)" />
              <span>线上告警</span>
              <span className="filter-chip-count">{events.length}</span>
            </button>
          </div>

          {/* Live Channel Status Strip bound to connections store (P0-2) */}
          {!alertsMode && (
            <div className="demo-msg-10"
            >
              <span className="demo-msg-11">
                <ChannelInlineIcon channel="wechat" />
                <strong className="demo-msg-12">微信</strong>
                <span style={{ color: renderChannelDotColor(wechatConn) }}>●</span>
                <span>{renderChannelStatusText(wechatConn)}</span>
              </span>
              <span className="demo-msg-13">|</span>
              <span className="demo-msg-11">
                <ChannelInlineIcon channel="feishu" />
                <strong className="demo-msg-12">飞书</strong>
                <span style={{ color: renderChannelDotColor(feishuConn) }}>●</span>
                <span>{renderChannelStatusText(feishuConn)}</span>
              </span>
            </div>
          )}
        </div>

        {/* MOBILE MERGED HEADER (06-messages-iphone.png — no duplicate top brand bar!) */}
        <div className="mobile-only">
          <div className="demo-msg-14">
            <div className="demo-msg-15"
            >
              <div className="demo-msg-16">
                <div className="page-icon-box demo-msg-17">
                  <MessageCircle size={22} strokeWidth={1.7} />
                </div>
                <div className="demo-msg-18">
                  <div className="demo-msg-19">
                    <h1 className="page-title demo-msg-20">
                      消息
                    </h1>
                    <button
                      type="button"
                      onClick={() => setPageIndexOpen(true)}
                      className="pill demo-msg-21"
                      aria-label="打开演示控制与目录"
                    >
                      演示
                    </button>
                  </div>
                  <p className="page-subtitle demo-msg-22">
                    微信、飞书的会话在一处；线上告警单独一栏
                  </p>
                </div>
              </div>

              <button
                type="button"
                className="touch-target-btn"
                onClick={() => navigate('/search')}
                aria-label="搜索"
              >
                <Search size={21} strokeWidth={1.7} />
              </button>
            </div>

            {/* Mobile Filter Bar with >= 44x44 touch targets (P0-7) */}
            <div className="demo-msg-23"
            >
              <div className="demo-msg-24">
                <button
                  type="button"
                  className="touch-target-btn"
                  onClick={() => {
                    setFilter('attention');
                    if (alertsMode) navigate('/messages');
                  }}
                >
                  <span
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      fontSize: 14,
                      fontWeight: !alertsMode && filter === 'attention' ? 600 : 450,
                      background:
                        !alertsMode && filter === 'attention' ? 'var(--accent-soft)' : 'transparent',
                      color:
                        !alertsMode && filter === 'attention'
                          ? 'var(--accent-text)'
                          : 'var(--text-primary)',
                    }}
                  >
                    需要看 {attentionCount}
                  </span>
                </button>
                <button
                  type="button"
                  className="touch-target-btn"
                  onClick={() => {
                    setFilter('unread');
                    if (alertsMode) navigate('/messages');
                  }}
                >
                  <span
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      fontSize: 14,
                      fontWeight: !alertsMode && filter === 'unread' ? 600 : 450,
                      background:
                        !alertsMode && filter === 'unread' ? 'var(--accent-soft)' : 'transparent',
                      color:
                        !alertsMode && filter === 'unread'
                          ? 'var(--accent-text)'
                          : 'var(--text-primary)',
                    }}
                  >
                    未读
                  </span>
                </button>
                <button
                  type="button"
                  className="touch-target-btn"
                  onClick={() => {
                    setFilter('mentions');
                    if (alertsMode) navigate('/messages');
                  }}
                >
                  <span
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      fontSize: 14,
                      fontWeight: !alertsMode && filter === 'mentions' ? 600 : 450,
                      background:
                        !alertsMode && filter === 'mentions' ? 'var(--accent-soft)' : 'transparent',
                      color:
                        !alertsMode && filter === 'mentions'
                          ? 'var(--accent-text)'
                          : 'var(--text-primary)',
                    }}
                  >
                    @我 {mentionsCount}
                  </span>
                </button>
              </div>

              <button
                type="button"
                className="touch-target-btn demo-msg-25"
                onClick={() => setMobileFilterSheetOpen((v) => !v)}
                aria-expanded={mobileFilterSheetOpen}
              >
                <SlidersHorizontal size={15} />
                <span>筛选</span>
              </button>
            </div>

            {mobileFilterSheetOpen && (
              <div
                className="card-subtle demo-msg-26"
              >
                {(
                  [
                    ['all', `全部 (${conversations.length})`],
                    ['direct', '私聊'],
                    ['group', '群聊'],
                  ] as [MsgFilter, string][]
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={[`btn btn-sm ${!alertsMode && filter === k ? 'btn-primary' : ''}`, 'demo-msg-27'].filter(Boolean).join(' ')}
                    onClick={() => {
                      setFilter(k);
                      setMobileFilterSheetOpen(false);
                      if (alertsMode) navigate('/messages');
                    }}
                  >
                    {lbl}
                  </button>
                ))}
                <button
                  type="button"
                  className={[`btn btn-sm ${alertsMode ? 'btn-primary' : 'btn-soft'}`, 'demo-msg-27'].filter(Boolean).join(' ')}
                  onClick={() => {
                    setMobileFilterSheetOpen(false);
                    navigate('/messages/alerts');
                  }}
                >
                  <Bell size={13} />
                  <span>线上告警 {events.length}</span>
                </button>
              </div>
            )}
          </div>

          {/* Full-bleed horizontal channel status band (matches 06-messages-iphone.png) */}
          {!alertsMode && (
            <div className="demo-msg-28"
            >
              <span>
                <span style={{ color: renderChannelDotColor(wechatConn), marginRight: 6 }}>●</span>
                微信 {renderChannelStatusText(wechatConn)}
              </span>
              <span className="demo-msg-13">|</span>
              <span>
                <span style={{ color: renderChannelDotColor(feishuConn), marginRight: 6 }}>●</span>
                飞书 {renderChannelStatusText(feishuConn)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ===================================================
          MODE A: #43 消息中的线上告警 (P0-6: strictly bound to selected event!)
      =================================================== */}
      {alertsMode ? (
        <div className="demo-msg-29">
          <div className="demo-msg-30"
          >
            <span className="demo-msg-31">
              线上告警 <span className="pill pill-accent tabular">{events.length}</span>
            </span>
            <button
              type="button"
              className={`filter-chip ${alertTab === 'all' ? 'active-soft' : ''}`}
              onClick={() => setAlertTab('all')}
            >
              全部事件
            </button>
            <button
              type="button"
              className={`filter-chip ${alertTab === 'pending' ? 'active-soft' : ''}`}
              onClick={() => setAlertTab('pending')}
            >
              待处理 <span className="filter-chip-count">{pendingAlertsCount}</span>
            </button>
            <button
              type="button"
              className="link-muted demo-msg-32"
              onClick={() => navigate('/events')}
            >
              <span>前往 Homelab 事件与告警</span>
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="split-pane">
            <div className="split-list demo-msg-33">
              {visibleAlertEvents.map((ev) => {
                const isSelected = selectedAlert?.id === ev.id;
                const isRec = ev.status === 'recovered';
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEventId(ev.id)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '12px 12px',
                      borderRadius: 10,
                      border: 'none',
                      background: isSelected ? 'var(--bg-selected-warm)' : 'transparent',
                      marginBottom: 4,
                    }}
                  >
                    <div className="demo-msg-34">
                      {isRec ? (
                        <CheckCircle2 size={18} color="var(--status-ok)" />
                      ) : (
                        <AlertCircle size={18} color="var(--accent)" />
                      )}
                      <div className="demo-msg-18">
                        <div className="demo-msg-35">
                          {isRec && !ev.title.includes('已恢复') ? `${ev.title}已恢复` : ev.title}
                        </div>
                        <div className="demo-msg-36">
                          {ev.service} · {ev.metric}
                        </div>
                      </div>
                    </div>
                    <span className="tabular demo-msg-37">
                      {ev.timeLabel}
                    </span>
                  </button>
                );
              })}
            </div>

            {selectedAlert && (
              <div className="split-detail demo-msg-38">
                <div className="demo-msg-39">
                  <div>
                    <div className="demo-msg-40">
                      <h2 className="demo-msg-41">
                        {selectedAlert.status === 'recovered' &&
                        !selectedAlert.title.includes('已恢复')
                          ? `${selectedAlert.title}已恢复`
                          : selectedAlert.title}
                      </h2>
                      <span
                        className={`pill ${
                          selectedAlert.status === 'recovered' ? 'pill-ok' : 'pill-accent'
                        }`}
                      >
                        {selectedAlert.status === 'recovered' ? '已恢复' : '待处理'}
                      </span>
                    </div>
                    <p className="demo-msg-42">
                      {selectedAlert.summary}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => navigate(`/events/${selectedAlert.id}`)}
                  >
                    查看事件
                  </button>
                </div>

                <div className="card-subtle demo-msg-43">
                  <div className="demo-msg-44">
                    <span className="demo-msg-45">关联服务</span>
                    <span>{selectedAlert.service}</span>
                    <span className="demo-msg-45">关联设备</span>
                    <span>{selectedAlert.deviceName}</span>
                    <span className="demo-msg-45">最近更新</span>
                    <span className="tabular">{selectedAlert.timeLabel}</span>
                    <span className="demo-msg-45">当前状态</span>
                    <span>{selectedAlert.currentValue ?? selectedAlert.summary}</span>
                    {selectedAlert.status === 'recovered' && selectedAlert.recoveredAt && (
                      <>
                        <span className="demo-msg-45">恢复时间</span>
                        <span className="tabular">{selectedAlert.recoveredAt}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* P0-6: Render trend ONLY when this specific event actually has trend data; otherwise show real timeline! */}
                {selectedAlert.trend ? (
                  <div className="card demo-msg-46">
                    <div className="demo-msg-47">
                      {selectedAlert.trend.title}（峰值 {selectedAlert.peakValue ?? '—'}）
                    </div>
                    <svg className="demo-msg-48" viewBox="0 0 420 96">
                      <polyline
                        fill="none"
                        stroke="#D97757"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={selectedAlert.trend.points
                          .map((pt, i, arr) => {
                            const x = 14 + (i / Math.max(1, arr.length - 1)) * 392;
                            const y = 82 - (pt.value / selectedAlert.trend!.yMax) * 68;
                            return `${x.toFixed(1)},${y.toFixed(1)}`;
                          })
                          .join(' ')}
                      />
                      {selectedAlert.trend.points.map((pt, i, arr) => {
                        if (!pt.note) return null;
                        const x = 14 + (i / Math.max(1, arr.length - 1)) * 392;
                        const y = 82 - (pt.value / selectedAlert.trend!.yMax) * 68;
                        const isRecNode = pt.note.includes('已恢复');
                        return (
                          <circle
                            key={`${pt.time}-${i}`}
                            cx={x}
                            cy={y}
                            r="4"
                            fill="#FAF9F5"
                            stroke={isRecNode ? '#4D8B55' : '#D97757'}
                            strokeWidth="2.5"
                          />
                        );
                      })}
                    </svg>
                    <div
                      className="tabular demo-msg-49"
                    >
                      {selectedAlert.trend.points
                        .filter((_, idx, arr) => idx === 0 || idx === arr.length - 1 || Boolean(arr[idx].note))
                        .map((pt, idx) => (
                          <span key={`${pt.time}-${idx}`}>{pt.note ?? pt.time}</span>
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="card demo-msg-46">
                    <div className="demo-msg-50">
                      事件时间线（当前仍待处理）
                    </div>
                    <div className="demo-msg-51">
                      {selectedAlert.timeline.map((step, idx) => (
                        <div className="demo-msg-52" key={idx}>
                          <span className="tabular demo-msg-53">
                            {step.time}
                          </span>
                          <div>
                            <div className="demo-msg-54">{step.label}</div>
                            <div className="demo-msg-45">{step.detail}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ===================================================
           MODE B: #06 消息 + #07 会话与台内回复 + #08 发送结果待确认
        =================================================== */
        <div className="split-pane">
          {/* LEFT CONVERSATION LIST */}
          <div
            ref={listScrollRef}
            className={[`split-list ${isMobileThreadRoute ? 'desktop-only' : ''}`, 'demo-msg-55'].filter(Boolean).join(' ')}
          >
            {filteredConversations.map((conv) => {
              const isSelected = activeConv?.id === conv.id;
              const convHasPending = conv.messages.some((m) => m.status === 'pending_confirmation');
              const hasDraft = Boolean((drafts[conv.id] ?? '').trim()) && conv.id !== 'conv-design';

              return (
                <div
                  key={conv.id}
                  className={[isSelected ? 'conv-row-selected-desktop' : undefined, 'demo-msg-56'].filter(Boolean).join(' ')}
                >
                  <button className="demo-msg-57"
                    type="button"
                    onClick={() => {
                      markThreadRead(conv.id);
                      navigate(`/messages/${conv.id}`);
                    }}
                  >
                    <AvatarWithChannel
                      char={conv.avatarChar}
                      color={conv.avatarColor}
                      channel={conv.channel}
                      size={46}
                    />
                    <div className="demo-msg-58">
                      <div className="demo-msg-59"
                      >
                        <span className="demo-msg-60"
                        >
                          {conv.title}
                        </span>
                        <span
                          className="tabular demo-msg-61"
                        >
                          {conv.timeLabel}
                        </span>
                      </div>

                      <div className="demo-msg-62"
                      >
                        {hasDraft && (
                          <span className="demo-msg-63">
                            [草稿]
                          </span>
                        )}
                        {conv.preview}
                      </div>
                    </div>
                  </button>

                  {/* Right meta & P0-7 mobile 44x44 Reply button (separated cleanly from row & unread badge) */}
                  <div className="demo-msg-64">
                    {conv.id === 'conv-design' && (
                      <button
                        type="button"
                        className="mobile-only touch-target-btn"
                        aria-label={`回复 ${conv.title}`}
                        onClick={() => {
                          markThreadRead(conv.id);
                          navigate(`/messages/${conv.id}`);
                        }}
                      >
                        <span className="demo-msg-65"
                        >
                          回复
                        </span>
                      </button>
                    )}

                    {convHasPending ? (
                      <Clock size={16} color="var(--accent)" aria-label="发送结果待确认" />
                    ) : conv.unreadCount > 0 ? (
                      <span
                        className="tabular demo-msg-66"
                        aria-label={`未读 ${conv.unreadCount} 条`}
                      >
                        {conv.unreadCount}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* RIGHT THREAD & COMPOSER PANE */}
          {isExplicitThreadMissing ? (
            <div
              className="split-detail demo-msg-67"
            >
              <div
                className="card-subtle demo-msg-68"
              >
                <div className="page-icon-box demo-msg-69">
                  <AlertCircle size={24} />
                </div>
                <h2 className="demo-msg-41">会话不可用</h2>
                <p className="demo-msg-70">
                  当前链接指向的会话（<code>{threadId}</code>）不存在或已失效。为防止消息错投至其他会话，已关闭发送入口。
                </p>
                <button
                  type="button"
                  className="btn btn-primary demo-msg-71"
                  onClick={() => navigate('/messages')}
                >
                  返回消息列表
                </button>
              </div>
            </div>
          ) : (
            activeConv && (
            <div
              className={`split-detail ${!isMobileThreadRoute ? 'desktop-only' : ''}`}
              style={{
                display: isMobileThreadRoute ? 'flex' : undefined,
                flexDirection: 'column',
                height: '100%',
                minHeight: 0,
                paddingBottom: viewportBottomInset,
              }}
            >
              {/* Thread Header (duplicate 转待办 removed per P1-1; single per-message 转待办 stays on bubble!) */}
              <div className="demo-msg-72"
              >
                <div className="demo-msg-16">
                  {isMobileThreadRoute && (
                    <button
                      type="button"
                      className="mobile-only touch-target-btn"
                      onClick={() => navigate('/messages')}
                      aria-label="返回消息列表"
                    >
                      <ChevronLeft size={20} />
                    </button>
                  )}
                  <AvatarWithChannel
                    char={activeConv.avatarChar}
                    color={activeConv.avatarColor}
                    size={42}
                  />
                  <div className="demo-msg-18">
                    <div className="demo-msg-73">{activeConv.title}</div>
                    <div className="demo-msg-74">
                      {CHANNEL_LABEL[activeConv.channel]} ·{' '}
                      {activeConv.chatType === 'group'
                        ? '群聊'
                        : activeConv.chatType === 'bot'
                        ? '机器人'
                        : '私聊'}
                    </div>
                  </div>
                </div>

                {(hasPending || !canReplyInActiveChannel) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => navigate('/connections')}
                  >
                    <Wifi size={14} />
                    <span>查看连接状态</span>
                  </button>
                )}
              </div>

              {/* #08 Pending Confirmation Banner (per-message confirmation actions!) */}
              {hasPending && (
                <div className="demo-msg-75"
                  role="alert"
                >
                  <div className="demo-msg-76">
                    <span className="demo-msg-77"
                    >
                      <Clock size={14} />
                      <span>发送结果待确认（{pendingMessages.length} 条）</span>
                    </span>
                    <span className="demo-msg-45">正在核对原会话</span>
                    <span className="pill pill-accent">草稿已保留</span>
                  </div>
                </div>
              )}

              {/* P0-2: Read-Only / Auth-Expired Permission Banner */}
              {!canReplyInActiveChannel && (
                <div className="demo-msg-78"
                  role="status"
                >
                  <span className="demo-msg-79">
                    <ShieldAlert size={15} />
                    <span>
                      {activeChannelConn?.status !== '正常'
                        ? `${activeChannelConn?.name ?? '渠道'}授权状态为「${activeChannelConn?.status ?? '未连接'}」，当前不可发送（草稿已保留）`
                        : `${activeChannelConn.name}当前仅授予只读权限，未开放本人回复（草稿已保留）`}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => navigate('/connections')}
                  >
                    前往连接管理 (46)
                  </button>
                </div>
              )}

              {/* Messages Stream */}
              <div className="demo-msg-80"
              >
                <div className="demo-msg-81"
                >
                  今天 {activeConv.timeLabel}
                </div>

                {activeConv.messages.map((msg) => {
                  const isMe = msg.sender === 'me';
                  const isHighlighted = highlightMessageId === msg.id;

                  return (
                    <div
                      key={msg.id}
                      data-sender={msg.sender}
                      data-message-id={msg.id}
                      data-client-message-id={msg.clientMessageId}
                      data-status={msg.status ?? 'received'}
                      style={{
                        display: 'flex',
                        flexDirection: isMe ? 'row-reverse' : 'row',
                        alignItems: 'flex-start',
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 9,
                          background: isMe ? 'var(--accent)' : '#B8B2A6',
                          color: '#FFFFFF',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 650,
                          fontSize: 14,
                          flexShrink: 0,
                        }}
                      >
                        {isMe ? '我' : msg.senderName.slice(0, 1)}
                      </div>

                      <div
                        style={{
                          maxWidth: '78%',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: isMe ? 'flex-end' : 'flex-start',
                        }}
                      >
                        <div className="demo-msg-82"
                        >
                          <strong className="demo-msg-83">
                            {isMe ? '我' : msg.senderName}
                          </strong>
                          <span className="tabular">{msg.timestamp}</span>
                          {isHighlighted && (
                            <span className="pill pill-accent demo-msg-84">
                              已定位来源消息
                            </span>
                          )}
                        </div>

                        <div
                          className={isHighlighted ? 'message-bubble-highlighted' : undefined}
                          style={{
                            padding: '11px 15px',
                            borderRadius: 12,
                            background: isMe ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                            color: 'var(--text-primary)',
                            fontSize: 15,
                            lineHeight: 1.55,
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {msg.content}
                        </div>

                        {/* Actions / Per-Message Delivery Status */}
                        {!isMe ? (
                          <div className="demo-msg-85"
                          >
                            <Paperclip size={13} />
                            <span className="demo-msg-13">|</span>
                            <button
                              type="button"
                              className="link-muted demo-msg-86"
                              onClick={() => handleConvertMessageToTask(activeConv, msg)}
                            >
                              转待办
                            </button>
                            {msg.linkedEventId && (
                              <>
                                <span className="demo-msg-13">|</span>
                                <button
                                  type="button"
                                  className="link-muted demo-msg-87"
                                  onClick={() => navigate(`/events/${msg.linkedEventId}`)}
                                >
                                  查看事件详情
                                </button>
                              </>
                            )}
                          </div>
                        ) : (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              marginTop: 6,
                              flexWrap: 'wrap',
                              justifyContent: 'flex-end',
                              fontSize: 12,
                              color:
                                msg.status === 'pending_confirmation' || msg.status === 'failed'
                                  ? 'var(--accent-text)'
                                  : 'var(--text-muted)',
                            }}
                          >
                            {msg.status === 'sending' && <span>发送中…</span>}
                            {msg.status === 'sent' && <span>已发送</span>}
                            {msg.status === 'pending_confirmation' && (
                              <>
                                <span className="demo-msg-88">
                                  <Clock size={12} />
                                  <span>结果待确认</span>
                                </span>
                                {/* P0-1 & P1-B: Per-message confirmation with >= 44x44 touch targets and clear gap */}
                                <div className="demo-msg-89">
                                  <button
                                    type="button"
                                    className="btn btn-primary demo-msg-90"
                                    onClick={() =>
                                      confirmPendingMessage(activeConv.id, msg.id, 'sent')
                                    }
                                  >
                                    核对：确认已发送
                                  </button>
                                  <button
                                    type="button"
                                    className="btn demo-msg-90"
                                    onClick={() =>
                                      confirmPendingMessage(activeConv.id, msg.id, 'failed')
                                    }
                                  >
                                    核对：确认失败
                                  </button>
                                </div>
                              </>
                            )}
                            {msg.status === 'failed' && (
                              <>
                                <span>发送失败</span>
                                {/* P0-7: >= 44x44 touch target for Retry on mobile */}
                                <button
                                  type="button"
                                  className="touch-target-btn"
                                  aria-label="重试发送"
                                  onClick={() => void retryFailedMessage(activeConv.id, msg.id)}
                                >
                                  <span
                                    className="btn btn-sm btn-soft demo-msg-91"
                                  >
                                    <RefreshCw size={12} />
                                    <span>重试</span>
                                  </span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {/* Clean, Master-Aligned Sticky Reply Composer (demo timeout switch moved into Demo Drawer!) */}
              <div className="demo-msg-92"
              >
                <div className="demo-msg-93"
                >
                  <div className="demo-msg-94">
                    <textarea className="demo-msg-95"
                      ref={composerRef}
                      rows={2}
                      value={currentDraft}
                      onChange={(e) => setDraft(activeConv.id, e.target.value)}
                      onCompositionStart={() => {
                        isComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        isComposingRef.current = false;
                        compositionEndedAtRef.current = Date.now();
                      }}
                      onKeyDown={(e) => {
                        // P0-1: Never send during Chinese IME composition or right as composition finishes
                        const nativeComposing =
                          e.nativeEvent.isComposing || e.keyCode === 229;
                        const justEndedIme = Date.now() - compositionEndedAtRef.current < 40;
                        if (isComposingRef.current || nativeComposing || justEndedIme) {
                          return;
                        }
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={`回复「${activeConv.title}」…`}
                      aria-label="回复输入框"
                    />
                    {(demoSimulateTimeout || hasDuplicatePendingForDraft) && (
                      <div className="demo-msg-96">
                        {demoSimulateTimeout && (
                          <span className="pill pill-accent demo-msg-84">
                            演示：模拟超时已开启
                          </span>
                        )}
                        {hasDuplicatePendingForDraft && (
                          <span className="demo-msg-97">
                            该条回复正在等待确认，请先核对原会话
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="demo-msg-98">
                    <Paperclip size={17} color="var(--text-muted)" />
                    <button
                      type="button"
                      className="btn btn-primary demo-msg-99"
                      disabled={
                        isSending ||
                        !currentDraft.trim() ||
                        !canReplyInActiveChannel ||
                        hasDuplicatePendingForDraft
                      }
                      onClick={() => void handleSend()}
                    >
                      {isSending ? '发送中…' : '发送'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            )
          )}
        </div>
      )}
    </div>
  );
};
