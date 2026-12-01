/** Stay-point detection and track segmentation for one day of points. */
import { haversine } from './geo.js';

export interface PointRow { ts: number; lat: number; lng: number; accuracy_m: number | null; speed_mps: number | null; activity?: string | null }

export interface Stay { startTs: number; endTs: number; lat: number; lng: number; first: number; last: number }

export const STAY_RADIUS_M = 100;
export const STAY_MIN_MS = 10 * 60_000;
const GAP_MS = 20 * 60_000;
const SHORT_WALK_SAMPLE_GAP_MS = 60_000;
const SHORT_WALK_MIN_SPAN_M = 15;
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

export interface TrackPoint { ts: number; lat: number; lng: number; activity?: string | null }
export type Mode = 'walk' | 'run' | 'cycle' | 'drive' | 'flight';
export interface Segment { mode: Mode; points: TrackPoint[]; preservePoints?: true }

/** Speed bands used when the phone gave no activity (m/s). */
function modeBySpeed(mps: number): Mode {
  if (mps > 70) return 'flight';
  if (mps > 6.5) return 'drive';
  if (mps > 2.6) return 'cycle';
  return 'walk';
}

function pairMode(a: TrackPoint, b: TrackPoint): Mode {
  const dt = (b.ts - a.ts) / 1000;
  const v = dt > 0 ? haversine(a.lat, a.lng, b.lat, b.lng) / dt : 0;
  if (v > 70) return 'flight';
  const act = b.activity ?? a.activity;
  if (act === 'walk' || act === 'run' || act === 'cycle' || act === 'drive') return act;
  return modeBySpeed(v);
}

/** Majority vote over a small window so a single noisy pair doesn't split a walk. */
function smooth(modes: Mode[]): Mode[] {
  return modes.map((_, i) => {
    const tally = new Map<Mode, number>();
    for (let k = Math.max(0, i - 2); k <= Math.min(modes.length - 1, i + 2); k++) tally.set(modes[k]!, (tally.get(modes[k]!) ?? 0) + 1);
    return [...tally].sort((x, y) => y[1] - x[1])[0]![0];
  });
}

/** Collapse stay jitter to its centroid, then split by gaps, hidden areas and travel mode. */
export function segmentTrack(points: PointRow[], stays: Stay[], hidden: (p: TrackPoint) => boolean): Segment[] {
  const path: TrackPoint[] = [];
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const stay = stays[s];
    if (stay && i === stay.first) {
      path.push({ ts: stay.startTs, lat: stay.lat, lng: stay.lng }, { ts: stay.endTs, lat: stay.lat, lng: stay.lng });
      i = stay.last;
      s += 1;
      continue;
    }
    const p = points[i]!;
    path.push({ ts: p.ts, lat: p.lat, lng: p.lng, activity: p.activity ?? null });
  }
  // Runs of visible points, broken by hidden areas and long silent gaps.
  const runs: TrackPoint[][] = [];
  let cur: TrackPoint[] = [];
  for (const p of path) {
    const prev = cur.at(-1);
    if (hidden(p) || (prev && p.ts - prev.ts > GAP_MS && !(prev.lat === p.lat && prev.lng === p.lng))) {
      if (cur.length > 1) runs.push(cur);
      cur = hidden(p) ? [] : [p];
      continue;
    }
    cur.push(p);
  }
  if (cur.length > 1) runs.push(cur);

  const segments: Segment[] = [];
  for (const run of runs) {
    const modes = smooth(run.slice(1).map((p, i) => pairMode(run[i]!, p)));
    let seg: Segment | null = null;
    modes.forEach((mode, i) => {
      const a = run[i]!;
      const b = run[i + 1]!;
      // A stay's two centroid points are not travel.
      const still = a.lat === b.lat && a.lng === b.lng;
      if (still) { seg = null; return; }
      if (!seg || seg.mode !== mode) {
        seg = { mode, points: [a] };
        segments.push(seg);
      }
      seg.points.push(b);
    });
  }
  return segments.filter((x) => x.points.length > 1);
}

function walkingSpanConfirmed(points: PointRow[]): boolean {
  const anchor = points.reduce((best, point) => (point.accuracy_m ?? Infinity) < (best.accuracy_m ?? Infinity) ? point : best);
  const reach = (a: PointRow, b: PointRow) =>
    haversine(a.lat, a.lng, b.lat, b.lng) / Math.max(SHORT_WALK_MIN_SPAN_M, a.accuracy_m ?? 0, b.accuracy_m ?? 0);
  let extreme = anchor;
  let furthest = 0;
  for (const point of points) {
    const relativeDistance = reach(anchor, point);
    if (relativeDistance > 1) return true;
    if (relativeDistance > furthest) {
      furthest = relativeDistance;
      extreme = point;
    }
  }
  // Starting in the middle of a walk can make both ends appear close to the anchor.
  return points.some(point => reach(extreme, point) > 1);
}

/** Preserve measured walks that would otherwise disappear inside a detected stay. */
export function segmentStayWalks(
  points: PointRow[], stays: Stay[], hidden: (p: TrackPoint) => boolean,
  crossesHiddenArea: (a: TrackPoint, b: TrackPoint) => boolean,
): Segment[] {
  const walks: Segment[] = [];
  for (const stay of stays) {
    let run: PointRow[] = [];
    const finish = () => {
      if (!run.length) return;
      if (run.length >= 3 && walkingSpanConfirmed(run)) {
        // A shortened chord could cut across a private area the sampled line skirts.
        walks.push({ mode: 'walk', points: run, preservePoints: true });
      }
      run = [];
    };
    for (let i = stay.first; i <= stay.last; i++) {
      const point = points[i]!;
      if (point.activity !== 'walk' || hidden(point)) {
        finish();
        continue;
      }
      const previous = run.at(-1);
      if (previous && (point.ts - previous.ts > SHORT_WALK_SAMPLE_GAP_MS || crossesHiddenArea(previous, point))) finish();
      run.push(point);
    }
    finish();
  }
  return walks;
}

export function trackLength(points: TrackPoint[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1]!.lat, points[i - 1]!.lng, points[i]!.lat, points[i]!.lng);
  return d;
}
