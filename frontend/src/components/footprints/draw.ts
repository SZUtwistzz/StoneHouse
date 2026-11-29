/**
 * Canvas fallback for the 足迹 maps when 高德 isn't available (no key, no
 * WebGL, or the script failed): the same routes, pins and halos on a light grid.
 */
import { CATEGORY_COLOR, MODE_COLOR, type Category, type Mode } from './modes';

export type LngLat = [number, number];
export interface Projector { project(p: LngLat): [number, number]; scale(p: LngLat): number }
export type Pad = { top: number; bottom: number; left: number; right: number };

export interface DrawSegment { mode: Mode; points: [number, number, number][] }
export interface DrawDay {
  track: { segments: DrawSegment[]; bbox: [number, number, number, number] | null };
  stays: { id: string; name: string; center: LngLat; blurred: boolean; category: Category }[];
  halos: { center: LngLat; radiusM: number; label: string }[];
}

function grid(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.fillStyle = '#EEF0F2';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(31, 30, 27, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 0.5; x < width; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
  for (let y = 0.5; y < height; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
}

function line(ctx: CanvasRenderingContext2D, seg: DrawSegment, proj: Projector, color: string, alpha: number) {
  ctx.setLineDash(seg.mode === 'flight' ? [6, 6] : []);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 9;
  ctx.beginPath();
  seg.points.forEach((p, i) => { const [x, y] = proj.project([p[1], p[2]]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4.5;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

/** `focus` = indexes of the segments to keep bright; null = all. */
export function drawDay(ctx: CanvasRenderingContext2D, width: number, height: number, day: DrawDay, proj: Projector, focus: Set<number> | null, focusStay: string | null) {
  ctx.clearRect(0, 0, width, height);
  grid(ctx, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const h of day.halos) {
    const [x, y] = proj.project(h.center);
    const r = Math.max(18, h.radiusM * proj.scale(h.center));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(91, 107, 140, 0.22)');
    g.addColorStop(1, 'rgba(91, 107, 140, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  day.track.segments.forEach((seg, i) => line(ctx, seg, proj, MODE_COLOR[seg.mode], focus && !focus.has(i) ? 0.25 : 1));
  const named = new Set<string>();
  for (const s of day.stays) {
    if (s.blurred) continue;
    const [x, y] = proj.project(s.center);
    const on = focusStay === s.id;
    ctx.fillStyle = CATEGORY_COLOR[s.category];
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(x, y, on ? 9 : 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // A place visited twice is labelled once.
    if (on || (focusStay == null && !named.has(s.name))) {
      named.add(s.name);
      ctx.font = '500 12px "PingFang SC", -apple-system, system-ui, sans-serif';
      ctx.fillStyle = '#1F1E1B';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.name, x + 12, y);
    }
  }
}

/** One calm colour per day of a trip. */
export const DAY_COLORS = ['#0B9FCB', '#E0961A', '#D9534F', '#2F6BEA', '#3D9A4B', '#8B5CF6', '#D6478A'];
export const dayColor = (i: number) => DAY_COLORS[i % DAY_COLORS.length]!;
export interface DrawTripDay { dayIndex: number; segments: DrawSegment[] }

export function drawTrip(ctx: CanvasRenderingContext2D, width: number, height: number, days: DrawTripDay[], proj: Projector, focus: number | null) {
  ctx.clearRect(0, 0, width, height);
  grid(ctx, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const d of days) for (const seg of d.segments) line(ctx, seg, proj, dayColor(d.dayIndex), focus != null && focus !== d.dayIndex ? 0.2 : 1);
}

/** Plain Web-Mercator fit used for the canvas fallback. */
export function fitProjector(box: [number, number, number, number], width: number, height: number, pad: Pad): Projector {
  const merc = ([lng, lat]: LngLat): [number, number] => [lng / 360 + 0.5, 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)];
  const [x0, y1] = merc([box[0], box[1]]);
  const [x1, y0] = merc([box[2], box[3]]);
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const k = Math.min(w / Math.max(1e-9, x1 - x0), h / Math.max(1e-9, y1 - y0));
  const ox = pad.left + (w - (x1 - x0) * k) / 2;
  const oy = pad.top + (h - (y1 - y0) * k) / 2;
  return {
    project: (p) => { const [x, y] = merc(p); return [ox + (x - x0) * k, oy + (y - y0) * k]; },
    scale: (p) => k / (40_075_016.7 * Math.cos((p[1] * Math.PI) / 180)),
  };
}

/** Bounding box of points, never tighter than `minSpan` degrees across. */
export function spanOf(pts: LngLat[], minSpan: number): [number, number, number, number] | null {
  if (!pts.length) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lng, lat] of pts) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  if (e - w < minSpan) { const c = (e + w) / 2; w = c - minSpan / 2; e = c + minSpan / 2; }
  if (n - s < minSpan) { const c = (n + s) / 2; s = c - minSpan / 2; n = c + minSpan / 2; }
  return [w, s, e, n];
}
