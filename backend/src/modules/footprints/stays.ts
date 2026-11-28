/** Stay-point detection and track segmentation for one day of points. */
import { haversine } from './geo.js';

export interface PointRow { ts: number; lat: number; lng: number; accuracy_m: number | null; speed_mps: number | null }

export interface Stay { startTs: number; endTs: number; lat: number; lng: number; first: number; last: number }

export const STAY_RADIUS_M = 100;
export const STAY_MIN_MS = 10 * 60_000;
const GAP_MS = 20 * 60_000;
const RIDE_MPS = 4;
/** Readings worse than this are noise for drawing and distance. */
export const MAX_ACCURACY_M = 100;

export function usable(points: PointRow[]): PointRow[] {
  return points.filter((p) => p.accuracy_m == null || p.accuracy_m <= MAX_ACCURACY_M);
}

export function detectStays(points: PointRow[]): Stay[] {
  const stays: Stay[] = [];
  let i0 = 0;
  let cLat = points[0]?.lat ?? 0;
  let cLng = points[0]?.lng ?? 0;
  let n = points.length ? 1 : 0;
  const close = (end: number) => {
    const a = points[i0]!;
    const b = points[end]!;
    if (b.ts - a.ts >= STAY_MIN_MS) stays.push({ startTs: a.ts, endTs: b.ts, lat: cLat, lng: cLng, first: i0, last: end });
  };
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    const gap = p.ts - points[i - 1]!.ts;
    if (haversine(cLat, cLng, p.lat, p.lng) <= STAY_RADIUS_M && gap < GAP_MS * 6) {
      n += 1;
      cLat += (p.lat - cLat) / n;
      cLng += (p.lng - cLng) / n;
      continue;
    }
    close(i - 1);
    i0 = i;
    cLat = p.lat;
    cLng = p.lng;
    n = 1;
  }
  if (points.length) close(points.length - 1);
  return stays;
}

export interface TrackPoint { ts: number; lat: number; lng: number }
export interface Segment { mode: 'walk' | 'ride'; points: TrackPoint[] }

/** Collapse stay jitter to its centroid, then split by gaps and travel mode. */
export function segmentTrack(points: PointRow[], stays: Stay[], hidden: (p: TrackPoint) => boolean): Segment[] {
  const path: (TrackPoint | null)[] = [];
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const stay = stays[s];
    if (stay && i === stay.first) {
      path.push({ ts: stay.startTs, lat: stay.lat, lng: stay.lng }, { ts: stay.endTs, lat: stay.lat, lng: stay.lng });
      i = stay.last;
      s += 1;
      continue;
    }
    path.push(points[i]!);
  }
  const segments: Segment[] = [];
  let cur: Segment | null = null;
  let prev: TrackPoint | null = null;
  for (const p of path) {
    if (!p || hidden(p)) {
      cur = null;
      prev = null;
      continue;
    }
    if (prev) {
      const dt = (p.ts - prev.ts) / 1000;
      const mode: Segment['mode'] = dt > 0 && haversine(prev.lat, prev.lng, p.lat, p.lng) / dt > RIDE_MPS ? 'ride' : 'walk';
      if (p.ts - prev.ts > GAP_MS && !(prev.lat === p.lat && prev.lng === p.lng)) cur = null;
      if (!cur || cur.mode !== mode) {
        cur = { mode, points: cur ? [prev] : [prev] };
        segments.push(cur);
      }
      cur.points.push(p);
    }
    prev = p;
  }
  return segments.filter((x) => x.points.length > 1);
}

export function trackLength(points: TrackPoint[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1]!.lat, points[i - 1]!.lng, points[i]!.lat, points[i]!.lng);
  return d;
}
