import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { canWebGL } from '../viz/webgl';
import { loadAmap, toGcj, type AMapNS, type MapConfig } from './amap';
import { dayColor, drawDay, drawTrip, fitProjector, spanOf, type DrawDay, type DrawTripDay, type LngLat, type Pad } from './draw';
import { CATEGORY_ICON, MODE_COLOR } from './modes';

type Engine = { status: 'loading' } | { status: 'fallback' } | { status: 'ready'; AMap: AMapNS; map: AMapNS };

/** A 高德 map in `container`, or `fallback` when there's no key, no WebGL, or it fails to load. */
function useAmap(container: RefObject<HTMLDivElement | null>, config: MapConfig): Engine {
  const [engine, setEngine] = useState<Engine>({ status: 'loading' });
  useEffect(() => {
    if (config.provider !== 'amap' || !canWebGL()) { setEngine({ status: 'fallback' }); return; }
    let cancelled = false;
    let map: AMapNS = null;
    let resize: ResizeObserver | undefined;
    const dispose = () => {
      resize?.disconnect();
      try {
        map?.destroy?.();
      } catch (error) {
        // Safari blocks the SDK from accessing its nested frame during teardown.
        if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
        container.current?.replaceChildren();
      } finally {
        map = null;
      }
    };
    const fallback = () => {
      if (cancelled) return;
      cancelled = true;
      dispose();
      setEngine({ status: 'fallback' });
    };
    const deadline = window.setTimeout(fallback, 20000);
    void loadAmap(config)
      .then((AMap) => {
        if (cancelled || !container.current) return;
        map = new AMap.Map(container.current, { mapStyle: config.style || 'amap://styles/normal', viewMode: '2D', zoom: 15, resizeEnable: false, showIndoorMap: false });
        map.on('complete', () => {
          if (cancelled) return;
          window.clearTimeout(deadline);
          setEngine(current => current.status === 'ready' ? current : { status: 'ready', AMap, map });
        });
        resize = new ResizeObserver(() => map?.resize?.());
        resize.observe(container.current);
      })
      .catch(fallback);
    return () => { cancelled = true; window.clearTimeout(deadline); dispose(); };
  }, [container, config]);
  return engine;
}

