/** Canvas overlay for the day map: glowing time-coloured route, stays, halos and the "you are here" dot. */
import { positionAt, timeColor } from './time';

export type LngLat = [number, number];
export interface Projector {
  project(p: LngLat): [number, number];
  /** Pixels per metre near a point. */
  scale(p: LngLat): number;
}

export interface DrawDay {
  track: { segments: { mode: 'walk' | 'ride'; points: [number, number, number][] }[]; bbox: [number, number, number, number] | null };
  stays: { id: string; startMinute: number; endMinute: number; name: string; center: LngLat; blurred: boolean }[];
  halos: { center: LngLat; radiusM: number; label: string }[];
}

export interface DrawOptions {
  minute: number;
  activeStay: string | null;
  /** 0..1 pulse phase for the head dot; ignored when motion is reduced. */
  pulse: number;
  grid: boolean;
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, strong: boolean) {
  ctx.font = `${strong ? 600 : 500} 12px "PingFang SC", -apple-system, system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = strong ? 'rgba(244, 246, 252, 0.95)' : 'rgba(10, 18, 34, 0.78)';
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - 24, w, 20, 10);
  ctx.fill();
  ctx.fillStyle = strong ? '#0A1222' : 'rgba(232, 238, 248, 0.92)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - 14);
}

export function drawDay(ctx: CanvasRenderingContext2D, width: number, height: number, day: DrawDay, proj: Projector, o: DrawOptions) {
  ctx.clearRect(0, 0, width, height);

  if (o.grid) {
    ctx.strokeStyle = 'rgba(160, 184, 230, 0.06)';
    ctx.lineWidth = 1;
    for (let x = 0.5; x < width; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 0.5; y < height; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
  }

  for (const h of day.halos) {
    const [x, y] = proj.project(h.center);
    const r = Math.max(18, h.radiusM * proj.scale(h.center));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(214, 222, 255, 0.26)');
    g.addColorStop(0.6, 'rgba(170, 182, 240, 0.10)');
    g.addColorStop(1, 'rgba(170, 182, 240, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Whole-day ghost, so the scrubbed-away part still reads as "where I'll go".
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(220, 230, 255, 0.13)';
  ctx.lineWidth = 1.5;
  for (const seg of day.track.segments) {
    ctx.setLineDash(seg.mode === 'ride' ? [2, 6] : []);
    ctx.beginPath();
    seg.points.forEach((p, i) => {
      const [x, y] = proj.project([p[1], p[2]]);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.stroke();
  }

  // Travelled part, each piece coloured by its time of day; a wide faint pass then a bright core.
  ctx.globalCompositeOperation = 'lighter';
  for (const pass of [{ w: 11, a: 0.16 }, { w: 5, a: 0.32 }, { w: 2.4, a: 1 }]) {
    for (const seg of day.track.segments) {
      const ride = seg.mode === 'ride';
      ctx.setLineDash(ride ? [2, 7] : []);
      ctx.lineWidth = ride ? pass.w * 0.7 : pass.w;
      for (let i = 1; i < seg.points.length; i++) {
        const a = seg.points[i - 1]!;
        const b = seg.points[i]!;
        if (a[0] >= o.minute) break;
        const f = b[0] <= o.minute ? 1 : (o.minute - a[0]) / Math.max(0.0001, b[0] - a[0]);
        const [x1, y1] = proj.project([a[1], a[2]]);
        const [x2, y2] = proj.project([a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
        if (Math.abs(x2 - x1) + Math.abs(y2 - y1) < 0.2) continue;
        ctx.strokeStyle = timeColor((a[0] + b[0]) / 2, pass.a);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  }
  ctx.setLineDash([]);
  ctx.globalCompositeOperation = 'source-over';

  // Stays reached so far.
  for (const s of day.stays) {
    if (s.startMinute > o.minute || s.blurred) continue;
    const [x, y] = proj.project(s.center);
    const active = s.id === o.activeStay;
    ctx.fillStyle = timeColor(s.startMinute);
    ctx.beginPath();
    ctx.arc(x, y, active ? 6 : 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(10, 18, 34, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  for (const h of day.halos) {
    const [x, y] = proj.project(h.center);
    label(ctx, h.label, x, y + 6, false);
  }
  const named = new Set<string>();
  for (const s of day.stays) {
    if (s.startMinute > o.minute || s.blurred) continue;
    const active = s.id === o.activeStay;
    if (!active && (named.has(s.name) || s.endMinute - s.startMinute < 30)) continue;
    named.add(s.name);
    const [x, y] = proj.project(s.center);
    label(ctx, s.name, x, y, active);
  }

  // You are here (at the scrubbed minute).
  const head = positionAt(day.track, o.minute);
  if (head) {
    const [x, y] = proj.project(head);
    const ring = 10 + o.pulse * 14;
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.5 * (1 - o.pulse)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, ring, 0, Math.PI * 2);
    ctx.stroke();
    const g = ctx.createRadialGradient(x, y, 0, x, y, 16);
    g.addColorStop(0, timeColor(o.minute, 0.9));
    g.addColorStop(1, timeColor(o.minute, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Plain Web-Mercator fit used when there is no map engine (no WebGL, tests). */
export function fitProjector(box: [number, number, number, number], width: number, height: number, pad: { top: number; bottom: number; left: number; right: number }): Projector {
  const merc = ([lng, lat]: LngLat): [number, number] => [lng / 360 + 0.5, 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)];
  const [x0, y1] = merc([box[0], box[1]]);
  const [x1, y0] = merc([box[2], box[3]]);
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const k = Math.min(w / Math.max(1e-9, x1 - x0), h / Math.max(1e-9, y1 - y0));
  const ox = pad.left + (w - (x1 - x0) * k) / 2;
  const oy = pad.top + (h - (y1 - y0) * k) / 2;
  return {
    project: (p) => {
      const [x, y] = merc(p);
      return [ox + (x - x0) * k, oy + (y - y0) * k];
    },
    scale: (p) => k / (40_075_016.7 * Math.cos((p[1] * Math.PI) / 180)),
  };
}

/** One calm colour per day of a trip, readable on the night map and on paper. */
export const DAY_COLORS = ['#7FD6E0', '#F2C46D', '#E98F84', '#A7C7FF', '#B5D68A', '#D3A6F2', '#F0A6C8'];
export const dayColor = (i: number) => DAY_COLORS[i % DAY_COLORS.length]!;

export interface DrawTripDay { dayIndex: number; segments: DrawDay['track']['segments'] }

/** A trip, every day in its own colour; `focus` dims the other days. */
export function drawTrip(ctx: CanvasRenderingContext2D, width: number, height: number, days: DrawTripDay[], proj: Projector, focus: number | null, grid: boolean) {
  ctx.clearRect(0, 0, width, height);
  if (grid) {
    ctx.strokeStyle = 'rgba(160, 184, 230, 0.06)';
    ctx.lineWidth = 1;
    for (let x = 0.5; x < width; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 0.5; y < height; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'lighter';
  for (const pass of [{ w: 10, a: 0.14 }, { w: 2.4, a: 1 }]) {
    for (const d of days) {
      const dim = focus != null && focus !== d.dayIndex;
      const color = dayColor(d.dayIndex);
      for (const seg of d.segments) {
        ctx.setLineDash(seg.mode === 'ride' ? [2, 7] : []);
        ctx.lineWidth = seg.mode === 'ride' ? pass.w * 0.7 : pass.w;
        ctx.strokeStyle = color;
        ctx.globalAlpha = pass.a * (dim ? 0.18 : 1);
        ctx.beginPath();
        seg.points.forEach((p, i) => {
          const [x, y] = proj.project([p[1], p[2]]);
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        });
        ctx.stroke();
      }
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}
