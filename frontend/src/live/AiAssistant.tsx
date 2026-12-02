import { BackgroundPreviews } from './BusinessPreview';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowDown, ArrowUp, Check, Copy, CornerDownRight, FileUp, History, PanelRightClose, Paperclip, Settings2, SquarePen, X } from 'lucide-react';
import { actionKey, ApiError, type Get, useLive, useOwnerId, useResource, write } from './api';
import { PANEL_MAX, PANEL_MIN, useAssistant } from '../components/assistant';
import { Badge, Button, IconButton, Presence, Skeleton } from '../components/ui';
import { greeting } from '../utils/greeting';
import { AssistantMarkdown } from './assistantMarkdown';
import { useBillImport } from './BillImport';
import { useOwnerProfile } from './ownerProfile';
import { AssistantConversationHistory } from './AssistantConversationHistory';
import { HomePrompts, useHomeImport } from './AiAssistantHome';
import { HouseBotHistoryRail } from './HouseBotHistoryRail';
import { handOffTimetableFile } from './importHandoff';
import { streamAssistantTurn } from './assistantStream';
import { applyTurnUpdate, AssistantActivityTrace, liveTurn, type LiveTurn } from './AssistantActivityTrace';
import { conversationPath, loadChat, rememberConversation, replyEntry, saveChat, withDraft,
  type AuditItem, type ChatEntry, type ConversationDetail, type OutgoingTurn, type ProposalItem } from './assistantChatState';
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
const statusLabel: Record<ProposalItem['status'], string> = { pending: '待确认', committed: '已执行', cancelled: '已取消', expired: '已过期' };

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
  const [conversationId, setConversationId] = useState(restored.conversationId);
  const [drafts, setDrafts] = useState(restored.drafts);
  const [outgoing, setOutgoing] = useState(restored.outgoing);
  const [sendError, setSendError] = useState(restored.outgoing ? '上次的回复还没有收到。' : '');
  const [showHistory, setShowHistory] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>(restored.entries);
  const [cardBusy, setCardBusy] = useState<Record<string, boolean>>({});
  const [cardError, setCardError] = useState<Record<string, string>>({});
  const [contextHidden, setContextHidden] = useState(false);
  const [about, setAbout] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [streaming, setStreaming] = useState<LiveTurn | null>(null);
  // Until this moment the newest reply's process line stays open, then folds once in view. A deadline rather than
  // an id, because the saved conversation reloads right after the reply and replaces the local entry.
  const [settleAt, setSettleAt] = useState(0);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const active = useRef(true);
  const inFlight = useRef<AbortController | null>(null);
  const stickToLatest = useRef(true);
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
  const input = drafts[conversationId ?? ''] ?? '';
  const setInput = (value: string) => setDrafts(previous => withDraft(previous, conversationId ?? '', value));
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
  const detail = useResource<ConversationDetail>(available && visible && conversationId ? conversationPath(conversationId) : null, { viewKey: conversationId ?? undefined });
  const changingCard = Object.values(cardBusy).some(Boolean);
  const switchingDisabled = sending || changingCard;
  const loadingThread = !!conversationId && !entries.length && detail.loading;
  const homeEmpty = !entries.length && !outgoing && !bills.active && !loadingThread;
  const threadTitle = conversationId && detail.data?.id === conversationId ? detail.data.title ?? null : null;
  const setHomeChat = shell?.setHomeChat;

  useEffect(() => { shell?.setAvailable(available); }, [shell?.setAvailable, available]);
  // Tell the HouseBot page whether 小石 stands on the stage (empty thread) or sits on the composer.
  useEffect(() => { setHomeChat?.(home && available ? { empty: homeEmpty, title: threadTitle, perchNode } : null); },
    [setHomeChat, home, available, homeEmpty, threadTitle, perchNode]);
  useEffect(() => () => setHomeChat?.(null), [setHomeChat]);
  useEffect(() => () => shell?.setAvailable(false), [shell?.setAvailable]);

  useEffect(() => {
    active.current = true;
    const expire = () => {
      active.current = false;
      inFlight.current?.abort();
      setStreaming(null);
      setEntries([]); setDrafts({}); setOutgoing(null); setShowHistory(false); setSending?.(false);
    };
    window.addEventListener('stonehouse-session-expired', expire);
    return () => { active.current = false; inFlight.current?.abort(); window.removeEventListener('stonehouse-session-expired', expire); };
  }, [setSending]);

  useEffect(() => {
    if (active.current) saveChat(ownerId, { conversationId, entries, drafts, outgoing });
  }, [ownerId, conversationId, entries, drafts, outgoing]);

  useEffect(() => {
    if (!active.current || switchingDisabled) return;
    if (detail.apiError?.status === 404 && conversationId) {
      forgetConversation(conversationId);
      setAnnounce('这段对话已删除');
      return;
    }
    if (!outgoing && detail.currentSnapshot && detail.data?.id === conversationId && detail.data?.turns) {
      setEntries(detail.data.turns.map(turn => turn.response
        ? replyEntry(turn.id, turn.response)
        : { id: turn.id, role: turn.role, text: turn.text }));
    }
  }, [detail.data, detail.currentSnapshot, detail.apiError, conversationId, outgoing, switchingDisabled]);

  useEffect(() => { setContextHidden(false); setAbout(null); }, [location.pathname, focusTaskId]);

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => textareaRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (stickToLatest.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, sending, outgoing, streaming, home?.node, open, bills.items]);

  // 小石 follows the conversation: thinking, looking things up, writing, then holding a preview to confirm.
  const latestPending = entries.at(-1)?.proposals?.some(proposal => proposal.status === 'pending') ?? false;
  useEffect(() => {
    if (!home || !shell) return;
    const phase = !streaming ? (latestPending ? 'preview' : null)
      : streaming.answerAt !== null ? 'reply'
      : streaming.steps.some(step => step.status === 'running') ? 'tool' : 'thinking';
    shell.homeSignals.current.phase = phase;
  }, [home, shell, streaming, latestPending]);
  useEffect(() => () => { if (shell) shell.homeSignals.current.phase = null; }, [shell]);

  // An explicit panel close releases files. Leaving home can hand the same import to the panel on another page.
  useEffect(() => {
    if (!available || (wasPanelOpen.current && !open && !home)) bills.reset();
    if (!visible) setShowHistory(false);
    wasPanelOpen.current = open;
  }, [available, open, home?.node, visible]);

  // Auto-grow the input between 1 and 8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 8 * 24 + 16) + 'px';
  }, [input, present, home?.node]);

  useEffect(() => {
    const el = panelRef.current;
    if (el && shell) el.style.setProperty('--ai-panel-width', shell.width + 'px');
  }, [shell?.width, present]);

  // Questions handed over from search or a page action.
  const pending = shell?.pending;
  useEffect(() => {
    if (!pending || !available || sending || loadingThread) return;
    shell?.takePending(pending.id);
    setShowHistory(false);
    if (pending.contextLabel) setAbout(pending.contextLabel);
    void sendMessage(pending.text);
  }, [pending?.id, available, sending, loadingThread]);

  if (!live || !shell) return null;
  if (!enabled) return home ? createPortal(<p className="ai-unavailable">助手对话已关闭。 <Link to="/settings#ai">去设置</Link></p>, home.node) : null;

  async function sendMessage(textRaw?: string) {
    const text = (textRaw ?? input).trim();
    if (!text || inFlight.current || !active.current || loadingThread) return;
    if (textRaw === undefined) setInput('');
    const body: OutgoingTurn['body'] = { message: text, route: location.pathname };
    if (conversationId) body.conversationId = conversationId;
    else body.history = entries.filter(entry => !entry.failed).slice(-8).map(m => ({ role: m.role, text: m.text.slice(0, 600) }));
    if (focusTaskId && !contextHidden) body.focusTaskId = focusTaskId;
    if (outgoing && outgoing.body.message === text && outgoing.body.route === body.route
      && outgoing.body.focusTaskId === body.focusTaskId && outgoing.body.conversationId === body.conversationId) {
      await postTurn(outgoing);
      return;
    }
    await postTurn({ key: actionKey(), body });
  }

  async function postTurn(request: OutgoingTurn) {
    if (inFlight.current || !active.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    stickToLatest.current = true;
    setAwayFromLatest(false);
    setStreaming(liveTurn(Date.now()));
    setOutgoing(request);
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
      if (res.conversationId && res.conversationId !== conversationId) {
        const id = res.conversationId;
        rememberConversation(ownerId, id);
        setConversationId(id);
        // The owner can already be typing their follow-up when the first reply assigns the thread its ID.
        setDrafts(previous => withDraft(withDraft(previous, '', ''), id, previous[''] ?? ''));
      }
      setEntries(previous => [...previous, { id: 'u-' + request.key, role: 'user', text: request.body.message }, replyEntry('a-' + request.key, res)]);
      setSettleAt(Date.now() + 900);
      setOutgoing(null);
      setAnnounce('小石已回复');
    } catch (err) {
      if (!active.current) return;
      if (err instanceof ApiError && err.code === 'CONVERSATION_DELETED') {
        if (conversationId) forgetConversation(conversationId);
        else switchConversation(null);
        setAnnounce('这段对话已删除');
        return;
      }
      if (err instanceof ApiError && err.status === 404 && conversationId) detail.reload();
      setSendError(controller.signal.aborted ? '已停止回复。' : err instanceof Error ? err.message : '没有收到回复，请重试。');
    } finally {
      inFlight.current = null;
      if (active.current) {
        setStreaming(null);
        setSending?.(false);
      }
    }
  }

  async function handleCommit(entryId: string, proposal: ProposalItem) {
    if (cardBusy[proposal.id]) return;
    setCardBusy((b) => ({ ...b, [proposal.id]: true }));
    setCardError((e) => ({ ...e, [proposal.id]: '' }));
    try {
      const res = await write<{ proposal: ProposalItem; action: AuditItem }>(
        'POST',
        `/v1/ai/assistant/proposals/${proposal.id}/commit`,
      );
      setEntries((prev) =>
        prev.map((ent) => {
          if (ent.id !== entryId) return ent;
          return {
            ...ent,
            proposals: (ent.proposals ?? []).map((p) => (p.id === proposal.id ? res.proposal : p)),
            executedActions: [...(ent.executedActions ?? []).map(act => res.action.entityType === 'undo' && res.action.entityId === act.id
              ? { ...act, canUndo: false, undoneAt: res.action.createdAt } : act), res.action],
          };
        }),
      );
    } catch (err) {
      const msg =
        err instanceof ApiError && err.status === 412
          ? '记录已变化，请重新预览。'
          : err instanceof Error
            ? err.message
            : '执行失败，请重试。';
      setCardError((e) => ({ ...e, [proposal.id]: msg }));
    } finally {
      setCardBusy((b) => ({ ...b, [proposal.id]: false }));
    }
  }

  async function handleCancel(entryId: string, proposal: ProposalItem, action: 'cancel' | 'preview' = 'cancel') {
    if (cardBusy[proposal.id]) return;
    setCardBusy((b) => ({ ...b, [proposal.id]: true }));
    setCardError((e) => ({ ...e, [proposal.id]: '' }));
    try {
      const updated = await write<ProposalItem>('POST', `/v1/ai/assistant/proposals/${proposal.id}/${action}`);
      setEntries((prev) =>
        prev.map((ent) =>
          ent.id === entryId
            ? { ...ent, proposals: (ent.proposals ?? []).map((p) => (p.id === proposal.id ? updated : p)) }
            : ent,
        ),
      );
    } catch (err) {
      setCardError((e) => ({ ...e, [proposal.id]: err instanceof Error ? err.message : '取消失败' }));
    } finally {
      setCardBusy((b) => ({ ...b, [proposal.id]: false }));
    }
  }

  async function handleUndo(entryId: string, action: AuditItem) {
    if (cardBusy[action.id]) return;
    setCardBusy((b) => ({ ...b, [action.id]: true }));
    setCardError((e) => ({ ...e, [action.id]: '' }));
    try {
      const updated = await write<ProposalItem>('POST', `/v1/ai/assistant/actions/${action.id}/undo`);
      setEntries((prev) =>
        prev.map((ent) =>
          ent.id === entryId
            ? { ...ent, proposals: [...(ent.proposals ?? []), updated] }
            : ent,
        ),
      );
    } catch (err) {
      setCardError((e) => ({ ...e, [action.id]: err instanceof Error ? err.message : '撤销失败' }));
    } finally {
      setCardBusy((b) => ({ ...b, [action.id]: false }));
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

  function jumpToLatest() {
    const el = listRef.current;
    stickToLatest.current = true;
    setAwayFromLatest(false);
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
    else el.scrollTop = el.scrollHeight;
  }

  function switchConversation(id: string | null) {
    stickToLatest.current = true;
    setAwayFromLatest(false);
    rememberConversation(ownerId, id);
    setConversationId(id); setEntries([]); setOutgoing(null); setSendError(''); setCardError({}); setAbout(null);
    bills.reset();
  }

  function forgetConversation(id: string) {
    setDrafts(previous => withDraft(previous, id, ''));
    if (id === conversationId) switchConversation(null);
  }

  function newConversation() {
    switchConversation(null);
    setDrafts(previous => withDraft(previous, '', ''));
    setAnnounce('已开始新对话');
    textareaRef.current?.focus();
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
  const historyActions = <>
    <IconButton icon={History} label="对话历史" size="sm" onClick={() => setShowHistory(true)} disabled={switchingDisabled} />
    <IconButton icon={SquarePen} label="新对话" size="sm" onClick={newConversation} disabled={switchingDisabled} />
  </>;
  const emptyHome = home && !entries.length && !outgoing && !bills.active && !loadingThread && !detail.error;

  const panel = (
    <>
      {!home && <header className="ai-head">
        <div className="ai-head-title">
          <h2>助手</h2>
          {p?.engineLabel && <span className="ai-model" tabIndex={0} data-tooltip={`本月费用 ${p.monthSpentLabel}`}
            aria-label={`${p.engineLabel}，本月费用 ${p.monthSpentLabel}`}>{p.engineLabel}</span>}
        </div>
        <div className="ai-head-actions">
          {historyActions}
          <IconButton icon={Settings2} label="助手设置" size="sm" onClick={openSettings} />
          <IconButton icon={mode === 'sheet' ? X : PanelRightClose} label="关闭 AI 助手" tooltip="收起" size="sm" onClick={() => shell.close()} />
        </div>
      </header>}

      {!home && visible && <BackgroundPreviews />}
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
        }}>
        {loadingThread && <Skeleton lines={2} label="正在读取对话" />}
        {detail.error && detail.apiError?.status !== 404 && <p role="alert" className="ai-card-error">暂时无法读取这段对话。 <Button size="sm" onClick={detail.reload}>重试</Button></p>}
        {entries.length === 0 && !home && !bills.active && !outgoing && !loadingThread && !detail.error ? (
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
        ) : entries.map((entry) => {
          const executed = entry.executedActions ?? [];
          const doneProposals = new Set(executed.map((a) => a.proposalId).filter(Boolean));
          return (
            <div key={entry.id} className={`ai-msg ai-msg--${entry.role}${entry.failed ? ' is-failed' : ''}`}>
              {entry.role === 'assistant' && entry.activity && <AssistantActivityTrace record={entry.activity}
                settleAt={entry === entries.at(-1) ? settleAt : undefined} />}
              {entry.role === 'user'
                ? <div className="ai-user-text">{entry.text}</div>
                : <div className="ai-reply">
                    {entry.failed && <AlertCircle size={15} className="ai-reply-icon" aria-hidden="true" />}
                    <AssistantMarkdown text={entry.text} onNavigate={followLink} />
                  </div>}

              {entry.blocked && (
                <div className="ai-blocked" role="note">
                  <strong>这一步需要你本人来做</strong>
                  <span>{entry.blocked.guidance || entry.blocked.reason}</span>
                </div>
              )}

              {(entry.proposals ?? []).filter((prop) => !(prop.status === 'committed' && doneProposals.has(prop.id))).map((prop) => {
                const destructive = /delete|remove|archive/i.test(prop.toolName);
                return (
                  <section key={prop.id} className={`ai-proposal${prop.status !== 'pending' ? ' is-settled' : ''}`} data-testid={`proposal-${prop.id}`}
                    aria-label={`将要修改 · ${prop.moduleLabel}`}>
                    <div className="ai-proposal-head">
                      <span className="ai-proposal-kicker">将要修改 · {prop.moduleLabel}</span>
                      {prop.status === 'pending'
                        ? <Badge tone={prop.tier === 'L2' ? 'warn' : 'neutral'}>{prop.tier === 'L2' ? '需要确认' : '可撤销'}</Badge>
                        : <Badge>{statusLabel[prop.status]}</Badge>}
                    </div>
                    <p className="ai-proposal-summary">{prop.summary}</p>
                    {prop.diff.length > 0 && (
                      <dl className="ai-diff">
                        {prop.diff.map((row, idx) => (
                          <div key={idx} className="ai-diff-row">
                            <dt>{row.label}</dt>
                            <dd>
                              {row.before != null && <del>{row.before}</del>}
                              <span>{row.after ?? '—'}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {cardError[prop.id] && <p className="ai-card-error" role="alert">{cardError[prop.id]}</p>}
                    {(prop.status === 'expired' || (prop.status === 'pending' && cardError[prop.id])) &&
                      <Button size="sm" disabled={!!cardBusy[prop.id]} onClick={() => void handleCancel(entry.id, prop, 'preview')}>重新预览</Button>}
                    {prop.status === 'pending' && (
                      <div className="ai-proposal-actions">
                        <Button variant={destructive ? 'danger' : 'primary'} size="sm" busy={!!cardBusy[prop.id]}
                          onClick={() => void handleCommit(entry.id, prop)}>
                          {prop.tier === 'L2' ? '确认修改' : '确认执行'}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={!!cardBusy[prop.id]} onClick={() => void handleCancel(entry.id, prop)}>取消</Button>
                      </div>
                    )}
                  </section>
                );
              })}

              {executed.map((act) => (
                <div key={act.id} className={`ai-receipt${act.undoneAt ? ' is-undone' : ''}`} data-testid={`action-${act.id}`}>
                  {act.undoneAt ? <Badge>已撤销</Badge> : <Check size={15} className="ai-receipt-icon" aria-label="已生效" />}
                  <span className="ai-receipt-text">{act.summary}</span>
                  {act.entityHref && !act.undoneAt && <Link to={act.entityHref} onClick={event => followLink(act.entityHref!, event)}>查看记录</Link>}
                  {act.canUndo && (
                    <button type="button" className="ai-receipt-undo" disabled={!!cardBusy[act.id]} onClick={() => void handleUndo(entry.id, act)}>撤销</button>
                  )}
                  {cardError[act.id] && <p className="ai-card-error" role="alert">{cardError[act.id]}</p>}
                </div>
              ))}

              {entry.citations && entry.citations.length > 0 && (
                <div className="ai-sources">
                  <span className="ai-sources-label">来源</span>
                  {entry.citations.map((c, idx) => (
                    <Link key={`${c.href}-${idx}`} to={c.href} className="ai-source-chip" data-tooltip={c.meta || undefined}
                      onClick={event => followLink(c.href, event)}>
                      <span aria-hidden="true">{CIRCLED[idx] ?? idx + 1}</span>
                      <span>{c.label}</span>
                      {c.meta && <span className="sr-only"> · {c.meta}</span>}
                    </Link>
                  ))}
                </div>
              )}
              {entry.role === 'assistant' && !entry.failed && <div className="ai-msg-actions">
                <CopyReply text={entry.text} />
                {typeof entry.latencyMs === 'number' && entry.latencyMs >= 100 &&
                  <span className="ai-latency">用时 {(entry.latencyMs / 1000).toFixed(1)} 秒</span>}
              </div>}
            </div>
          );
        })}
        {outgoing && <div className="ai-msg ai-msg--user"><div className="ai-user-text">{outgoing.body.message}</div></div>}
        {outgoing && sendError && <div className="ai-receipt" role="alert">
          <span className="ai-card-error">{sendError}</span><Button size="sm" onClick={() => void postTurn(outgoing)}>重试</Button>
        </div>}
        {bills.view}
        {sending && streaming && <div className="ai-msg ai-msg--assistant is-streaming" aria-busy="true">
          <AssistantActivityTrace live={streaming} />
          {streaming.text && <div className="ai-reply"><AssistantMarkdown text={streaming.text} streaming onNavigate={followLink} /></div>}
        </div>}
      </div>
      {awayFromLatest && (entries.length > 0 || sending) && <div className="ai-jump-wrap">
        <button type="button" className="ai-jump" onClick={jumpToLatest}>
          <ArrowDown size={14} aria-hidden="true" />回到底部
        </button>
      </div>}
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
      {home && homeEmpty && !detail.error && <HomePrompts prompts={quickPrompts.slice(0, 3)} disabled={sending} onPick={prompt => void sendMessage(prompt)} />}
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <div className="ai-input">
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
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void sendMessage();
              }
            }}
          />
          <div className="ai-input-foot">
            {home && <div className="ai-home-tools">
              <Button size="sm" variant="ghost" icon={Paperclip} onClick={homeImport.pick}>导入文件</Button>
              {!home.historyElsewhere && historyActions}
            </div>}
            {contextChip ? <span className="ai-context-chip">
              <span>{contextChip}</span>
              <button type="button" aria-label={focusTaskId ? '取消引用这条待办' : '不显示页面上下文'} onClick={() => { setContextHidden(true); setAbout(null); }}><X size={12} aria-hidden="true" /></button>
            </span> : home ? null : <span />}
            {sending ? <button type="button" className="ai-send ai-send--stop" aria-label="停止回复" data-tooltip="停止回复" onClick={() => inFlight.current?.abort()}>
              <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2.2" /></svg>
            </button>
            : <button type="submit" className={`ai-send${input.trim() ? ' is-ready' : ''}`} aria-label="发送" disabled={!input.trim() || loadingThread}>
              <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />
            </button>}
          </div>
        </div>
        {!home && !input && mode !== 'sheet' && <p className="ai-input-hint">Enter 发送 · Shift+Enter 换行</p>}
      </form>
      {createPortal(<Presence>{showHistory && <AssistantConversationHistory currentId={conversationId} onClose={() => setShowHistory(false)}
        onOpen={id => { if (id !== conversationId) switchConversation(id); setShowHistory(false); }}
        onDeleted={forgetConversation} />}</Presence>, document.body)}
      {home && shell.homeRail && createPortal(<HouseBotHistoryRail currentId={conversationId} disabled={switchingDisabled}
        onOpen={id => { if (id !== conversationId) switchConversation(id); shell.homeRail?.onPicked?.(); }}
        onNew={() => { newConversation(); shell.homeRail?.onPicked?.(); }}
        onDeleted={forgetConversation} />, shell.homeRail.node)}
      {home && homeImport.dropping && <div className="ai-drop" aria-hidden="true"><span>松手交给小石</span></div>}
    </>
  );

  if (home) return createPortal(<section className={'ai-home-chat' + (homeImport.dropping ? ' is-dropping' : '')} id="stonehouse-assistant"
    aria-label="HouseBot 对话" {...homeImport.dropProps}>{panel}</section>, home.node);
  if (!present) return null;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!showHistory && e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); shell.close(); }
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
