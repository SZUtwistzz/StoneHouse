import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibre } from 'maplibre-gl';
import { canWebGL } from '../viz/webgl';
import { fitProjector, type Projector } from './draw';

export type Bounds = [number, number, number, number];
export type Padding = { top: number; bottom: number; left: number; right: number };
export type Paint = (ctx: CanvasRenderingContext2D, width: number, height: number, proj: Projector, grid: boolean) => void;

/**
 * Night map engine shared by the day map and the trip map. MapLibre gives the
 * base map and projection when WebGL exists; otherwise a plain fitted
 * projection draws the same overlay on a dark grid. `paint` runs on every map
 * frame, on resize and whenever the caller calls `repaint`.
 */
export function useNightMap(bounds: Bounds | null, padding: (width: number) => Padding, paint: Paint) {
  const host = useRef<HTMLDivElement | null>(null);
  const mapEl = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const engine = useRef<{ map: MapLibre; tiles: boolean } | null>(null);
  const [ready, setReady] = useState(0);
  const boundsKey = bounds?.join(',') ?? '';

  const repaint = useRef<() => void>(() => {});
  repaint.current = () => {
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
    paint(ctx, width, height, proj, !engine.current?.tiles);
  };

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
      made.map.on('render', () => repaint.current());
      made.map.on('idle', () => repaint.current());
      made.map.on('webglcontextlost', () => { engine.current = null; repaint.current(); });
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
    repaint.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey, ready]);

  useEffect(() => {
    const box = host.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { engine.current?.map.resize(); repaint.current(); });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  return { host, mapEl, canvas, repaint };
}
