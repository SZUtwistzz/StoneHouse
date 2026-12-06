import { AlarmClock, CircleAlert, Eye, PackageCheck, Sunrise, type LucideIcon } from 'lucide-react';
import { clockLabel } from './streamFormat';
import type { StreamTurnOrigin } from './types';
import './stream.css';

type ProactiveOrigin = Extract<StreamTurnOrigin, 'urgent' | 'delivery' | 'watch' | 'briefing' | 'reminder'>;

const MARKS: Record<ProactiveOrigin, { label: string; icon: LucideIcon }> = {
  urgent: { label: '紧急', icon: CircleAlert },
  delivery: { label: '交付', icon: PackageCheck },
  watch: { label: '守候命中', icon: Eye },
  briefing: { label: '晨间简报', icon: Sunrise },
  reminder: { label: '提醒', icon: AlarmClock },
};

/**
 * The small line above a turn 小石 started on its own, so the owner can tell at a glance why it is speaking:
 * a mark (icon + two to four characters), an optional headline, and the time. Only 紧急 carries a status colour,
 * and only on its icon; the rest stay ink and warm grey.
 */
export function ProactiveCardHeader({ origin, headline, at }: { origin: ProactiveOrigin; headline?: string; at?: string }) {
  const { label, icon: Icon } = MARKS[origin];
  const time = clockLabel(at);
  return <header className={`hb-proactive is-${origin}`}>
    <span className="hb-proactive-mark"><Icon size={14} strokeWidth={1.9} aria-hidden="true" />{label}</span>
    {headline && <span className="hb-proactive-headline">{headline}</span>}
    {time && <time className="hb-proactive-time" dateTime={at}>{time}</time>}
  </header>;
}

export type { ProactiveOrigin };
