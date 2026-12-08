import React, { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { Archive, ArrowUp, Check, Copy, CornerDownRight, CornerUpLeft, FileUp, PanelRightClose, Paperclip, Settings2, X } from 'lucide-react';
import { actionKey, ApiError, type Get, invalidate, read, useLive, useOwnerId, useResource, write } from './api';
import { PANEL_MAX, PANEL_MIN, useAssistant } from '../components/assistant';
import { Badge, Button, IconButton, InlineAlert, Presence, Skeleton } from '../components/ui';
import { greeting } from '../utils/greeting';
import { useBillImport } from './BillImport';
import { useOwnerProfile } from './ownerProfile';
import { ArchivedConversations } from './ArchivedConversations';
import { HomePrompts, useHomeImport } from './AiAssistantHome';
import { handOffTimetableFile } from './importHandoff';
import { streamAssistantTurn } from './assistantStream';
import { applyTurnUpdate, AssistantActivityTrace, liveTurn, type LiveTurn } from './AssistantActivityTrace';
import { loadChat, saveChat, type AuditItem, type OutgoingTurn, type ProposalItem, type TurnResponse } from './assistantChatState';
import { nextQueued, QUEUE_MAX, queueReducer } from './assistantQueue';
import { actionsFor, anchorFor, beijingDay, beijingNow, liveView, mergeTurns, PRIMARY, proposalView, settledTurns, STREAM_PATH,
  STREAM_READ_PATH, streamHasReply, streamPagePath, turnView, unreadStartId, type CardState, type StreamPage, type StreamTurn } from './assistantStreamView';
import { DateDivider, InlineConfirmGroup, JumpToLatestPill, QueueTray, ReplyQuoteBar, SegmentedTurn, UnreadDivider,
  type QueueTrayHold, type StreamAnchor, type TimelineEventItem } from './housebot/stream';
import { propFor, settleLength, type SettleKind } from './housebot/pebbleBehavior';
import { PROACTIVE_ORIGINS } from './housebot/stream/types';
import './AiAssistant.css';

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;

function quickPromptsForRoute(pathname: string): string[] {
  if (pathname.startsWith('/housebot')) {
    return ['总结今天重点与待办', '我交给你的事做到哪了？', '这周花了多少钱？'];
  }
  if (pathname.startsWith('/subscriptions')) {
    return ['本月订阅总共折合多少钱？', '未来 14 天有哪些订阅要续费？', '把 Cursor 提醒改成提前 5 天'];
  }
  if (pathname.startsWith('/ledger') || pathname.startsWith('/finance')) {
    return ['本月一共花了多少钱？', '记一笔午饭 28 元', '帮我看下餐饮分类的支出'];
  }
  if (pathname.startsWith('/tasks')) {
    return ['列出所有未完成待办', '新建待办：提交实验报告', '今天有哪些紧急待办？'];
  }
  if (pathname.startsWith('/inbox')) {
    return ['看看收件箱还有哪些待分拣？', '总结今天需要优先处理的事项'];
  }
  if (pathname.startsWith('/collection')) {
    return ['搜索我收藏的 AI 相关内容', '总结今天的工作台重点'];
  }
  if (pathname.startsWith('/devices') || pathname.startsWith('/events')) {
    return ['检查 Homelab 设备状态与活跃告警', '总结今天的工作台重点'];
  }
  if (pathname.startsWith('/footprints') || pathname.startsWith('/journal')) {
    return ['记录足迹：深圳湾公园', '查看最近足迹与日记草稿'];
  }
  return ['总结今天重点与待办', '本月花了多少钱？', '本月订阅折合多少？', '记一笔咖啡 18 元'];
}

export { purgeAssistantConversations } from './assistantChatState';

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';

/** Keep the panel mounted for the close transition (skipped under reduced motion). */
function usePresence(open: boolean, ms: number) {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) { setPresent(true); return; }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || ms === 0) { setPresent(false); return; }
    const timer = window.setTimeout(() => setPresent(false), ms);
    return () => window.clearTimeout(timer);
  }, [open, ms]);
  return present;
}

