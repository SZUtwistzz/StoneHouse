import type { MouseEvent } from 'react';
import { AssistantMarkdown } from '../../assistantMarkdown';
import { InlineConfirmGroup } from './InlineConfirmGroup';
import { ProactiveCardHeader, type ProactiveOrigin } from './ProactiveCardHeader';
import { ReviewNoteDisclosure } from './ReviewNoteDisclosure';
import { ReplyQuote } from './StreamChrome';
import { TimelineEventPill } from './TimelineEventPill';
import { PROACTIVE_ORIGINS, type StreamAnchor, type StreamSegment, type StreamTurnView, type TimelineEventItem } from './types';
import './stream.css';

export interface SegmentedTurnProps {
  turn: StreamTurnView;
  onConfirm?: (turnId: string, proposalIds: string[]) => void;
  onSkip?: (turnId: string, proposalId: string) => void;
  onSelectEvent?: (event: TimelineEventItem) => void;
  onJumpToAnchor?: (anchor: StreamAnchor) => void;
  onNavigate?: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
}

/** The turn's pieces; a turn without segments is one Markdown bubble carrying the turn's own streaming state. */
function piecesOf(turn: StreamTurnView): StreamSegment[] {
  if (turn.segments?.length) return turn.segments;
  return [{ id: `${turn.id}-text`, type: 'text', text: turn.text ?? '', streaming: turn.streaming }];
}

/**
 * One turn of the stream. The owner's words sit on the right in a soft bubble. 小石's reply reads top to
 * bottom as it was written: a first bubble, a centred pill for what it just did, then the bubbles that explain
 * it — each bubble breathing a little apart from the last, with the writing caret only on the one still moving.
 * Pending changes, a folded review note and a proactive mark attach to the turn they belong to.
 */
export function SegmentedTurn({ turn, onConfirm, onSkip, onSelectEvent, onJumpToAnchor, onNavigate }: SegmentedTurnProps) {
  const quote = turn.replyTo && <ReplyQuote anchor={turn.replyTo} onJump={onJumpToAnchor} />;

  if (turn.origin === 'owner') {
    return <article className="hb-turn is-owner" data-turn-id={turn.id}>
      {quote}
      <div className="hb-bubble is-owner">{turn.text ?? ''}</div>
    </article>;
  }

  const pieces = piecesOf(turn);
  let caretAt = -1;
  if (turn.streaming) for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i]!.type === 'text') { caretAt = i; break; }
  const proactive = PROACTIVE_ORIGINS.has(turn.origin);

  return <article className={`hb-turn is-${turn.origin}`} data-turn-id={turn.id} aria-busy={turn.streaming || undefined}>
    {proactive && <ProactiveCardHeader origin={turn.origin as ProactiveOrigin} headline={turn.headline} at={turn.at} />}
    {quote}
    {pieces.map((piece, i) => {
      if (piece.type === 'event') {
        return <div key={piece.id} className="hb-seg is-event"><TimelineEventPill event={piece.event} onSelect={onSelectEvent} /></div>;
      }
      const streaming = i === caretAt || Boolean(piece.streaming);
      if (!piece.text && !streaming) return null;
      const follows = pieces[i - 1]?.type === 'text';
      return <div key={piece.id} className={`hb-seg is-text${follows ? ' is-follow' : ''}`}>
        <div className="hb-bubble is-pebble" data-streaming={streaming || undefined}>
          <AssistantMarkdown text={piece.text} streaming={streaming} onNavigate={onNavigate} />
        </div>
      </div>;
    })}
    {turn.proposals?.length ? <div className="hb-seg is-confirm">
      <InlineConfirmGroup proposals={turn.proposals}
        onConfirm={ids => onConfirm?.(turn.id, ids)} onSkip={id => onSkip?.(turn.id, id)} />
    </div> : null}
    {turn.reviewNote && <ReviewNoteDisclosure note={turn.reviewNote} />}
  </article>;
}
