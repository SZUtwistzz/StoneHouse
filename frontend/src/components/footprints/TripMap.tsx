import { useEffect } from 'react';
import { drawTrip, type DrawTripDay } from './draw';
import { useNightMap, type Bounds } from './useNightMap';

// On wide screens the trip sheet docks on the right; keep the route clear of it.
const padding = (width: number) => {
  const p = width < 500 ? 32 : 56;
  return { top: p + 24, bottom: p, left: p, right: width >= 900 ? p + 420 : p };
};

/** A trip on the night map: one colour per day; hovering a day in the list focuses it. */
export function TripMap({ days, bbox, focus, label }: { days: DrawTripDay[]; bbox: Bounds; focus: number | null; label: string }) {
  const { host, mapEl, canvas, repaint } = useNightMap(bbox, padding, (ctx, w, h, proj, grid) => drawTrip(ctx, w, h, days, proj, focus, grid));
  useEffect(() => { repaint.current(); }, [days, focus, repaint]);
  return <div className="fp-map fp-map--trip" ref={host} role="img" aria-label={label}>
    <div className="fp-map-engine" ref={mapEl} />
    <canvas className="fp-map-overlay" ref={canvas} aria-hidden="true" />
  </div>;
}