/** Canvas stand-in: redraws on resize. */
function CanvasLayer({ bounds, pad, paint }: { bounds: [number, number, number, number]; pad: (w: number) => Pad; paint: (ctx: CanvasRenderingContext2D, w: number, h: number, proj: ReturnType<typeof fitProjector>) => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const draw = useRef(() => {});
  draw.current = () => {
    const el = canvas.current;
    if (!el || typeof CanvasRenderingContext2D === 'undefined') return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const { width, height } = el.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = Math.round(width * dpr);
    el.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, width, height, fitProjector(bounds, width, height, pad(width)));
  };
  useEffect(() => { draw.current(); });
  useEffect(() => {
    const el = canvas.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <canvas className="fp-map-overlay" ref={canvas} aria-hidden="true" />;
}

const PAD = (w: number): Pad => { const p = w < 500 ? 32 : 56; return { top: p, bottom: p, left: p, right: p }; };
const gcjPath = (pts: [number, number, number][]) => pts.map((p) => toGcj([p[1], p[2]]));
const SHENZHEN_BOUNDS: [LngLat, LngLat] = [[113.71, 22.40], [114.64, 22.87]];

// ======================================================================= day

export type DayFocus = { kind: 'stay'; id: string } | { kind: 'move'; segments: number[] } | null;

export interface DayMapProps {
  day: DrawDay & { isToday: boolean; date: string; currentPosition?: LngLat | null };
  focus: DayFocus;
  onPickStay: (id: string) => void;
  label: string;
}

function dayBounds(day: DrawDay): [number, number, number, number] | null {
  const pts: LngLat[] = [...day.stays.map((s) => s.center), ...day.halos.map((h) => h.center)];
  const b = day.track.bbox;
  if (b) pts.push([b[0], b[1]], [b[2], b[3]]);
  return spanOf(pts, 0.004);
}

/** Use the host's time-aware position when present, including an explicit hidden position. */
function nowAt(day: DayMapProps['day']): LngLat | null {
  if (day.currentPosition !== undefined) return day.currentPosition;
  const last = day.track.segments.at(-1)?.points.at(-1);
  return last ? [last[1], last[2]] : day.stays.at(-1)?.center ?? null;
}

export function DayMap({ day, focus, onPickStay, label, config }: DayMapProps & { config: MapConfig }) {
  const host = useRef<HTMLDivElement | null>(null);
  const engine = useAmap(host, config);
  const bounds = dayBounds(day);
  const pick = useRef(onPickStay);
  pick.current = onPickStay;
  // One DOM node per pin; React renders the icon into it.
  const pins = useMemo(() => day.stays.filter((s) => !s.blurred).map((s) => ({ stay: s, el: document.createElement('div') })), [day.stays]);
  const lines = useRef<AMapNS[]>([]);
  const markers = useRef<Map<string, AMapNS>>(new Map());
  const fitted = useRef<{ map: AMapNS; date: string; hasOverlays: boolean; hasRoute: boolean } | null>(null);

  useEffect(() => {
    if (engine.status !== 'ready') return;
    const { AMap, map } = engine;
    const overlays: AMapNS[] = [];
    lines.current = day.track.segments.map((seg) => {
      const pl = new AMap.Polyline({
        path: gcjPath(seg.points), strokeColor: MODE_COLOR[seg.mode], strokeWeight: 6, strokeOpacity: 0.95,
        isOutline: true, outlineColor: '#FFFFFF', borderWeight: 2.5, lineJoin: 'round', lineCap: 'round',
        strokeStyle: seg.mode === 'flight' ? 'dashed' : 'solid', strokeDasharray: [10, 8], zIndex: 50,
      });
      overlays.push(pl);
      return pl;
    });
    for (const h of day.halos) {
      overlays.push(new AMap.Circle({ center: toGcj(h.center), radius: h.radiusM, strokeOpacity: 0, fillColor: '#5B6B8C', fillOpacity: 0.14, zIndex: 40 }));
      overlays.push(new AMap.Text({ text: h.label, position: toGcj(h.center), anchor: 'center', zIndex: 60, style: { background: 'rgba(255,255,255,.92)', color: '#1F1E1B', border: '0', borderRadius: '10px', padding: '2px 8px', fontSize: '12px', boxShadow: '0 1px 4px rgba(0,0,0,.15)' } }));
    }
    markers.current = new Map();
    for (const p of pins) {
      p.el.className = `fp-pin fp-cat-${p.stay.category}`;
      const m = new AMap.Marker({ position: toGcj(p.stay.center), content: p.el, anchor: 'center', title: p.stay.name, zIndex: 70 });
      m.on('click', () => pick.current(p.stay.id));
      markers.current.set(p.stay.id, m);
      overlays.push(m);
    }
    const here = day.isToday ? nowAt(day) : null;
    if (here) {
      const dot = document.createElement('div');
      dot.className = 'fp-now';
      overlays.push(new AMap.Marker({ position: toGcj(here), content: dot, anchor: 'center', zIndex: 80 }));
    }
    const hasOverlays = overlays.length > 0;
    if (hasOverlays) map.add(overlays);
    const hasRoute = day.track.segments.length > 0;
    const previous = fitted.current;
    const newView = !previous || previous.map !== map || previous.date !== day.date || previous.hasOverlays !== hasOverlays;
    // Fit the first route even if a stay arrived earlier. Later refreshes can reclassify old segments.
    if (newView || (hasRoute && !previous?.hasRoute)) {
      fitted.current = { map, date: day.date, hasOverlays, hasRoute };
      if (hasOverlays) {
        map.setFitView(overlays, true, [72, 56, 56, 56]);
      } else {
        const [southwest, northeast] = SHENZHEN_BOUNDS;
        map.setBounds(new AMap.Bounds(toGcj(southwest), toGcj(northeast)), true, [24, 24, 24, 24]);
      }
    }
    if (hasOverlays) return () => { map.remove(overlays); };
  }, [engine, day, pins]);

  // Focus: dim the other lines; fly to the stay or the trip.
  useEffect(() => {
    if (engine.status !== 'ready') return;
    const { map } = engine;
    const keep = focus?.kind === 'move' ? new Set(focus.segments) : null;
    lines.current.forEach((pl, i) => pl.setOptions({ strokeOpacity: keep && !keep.has(i) ? 0.25 : 0.95 }));
    for (const [id, m] of markers.current) m.getContent()?.classList?.toggle('is-active', focus?.kind === 'stay' && focus.id === id);
    if (focus?.kind === 'stay') {
      const m = markers.current.get(focus.id);
      if (m) map.setZoomAndCenter(Math.max(map.getZoom(), 17), m.getPosition(), false, 500);
    } else if (keep && keep.size) {
      map.setFitView([...keep].map((i) => lines.current[i]).filter(Boolean), false, [72, 72, 72, 72]);
    }
  }, [engine, focus]);

  const stayFocus = focus?.kind === 'stay' ? focus.id : null;
  const segFocus = focus?.kind === 'move' ? new Set(focus.segments) : null;
  return <div className="fp-map" role="img" aria-label={label}>
    <div className="fp-map-engine" ref={host} />
    {engine.status === 'fallback' && bounds && <CanvasLayer bounds={bounds} pad={PAD} paint={(ctx, w, h, proj) => drawDay(ctx, w, h, day, proj, segFocus, stayFocus)} />}
    {engine.status === 'fallback' && <span className="fp-map-note">底图暂未加载</span>}
    {engine.status === 'ready' && pins.map((p) => {
      const Icon = CATEGORY_ICON[p.stay.category];
      return createPortal(<Icon size={15} strokeWidth={2.2} aria-hidden="true" />, p.el, p.stay.id);
    })}
  </div>;
}

// ======================================================================= trip

export interface TripMapProps { days: DrawTripDay[]; bbox: [number, number, number, number]; focus: number | null; label: string }

export function TripMap({ days, bbox, focus, label, config }: TripMapProps & { config: MapConfig }) {
  const host = useRef<HTMLDivElement | null>(null);
  const engine = useAmap(host, config);
  const lines = useRef<{ day: number; pl: AMapNS }[]>([]);

  useEffect(() => {
    if (engine.status !== 'ready') return;
    const { AMap, map } = engine;
    lines.current = days.flatMap((d) => d.segments.map((seg) => ({
      day: d.dayIndex,
      pl: new AMap.Polyline({
        path: gcjPath(seg.points), strokeColor: dayColor(d.dayIndex), strokeWeight: 5, strokeOpacity: 0.95, isOutline: true,
        outlineColor: '#FFFFFF', borderWeight: 2.5, lineJoin: 'round', lineCap: 'round', strokeStyle: seg.mode === 'flight' ? 'dashed' : 'solid',
      }),
    })));
    const overlays = lines.current.map((l) => l.pl);
    map.add(overlays);
    // 高德 avoid order: [top, bottom, left, right]; leave room for the trip sheet on the right.
    if (overlays.length) map.setFitView(overlays, true, [64, 48, 48, window.innerWidth >= 900 ? 470 : 48]);
    else map.setBounds(new AMap.Bounds(toGcj([bbox[0], bbox[1]]), toGcj([bbox[2], bbox[3]])));
    return () => { map.remove(overlays); };
  }, [engine, days, bbox]);

  useEffect(() => {
    for (const l of lines.current) l.pl.setOptions({ strokeOpacity: focus != null && focus !== l.day ? 0.2 : 0.95 });
  }, [focus, engine]);

  const pad = (w: number): Pad => ({ top: 80, bottom: 48, left: 48, right: w >= 900 ? 470 : 48 });
  return <div className="fp-map fp-map--trip" role="img" aria-label={label}>
    <div className="fp-map-engine" ref={host} />
    {engine.status === 'fallback' && <CanvasLayer bounds={bbox} pad={pad} paint={(ctx, w, h, proj) => drawTrip(ctx, w, h, days, proj, focus)} />}
    {engine.status === 'fallback' && <span className="fp-map-note">底图暂未加载</span>}
  </div>;
}
