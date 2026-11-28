import { useEffect, useId, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import { IconButton } from '../ui';
import { hm, timeColor } from './time';

export interface TimelineProps {
  minute: number;
  /** Last minute that can be scrubbed to (now for today, end of day otherwise). */
  max: number;
  /** Minute of day where "now" sits; later hours are the future. */
  now: number | null;
  hours: { hour: number; steps: number | null; future: boolean }[];
  stays: { id: string; startMinute: number; endMinute: number; name: string }[];
  playing: boolean;
  valueText: string;
  onChange: (minute: number) => void;
  onTogglePlay: () => void;
}

/**
 * 0–24 h scrubber with hour-by-hour step bars. The track carries the same
 * time-of-day colour ramp as the route. Keyboard: ←/→ five minutes, Shift for
 * an hour, Home/End, Space to play.
 */
export function DayTimeline({ minute, max, now, hours, stays, playing, valueText, onChange, onTogglePlay }: TimelineProps) {
  const track = useRef<HTMLDivElement | null>(null);
  const peak = Math.max(1, ...hours.map((h) => h.steps ?? 0));
  const clamp = (m: number) => Math.max(0, Math.min(max, Math.round(m)));
  const ids = useId().replace(/:/g, '');
  const ramp = `fp-ramp-${ids}`;
  const hatch = `fp-hatch-${ids}`;
  const thumb = useRef<HTMLSpanElement | null>(null);
  // Position the thumb with a CSS variable (keeps geometry out of inline style objects).
  useEffect(() => { thumb.current?.style.setProperty('--at', String(minute / 1440)); }, [minute]);

  const fromPointer = (e: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    onChange(clamp(((e.clientX - box.left) / box.width) * 1440));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const step = e.shiftKey ? 60 : 5;
    const next = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? minute + step
      : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? minute - step
      : e.key === 'Home' ? 0 : e.key === 'End' ? max : null;
    if (next !== null) {
      e.preventDefault();
      onChange(clamp(next));
    } else if (e.key === ' ') {
      e.preventDefault();
      onTogglePlay();
    }
  };

  return <div className="fp-timeline">
    <IconButton label={playing ? '暂停回放' : '回放这一天'} icon={playing ? Pause : Play} onClick={onTogglePlay} className="fp-play" />
    <div className="fp-track-wrap">
      <div
        className="fp-track"
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label="一天中的时间"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={minute}
        aria-valuetext={valueText}
        onKeyDown={onKey}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); fromPointer(e); }}
        onPointerMove={(e) => { if (e.buttons) fromPointer(e); }}
      >
        <svg className="fp-track-art" viewBox="0 0 1440 64" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={ramp} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1440" y2="0">
              {[0, 180, 360, 540, 720, 900, 1080, 1260, 1440].map((m) => <stop key={m} offset={m / 1440} stopColor={timeColor(m)} />)}
            </linearGradient>
            <pattern id={hatch} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="8" stroke="currentColor" strokeWidth="2" />
            </pattern>
          </defs>
          {hours.map((h) => {
            const v = h.steps ?? 0;
            const height = h.steps == null ? 0 : Math.max(2, (v / peak) * 40);
            return <rect key={h.hour} x={h.hour * 60 + 8} y={44 - height} width={44} height={height} rx={4} fill={`url(#${ramp})`} opacity={h.hour * 60 + 60 <= minute ? 0.95 : 0.35} />;
          })}
          {now != null && now < 1440 && <rect className="fp-future" x={now} y={0} width={1440 - now} height={48} fill={`url(#${hatch})`} />}
          <rect x={0} y={52} width={1440} height={4} rx={2} fill={`url(#${ramp})`} opacity={0.35} />
          <rect x={0} y={52} width={minute} height={4} rx={2} fill={`url(#${ramp})`} />
          {stays.map((st) => <rect key={st.id} className="fp-stay-tick" x={st.startMinute} y={58} width={Math.max(6, st.endMinute - st.startMinute)} height={4} rx={2} />)}
          {now != null && <line className="fp-now-line" x1={now} x2={now} y1={0} y2={62} vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="fp-thumb" ref={thumb} aria-hidden="true"><b>{hm(minute)}</b></span>
      </div>
      <div className="fp-ticks" aria-hidden="true"><span>0 时</span><span>6 时</span><span>12 时</span><span>18 时</span><span>24 时</span></div>
    </div>
  </div>;
}
