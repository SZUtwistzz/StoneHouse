import type { paths } from '../../../contracts/api-types';
import type { Get } from './api';
import { EMPTY_QUEUE, restoreQueue, type PromptQueue } from './assistantQueue';

type Turn = paths['/v1/ai/assistant/turn']['post'];
export type TurnResponse = Turn['responses'][200]['content']['application/json'];
export type ProposalItem = TurnResponse['proposals'][number];
export type AuditItem = TurnResponse['executedActions'][number];

export type ConversationList = Get<'/v1/ai/assistant/conversations'>;
export type ConversationDetail = Get<'/v1/ai/assistant/conversations/{id}'>;

export interface OutgoingTurn {
  key: string;
  body: Turn['requestBody']['content']['application/json'];
}

interface TabChat {
  draft: string;
  outgoing: OutgoingTurn | null;
  queue: PromptQueue;
}

const CONVERSATIONS_PATH = '/v1/ai/assistant/conversations';
export const conversationPath = (id: string) => CONVERSATIONS_PATH + '/' + encodeURIComponent(id);
const CHAT_PREFIX = 'stonehouse.ui.assistant.chat.';
/** Before the single stream, the open conversation's id was kept per device. */
const legacyCurrentKey = (owner: string) => 'stonehouse.ui.assistant.current.' + owner;

/** The draft, an unanswered request and queued messages stay in this tab; the conversation itself always comes from the server. */
export function loadChat(owner: string): TabChat {
  const empty: TabChat = { draft: '', outgoing: null, queue: EMPTY_QUEUE };
  if (!owner) return empty;
  let legacyId: string | null = null;
  try {
    legacyId = localStorage.getItem(legacyCurrentKey(owner));
    localStorage.removeItem(legacyCurrentKey(owner));
  } catch { /* Device storage unavailable. */ }
  try {
    const raw = sessionStorage.getItem(CHAT_PREFIX + owner);
    if (!raw) return empty;
    const saved = JSON.parse(raw);
    // Older tabs kept one draft per conversation (the open one, or '' for a new thread) or a single `input`.
    const draft = typeof saved.draft === 'string' ? saved.draft
      : typeof saved.drafts?.[legacyId ?? ''] === 'string' ? saved.drafts[legacyId ?? '']
      : typeof saved.input === 'string' ? saved.input : '';
    const outgoing = typeof saved.outgoing?.key === 'string' && typeof saved.outgoing.body?.message === 'string' ? saved.outgoing : null;
    return { draft, outgoing, queue: restoreQueue(saved.queue) };
  } catch { return empty; }
}

export function saveChat(owner: string, chat: TabChat) {
  if (!owner) return;
  try {
    if (!chat.draft && !chat.outgoing && !chat.queue.items.length) sessionStorage.removeItem(CHAT_PREFIX + owner);
    else sessionStorage.setItem(CHAT_PREFIX + owner, JSON.stringify({ draft: chat.draft, outgoing: chat.outgoing, queue: chat.queue.items }));
  } catch { /* A full or unavailable store leaves the current chat usable in memory. */ }
}

export function purgeAssistantConversations() {
  try {
    Object.keys(sessionStorage).filter(key => key.startsWith(CHAT_PREFIX)).forEach(key => sessionStorage.removeItem(key));
  } catch { /* Nothing was stored. */ }
}
