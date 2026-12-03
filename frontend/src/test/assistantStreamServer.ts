import type { StreamPage, StreamTurn } from '../live/assistantStreamView';
import type { TurnResponse } from '../live/assistantChatState';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/**
 * HouseBot's one conversation as the server keeps it, for component tests: turns sent to `primary` are stored and the
 * next stream read returns them; reads move the watermark; older pages answer `before`.
 */
export function streamServer(initial: StreamTurn[] = [], options: { unreadCount?: number; archivedCount?: number; pageSize?: number; today?: string } = {}) {
  const state = {
    turns: [...initial],
    unreadCount: options.unreadCount ?? 0,
    archivedCount: options.archivedCount ?? 0,
    reads: [] as Array<{ throughTurnId?: string }>,
    pages: [] as string[],
  };
  const size = options.pageSize ?? 40;
  let sent = 0;

  function page(before?: string): StreamPage {
    const end = before ? state.turns.findIndex(turn => turn.id === before) : state.turns.length;
    const start = Math.max(0, end - size);
    return {
      conversationId: 'ach_primary', today: options.today ?? '2026-12-03', unreadCount: state.unreadCount, archivedCount: state.archivedCount,
      hasMore: start > 0, nextCursor: start > 0 ? state.turns[start]!.id : null, turns: state.turns.slice(start, end),
    };
  }

  /** Store an owner turn and its reply the way the server does, and hand back the receipt with the reply's id. */
  function record(body: { message: string; replyToTurnId?: string }, response: Omit<TurnResponse, 'turnId' | 'conversationId'>): TurnResponse {
    sent++;
    const at = '2026-12-03T13:4' + Math.min(sent, 9) + ':00+08:00';
    const quoted = body.replyToTurnId ? state.turns.find(turn => turn.id === body.replyToTurnId) : undefined;
    const turnId = 'att_reply_' + sent;
    state.turns.push({
      id: 'att_owner_' + sent, role: 'user', origin: 'owner', at, text: body.message,
      ...(quoted && { replyTo: { turnId: quoted.id, author: quoted.role === 'user' ? 'owner' as const : 'pebble' as const, excerpt: quoted.text.slice(0, 40) } }),
    });
    state.turns.push({
      id: turnId, role: 'assistant', origin: 'reply', at, text: response.reply,
      ...(response.segments?.length && { segments: response.segments }),
      proposals: response.proposals, citations: response.citations, executedActions: response.executedActions,
      ...(response.blocked && { blocked: response.blocked }), ...(response.activity && { activity: response.activity }),
    });
    return { ...response, conversationId: 'ach_primary', turnId };
  }

  /** Answers the stream and read paths; anything else is left to the test. */
  function handle(path: string, init: RequestInit = {}): Response | null {
    if (path === '/v1/ai/assistant/stream/read' && init.method === 'POST') {
      state.reads.push(init.body ? JSON.parse(String(init.body)) : {});
      state.unreadCount = 0;
      return json({ ok: true, unreadCount: 0 });
    }
    if (path.startsWith('/v1/ai/assistant/stream?')) {
      state.pages.push(path);
      return json(page(new URLSearchParams(path.split('?')[1]).get('before') ?? undefined));
    }
    return null;
  }

  return { state, page, record, handle };
}

const at = (minute: number, day = '2026-12-03') => `${day}T13:${String(minute).padStart(2, '0')}:00+08:00`;

/** A plain stored turn for building a conversation. */
export function storedTurn(id: string, role: 'user' | 'assistant', text: string, extra: Partial<StreamTurn> & { minute?: number; day?: string } = {}): StreamTurn {
  const { minute = 30, day, ...rest } = extra;
  return { id, role, origin: role === 'user' ? 'owner' : 'reply', at: at(minute, day), text, ...rest };
}
