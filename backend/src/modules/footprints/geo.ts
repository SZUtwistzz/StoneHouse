/** Small WGS-84 helpers. Distances in metres. */
export type LngLat = [number, number];

const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Local planar offset (metres) of b relative to a — fine below ~50 km. */
function local(aLat: number, aLng: number, bLat: number, bLng: number): [number, number] {
  return [rad(bLng - aLng) * R * Math.cos(rad(aLat)), rad(bLat - aLat) * R];
}

export function segmentDistance(p: { lat: number; lng: number }, a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const [bx, by] = local(a.lat, a.lng, b.lat, b.lng);
  const [px, py] = local(a.lat, a.lng, p.lat, p.lng);
  const len = bx * bx + by * by;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len));
  return Math.hypot(px - t * bx, py - t * by);
}

/** Ramer–Douglas–Peucker; returns indices to keep (first and last always kept). */
export function simplify<T extends { lat: number; lng: number }>(points: T[], toleranceM: number): number[] {
  if (points.length <= 2) return points.map((_, i) => i);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segmentDistance(points[i]!, points[s]!, points[e]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > toleranceM && at > 0) {
      keep[at] = 1;
      stack.push([s, at], [at, e]);
    }
  }
  return [...keep].flatMap((k, i) => (k ? [i] : []));
}

export function bbox(points: { lat: number; lng: number }[]): [number, number, number, number] | null {
  if (!points.length) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of points) {
    w = Math.min(w, p.lng);
    e = Math.max(e, p.lng);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
  }
  return [round6(w), round6(s), round6(e), round6(n)];
}

export const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
export const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

/** Deterministic 32-bit hash for stable ids and offsets. */
export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Move a point by metres east/north. */
export function offset(lat: number, lng: number, eastM: number, northM: number): { lat: number; lng: number } {
  return { lat: lat + (northM / R) * (180 / Math.PI), lng: lng + (eastM / (R * Math.cos(rad(lat)))) * (180 / Math.PI) };
}
