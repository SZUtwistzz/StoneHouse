import { ArrowDown, CornerUpLeft, X } from 'lucide-react';
import { IconButton } from '../../../components/ui';
import { dayLabel } from './streamFormat';
import type { StreamAnchor } from './types';
import './stream.css';

/** A hairline with the day in the middle — 今天 / 昨天 / 11 月 30 日 周一 — where the stream crosses midnight. */
export function DateDivider({ date, today }: { date: string; today: string }) {
  const label = dayLabel(date, today);
  return <div className="hb-date-divider" role="separator" aria-label={label}>
    <span aria-hidden="true">{label}</span>
  </div>;
}

/** Where 小石's unread messages begin: a hairline with the count, held in place while the owner reads. */
export function UnreadDivider({ count }: { count: number }) {
  const label = count > 1 ? `${count} 条新消息` : '新消息';
  return <div className="hb-date-divider is-unread" role="separator" aria-label={label}>
    <span aria-hidden="true">{label}</span>
  </div>;
}

const who = (anchor: StreamAnchor) => anchor.author === 'pebble' ? '小石' : '自己';

/**
 * Sits on top of the composer while the owner is replying to something earlier in the stream.
 * The excerpt jumps back to what is quoted; × drops the quote and keeps the draft.
 */
export function ReplyQuoteBar({ anchor, onClear, onJump }: {
  anchor: StreamAnchor;
  onClear: () => void;
  onJump?: (anchor: StreamAnchor) => void;
}) {
  const body = <>
    <span className="hb-reply-bar-who">回复{who(anchor)}</span>
    <span className="hb-reply-bar-excerpt">{anchor.excerpt}</span>
  </>;
  return <div className="hb-reply-bar">
    <CornerUpLeft size={15} strokeWidth={1.8} aria-hidden="true" className="hb-reply-bar-icon" />
    {onJump
      ? <button type="button" className="hb-reply-bar-quote" onClick={() => onJump(anchor)}
        aria-label={`回复${who(anchor)}：${anchor.excerpt}，回到原文`}>{body}</button>
      : <span className="hb-reply-bar-quote">{body}</span>}
    <IconButton size="sm" icon={X} label="取消引用" onClick={onClear} />
  </div>;
}

/** The quoted line shown above a turn that answers an earlier one. */
export function ReplyQuote({ anchor, onJump }: { anchor: StreamAnchor; onJump?: (anchor: StreamAnchor) => void }) {
  const body = <><CornerUpLeft size={12} strokeWidth={1.8} aria-hidden="true" /><span>{anchor.excerpt}</span></>;
  return onJump
    ? <button type="button" className="hb-quote" onClick={() => onJump(anchor)} aria-label={`引用${who(anchor)}：${anchor.excerpt}，回到原文`}>{body}</button>
    : <p className="hb-quote">{body}</p>;
}

/**
 * Offered only once the owner has scrolled up. `fresh` means 小石 has said something new below;
 * otherwise the pill simply returns to the latest line.
 */
export function JumpToLatestPill({ visible, fresh = false, onJump }: { visible: boolean; fresh?: boolean; onJump: () => void }) {
  if (!visible) return null;
  return <div className="hb-jump-wrap">
    <button type="button" className={`hb-jump${fresh ? ' is-fresh' : ''}`} onClick={onJump}>
      <ArrowDown size={14} strokeWidth={1.9} aria-hidden="true" />
      {fresh ? '小石发来新消息' : '回到最新'}
    </button>
  </div>;
}
