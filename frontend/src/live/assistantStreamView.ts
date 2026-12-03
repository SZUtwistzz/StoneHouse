import type { Get } from './api';
import type { AuditItem, ProposalItem, TurnResponse } from './assistantChatState';
import type { LiveTurn } from './AssistantActivityTrace';
import { PROACTIVE_ORIGINS, type StreamAnchor, type StreamProposal, type StreamTurnView } from './housebot/stream';

/** HouseBot's one conversation: the newest page. The page and the ⌘J panel read the same path, so they share one copy. */
export const STREAM_PATH = '/v1/ai/assistant/stream?limit=40';
export const streamPagePath = (before: string) => '/v1/ai/assistant/stream?limit=40&before=' + encodeURIComponent(before);
export const STREAM_READ_PATH = '/v1/ai/assistant/stream/read';
export const ARCHIVED_PATH = '/v1/ai/assistant/conversations?kind=archived';
/** Every turn is sent to the one stream; the server resolves the alias. */
export const PRIMARY = 'primary';

export type StreamPage = Get<'/v1/ai/assistant/stream'>;
export type StreamTurn = StreamPage['turns'][number];

/** `at` is Beijing time with an explicit +08:00 offset, so its first ten characters are the Beijing date. */
export const beijingDay = (at: string) => at.slice(0, 10);

/** Now, written the way the server writes turn times. */
export function beijingNow(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 19) + '+08:00';
}

/** Older pages first, then the newest page; a turn present in both keeps the newer copy. */
export function mergeTurns(older: StreamTurn[], latest: StreamTurn[]) {
  const fresh = new Set(latest.map(turn => turn.id));
  return [...older.filter(turn => !fresh.has(turn.id)), ...latest];
}

/**
 * Where the unread messages begin. The server counts 小石's own unread messages (it never counts replies to the
 * owner), so walk back over that many of them; returns the id of the first, or null.
 */
export function unreadStartId(turns: StreamTurn[], unreadCount: number): string | null {
  if (unreadCount <= 0) return null;
  let seen = 0;
  let first: string | null = null;
  for (let i = turns.length - 1; i >= 0 && seen < unreadCount; i--) {
    if (!PROACTIVE_ORIGINS.has(turns[i]!.origin)) continue;
    seen++;
    first = turns[i]!.id;
  }
  return first;
}

/** One line to quote, from the turn's own words. */
export function excerptOf(turn: StreamTurn) {
  const text = turn.segments?.length
    ? turn.segments.map(segment => segment.type === 'text' ? segment.text : '').join(' ')
    : turn.text;
  return text.replace(/[*`#>_[\]()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function anchorFor(turn: StreamTurn): StreamAnchor {
  return { turnId: turn.id, author: turn.role === 'user' ? 'owner' : 'pebble', excerpt: excerptOf(turn) };
}

export interface CardState { busy?: boolean; error?: string; repreview?: boolean }

const EMPTY_DIFF_AFTER = new Set(['', '无', '—', '无截止时间']);
const BOILERPLATE_PREVIEW_REPLY = /^请核对(?:下方|变更)?预览后确认[。.]?$/;

/** A preview the server holds, as the inline confirm card shows it. Its outcome is always the server's. */
export function proposalView(proposal: ProposalItem, card?: CardState): StreamProposal {
  const diff = proposal.diff
    .filter(row => !(row.before === null && (row.after === null || EMPTY_DIFF_AFTER.has(row.after.trim()))))
    .map(row => ({ label: row.label, before: row.before, after: row.after }));
  const base = {
    id: proposal.id,
    summary: proposal.summary,
    ...(proposal.tier === 'L2' ? { detail: '需确认' } : {}),
    diff,
    destructive: /delete|remove|archive/i.test(proposal.toolName),
  };
  if (card?.busy) return { ...base, status: 'confirming' };
  switch (proposal.status) {
    case 'committed': return { ...base, status: 'confirmed' };
    case 'cancelled': return { ...base, status: 'skipped' };
    case 'expired': return { ...base, status: 'failed', error: card?.error || '这份预览已过期。', retryLabel: '重新预览' };
    default: return card?.error
      ? { ...base, status: 'failed', error: card.error, ...(card.repreview && { retryLabel: '重新预览' }) }
      : { ...base, status: 'pending' };
  }
}

export function turnView(turn: StreamTurn, proposals: StreamProposal[]): StreamTurnView {
  const hideBoilerplate = proposals.length > 0 && !turn.segments?.length && BOILERPLATE_PREVIEW_REPLY.test(turn.text.trim());
  return {
    id: turn.id,
    origin: turn.origin,
    at: turn.at,
    ...(turn.headline && { headline: turn.headline }),
    ...(turn.segments?.length && { segments: turn.segments }),
    text: hideBoilerplate ? '' : turn.text,
    ...(proposals.length && { proposals }),
    ...(turn.reviewNote && { reviewNote: turn.reviewNote }),
    ...(turn.replyTo && { replyTo: turn.replyTo }),
  };
}

/** The reply being written right now, as bubbles and pills. */
export function liveView(id: string, live: LiveTurn, at: string): StreamTurnView {
  return { id, origin: 'reply', at, streaming: true, segments: live.segments, text: live.text };
}

/**
 * A finished reply held on screen until the stream has it, so nothing blinks between the receipt and the reload.
 * The owner's words come first; the reply keeps the server's turn id when it has one.
 */
export function settledTurns(key: string, message: string, replyTo: StreamAnchor | undefined, response: TurnResponse, at: string): StreamTurn[] {
  return [
    { id: 'u-' + key, role: 'user', origin: 'owner', at, text: message, ...(replyTo && { replyTo }) },
    {
      id: response.turnId ?? 'a-' + key, role: 'assistant', origin: 'reply', at, text: response.reply,
      ...(response.segments?.length && { segments: response.segments }),
      proposals: response.proposals, citations: response.citations, executedActions: response.executedActions,
      blocked: response.blocked, ...(response.activity && { activity: response.activity }),
    },
  ];
}

/** The stream has caught up with a held reply once it carries the reply's turn id. */
export function streamHasReply(turns: StreamTurn[], response: TurnResponse) {
  return !!response.turnId && turns.some(turn => turn.id === response.turnId);
}

/** Receipts for a turn: what the server recorded, overlaid with what this tab has just done. */
export function actionsFor(turn: StreamTurn, overrides: Record<string, AuditItem>, extra: AuditItem[] = []) {
  const known = (turn.executedActions ?? []).map(action => overrides[action.id] ?? action);
  const ids = new Set(known.map(action => action.id));
  return [...known, ...extra.filter(action => !ids.has(action.id)).map(action => overrides[action.id] ?? action)];
}
