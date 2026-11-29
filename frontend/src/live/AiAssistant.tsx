import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowUp, Check, CornerDownRight, FileUp, PanelRightClose, Settings2, SquarePen, X } from 'lucide-react';
import { ApiError, type Get, useLive, useOwnerId, useResource, write } from './api';
import { PANEL_MAX, PANEL_MIN, useAssistant } from '../components/assistant';
import { StoneHouseMark } from '../components/StoneHouseMark';
import { Badge, Button, IconButton } from '../components/ui';
import { greeting } from '../utils/greeting';
import { AssistantMarkdown } from './assistantMarkdown';
import { useBillImport } from './BillImport';
import { useOwnerProfile } from './ownerProfile';
import './AiAssistant.css';

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;
type AuditList = Get<'/v1/ai/assistant/audit'>;
type AuditItem = AuditList['items'][number];

interface DiffField {
  label: string;
  before: string | null;
  after: string | null;
}

interface Citation {
  label: string;
  href: string;
  meta?: string | null;
}

interface ProposalItem {
  id: string;
  tier: 'L1' | 'L2';
  module: string;
  moduleLabel: string;
  toolName: string;
  summary: string;
  diff: DiffField[];
  status: 'pending' | 'committed' | 'cancelled' | 'expired';
  entityHref: string | null;
  actionAuditId: string | null;
  expiresAt: string;
  createdAt: string;
}

interface TurnResponse {
  reply: string;
  engine: 'deepseek' | 'anthropic' | 'scripted' | 'local';
  model: string | null;
  tierUsed: 'L0' | 'L1' | 'L2' | 'L3';
  citations: Citation[];
  proposals: ProposalItem[];
  executedActions: AuditItem[];
  blocked: { code: string; reason: string; guidance: string } | null;
  usage: { inputTokens: number | null; outputTokens: number | null; latencyMs: number };
}

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tierUsed?: 'L0' | 'L1' | 'L2' | 'L3';
  citations?: Citation[];
  proposals?: ProposalItem[];
  executedActions?: AuditItem[];
  blocked?: TurnResponse['blocked'];
  latencyMs?: number;
  failed?: boolean;
}

