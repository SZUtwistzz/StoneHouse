import type { paths } from '../../../contracts/api-types';
import type { Get } from './api';

type Turn = paths['/v1/ai/assistant/turn']['post'];
export type TurnResponse = Turn['responses'][200]['content']['application/json'];
export type ProposalItem = TurnResponse['proposals'][number];
export type AuditItem = TurnResponse['executedActions'][number];

export interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tierUsed?: TurnResponse['tierUsed'];
  citations?: TurnResponse['citations'];
  proposals?: ProposalItem[];
  executedActions?: AuditItem[];
  blocked?: TurnResponse['blocked'];
  latencyMs?: number;
  /** The redacted thinking time and steps for this reply, when the server kept them. */
  activity?: TurnResponse['activity'];
  failed?: boolean;
}

export type ConversationList = Get<'/v1/ai/assistant/conversations'>;
export type ConversationDetail = Get<'/v1/ai/assistant/conversations/{id}'>;

export interface OutgoingTurn {
  key: string;
  body: Turn['requestBody']['content']['application/json'];
}

interface TabChat {
  conversationId: string | null;
  entries: ChatEntry[];
  drafts: Record<string, string>;
  outgoing: OutgoingTurn | null;
}

export const CONVERSATIONS_PATH = '/v1/ai/assistant/conversations';
export const conversationPath = (id: string) => CONVERSATIONS_PATH + '/' + encodeURIComponent(id);
const CHAT_PREFIX = 'stonehouse.ui.assistant.chat.';
const currentKey = (owner: string) => 'stonehouse.ui.assistant.current.' + owner;

/** Only the opaque conversation ID persists across visits on this device. */
export function rememberConversation(owner: string, id: string | null) {
  if (!owner) return;
  try {
    if (id) localStorage.setItem(currentKey(owner), id);
    else localStorage.removeItem(currentKey(owner));
  } catch { /* Preferences are optional. */ }
}

export function loadChat(owner: string): TabChat {
  let conversationId: string | null = null;
  try { if (owner) conversationId = localStorage.getItem(currentKey(owner)); } catch { /* Device storage unavailable. */ }
  const empty = { conversationId, entries: [], drafts: {}, outgoing: null };
  try {
    const raw = owner && sessionStorage.getItem(CHAT_PREFIX + owner);
    if (!raw) return empty;
    const saved = JSON.parse(raw);
    const drafts: Record<string, string> = {};
    for (const [key, value] of Object.entries(saved.drafts ?? {})) {
      if (typeof value === 'string' && value) drafts[key] = value;
    }
    // Older sessions kept a single draft and an unnumbered transcript.
    if (typeof saved.input === 'string' && saved.input) drafts[''] = saved.input;
    if ((saved.conversationId ?? null) !== conversationId) return { ...empty, drafts };
    const entries = !conversationId && Array.isArray(saved.entries) ? saved.entries : [];
    const outgoing = typeof saved.outgoing?.key === 'string' && typeof saved.outgoing.body?.message === 'string' ? saved.outgoing : null;
    return { conversationId, drafts, entries, outgoing };
  } catch { return empty; }
}

/** Keep drafts and uncertain requests in this tab. Numbered conversations always reload the owner's server copy. */
export function saveChat(owner: string, chat: TabChat) {
  if (!owner) return;
  try {
    const entries = chat.conversationId ? [] : chat.entries.slice(-40);
    if (!entries.length && !Object.keys(chat.drafts).length && !chat.outgoing) sessionStorage.removeItem(CHAT_PREFIX + owner);
    else sessionStorage.setItem(CHAT_PREFIX + owner, JSON.stringify({ ...chat, entries }));
  } catch { /* A full or unavailable store leaves the current chat usable in memory. */ }
}

export function purgeAssistantConversations() {
  try {
    Object.keys(sessionStorage).filter(key => key.startsWith(CHAT_PREFIX)).forEach(key => sessionStorage.removeItem(key));
  } catch { /* Nothing was stored. */ }
}

export function replyEntry(id: string, response: TurnResponse): ChatEntry {
  return { id, role: 'assistant', text: response.reply, tierUsed: response.tierUsed, citations: response.citations,
    proposals: response.proposals, executedActions: response.executedActions, blocked: response.blocked, latencyMs: response.usage?.latencyMs,
    ...(response.activity && { activity: response.activity }) };
}

export function withDraft(drafts: Record<string, string>, key: string, value: string) {
  const next = { ...drafts };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}
