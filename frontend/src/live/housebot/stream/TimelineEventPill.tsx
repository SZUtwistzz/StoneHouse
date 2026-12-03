import { Bell, CircleCheck, Clock, Eye, Hourglass, ListPlus, Pause, Play, type LucideIcon } from 'lucide-react';
import { clockLabel } from './streamFormat';
import type { TimelineEventItem, TimelineEventKind } from './types';
import './stream.css';

const ICONS: Record<TimelineEventKind, LucideIcon> = {
  routine_created: Clock,
  routine_paused: Pause,
  routine_resumed: Play,
  watch_set: Eye,
  reminder_set: Bell,
  records_added: ListPlus,
  delegation_started: Hourglass,
  delegation_done: CircleCheck,
};

/**
 * A quiet, centred line in the stream for something that happened rather than something said:
 * 「已建立例行任务 · 每日巡检畅课作业截止」. When the event points at a routine, watch or delegation
 * and `onSelect` is given, the pill opens it (to look, pause or edit); otherwise it is plain text.
 */
export function TimelineEventPill({ event, onSelect }: {
  event: TimelineEventItem;
  onSelect?: (event: TimelineEventItem) => void;
}) {
  const Icon = ICONS[event.kind];
  const time = clockLabel(event.at);
  const body = <>
    <Icon size={13} strokeWidth={1.8} aria-hidden="true" className="hb-pill-icon" />
    <span className="hb-pill-title">{event.title}</span>
    {event.detail && <span className="hb-pill-detail">{event.detail}</span>}
    {time && <time className="hb-pill-time" dateTime={event.at}>{time}</time>}
  </>;
  const clickable = Boolean(onSelect && event.targetId);
  return <div className="hb-pill-row">
    {clickable
      ? <button type="button" className="hb-pill is-action" onClick={() => onSelect!(event)}
        aria-label={`${event.title}${event.detail ? ' · ' + event.detail : ''}，打开查看`}>{body}</button>
      : <p className="hb-pill">{body}</p>}
  </div>;
}
