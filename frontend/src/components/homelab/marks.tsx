import { useEffect, useState } from 'react';
import { level, type DeviceBase, type Level, type SeriesPoint } from './deviceProfile';
import { Meter as UiMeter } from '../ui';

type Kind = DeviceBase['kind'];

/** True when motion should play. Missing matchMedia (tests, old browsers) counts as reduced. */
export function useMotionAllowed(): boolean {
  const query = '(prefers-reduced-motion: no-preference)';
  const [allowed, setAllowed] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const sync = () => setAllowed(mq.matches);
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);
  return allowed;
}

/**
 * Line drawing of a device, centred on (0,0) inside a 36×28 box. Strokes stay 1.25px at any scale.
 * A ghost (never connected) device is drawn dashed.
 */
export function GlyphShape({ kind, ghost = false }: { kind: Kind; ghost?: boolean }) {
  const p = { vectorEffect: 'non-scaling-stroke' as const };
  return <g className={'hl-glyph' + (ghost ? ' is-ghost' : '')}>
    {kind === 'server' && <>
      <rect x={-17} y={-12} width={34} height={24} rx={2} {...p} />
      <path d="M-17 -4H17M-17 4H17" {...p} />
      <circle className="hl-glyph-led" cx={12} cy={-8} r={1.3} /><circle className="hl-glyph-led" cx={12} cy={0} r={1.3} /><circle className="hl-glyph-led" cx={12} cy={8} r={1.3} />
    </>}
    {kind === 'laptop' && <>
      <rect x={-13} y={-12} width={26} height={18} rx={1.5} {...p} />
      <path d="M-17 9H17L15 12H-15Z" {...p} />
    </>}
    {kind === 'desktop' && <>
      <rect x={-15} y={-13} width={30} height={20} rx={1.5} {...p} />
      <path d="M-3 7V11M3 7V11M-8 12H8" {...p} />
    </>}
    {kind === 'phone' && <>
      <rect x={-7} y={-13} width={14} height={26} rx={3} {...p} />
      <path d="M-2 -10H2" {...p} />
    </>}
    {kind === 'other' && <>
      <rect x={-12} y={-10} width={24} height={20} rx={4} {...p} />
      <circle cx={0} cy={0} r={3} {...p} />
    </>}
  </g>;
}

export function DeviceGlyph({ kind, ghost, size = 28 }: { kind: Kind; ghost?: boolean; size?: number }) {
  return <svg className="hl-glyph-svg" width={size} height={size * 28 / 36} viewBox="-18 -14 36 28" aria-hidden="true" focusable="false">
    <GlyphShape kind={kind} ghost={ghost} />
  </svg>;
}

/** Thin usage bar on the shared Meter; the colour band follows `level()` unless an explicit risk tone is passed (ok stays ink). */
export function Meter({ percent, label, tone }: { percent: number; label: string; tone?: Level }) {
  const band = tone ?? level(percent);
  return <UiMeter className="hl-meter" value={Math.round(percent * 10) / 10} label={label} tone={band === 'ok' ? 'neutral' : band} />;
}

/** One-hour cpu sparkline, 0–100 % on the y axis. */
export function Sparkline({ points, label }: { points: readonly SeriesPoint[]; label: string }) {
  if (points.length < 2) return null;
  const n = points.length - 1;
  const coords = points.map((p, i) => `${(i / n) * 100},${22 - Math.min(100, Math.max(0, p.value)) * 0.2}`).join(' ');
  return <svg className="hl-spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
    <polyline points={coords} vectorEffect="non-scaling-stroke" />
  </svg>;
}
