import { useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';

/** How many sources show before the rest fold behind 「+N」. */
const SHOWN = 3;
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';

export type SourceChip = { href: string; label: string; meta?: string | null };

/**
 * A reply's or a deliverable's sources: the first three, the rest one tap away and opened in place.
 * `numbered` keeps each chip's ①② tied to the same mark in the reply text.
 */
export function SourceChips({ citations, numbered = false, onFollow }: {
  citations: SourceChip[];
  numbered?: boolean;
  onFollow?: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [open, setOpen] = useState(false);
  const hidden = citations.length - SHOWN;
  const shown = open || hidden <= 0 ? citations : citations.slice(0, SHOWN);
  return <div className="ai-sources">
    <span className="ai-sources-label">来源</span>
    {shown.map((c, idx) => {
      const body = <>
        {numbered && <span aria-hidden="true">{CIRCLED[idx] ?? idx + 1}</span>}
        <span>{c.label}</span>
        {c.meta && <span className="sr-only"> · {c.meta}</span>}
      </>;
      return c.href.startsWith('/') && !c.href.startsWith('//')
        ? <Link key={`${c.href}-${idx}`} to={c.href} className="ai-source-chip" data-tooltip={c.meta || undefined}
          onClick={onFollow && (event => onFollow(c.href, event))}>{body}</Link>
        : <a key={`${c.href}-${idx}`} href={c.href} className="ai-source-chip" data-tooltip={c.meta || undefined}
          target="_blank" rel="noreferrer noopener">{body}</a>;
    })}
    {hidden > 0 && <button type="button" className="ai-source-chip" aria-expanded={open}
      aria-label={open ? '收起来源' : `再看 ${hidden} 个来源`} onClick={() => setOpen(value => !value)}>
      {open ? '收起' : `+${hidden}`}
    </button>}
  </div>;
}
