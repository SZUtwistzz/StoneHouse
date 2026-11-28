import { useEffect, useRef } from 'react';
import { drawDay, type DrawDay, type LngLat } from './draw';
import { useNightMap, type Bounds } from './useNightMap';

export interface DayMapProps {
  day: DrawDay;
  minute: number;
  activeStay: string | null;
  /** Pulse the "you are here" dot (today, at the live minute, motion allowed). */
  live: boolean;
  label: string;
}

function boundsOf(day: DayMapProps['day']): Bounds | null {
  const pts: LngLat[] = [...day.stays.map((s) => s.center), ...day.halos.map((h) => h.center)];
  const b = day.track.bbox;
  if (b) pts.push([b[0], b[1]], [b[2], b[3]]);
  return spanOf(pts, 0.004);
}

/** Bounding box of points, never tighter than `minSpan` degrees across. */
export function spanOf(pts: LngLat[], minSpan: number): Bounds | null {
  if (!pts.length) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lng, lat] of pts) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  if (e - w < minSpan) { const c = (e + w) / 2; w = c - minSpan / 2; e = c + minSpan / 2; }
  if (n - s < minSpan) { const c = (n + s) / 2; s = c - minSpan / 2; n = c + minSpan / 2; }
  return [w, s, e, n];
}

/** Room around the route; the top leaves space for the clock overlay. */
function padding(width: number) {
  const p = width < 500 ? 36 : 64;
  return { top: p + 56, bottom: p, left: p, right: p };
}

/** The day's night map window: route, stays and halos drawn over the base map. */
export function DayMap({ day, minute, activeStay, live, label }: DayMapProps) {
  const pulse = useRef(0);
  const { host, mapEl, canvas, repaint } = useNightMap(boundsOf(day), padding, (ctx, w, h, proj, grid) =>
    drawDay(ctx, w, h, day, proj, { minute, activeStay, pulse: pulse.current, grid }));

  useEffect(() => { repaint.current(); }, [minute, activeStay, day, repaint]);

  // The only ambient motion on the page: a slow ring around "now".
  useEffect(() => {
    if (!live) { pulse.current = 0; return; }
    let raf = 0;
    const tick = (t: number) => {
      pulse.current = (t % 2400) / 2400;
      repaint.current();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live, repaint]);

  return <div className="fp-map" ref={host} role="img" aria-label={label}>
    <div className="fp-map-engine" ref={mapEl} />
    <canvas className="fp-map-overlay" ref={canvas} aria-hidden="true" />
  </div>;
}