function quickPromptsForRoute(pathname: string): string[] {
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

const CHAT_PREFIX = 'stonehouse.ui.assistant.chat.';
const chatKey = (owner: string) => CHAT_PREFIX + owner;

/** Conversation lives in sessionStorage (D5): survives a refresh, gone when the tab closes or the session ends. */
export function purgeAssistantConversations() {
  try {
    Object.keys(sessionStorage).filter(key => key.startsWith(CHAT_PREFIX)).forEach(key => sessionStorage.removeItem(key));
  } catch { /* storage unavailable: nothing was kept */ }
}
if (typeof window !== 'undefined') window.addEventListener('stonehouse-session-expired', purgeAssistantConversations);

function loadChat(owner: string): { entries: ChatEntry[]; input: string } {
  try {
    const raw = owner ? sessionStorage.getItem(chatKey(owner)) : null;
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.entries)) return { entries: parsed.entries, input: typeof parsed.input === 'string' ? parsed.input : '' };
  } catch { /* corrupt or unavailable: start empty */ }
  return { entries: [], input: '' };
}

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
  const [input, setInput] = useState(restored.input);
  const [sending, setSending] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>(restored.entries);
  const [cardBusy, setCardBusy] = useState<Record<string, boolean>>({});
  const [cardError, setCardError] = useState<Record<string, string>>({});
  const [contextHidden, setContextHidden] = useState(false);
  const [about, setAbout] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  const enabled = prefs.data && typeof prefs.data.enabled === 'boolean' ? prefs.data.enabled : true;
  const available = live && enabled;
  const open = !!shell?.open;
  const mode = shell?.mode ?? 'overlay';
  const docked = mode === 'docked';
  const present = usePresence(open, 200);
  const quickPrompts = useMemo(() => quickPromptsForRoute(location.pathname), [location.pathname]);
  // Bill import is a deterministic owner action: it works without a model and never enters the conversation.
  const bills = useBillImport({ onViewLedger: view => { navigate(view ? `/ledger?period=${view.period}&anchor=${view.anchor}` : '/ledger'); followLink(); } });

  useEffect(() => { shell?.setAvailable(available); }, [shell?.setAvailable, available]);
  useEffect(() => () => shell?.setAvailable(false), [shell?.setAvailable]);

  // Persist the conversation and unsent input for this tab only.
  useEffect(() => {
    if (!ownerId) return;
    try {
      if (entries.length === 0 && !input) sessionStorage.removeItem(chatKey(ownerId));
      else sessionStorage.setItem(chatKey(ownerId), JSON.stringify({ entries: entries.slice(-40), input }));
    } catch { /* storage full or unavailable: conversation stays in memory */ }
  }, [ownerId, entries, input]);

  useEffect(() => { setContextHidden(false); setAbout(null); }, [location.pathname]);

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => textareaRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, sending, open, bills.items]);

  // Closing the panel drops picked files, archive contents and previews.
  useEffect(() => { if (!open) bills.reset(); }, [open]);

  // Auto-grow the input between 1 and 8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 8 * 24 + 16) + 'px';
  }, [input, present]);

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

  if (!live || !enabled || !shell) return null;

  async function sendMessage(textRaw?: string) {
    const text = (textRaw ?? input).trim();
    if (!text || sending) return;
    setInput('');
    const userEntry: ChatEntry = { id: `u-${Date.now()}`, role: 'user', text };
    const history = entries.slice(-8).map((m) => ({ role: m.role, text: m.text.slice(0, 600) }));
    setEntries((prev) => [...prev, userEntry]);
    setSending(true);
    setAnnounce('');
    try {
      const res = await write<TurnResponse>(
        'POST',
        '/v1/ai/assistant/turn',
        { message: text, route: location.pathname, history },
        { refresh: true },
      );
      setEntries((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          tierUsed: res.tierUsed,
          citations: res.citations,
          proposals: res.proposals,
          executedActions: res.executedActions,
          blocked: res.blocked,
          latencyMs: res.usage?.latencyMs,
        },
      ]);
      setAnnounce('助手已回复');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '请求失败，请稍后重试。';
      setEntries((prev) => [...prev, { id: `e-${Date.now()}`, role: 'assistant', text: msg, failed: true }]);
      setAnnounce('助手没有回复成功');
    } finally {
      setSending(false);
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

  /** Desktop (docked): keep the panel beside the record and flash the main area. Otherwise close first. */
  function followLink(_href?: string) {
    if (!docked) { shell?.close(); return; }
    window.requestAnimationFrame(() => {
      const main = document.querySelector('.main-content');
      main?.classList.remove('ai-jump-flash');
      void (main as HTMLElement | null)?.offsetWidth;
      main?.classList.add('ai-jump-flash');
      window.setTimeout(() => main?.classList.remove('ai-jump-flash'), 1400);
    });
  }

  function newConversation() {
    setEntries([]); setInput(''); setCardError({}); setAnnounce('');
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
  const contextChip = about ? `关于：${about}` : !contextHidden && shell.pageLabel ? `当前页面：${shell.pageLabel}` : null;

  const panel = (
    <>
      <header className="ai-head">
        <div className="ai-head-title">
          <h2>助手</h2>
          {p?.engineLabel && <span className="ai-model" tabIndex={0} data-tooltip={`本月费用 ${p.monthSpentLabel}`}
            aria-label={`${p.engineLabel}，本月费用 ${p.monthSpentLabel}`}>{p.engineLabel}</span>}
        </div>
        <div className="ai-head-actions">
          <IconButton icon={SquarePen} label="新对话" size="sm" onClick={newConversation} disabled={sending} />
          <IconButton icon={Settings2} label="助手设置" size="sm" onClick={openSettings} />
          <IconButton icon={mode === 'sheet' ? X : PanelRightClose} label="关闭 AI 助手" tooltip="收起" size="sm" onClick={() => shell.close()} />
        </div>
      </header>

      {engineNote && <div className="ai-banner">
        <span>{engineNote}</span>
        <Link to="/settings#ai" onClick={() => { if (!docked) shell.close(); }}>去设置</Link>
      </div>}

      <div className="ai-messages" ref={listRef}>
        {entries.length === 0 && bills.active ? null : entries.length === 0 ? (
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
                  {act.entityHref && !act.undoneAt && <Link to={act.entityHref} onClick={() => followLink(act.entityHref!)}>查看记录</Link>}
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
                      onClick={() => followLink(c.href)}>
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
        {bills.view}
        {sending && (
          <div className="ai-waiting" role="status">
            <StoneHouseMark size={20} />
            <span className="ai-waiting-text">正在核对工作台数据…</span>
          </div>
        )}
      </div>
      <div className="sr-only" aria-live="polite">{announce}</div>

      <div className="ai-tools">
        <Button size="sm" variant="ghost" onClick={() => {
          shell.setDelegationDraft(input);
          navigate('/tasks/new?assistant=1', { state: { fromAssistant: true, returnTo: location.pathname } });
          followLink();
        }}>交给助手</Button>
        <Button size="sm" variant="ghost" icon={FileUp} onClick={bills.pick}>导入账单</Button>
      </div>
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <div className="ai-input">
          <textarea
            ref={textareaRef}
            rows={1}
            aria-label="向助手提问"
            placeholder="问点什么，或让我帮你改…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void sendMessage();
              }
            }}
          />
          <div className="ai-input-foot">
            {contextChip ? <span className="ai-context-chip">
              <span>{contextChip}</span>
              <button type="button" aria-label="不显示页面上下文" onClick={() => { setContextHidden(true); setAbout(null); }}><X size={12} aria-hidden="true" /></button>
            </span> : <span />}
            <button type="submit" className={`ai-send${input.trim() ? ' is-ready' : ''}`} aria-label="发送" disabled={sending || !input.trim()}>
              <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </div>
        {!input && mode !== 'sheet' && <p className="ai-input-hint">Enter 发送 · Shift+Enter 换行</p>}
      </form>
    </>
  );

  if (!present) return null;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); shell.close(); }
  };
  const state = open ? 'is-open' : 'is-closing';

  if (docked) {
    return (
      <aside ref={panelRef} id="stonehouse-assistant" className={`ai-panel ai-panel--docked ${state}`} role="complementary"
        aria-label="Stone House AI 助手" onKeyDown={onKeyDown}>
        <ResizeHandle />
        {panel}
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
