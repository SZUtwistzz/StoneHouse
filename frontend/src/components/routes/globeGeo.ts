import type { LonLat } from './coast';

export type V3 = [number, number, number];
const DEG = Math.PI / 180;

/** Longitude (east, any range) / latitude → point on a sphere, matching three.js SphereGeometry's equirectangular UVs. */
export function toVec([lon, lat]: LonLat, r: number): V3 {
  const phi = (90 - lat) * DEG;
  const theta = (lon + 180) * DEG;
  return [-(r * Math.sin(phi) * Math.cos(theta)), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta)];
}

const len = (v: V3) => Math.hypot(v[0], v[1], v[2]);
const scale = (v: V3, k: number): V3 => [v[0] * k, v[1] * k, v[2] * k];

/** Angle in radians between two surface points. */
export function angleBetween(a: LonLat, b: LonLat): number {
  const p = toVec(a, 1), q = toVec(b, 1);
  return Math.acos(Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
}

/**
 * A great-circle arc from a to b lifted off the surface. The lift peaks mid-way and grows with distance.
 * `layer` raises each chain a little more, and `fan` (−1…1) swings its middle sideways across the corridor,
 * so chains that share a route both stack and spread apart instead of drawing over each other.
 */
export function liftedArc(a: LonLat, b: LonLat, r: number, layer = 0, steps = 64, fan = 0): V3[] {
  const p = toVec(a, 1), q = toVec(b, 1);
  const omega = angleBetween(a, b);
  const peak = omega < 0.02 ? r * 0.015 : r * (0.05 + 0.3 * (omega / Math.PI)) * (1 + layer * 0.12);
  // Unit normal of the great-circle plane: moving along it shifts a point sideways on the globe.
  const n: V3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const nl = len(n) || 1;
  const side = omega < 0.05 ? 0 : fan * 0.11 * Math.min(1, omega / 0.6);
  const out: V3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let v: V3;
    if (omega < 1e-6) v = p;
    else {
      const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
      const s2 = Math.sin(t * omega) / Math.sin(omega);
      v = [s1 * p[0] + s2 * q[0], s1 * p[1] + s2 * q[1], s1 * p[2] + s2 * q[2]];
    }
    const k = Math.sin(Math.PI * t) * side;
    v = [v[0] + (n[0] / nl) * k, v[1] + (n[1] / nl) * k, v[2] + (n[2] / nl) * k];
    const lift = r + Math.sin(Math.PI * t) * peak;
    out.push(scale(v, lift / (len(v) || 1)));
  }
  return out;
}

/** Spread nodes that sit at the same place (several landing nodes in Los Angeles) along a short north–south line. */
export function spread(at: LonLat, index: number, count: number, stepDeg = 0.9): LonLat {
  if (count <= 1) return at;
  return [at[0], at[1] + (index - (count - 1) / 2) * stepDeg];
}

/** Unit direction of a lon/lat, for pointing the camera at it. */
export const direction = (ll: LonLat): V3 => toVec(ll, 1);
