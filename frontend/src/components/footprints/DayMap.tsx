import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibre } from 'maplibre-gl';
import { canWebGL } from '../viz/webgl';
import { drawDay, fitProjector, type DrawDay, type LngLat, type Projector } from './draw';

export interface DayMapProps {
  day: DrawDay;
  minute: number;
  activeStay: string | null;
  /** Pulse the "you are here" dot (today, at the live minute, motion allowed). */
  live: boolean;
  label: string;
}

function boundsOf(day: DayMapProps['day']): [number, number, number, number] | null {
  const pts: LngLat[] = [...day.stays.map((s) => s.center), ...day.halos.map((h) => h.center)];
  const b = day.track.bbox;
  if (b) pts.push([b[0], b[1]], [b[2], b[3]]);
  if (!pts.length) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lng, lat] of pts) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  // Never zoom closer than a few hundred metres across.
  const minSpan = 0.004;
  if (e - w < minSpan) { const c = (e + w) / 2; w = c - minSpan / 2; e = c + minSpan / 2; }
  if (n - s < minSpan) { const c = (n + s) / 2; s = c - minSpan / 2; n = c + minSpan / 2; }
  return [w, s, e, n];
}

/** Room around the route; the top leaves space for the clock overlay. */
function padding(width: number) {
  const p = width < 500 ? 36 : 64;
  return { top: p + 56, bottom: p, left: p, right: p };
}

/**
 * The night map window. MapLibre gives the base map and projection when WebGL
 * exists; otherwise a plain fitted projection draws the same overlay on a dark
 * grid. The overlay is redrawn on every map move and every scrub.
 */
export function DayMap({ day, minute, activeStay, live, label }: DayMapProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const mapEl = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const engine = useRef<{ map: MapLibre; tiles: boolean } | null>(null);
  const [ready, setReady] = useState(0);
  const state = useRef({ day, minute, activeStay, live });
  state.current = { day, minute, activeStay, live };
  const bounds = boundsOf(day);
  const boundsKey = bounds?.join(',') ?? '';

  const paint = useRef<(pulse?: number) => void>(() => {});
  paint.current = (pulse = 0) => {
    const el = canvas.current;
    const box = host.current;
    if (!el || !box || !bounds || typeof CanvasRenderingContext2D === 'undefined') return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const { width, height } = box.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const map = engine.current?.map;
    const proj: Projector = map
      ? {
          project: (p) => { const q = map.project(p); return [q.x, q.y]; },
          scale: (p) => { const a = map.project(p); const b = map.project([p[0], p[1] + 0.001]); return Math.hypot(b.x - a.x, b.y - a.y) / 111.2; },
        }
      : fitProjector(bounds, width, height, padding(width));
    const s = state.current;
    drawDay(ctx, width, height, s.day, proj, { minute: s.minute, activeStay: s.activeStay, pulse, grid: !engine.current?.tiles });
  };

  // Map engine: created once per mount, refitted when the day changes.
  useEffect(() => {
    if (!mapEl.current || !bounds || !canWebGL()) return;
    let cancelled = false;
    let created: MapLibre | null = null;
    void import('./baseMap').then(async ({ createBaseMap }) => {
      if (cancelled || !mapEl.current) return;
      const made = await createBaseMap(mapEl.current, bounds, padding(host.current?.clientWidth ?? 800)).catch(() => null);
      if (!made || cancelled) { made?.map.remove(); return; }
      created = made.map;
      engine.current = made;
      made.map.on('render', () => paint.current());
      made.map.on('idle', () => paint.current());
      made.map.on('webglcontextlost', () => { engine.current = null; paint.current(); });
      setReady((n) => n + 1);
    });
    return () => {
      cancelled = true;
      created?.remove();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = engine.current?.map;
    if (map && bounds) map.fitBounds(bounds, { padding: padding(host.current?.clientWidth ?? 800), maxZoom: 17, duration: 0 });
    paint.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey, ready]);

  useEffect(() => { paint.current(); }, [minute, activeStay, day]);

  useEffect(() => {
    const box = host.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { engine.current?.map.resize(); paint.current(); });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // The only ambient motion on the page: a slow ring around "now".
  useEffect(() => {
    if (!live) return;
    let raf = 0;
    const tick = (t: number) => {
      paint.current((t % 2400) / 2400);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live]);

  return <div className="fp-map" ref={host} role="img" aria-label={label}>
    <div className="fp-map-engine" ref={mapEl} />
    <canvas className="fp-map-overlay" ref={canvas} aria-hidden="true" />
  </div>;
}