export const AiAssistant: React.FC = () => {
  const live = useLive();
  const ownerId = useOwnerId();
  const shell = useAssistant();
  const { displayName } = useOwnerProfile();
  const location = useLocation();
  const navigate = useNavigate();
  const prefs = useResource<AssistantPrefs>(live ? '/v1/ai/assistant/prefs' : null);
  const [restored] = useState(() => loadChat(ownerId));
  const [input, setInput] = useState(restored.draft);
  const [outgoing, setOutgoing] = useState(restored.outgoing);
  // Messages written while a reply runs; they go out in order as each reply ends.
  const [queue, dispatchQueue] = useReducer(queueReducer, restored.queue);
  const [sentQuote, setSentQuote] = useState<StreamAnchor | null>(null);
  const [sendError, setSendError] = useState(restored.outgoing ? '上次的回复还没有收到。' : '');
  const [replyTo, setReplyTo] = useState<StreamAnchor | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  // Earlier pages, loaded on request above the newest page the server keeps current.
  const [older, setOlder] = useState<{ turns: StreamTurn[]; cursor: string | null } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  // A finished reply held on screen until the stream reloads with it.
  const [held, setHeld] = useState<{ turns: StreamTurn[]; response: TurnResponse; against: StreamPage | null } | null>(null);
  // What this tab just confirmed, cancelled or undid, shown before the stream reloads.
  const [proposalOverrides, setProposalOverrides] = useState<Record<string, ProposalItem>>({});
  const [undoProposals, setUndoProposals] = useState<Record<string, ProposalItem[]>>({});
  const [actionOverrides, setActionOverrides] = useState<Record<string, AuditItem>>({});
  const [extraActions, setExtraActions] = useState<Record<string, AuditItem[]>>({});
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [unreadMark, setUnreadMark] = useState<{ id: string; count: number } | null>(null);
  const [freshBelow, setFreshBelow] = useState(false);
  const [contextHidden, setContextHidden] = useState(false);
  const [about, setAbout] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [streaming, setStreaming] = useState<LiveTurn | null>(null);
  // Until this moment the newest reply's process line stays open, then folds once in view. A deadline rather than
  // an id, because the stream reloads right after the reply and replaces the held copy.
  const [settleAt, setSettleAt] = useState(0);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const active = useRef(true);
  const inFlight = useRef<AbortController | null>(null);
  const stickToLatest = useRef(true);
  const keepFromBottom = useRef<number | null>(null);
  const entered = useRef(false);
  const readThrough = useRef<string | null>(null);
  const lastSeenId = useRef<string | undefined>(undefined);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  const enabled = prefs.data && typeof prefs.data.enabled === 'boolean' ? prefs.data.enabled : true;
  const available = live && enabled;
  const home = shell?.homeSlot ?? null;
  const sending = !!shell?.sending;
  const setSending = shell?.setSending;
  const open = !!shell?.open;
  const wasPanelOpen = useRef(open);
  const visible = available && (Boolean(home) || open);
  const focusTaskId = home?.focusTaskId || matchPath('/tasks/:id/edit', location.pathname)?.params.id;
  const mode = shell?.mode ?? 'overlay';
  const docked = mode === 'docked';
  const present = usePresence(open, 200);
  const quickPrompts = useMemo(() => quickPromptsForRoute(location.pathname), [location.pathname]);
  // Bill import is a deterministic owner action: it works without a model and never enters the conversation.
  const bills = useBillImport({ onViewLedger: view => { navigate(view ? `/ledger?period=${view.period}&anchor=${view.anchor}` : '/ledger'); followLink(); } });
  // HouseBot home: one 导入文件 entry that hands bills to the review above and carries timetables to the campus import page.
  const homeImport = useHomeImport({
    onBills: files => bills.add(files),
    onTimetable: file => { handOffTimetableFile(file); navigate('/campus/import'); },
  });
  const [perchNode, setPerchNode] = useState<HTMLDivElement | null>(null);
  // 小石 leaves the composer for the reply: it thinks beside it, hands it over, apologises when it fails, and runs to a
  // delivery that arrives. One perch at a time; it goes back to the composer when the moment is over.
  const [replyPerchNode, setReplyPerchNode] = useState<HTMLDivElement | null>(null);
  const [pebbleMoment, setPebbleMoment] = useState<{ kind: SettleKind; turnId?: string; key: number } | null>(null);

  const stream = useResource<StreamPage>(visible ? STREAM_PATH : null);
  const page = stream.data;
  const pageRef = useRef(page);
  pageRef.current = page;
  const latest = useMemo(() => page?.turns ?? [], [page]);
  const serverTurns = useMemo(() => mergeTurns(older?.turns ?? [], latest), [older, latest]);
  const heldTurns = held && !streamHasReply(serverTurns, held.response) ? held.turns : [];
  const turns = heldTurns.length ? [...serverTurns, ...heldTurns] : serverTurns;
  const lastServerId = latest.at(-1)?.id;
  const unreadCount = page?.unreadCount ?? 0;
  const archivedCount = page?.archivedCount ?? 0;
  const olderCursor = older ? older.cursor : page?.hasMore ? page.nextCursor : null;
  const loadingThread = visible && !page && stream.loading;
  // Until the first page arrives 小石 stays on the stage, so it moves at most once instead of hopping to the composer and back.
  const homeEmpty = !turns.length && !outgoing && !bills.active;
  const setHomeChat = shell?.setHomeChat;

  /** A proposal after everything this tab has done to it; a fresh preview replaces an expired one. */
  const resolve = (proposal: ProposalItem) => {
    let current = proposal;
    for (let hops = 0; hops < 4 && proposalOverrides[current.id] && proposalOverrides[current.id] !== current; hops++) current = proposalOverrides[current.id]!;
    return current;
  };

  useEffect(() => { shell?.setAvailable(available); }, [shell?.setAvailable, available]);
  // Tell the HouseBot page whether 小石 stands on the stage (empty stream) or sits on the composer.
  useEffect(() => { setHomeChat?.(home && available ? { empty: homeEmpty, perchNode, replyPerchNode } : null); },
    [setHomeChat, home, available, homeEmpty, perchNode, replyPerchNode]);
  useEffect(() => () => setHomeChat?.(null), [setHomeChat]);
  useEffect(() => () => shell?.setAvailable(false), [shell?.setAvailable]);

  useEffect(() => {
    active.current = true;
    const expire = () => {
      active.current = false;
      inFlight.current?.abort();
      setStreaming(null);
      setInput(''); setOutgoing(null); dispatchQueue({ type: 'clear' }); setHeld(null); setOlder(null); setReplyTo(null); setShowArchive(false); setSending?.(false);
    };
    window.addEventListener('stonehouse-session-expired', expire);
    return () => { active.current = false; inFlight.current?.abort(); window.removeEventListener('stonehouse-session-expired', expire); };
  }, [setSending]);

  useEffect(() => {
    if (active.current) saveChat(ownerId, { draft: input, outgoing, queue });
  }, [ownerId, input, outgoing, queue]);

  // Drop the held reply once the stream carries it (or, from a server that gives no turn id, on the next reload).
  useEffect(() => {
    if (!held || !page) return;
    if (streamHasReply(serverTurns, held.response) || (!held.response.turnId && page !== held.against)) setHeld(null);
  }, [held, page, serverTurns]);

  // Leaving the conversation forgets where unread began; coming back starts from the server's count again.
  useEffect(() => {
    if (visible) return;
    entered.current = false;
    setUnreadMark(null);
    setFreshBelow(false);
  }, [visible]);

  // Opening the conversation reads it; later messages are read once the owner reaches the latest line.
  useEffect(() => {
    if (!visible || !page || !lastServerId || !active.current) return;
    const firstLook = !entered.current;
    entered.current = true;
    if (firstLook && unreadCount > 0) {
      const id = unreadStartId(serverTurns, unreadCount);
      if (id) setUnreadMark(mark => mark ?? { id, count: unreadCount });
    }
    if (unreadCount > 0 && (firstLook || !awayFromLatest) && readThrough.current !== lastServerId) {
      readThrough.current = lastServerId;
      void write('POST', STREAM_READ_PATH, { throughTurnId: lastServerId }, { refresh: false })
        .then(() => invalidate('ai'))
        .catch(() => { readThrough.current = null; });
    }
  }, [visible, page, lastServerId, unreadCount, awayFromLatest, serverTurns]);

  // Something new arrived below while the owner was reading further up.
  useEffect(() => {
    if (lastSeenId.current && lastServerId && lastSeenId.current !== lastServerId && !stickToLatest.current) setFreshBelow(true);
    lastSeenId.current = lastServerId;
  }, [lastServerId]);

  useEffect(() => { setContextHidden(false); setAbout(null); }, [location.pathname, focusTaskId]);

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => textareaRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  // Earlier messages go on top without moving what the owner is reading.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || keepFromBottom.current === null) return;
    el.scrollTop = el.scrollHeight - keepFromBottom.current;
    keepFromBottom.current = null;
  }, [older]);

  // With unread messages, open at the first of them rather than at the bottom.
  useLayoutEffect(() => {
    const el = listRef.current;
    const start = el?.querySelector<HTMLElement>('[data-unread-start]');
    if (!el || !start || !unreadMark) return;
    start.scrollIntoView({ block: 'start' });
    stickToLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
    setAwayFromLatest(!stickToLatest.current);
  }, [unreadMark?.id]);

  useEffect(() => {
    if (stickToLatest.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [turns.length, sending, outgoing, streaming, home?.node, open, bills.items]);

  // 小石 follows the conversation: thinking, looking things up, writing, then holding a preview to confirm.
  const latestPending = (turns.at(-1)?.proposals ?? []).some(proposal => resolve(proposal).status === 'pending');
  useEffect(() => {
    if (!home || !shell) return;
    const phase = !streaming ? (latestPending ? 'preview' : null)
      : streaming.answerAt !== null ? 'reply'
      : streaming.steps.some(step => step.status === 'running') ? 'tool' : 'thinking';
    shell.homeSignals.current.phase = phase;
    shell.homeSignals.current.prop = phase === 'tool' ? propFor(streaming?.steps.filter(step => step.status === 'running').at(-1)?.title) : null;
  }, [home, shell, streaming, latestPending]);
  const homeSignals = shell?.homeSignals;
  useEffect(() => () => { if (homeSignals) Object.assign(homeSignals.current, { phase: null, prop: null, settle: null }); }, [homeSignals]);

  /** Starts one of 小石's moments beside a reply (home only); it ends on its own. */
  const perform = (kind: SettleKind, turnId?: string) => {
    // Only where the owner can see it: reading back up, 小石 stays on the composer.
    if (!home || !shell || !stickToLatest.current) return;
    shell.homeSignals.current.settle = { kind, at: performance.now() };
    setPebbleMoment({ kind, turnId, key: Date.now() });
  };
  useEffect(() => {
    if (!pebbleMoment) return;
    const timer = window.setTimeout(() => {
      if (shell) shell.homeSignals.current.settle = null;
      setPebbleMoment(null);
    }, settleLength(pebbleMoment.kind) + 200);
    return () => window.clearTimeout(timer);
  }, [pebbleMoment?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // A delivery or the daily brief that arrives while the owner is at the latest line: 小石 runs it in.
  const seenLastId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = seenLastId.current;
    seenLastId.current = lastServerId;
    if (!previous || !lastServerId || previous === lastServerId || sending || !stickToLatest.current) return;
    const turn = latest.at(-1);
    if (turn?.role === 'assistant' && PROACTIVE_ORIGINS.has(turn.origin) && turn.origin !== 'urgent' && turn.origin !== 'reminder') perform('run', turn.id);
  }, [lastServerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The outer loop: once a reply ends, send the next queued message — unless the owner stopped, a reply failed,
  // or the reply that just ended holds a preview for 确定 (what comes next may depend on it).
  useEffect(() => {
    if (!available || !active.current || inFlight.current) return;
    const next = nextQueued(queue, { replying: sending, awaitingConfirm: latestPending });
    if (!next) return;
    dispatchQueue({ type: 'remove', key: next.key });
    void postTurn({ key: next.key, body: next.body }, next.quote);
  }, [queue, sending, latestPending, available]);

  // An explicit panel close releases files. Leaving home can hand the same import to the panel on another page.
  useEffect(() => {
    if (!available || (wasPanelOpen.current && !open && !home)) bills.reset();
    if (!visible) setShowArchive(false);
    wasPanelOpen.current = open;
  }, [available, open, home?.node, visible]);

  // Auto-grow the input between 1 and 8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 8 * 24 + 16) + 'px';
  }, [input, present, home?.node, replyTo]);

  useEffect(() => {
    const el = panelRef.current;
    if (el && shell) el.style.setProperty('--ai-panel-width', shell.width + 'px');
  }, [shell?.width, present]);

  // Questions handed over from search or a page action.
  const pending = shell?.pending;
  useEffect(() => {
    if (!pending || !available || sending) return;
    shell?.takePending(pending.id);
    if (pending.contextLabel) setAbout(pending.contextLabel);
    void sendMessage(pending.text);
  }, [pending?.id, available, sending]);

  if (!live || !shell) return null;
  if (!enabled) return home ? createPortal(<p className="ai-unavailable">助手对话已关闭。 <Link to="/settings#ai">去设置</Link></p>, home.node) : null;

  async function sendMessage(textRaw?: string) {
    const text = (textRaw ?? input).trim();
    if (!text || !active.current) return;
    const quote = textRaw === undefined ? replyTo : null;
    // The page, task and quote are taken now, as written, even when the message waits in the queue.
    const body: OutgoingTurn['body'] = { message: text, route: location.pathname, conversationId: PRIMARY };
    if (focusTaskId && !contextHidden) body.focusTaskId = focusTaskId;
    if (quote) body.replyToTurnId = quote.turnId;
    // Joins the back of the line while a reply runs or the queue is still going out (there is a moment between one
    // reply ending and the next leaving). A held queue does not swallow it: what the owner sends then goes now.
    if (inFlight.current || (queue.items.length && !queue.held && !latestPending)) {
      if (queue.items.length >= QUEUE_MAX) return;
      if (textRaw === undefined) { setInput(''); setReplyTo(null); }
      dispatchQueue({ type: 'add', item: { key: actionKey(), body, quote } });
      setAnnounce('已排队，回复完自动发送');
      return;
    }
    if (textRaw === undefined) { setInput(''); setReplyTo(null); }
    if (outgoing && outgoing.body.message === text && outgoing.body.route === body.route
      && outgoing.body.focusTaskId === body.focusTaskId && outgoing.body.replyToTurnId === body.replyToTurnId) {
      await postTurn(outgoing, quote);
      return;
    }
    await postTurn({ key: actionKey(), body }, quote);
  }

  async function postTurn(request: OutgoingTurn, quote: StreamAnchor | null) {
    if (inFlight.current || !active.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    stickToLatest.current = true;
    setAwayFromLatest(false);
    setFreshBelow(false);
    setUnreadMark(null);
    setStreaming(liveTurn(Date.now()));
    setOutgoing(request);
    setSentQuote(quote);
    setSending?.(true);
    setSendError('');
    setAnnounce('');
    try {
      const res = await streamAssistantTurn(request, controller.signal, event => {
        if (!active.current) return;
        const now = Date.now();
        setStreaming(previous => previous && applyTurnUpdate(previous, event, now));
      });
      if (!active.current) return;
      setHeld({ turns: settledTurns(request.key, request.body.message, quote ?? undefined, res, beijingNow()), response: res, against: pageRef.current ?? null });
      setSettleAt(Date.now() + 900);
      setOutgoing(null);
      setSentQuote(null);
      setAnnounce('小石已回复');
      dispatchQueue({ type: 'recovered' });
      perform('offer');
    } catch (err) {
      if (!active.current) return;
      if (!controller.signal.aborted) dispatchQueue({ type: 'hold', reason: 'failed' });
      setSendError(controller.signal.aborted ? '已停止回复。' : err instanceof Error ? err.message : '没有收到回复，请重试。');
      perform('sorry');
    } finally {
      inFlight.current = null;
      if (active.current) {
        setStreaming(null);
        setSending?.(false);
      }
    }
  }

  /** 停止 ends this reply only; whatever is queued stays, held until 继续发送. */
  function stopReply() {
    dispatchQueue({ type: 'hold', reason: 'stopped' });
    inFlight.current?.abort();
  }

  /** Takes a queued message back into the composer; sending it again queues it afresh. */
  function editQueued(key: string) {
    const item = queue.items.find(queued => queued.key === key);
    if (!item) return;
    dispatchQueue({ type: 'remove', key });
    setInput(draft => draft.trim() ? item.body.message + '\n' + draft : item.body.message);
    if (item.quote && !replyTo) setReplyTo(item.quote);
    textareaRef.current?.focus();
  }

  const setCard = (id: string, card: CardState) => setCards(previous => ({ ...previous, [id]: card }));

  function findProposal(id: string) {
    for (const turn of turns) {
      for (const proposal of [...(turn.proposals ?? []), ...(undoProposals[turn.id] ?? [])]) {
        const current = resolve(proposal);
        if (current.id === id) return current;
      }
    }
    return null;
  }

  function findAction(id: string) {
    for (const turn of turns) {
      const found = actionsFor(turn, actionOverrides, extraActions[turn.id]).find(action => action.id === id);
      if (found) return found;
    }
    return null;
  }

  /** 确定 or 全部确定: one at a time, so a failure stops nothing else and each receipt lands in order. */
  async function confirm(turnId: string, ids: string[]) {
    const queue = ids.map(findProposal).filter((proposal): proposal is ProposalItem => !!proposal && !cards[proposal.id]?.busy);
    setCards(previous => ({ ...previous, ...Object.fromEntries(queue.map(proposal => [proposal.id, { busy: true }])) }));
    for (const proposal of queue) {
      if (!active.current) return;
      if (proposal.status === 'expired' || cards[proposal.id]?.repreview) await settleProposal(proposal, 'preview');
      else await commit(turnId, proposal);
    }
  }

  async function commit(turnId: string, proposal: ProposalItem) {
    setCard(proposal.id, { busy: true });
    try {
      const res = await write<{ proposal: ProposalItem; action: AuditItem }>('POST', `/v1/ai/assistant/proposals/${proposal.id}/commit`);
      setProposalOverrides(previous => ({ ...previous, [proposal.id]: res.proposal }));
      if (res.action.entityType === 'undo') {
        const undone = findAction(res.action.entityId);
        if (undone) setActionOverrides(previous => ({ ...previous, [undone.id]: { ...undone, canUndo: false, undoneAt: res.action.createdAt } }));
      }
      setExtraActions(previous => ({ ...previous, [turnId]: [...(previous[turnId] ?? []), res.action] }));
      setCard(proposal.id, {});
    } catch (err) {
      const changed = err instanceof ApiError && err.status === 412;
      setCard(proposal.id, { error: changed ? '记录已变化，请重新预览。' : err instanceof Error ? err.message : '执行失败，请重试。', repreview: changed });
    }
  }

  async function settleProposal(proposal: ProposalItem, action: 'cancel' | 'preview') {
    setCard(proposal.id, { busy: true });
    try {
      const updated = await write<ProposalItem>('POST', `/v1/ai/assistant/proposals/${proposal.id}/${action}`);
      setProposalOverrides(previous => ({ ...previous, [proposal.id]: updated }));
      setCard(proposal.id, {});
    } catch (err) {
      setCard(proposal.id, { error: err instanceof Error ? err.message : action === 'cancel' ? '取消失败' : '重新预览失败' });
    }
  }

  function skip(id: string) {
    const proposal = findProposal(id);
    if (proposal && !cards[id]?.busy) void settleProposal(proposal, 'cancel');
  }

  async function undo(turnId: string, action: AuditItem) {
    if (cards[action.id]?.busy) return;
    setCard(action.id, { busy: true });
    try {
      const proposal = await write<ProposalItem>('POST', `/v1/ai/assistant/actions/${action.id}/undo`);
      setUndoProposals(previous => ({ ...previous, [turnId]: [...(previous[turnId] ?? []), proposal] }));
      setCard(action.id, {});
    } catch (err) {
      setCard(action.id, { error: err instanceof Error ? err.message : '撤销失败' });
    }
  }

  async function loadOlder() {
    if (!olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError('');
    const el = listRef.current;
    try {
      const next = await read<StreamPage>(streamPagePath(olderCursor));
      if (!active.current) return;
      keepFromBottom.current = el ? el.scrollHeight - el.scrollTop : null;
      setOlder(previous => ({ turns: [...next.turns, ...(previous?.turns ?? [])], cursor: next.hasMore ? next.nextCursor : null }));
    } catch (err) {
      setOlderError(err instanceof Error ? err.message : '暂时无法读取更早的消息。');
    } finally {
      setLoadingOlder(false);
    }
  }

  function followLink(href?: string, event?: React.MouseEvent<HTMLAnchorElement>) {
    if (event && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    if (home) {
      const taskId = href?.startsWith('/') && !href.startsWith('//') ? matchPath('/tasks/:id/edit', href.split(/[?#]/)[0])?.params.id : null;
      if (taskId && home.onOpenTask && event) {
        event.preventDefault();
        home.onOpenTask(taskId);
      }
      return;
    }
    if (!docked) { shell?.close(); return; }
    window.requestAnimationFrame(() => {
      const main = document.querySelector('.main-content');
      main?.classList.remove('ai-jump-flash');
      void (main as HTMLElement | null)?.offsetWidth;
      main?.classList.add('ai-jump-flash');
      window.setTimeout(() => main?.classList.remove('ai-jump-flash'), 1400);
    });
  }

  /** A pill opens the routine, delegation or created record it is about. */
  function openEvent(event: TimelineEventItem) {
    if (!event.targetId) return;
    if (event.targetId.startsWith('/')) {
      const taskId = matchPath('/tasks/:id/edit', event.targetId.split(/[?#]/)[0])?.params.id;
      if (taskId && home?.onOpenTask) { home.onOpenTask(taskId); return; }
      navigate(event.targetId, { state: { returnTo: location.pathname } });
      followLink();
      return;
    }
    if (home?.onOpenTask) { home.onOpenTask(event.targetId); return; }
    navigate('/tasks/' + encodeURIComponent(event.targetId) + '/edit', { state: { returnTo: location.pathname } });
    followLink();
  }

  function jumpToTurn(anchor: StreamAnchor) {
    const node = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-turn-id]') ?? [])
      .find(item => item.dataset.turnId === anchor.turnId);
    if (!node) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  }

  function quote(turn: StreamTurn) {
    setReplyTo(anchorFor(turn));
    textareaRef.current?.focus();
  }

  function jumpToLatest() {
    const el = listRef.current;
    stickToLatest.current = true;
    setAwayFromLatest(false);
    setFreshBelow(false);
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
    else el.scrollTop = el.scrollHeight;
  }

  function openSettings() {
    if (!docked) shell?.close();
    navigate('/settings#ai');
  }

  const p = prefs.data;
  const engineNote = p && p.engine === 'local'
    ? (p.hasApiKey ? '模型暂时不可用，现在只能处理常用指令。' : '还没有配置模型密钥，现在只能处理常用指令。')
    : null;
  const contextChip = about ? `关于：${about}`
    : contextHidden ? null
    : home?.focusTaskId ? '当前待办 · ' + (home.focusTitle || '正在查看的成品')
    : !home && shell.pageLabel ? `当前页面：${shell.pageLabel}` : null;
  const queueFull = queue.items.length >= QUEUE_MAX;
  const trayHold: QueueTrayHold = queue.held ?? (latestPending && !sending ? 'preview' : null);
  const emptyHome = home && !turns.length && !outgoing && !bills.active && !loadingThread && !stream.error;
  const today = page?.today ?? beijingDay(beijingNow());
  const lastId = turns.at(-1)?.id;

  function renderTurn(turn: StreamTurn) {
    const assistant = turn.role === 'assistant';
    const proposals = (turn.proposals ?? []).map(proposal => { const current = resolve(proposal); return proposalView(current, cards[current.id]); });
    const undoing = (undoProposals[turn.id] ?? []).map(proposal => { const current = resolve(proposal); return proposalView(current, cards[current.id]); });
    const receipts = actionsFor(turn, actionOverrides, extraActions[turn.id]);
    const hasEventPill = Boolean(turn.segments?.some(seg => seg.type === 'event'));
    const directPillOnly = hasEventPill && proposals.length === 0;
    const visibleReceipts = directPillOnly ? receipts.filter(act => Boolean(act.undoneAt)) : receipts;
    const stored = !/^[ua]-/.test(turn.id);
    const perch = assistant && pebbleMoment && pebbleMoment.kind !== 'sorry' && (pebbleMoment.turnId ?? lastId) === turn.id;
    return <div className={`ai-msg ai-msg--${turn.role}`}>
      {perch && <div className="ai-perch is-reply" ref={setReplyPerchNode} />}
      {assistant && turn.activity && <AssistantActivityTrace record={turn.activity} settleAt={turn.id === lastId ? settleAt : undefined} />}
      <SegmentedTurn turn={turnView(turn, proposals)} onConfirm={confirm} onSkip={(_, id) => skip(id)}
        onSelectEvent={openEvent} onJumpToAnchor={jumpToTurn} onNavigate={followLink} />
      {turn.blocked && <div className="ai-blocked" role="note">
        <strong>这一步需要你本人来做</strong>
        <span>{turn.blocked.guidance || turn.blocked.reason}</span>
      </div>}
      {visibleReceipts.map(act => <div key={act.id} className={`ai-receipt${act.undoneAt ? ' is-undone' : ''}`} data-testid={`action-${act.id}`}>
        {act.undoneAt ? <Badge>已撤销</Badge> : <Check size={15} className="ai-receipt-icon" aria-label="已生效" />}
        <span className="ai-receipt-text">{act.summary}</span>
        {act.entityHref && !act.undoneAt && <Link to={act.entityHref} onClick={event => followLink(act.entityHref!, event)}>查看记录</Link>}
        {act.canUndo && <button type="button" className="ai-receipt-undo" disabled={!!cards[act.id]?.busy} onClick={() => void undo(turn.id, act)}>撤销</button>}
        {cards[act.id]?.error && <p className="ai-card-error" role="alert">{cards[act.id]!.error}</p>}
      </div>)}
      {undoing.length > 0 && <InlineConfirmGroup proposals={undoing} onConfirm={ids => void confirm(turn.id, ids)} onSkip={skip} />}
      {turn.citations && turn.citations.length > 0 && <div className="ai-sources">
        <span className="ai-sources-label">来源</span>
        {turn.citations.map((c, idx) => <Link key={`${c.href}-${idx}`} to={c.href} className="ai-source-chip" data-tooltip={c.meta || undefined}
          onClick={event => followLink(c.href, event)}>
          <span aria-hidden="true">{CIRCLED[idx] ?? idx + 1}</span>
          <span>{c.label}</span>
          {c.meta && <span className="sr-only"> · {c.meta}</span>}
        </Link>)}
      </div>}
      {stored && <div className="ai-msg-actions">
        {assistant && turn.taskId && turn.origin === 'watch' && proposals.length === 0 && <>
          <Button size="sm" variant="ghost" onClick={() => quote(turn)}>回复此项</Button>
          <Button size="sm" variant="ghost" onClick={() => openEvent({ id: turn.id, kind: 'delegation_started', title: turn.headline ?? '委托', targetId: turn.taskId! })}>查看委托</Button>
        </>}
        {assistant && turn.taskId && turn.origin === 'delivery' && (
          <Button size="sm" variant="ghost" onClick={() => openEvent({ id: turn.id, kind: 'delegation_done', title: turn.headline ?? '成品', targetId: turn.taskId! })}>查看成品</Button>
        )}
        {assistant && <CopyReply text={turn.text} />}
        <IconButton size="sm" icon={CornerUpLeft} label="引用回复" onClick={() => quote(turn)} />
      </div>}
    </div>;
  }

  const rows: React.ReactNode[] = [];
  let previousDay = '';
  for (const turn of turns) {
    const day = beijingDay(turn.at);
    if (day !== previousDay) rows.push(<DateDivider key={'day-' + day + '-' + turn.id} date={day} today={today} />);
    previousDay = day;
    if (turn.id === unreadMark?.id) rows.push(<div key="unread" data-unread-start><UnreadDivider count={unreadMark.count} /></div>);
    rows.push(<Fragment key={turn.id}>{renderTurn(turn)}</Fragment>);
  }

  const panel = (
    <>
      {!home && <header className="ai-head">
        <div className="ai-head-title">
          <h2>助手</h2>
          {p?.engineLabel && <span className="ai-model" tabIndex={0} data-tooltip={`本月费用 ${p.monthSpentLabel}`}
            aria-label={`${p.engineLabel}，本月费用 ${p.monthSpentLabel}`}>{p.engineLabel}</span>}
        </div>
        <div className="ai-head-actions">
          {archivedCount > 0 && <IconButton icon={Archive} label="旧对话归档" size="sm" onClick={() => setShowArchive(true)} />}
          <IconButton icon={Settings2} label="助手设置" size="sm" onClick={openSettings} />
          <IconButton icon={mode === 'sheet' ? X : PanelRightClose} label="关闭 AI 助手" tooltip="收起" size="sm" onClick={() => shell.close()} />
        </div>
      </header>}

      {!home && engineNote && <div className="ai-banner">
        <span>{engineNote}</span>
        <Link to="/settings#ai" onClick={() => { if (!docked) shell.close(); }}>去设置</Link>
      </div>}

      <div className={`ai-messages${emptyHome ? ' is-empty' : ''}`} ref={listRef} role="log" aria-label="对话记录" aria-live="off"
        onScroll={event => {
          const el = event.currentTarget;
          // Follow the reply only while the owner is at the latest line; reading back stops the pull.
          stickToLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
          setAwayFromLatest(!stickToLatest.current);
          if (stickToLatest.current) setFreshBelow(false);
          if (el.scrollTop < 64 && olderCursor && !loadingOlder && !olderError) void loadOlder();
        }}>
        {olderCursor && <div className="ai-older">
          {olderError ? <InlineAlert onRetry={() => void loadOlder()}>{olderError}</InlineAlert>
            : <Button size="sm" variant="ghost" busy={loadingOlder} onClick={() => void loadOlder()}>查看更早的消息</Button>}
        </div>}
        {loadingThread && <Skeleton lines={2} label="正在读取对话" />}
        {stream.error && !page && <InlineAlert onRetry={stream.reload}>暂时无法读取对话。</InlineAlert>}
        {turns.length === 0 && !home && !bills.active && !outgoing && !loadingThread && !stream.error ? (
          <div className="ai-empty">
            <p className="ai-greeting">{greeting(displayName)}</p>
            <p className="ai-intro">我可以查你的课程、作业、账本和待办，修改前都会先给你看预览。</p>
            <ul className="ai-suggestions" aria-label="可以这样问">
              {quickPrompts.map((prompt) => (
                <li key={prompt}>
                  <button type="button" className="ai-suggestion" onClick={() => void sendMessage(prompt)} disabled={sending}>
                    <CornerDownRight size={15} aria-hidden="true" />
                    <span>{prompt}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : rows}
        {outgoing && <div className="ai-msg ai-msg--user">
          <SegmentedTurn turn={{ id: 'outgoing', origin: 'owner', at: beijingNow(), text: outgoing.body.message, ...(sentQuote && { replyTo: sentQuote }) }} />
        </div>}
        {outgoing && sendError && <div className="ai-receipt" role="alert">
          {home && pebbleMoment?.kind === 'sorry' && <div className="ai-perch is-reply" ref={setReplyPerchNode} />}
          <span className="ai-card-error">{sendError}</span><Button size="sm" onClick={() => void postTurn(outgoing, sentQuote)}>重试</Button>
        </div>}
        {bills.view}
        {sending && streaming && <div className="ai-msg ai-msg--assistant is-streaming" aria-busy="true">
          {home && !awayFromLatest && <div className="ai-perch is-reply" ref={setReplyPerchNode} />}
          <AssistantActivityTrace live={streaming} />
          {streaming.segments.length > 0 && <SegmentedTurn turn={liveView('live', streaming, beijingNow())} onSelectEvent={openEvent} onNavigate={followLink} />}
        </div>}
      </div>
      <JumpToLatestPill visible={awayFromLatest && (turns.length > 0 || sending)} fresh={freshBelow} onJump={jumpToLatest} />
      <div className="sr-only" aria-live="polite">{announce}</div>

      {!home && <div className="ai-tools">
        <Button size="sm" variant="ghost" onClick={() => {
          shell.setDelegationDraft(input);
          navigate('/tasks/new?assistant=1', { state: { fromAssistant: true, returnTo: location.pathname } });
          followLink();
        }}>交给助手</Button>
        <Button size="sm" variant="ghost" icon={FileUp} onClick={bills.pick}>导入账单</Button>
      </div>}
      {home && homeImport.view}
      {home && homeEmpty && !stream.error && <HomePrompts prompts={quickPrompts.slice(0, 3)} disabled={sending} onPick={prompt => void sendMessage(prompt)} />}
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <QueueTray hold={trayHold} onEdit={editQueued} onRemove={key => dispatchQueue({ type: 'remove', key })}
          onResume={() => dispatchQueue({ type: 'resume' })}
          items={queue.items.map(item => ({ key: item.key, text: item.body.message, quoted: !!item.quote }))} />
        {replyTo && <ReplyQuoteBar anchor={replyTo} onClear={() => { setReplyTo(null); textareaRef.current?.focus(); }} onJump={jumpToTurn} />}
        <div className={'ai-input' + (replyTo || queue.items.length ? ' has-quote' : '')}>
          {home && <div className="ai-perch" ref={setPerchNode} />}
          <textarea
            ref={textareaRef}
            rows={1}
            maxLength={2000}
            enterKeyHint="send"
            data-assistant-composer
            aria-label="向助手提问"
            placeholder={home ? '问小石，或交代一件事…' : '问点什么，或让我帮你改…'}
            value={input}
            onFocus={() => { if (home && shell) shell.homeSignals.current.focused = true; }}
            onBlur={() => { if (shell) shell.homeSignals.current.focused = false; }}
            onChange={(e) => { setInput(e.target.value); if (home && shell) shell.homeSignals.current.typingAt = Date.now(); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              } else if (e.key === 'ArrowUp' && !input && queue.items.length) {
                // As in a terminal: ↑ in an empty composer brings back the last queued message to change it.
                e.preventDefault();
                editQueued(queue.items.at(-1)!.key);
              }
            }}
          />
          <div className="ai-input-foot">
            {home && <div className="ai-home-tools">
              <Button size="sm" variant="ghost" icon={Paperclip} onClick={homeImport.pick}>导入文件</Button>
            </div>}
            {contextChip ? <span className="ai-context-chip">
              <span>{contextChip}</span>
              <button type="button" aria-label={focusTaskId ? '取消引用这条待办' : '不显示页面上下文'} onClick={() => { setContextHidden(true); setAbout(null); }}><X size={12} aria-hidden="true" /></button>
            </span> : home ? null : <span />}
            <span className="ai-send-group">
              {sending && <button type="button" className="ai-send ai-send--stop" aria-label="停止回复" data-tooltip="停止回复" onClick={stopReply}>
                <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2.2" /></svg>
              </button>}
              {/* During a reply the arrow queues the message instead of sending it, so it appears only once there is text. */}
              {(!sending || input.trim()) && <button type="submit" className={`ai-send${input.trim() && !(sending && queueFull) ? ' is-ready' : ''}`}
                aria-label={sending ? '回复完再发' : '发送'} data-tooltip={sending ? (queueFull ? `最多排 ${QUEUE_MAX} 条` : '回复完再发') : undefined}
                disabled={!input.trim() || (sending && queueFull)}>
                <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />
              </button>}
            </span>
          </div>
        </div>
        {!home && !input && mode !== 'sheet' && <p className="ai-input-hint">{sending ? 'Enter 排队，回复完依次发送' : 'Enter 发送 · Shift+Enter 换行'}</p>}
      </form>
      {createPortal(<Presence>{showArchive && <ArchivedConversations key="archive" onClose={() => setShowArchive(false)} />}</Presence>, document.body)}
      {home && homeImport.dropping && <div className="ai-drop" aria-hidden="true"><span>松手交给小石</span></div>}
    </>
  );

  if (home) return createPortal(<section className={'ai-home-chat' + (homeImport.dropping ? ' is-dropping' : '')} id="stonehouse-assistant"
    aria-label="HouseBot 对话" {...homeImport.dropProps}>{panel}</section>, home.node);
  if (!present) return null;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!showArchive && e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); shell.close(); }
  };
  const state = open ? 'is-open' : 'is-closing';

  if (docked) {
    return (
      <aside ref={panelRef} id="stonehouse-assistant" className={`ai-panel ai-panel--docked ${state}`} role="complementary"
        aria-label="Stone House AI 助手" onKeyDown={onKeyDown}>
        <ResizeHandle />
        {/* Fixed-width column: the dock opens around it, so nothing inside reflows while the width changes. */}
        <div className="ai-dock-inner">{panel}</div>
      </aside>
    );
  }
  return (
    <div className={`ai-backdrop ai-backdrop--${mode} ${state}`} role="presentation" onClick={(e) => { if (e.target === e.currentTarget) shell.close(); }}>
      <aside ref={panelRef} id="stonehouse-assistant" className={`ai-panel ai-panel--${mode} ${state}`} role="dialog" aria-modal="true"
        aria-label="Stone House AI 助手" onKeyDown={onKeyDown}>
        {mode === 'sheet' && <SheetHandle onClose={() => shell.close()} panel={panelRef} />}
        {panel}
      </aside>
    </div>
  );
};

/** Copy a whole reply as written. The button confirms for a moment, then returns. */
function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return <IconButton size="sm" icon={copied ? Check : Copy} label={copied ? '已复制' : '复制全文'} onClick={() => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  }} />;
}

/** Left-edge drag handle (desktop docked): 360–560px, arrow keys adjust by 20px. */
function ResizeHandle() {
  const shell = useAssistant();
  const dragging = useRef<{ startX: number; startWidth: number } | null>(null);
  if (!shell) return null;
  const { width, setWidth } = shell;
  return <div className="ai-resize" role="separator" aria-orientation="vertical" aria-label="调整助手宽度" tabIndex={0}
    aria-valuemin={PANEL_MIN} aria-valuemax={PANEL_MAX} aria-valuenow={width}
    onPointerDown={(e) => { dragging.current = { startX: e.clientX, startWidth: width }; e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add('is-resizing'); }}
    onPointerMove={(e) => { if (dragging.current) setWidth(dragging.current.startWidth + (dragging.current.startX - e.clientX)); }}
    onPointerUp={(e) => { dragging.current = null; e.currentTarget.releasePointerCapture(e.pointerId); document.body.classList.remove('is-resizing'); }}
    onKeyDown={(e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(width + 20); }
      if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(width - 20); }
    }} />;
}

/** Phone sheet grabber: drag down past 96px to dismiss. */
function SheetHandle({ onClose, panel }: { onClose: () => void; panel: React.RefObject<HTMLElement | null> }) {
  const start = useRef<number | null>(null);
  const move = (y: number) => {
    if (start.current === null || !panel.current) return;
    panel.current.style.transform = `translateY(${Math.max(0, y - start.current)}px)`;
  };
  const end = (y: number) => {
    if (start.current === null) return;
    const delta = y - start.current;
    start.current = null;
    if (panel.current) panel.current.style.transform = '';
    if (delta > 96) onClose();
  };
  return <div className="ai-grabber" aria-hidden="true"
    onTouchStart={(e) => { start.current = e.touches[0].clientY; }}
    onTouchMove={(e) => move(e.touches[0].clientY)}
    onTouchEnd={(e) => end(e.changedTouches[0].clientY)}
    onPointerDown={(e) => { if (e.pointerType === 'mouse') { start.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); } }}
    onPointerMove={(e) => { if (e.pointerType === 'mouse') move(e.clientY); }}
    onPointerUp={(e) => { if (e.pointerType === 'mouse') end(e.clientY); }}>
    <span />
  </div>;
}

// Settings › AI 助手 lives in its own module (settings surface); re-exported for existing imports.
export { AiAssistantSettings } from './AiAssistantSettings';
