import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowUp, Check, Paperclip, X } from 'lucide-react';
import { actionKey, ApiError, type Get, useLive, useOwnerId, useResource, write } from './api';
import { useAssistant } from '../components/assistant';
import { Badge, Button, Skeleton } from '../components/ui';
import { recordLabels, type RecordRef } from './housebotContext';
import { AssistantMarkdown } from './assistantMarkdown';
import { useBillImport } from './BillImport';
import { HomePrompts, useHomeImport } from './AiAssistantHome';
import { HouseBotHistoryRail } from './HouseBotHistoryRail';
import { handOffTimetableFile } from './importHandoff';
import { conversationPath, loadChat, rememberConversation, replyEntry, saveChat, withDraft,
  type AuditItem, type ChatEntry, type ConversationDetail, type OutgoingTurn, type ProposalItem, type TurnResponse } from './assistantChatState';
import './AiAssistant.css';

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;

const homePrompts = ['总结今天重点与待办', '我交给你的事做到哪了？', '这周花了多少钱？'];
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';
const statusLabel: Record<ProposalItem['status'], string> = { pending: '待确认', committed: '已执行', cancelled: '已取消', expired: '已过期' };

export const AiAssistant: React.FC = () => {
  const live = useLive();
  const ownerId = useOwnerId();
  const shell = useAssistant();
  const location = useLocation();
  const navigate = useNavigate();
  const prefs = useResource<AssistantPrefs>(live ? '/v1/ai/assistant/prefs' : null);
  const [restored] = useState(() => loadChat(ownerId));
  const [conversationId, setConversationId] = useState(restored.conversationId);
  const [drafts, setDrafts] = useState(restored.drafts);
  const [outgoing, setOutgoing] = useState(restored.outgoing);
  const [sendError, setSendError] = useState(restored.outgoing ? '上次的回复还没有收到。' : '');
  const [entries, setEntries] = useState<ChatEntry[]>(restored.entries);
  const [cardBusy, setCardBusy] = useState<Record<string, boolean>>({});
  const [cardError, setCardError] = useState<Record<string, string>>({});
  const [contextHidden, setContextHidden] = useState(false);
  const [announce, setAnnounce] = useState('');
  const active = useRef(true);
  const inFlight = useRef(false);
  const stickToLatest = useRef(true);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const enabled = prefs.data && typeof prefs.data.enabled === 'boolean' ? prefs.data.enabled : true;
  const available = live && enabled;
  const home = shell?.homeSlot ?? null;
  const sending = !!shell?.sending;
  const setSending = shell?.setSending;
  const visible = available && Boolean(home);
  const input = drafts[conversationId ?? ''] ?? '';
  const setInput = (value: string) => setDrafts(previous => withDraft(previous, conversationId ?? '', value));
  const routeRef = location.state?.housebotRef as RecordRef | undefined;
  const record = home?.focusTaskId ? { type: 'task' as const, id: home.focusTaskId } : routeRef;
  // Bill import is a deterministic owner action: it works without a model and never enters the conversation.
  const bills = useBillImport({ onViewLedger: view => { navigate(view ? `/ledger?period=${view.period}&anchor=${view.anchor}` : '/ledger'); } });
  // HouseBot home: one 导入文件 entry that hands bills to the review above and carries timetables to the campus import page.
  const homeImport = useHomeImport({
    onBills: files => bills.add(files),
    onTimetable: file => { handOffTimetableFile(file); navigate('/campus/import'); },
  });
  const [perchNode, setPerchNode] = useState<HTMLDivElement | null>(null);
  const detail = useResource<ConversationDetail>(available && visible && conversationId ? conversationPath(conversationId) : null, { viewKey: conversationId ?? undefined, freshOnly: true, skipQqRead: true });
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
      setEntries([]); setDrafts({}); setOutgoing(null); setSending?.(false);
    };
    window.addEventListener('stonehouse-session-expired', expire);
    return () => { active.current = false; window.removeEventListener('stonehouse-session-expired', expire); };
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

  useEffect(() => { setContextHidden(false); }, [location.key, record?.type, record?.id]);
  useEffect(() => {
    if (stickToLatest.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, sending, outgoing, home?.node, bills.items]);
  useEffect(() => {
    if (!visible) bills.reset();
  }, [visible]);
  useEffect(() => {
    if (visible && routeRef) textareaRef.current?.focus();
  }, [visible, location.key]);

  // Auto-grow the input between 1 and 8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 8 * 24 + 16) + 'px';
  }, [input, home?.node]);

  // Questions handed over from search or a page action.
  const pending = shell?.pending;
  useEffect(() => {
    if (!pending || !visible || inFlight.current || sending || loadingThread) return;
    shell?.takePending(pending.id);
    void sendMessage(pending.text, pending.contextRef);
  }, [pending?.id, visible, sending, loadingThread]);

  if (!live || !shell || !home) return null;
  if (!enabled) return createPortal(<p className="ai-unavailable">HouseBot 对话已关闭。 <Link to="/settings#ai">去设置</Link></p>, home.node);

  async function sendMessage(textRaw?: string, fromSearch?: RecordRef) {
    const text = (textRaw ?? input).trim();
    if (!text || inFlight.current || !active.current || loadingThread) return;
    if (textRaw === undefined) setInput('');
    const selected = textRaw === undefined ? (contextHidden ? undefined : record) : fromSearch;
    const body: OutgoingTurn['body'] = { message: text };
    if (conversationId) body.conversationId = conversationId;
    if (selected) body.contextRef = { type: selected.type, id: selected.id };
    if (outgoing && outgoing.body.message === text && outgoing.body.contextRef?.type === body.contextRef?.type
      && outgoing.body.contextRef?.id === body.contextRef?.id && outgoing.body.conversationId === body.conversationId) {
      await postTurn(outgoing);
      return;
    }
    await postTurn({ key: actionKey(), body });
  }

  async function postTurn(request: OutgoingTurn) {
    if (inFlight.current || !active.current) return;
    inFlight.current = true;
    stickToLatest.current = true;
    setOutgoing(request);
    setSending?.(true);
    setSendError('');
    setAnnounce('');
    try {
      const res = await write<TurnResponse>('POST', '/v1/ai/assistant/turn', request.body, { key: request.key });
      if (!active.current) return;
      if (res.conversationId && res.conversationId !== conversationId) {
        const id = res.conversationId;
        rememberConversation(ownerId, id);
        setConversationId(id);
        // The owner can already be typing their follow-up when the first reply assigns the thread its ID.
        setDrafts(previous => withDraft(withDraft(previous, '', ''), id, previous[''] ?? ''));
      }
      setEntries(previous => [...previous, { id: 'u-' + request.key, role: 'user', text: request.body.message }, replyEntry('a-' + request.key, res)]);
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
      setSendError(err instanceof Error ? err.message : '没有收到回复，请重试。');
      setAnnounce('HouseBot 暂时没有回复');
    } finally {
      inFlight.current = false;
      if (active.current) setSending?.(false);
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
            executedActions: [...(ent.executedActions ?? []), res.action],
          };
        }),
      );
    } catch (err) {
      const msg =
        err instanceof ApiError && err.status === 412
          ? '该记录刚刚被其他页面修改过，为避免覆盖已阻止写入。请重新提问生成最新预览。'
          : err instanceof Error
            ? err.message
            : '执行失败，请重试。';
      setCardError((e) => ({ ...e, [proposal.id]: msg }));
    } finally {
      setCardBusy((b) => ({ ...b, [proposal.id]: false }));
    }
  }

  async function handleCancel(entryId: string, proposal: ProposalItem) {
    if (cardBusy[proposal.id]) return;
    setCardBusy((b) => ({ ...b, [proposal.id]: true }));
    setCardError((e) => ({ ...e, [proposal.id]: '' }));
    try {
      const updated = await write<ProposalItem>('POST', `/v1/ai/assistant/proposals/${proposal.id}/cancel`);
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
      const updated = await write<AuditItem>('POST', `/v1/ai/assistant/actions/${action.id}/undo`);
      setEntries((prev) =>
        prev.map((ent) =>
          ent.id === entryId
            ? { ...ent, executedActions: (ent.executedActions ?? []).map((a) => (a.id === action.id ? updated : a)) }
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
    const taskId = href?.startsWith('/') && !href.startsWith('//') ? matchPath('/tasks/:id/edit', href.split(/[?#]/)[0])?.params.id : null;
    if (taskId && home?.onOpenTask && event) {
      event.preventDefault();
      home.onOpenTask(taskId);
    }
  }

  function switchConversation(id: string | null) {
    stickToLatest.current = true;
    rememberConversation(ownerId, id);
    setConversationId(id); setEntries([]); setOutgoing(null); setSendError(''); setCardError({}); setContextHidden(true);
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

  const contextChip = !contextHidden && record
    ? (home.focusTaskId ? '当前待办 · ' + (home.focusTitle || '正在查看的成品') : '引用' + recordLabels[record.type]) : null;
  const emptyHome = homeEmpty && !detail.error;
  const chat = (
    <>
      <div className={`ai-messages${emptyHome ? ' is-empty' : ''}`} ref={listRef} role="log" aria-label="对话记录" aria-live="off"
        onScroll={event => { const el = event.currentTarget; stickToLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48; }}>
        {loadingThread && <Skeleton lines={2} label="正在读取对话" />}
        {detail.error && detail.apiError?.status !== 404 && <p role="alert" className="ai-card-error">暂时无法读取这段对话。 <Button size="sm" onClick={detail.reload}>重试</Button></p>}
        {entries.map((entry) => {
          const executed = entry.executedActions ?? [];
          const doneProposals = new Set(executed.map((a) => a.proposalId).filter(Boolean));
          return (
            <div key={entry.id} className={`ai-msg ai-msg--${entry.role}${entry.failed ? ' is-failed' : ''}`}>
              {entry.role === 'user'
                ? <div className="ai-user-text">{entry.text}</div>
                : <div className="ai-reply">
                    {entry.failed && <AlertCircle size={15} className="ai-reply-icon" aria-hidden="true" />}
                    <AssistantMarkdown text={entry.text} onNavigate={followLink} />
                  </div>}

              {entry.blocked && (
                <div className="ai-blocked" role="note">
                  <strong>{entry.blocked.code === 'RECORD_CONTEXT_UNAVAILABLE' ? '引用记录不可用' : '这一步需要你本人来做'}</strong>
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
              {entry.role === 'assistant' && typeof entry.latencyMs === 'number' && entry.latencyMs >= 100 && (
                <span className="ai-latency">用时 {(entry.latencyMs / 1000).toFixed(1)} 秒</span>
              )}
            </div>
          );
        })}
        {outgoing && <div className="ai-msg ai-msg--user"><div className="ai-user-text">{outgoing.body.message}</div></div>}
        {outgoing && sendError && <div className="ai-receipt" role="alert">
          <span className="ai-card-error">{sendError}</span><Button size="sm" onClick={() => void postTurn(outgoing)}>重试</Button>
        </div>}
        {bills.view}
        {sending && (
          <span className="sr-only" role="status">小石正在回复…</span>
        )}
      </div>
      <div className="sr-only" aria-live="polite">{announce}</div>

      {homeImport.view}
      {emptyHome && !contextChip && <HomePrompts prompts={homePrompts} disabled={sending} onPick={prompt => void sendMessage(prompt)} />}
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <div className="ai-input">
          <div className="ai-perch" ref={setPerchNode} />
          <textarea
            ref={textareaRef}
            rows={1}
            maxLength={2000}
            enterKeyHint="send"
            data-assistant-composer
            aria-label="向 HouseBot 提问"
            placeholder="问小石，或交代一件事…"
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
            <div className="ai-home-tools">
              <Button size="sm" variant="ghost" icon={Paperclip} onClick={homeImport.pick}>导入文件</Button>
              {input.trim() && <Button size="sm" variant="ghost" onClick={() => {
                shell.setDelegationDraft(input);
                navigate('/tasks/new?assistant=1', { state: { fromAssistant: true, returnTo: '/housebot' } });
              }}>设为委托</Button>}
            </div>
            {contextChip ? <span className="ai-context-chip">
              <span>{contextChip}</span>
              <button type="button" aria-label="取消引用记录" onClick={() => setContextHidden(true)}><X size={12} aria-hidden="true" /></button>
            </span> : null}
            <button type="submit" className={`ai-send${input.trim() ? ' is-ready' : ''}`} aria-label="发送" disabled={sending || !input.trim() || loadingThread}>
              <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </div>
      </form>
      {shell.homeRail && createPortal(<HouseBotHistoryRail currentId={conversationId} disabled={switchingDisabled}
        onOpen={id => { if (id !== conversationId) switchConversation(id); shell.homeRail?.onPicked?.(); }}
        onNew={() => { newConversation(); shell.homeRail?.onPicked?.(); }}
        onDeleted={forgetConversation} />, shell.homeRail.node)}
      {homeImport.dropping && <div className="ai-drop" aria-hidden="true"><span>松手交给小石</span></div>}
    </>
  );

  return createPortal(<section className={'ai-home-chat' + (homeImport.dropping ? ' is-dropping' : '')} id="stonehouse-assistant"
    aria-label="HouseBot 对话" {...homeImport.dropProps}>{chat}</section>, home.node);
};

// HouseBot settings live in its own module (settings surface); re-exported for existing imports.
export { AiAssistantSettings } from './AiAssistantSettings';
