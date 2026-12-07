import type { OutgoingTurn } from './assistantChatState';
import type { StreamAnchor } from './housebot/stream';

/**
 * Messages written while 小石 is still replying. Each keeps the idempotency key, page and quote it was written with,
 * so sending it later is the same request as sending it then, and a retry never runs it twice.
 */
export interface QueuedTurn {
  key: string;
  body: OutgoingTurn['body'];
  quote: StreamAnchor | null;
}

/**
 * Why the queue holds instead of sending the next message: the owner stopped a reply, a reply failed, or the tab
 * reloaded while messages were waiting. A preview waiting for 确定 also holds it, but that is read from the stream.
 */
export type QueueHold = 'stopped' | 'failed' | null;

export interface PromptQueue {
  items: QueuedTurn[];
  held: QueueHold;
}

export const QUEUE_MAX = 5;
export const EMPTY_QUEUE: PromptQueue = { items: [], held: null };

export type QueueAction =
  | { type: 'add'; item: QueuedTurn }
  | { type: 'remove'; key: string }
  | { type: 'hold'; reason: Exclude<QueueHold, null> }
  | { type: 'resume' }
  /** A retried reply went through: a hold that came from the failure lifts; a stop stays until the owner resumes. */
  | { type: 'recovered' }
  | { type: 'clear' };

export function queueReducer(state: PromptQueue, action: QueueAction): PromptQueue {
  switch (action.type) {
    case 'add':
      if (state.items.length >= QUEUE_MAX || state.items.some(item => item.key === action.item.key)) return state;
      return { ...state, items: [...state.items, action.item] };
    case 'remove': {
      const items = state.items.filter(item => item.key !== action.key);
      if (items.length === state.items.length) return state;
      return { items, held: items.length ? state.held : null };
    }
    case 'hold':
      // An empty queue has nothing to hold back; the next message written during a reply should simply wait its turn.
      return state.items.length && state.held !== action.reason ? { ...state, held: action.reason } : state;
    case 'resume':
      return state.held ? { ...state, held: null } : state;
    case 'recovered':
      return state.held === 'failed' ? { ...state, held: null } : state;
    case 'clear':
      return state.items.length || state.held ? EMPTY_QUEUE : state;
  }
}

/** The message to send now, or null while a reply runs, the queue is held, or a preview waits for the owner. */
export function nextQueued(queue: PromptQueue, gate: { replying: boolean; awaitingConfirm: boolean }): QueuedTurn | null {
  if (gate.replying || gate.awaitingConfirm || queue.held) return null;
  return queue.items[0] ?? null;
}

/** Restores a tab's queue. Anything waiting across a reload is held, since the reply before it may not have finished. */
export function restoreQueue(raw: unknown): PromptQueue {
  if (!Array.isArray(raw)) return EMPTY_QUEUE;
  const items = raw.filter((item): item is QueuedTurn => !!item && typeof item.key === 'string'
    && typeof item.body?.message === 'string' && !!item.body.message.trim()).slice(0, QUEUE_MAX)
    .map(item => ({ key: item.key, body: item.body, quote: item.quote && typeof item.quote.turnId === 'string' ? item.quote : null }));
  return { items, held: items.length ? 'stopped' : null };
}
