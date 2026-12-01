import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { Get } from '../api';

type Board = Get<'/v1/assistant/housebot'>;
type Spotlight = NonNullable<Board['spotlight']>;
type Next = { title: string; urgencyBadge: string | null; periodLabel: string; state: string; href: string } | null | undefined;

/**
 * What 小石 is saying: a question waiting for the owner or something it found, otherwise a greeting with the
 * next thing on today's list (labels come from the workbench, never computed here).
 */
export function PebbleBubble({ spotlight, otherDecisions, greeting, next, compact = false, onSpotlight, onAllDecisions }: {
  spotlight: Spotlight | null | undefined;
  otherDecisions: number;
  greeting: string;
  next: Next;
  compact?: boolean;
  onSpotlight: () => void;
  onAllDecisions: () => void;
}) {
  if (spotlight) {
    const decision = spotlight.kind === 'decision';
    const source = decision && spotlight.title !== spotlight.label ? spotlight.title : null;
    return <div className={'pebble-bubble' + (compact ? ' is-compact' : '')} role="group" aria-label={decision ? '等你拍板' : '小石发现'}>
      <span className="pebble-bubble-kind">{decision ? '等你拍板' : '小石发现'}{source && <span className="pebble-bubble-source">{source}</span>}</span>
      <button className="pebble-bubble-main" type="button" onClick={onSpotlight}>
        <span>{spotlight.label}</span><ChevronRight size={compact ? 15 : 17} aria-hidden="true" />
      </button>
      {otherDecisions > 0 && <button type="button" className="pebble-bubble-more" onClick={onAllDecisions}>{otherDecisions} 件等你拍板</button>}
    </div>;
  }
  if (compact) return null;
  const upcoming = next && next.state !== 'past' ? next : null;
  return <div className="pebble-bubble is-greeting">
    <p className="pebble-bubble-greeting">{greeting}</p>
    {upcoming && <Link className="pebble-bubble-next" to={upcoming.href}>
      <span className="pebble-bubble-kind">接下来</span>
      <span className="pebble-bubble-next-title">{upcoming.title}</span>
      <span className="pebble-bubble-next-meta">{upcoming.urgencyBadge ?? upcoming.periodLabel}</span>
    </Link>}
  </div>;
}
