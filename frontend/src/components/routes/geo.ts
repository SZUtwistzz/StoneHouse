import type { LonLat } from './coast';

/** Chart window: Indochina to Baja California, equator to the Bering Sea. Longitudes run 0–360 east. */
export const EXTENT = { west: 100, east: 256, south: 0, north: 56 } as const;
/** Width : height that keeps the equirectangular chart close to true shape at ~28°N. */
export const CHART_RATIO = ((EXTENT.east - EXTENT.west) * Math.cos((28 * Math.PI) / 180)) / (EXTENT.north - EXTENT.south);

export type Pt = { x: number; y: number };

export function project([lon, lat]: LonLat, width: number, height: number): Pt {
  return {
    x: ((lon - EXTENT.west) / (EXTENT.east - EXTENT.west)) * width,
    y: ((EXTENT.north - lat) / (EXTENT.north - EXTENT.south)) * height,
  };
}

/** Where the Mac sits. */
export const HOME: LonLat = [114.06, 22.54];
export const LA: LonLat = [241.76, 34.05];

/** Region code → true spherical lon/lat (0–360° east). Unknown codes fall back to their country, then to the home city. */
const REGIONS: Record<string, LonLat> = {
  HK: [114.17, 22.3], TW: [121.5, 25.03], JP: [139.7, 35.7], 'JP-TYO': [139.7, 35.7], 'JP-OSA': [135.5, 34.7],
  KR: [126.98, 37.57], SG: [103.82, 1.35], 'US-LAX': LA, 'US-SJC': [238.1, 37.34], 'US-SEA': [237.67, 47.6], US: [238.0, 37.0],
  'US-NYC': [286.0, 40.71], 'US-NY': [286.0, 40.71], GB: [359.87, 51.51], DE: [8.68, 50.11], CN: HOME,
};
export function regionPoint(code: string): LonLat {
  return REGIONS[code] ?? REGIONS[code.slice(0, 2)] ?? HOME;
}
/** Clamp a real-world lon/lat (0–360° east) onto the 2D Pacific chart window so off-window cities sit on the nearest edge. */
export function clampToChart([lon, lat]: LonLat): LonLat {
  const norm = ((lon % 360) + 360) % 360;
  let clampedLon = norm;
  if (norm < EXTENT.west + 0.5 || norm > EXTENT.east - 0.5) {
    const dEast = (norm - EXTENT.east + 360) % 360;
    const dWest = (EXTENT.west - norm + 360) % 360;
    clampedLon = dEast < dWest ? EXTENT.east - 0.5 : EXTENT.west + 0.5;
  }
  const clampedLat = Math.min(EXTENT.north - 0.5, Math.max(EXTENT.south + 0.5, lat));
  return [clampedLon, clampedLat];
}
export function chartRegionPoint(code: string): LonLat {
  return clampToChart(regionPoint(code));
}
/** Nodes that land on the US west coast are drawn inside the 洛杉矶 inset instead of on the chart. */
export const inInset = (code: string) => code === 'US-LAX';

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Points along the great circle from a to b (inclusive), longitudes kept in 0–360. */
export function greatCircle(a: LonLat, b: LonLat, steps = 48): LonLat[] {
  const v = ([lon, lat]: LonLat) => [Math.cos(rad(lat)) * Math.cos(rad(lon)), Math.cos(rad(lat)) * Math.sin(rad(lon)), Math.sin(rad(lat))] as const;
  const p = v(a);
  const q = v(b);
  const dot = Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return [a, b];
  const out: LonLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
    const s2 = Math.sin(t * omega) / Math.sin(omega);
    const x = s1 * p[0] + s2 * q[0];
    const y = s1 * p[1] + s2 * q[1];
    const z = s1 * p[2] + s2 * q[2];
    let lon = deg(Math.atan2(y, x));
    if (lon < 0) lon += 360;
    out.push([lon, deg(Math.atan2(z, Math.hypot(x, y)))]);
  }
  return out;
}

/**
 * Bend a screen-space polyline sideways so chains that share a corridor fan out instead of
 * overlapping: the offset is zero at both ends and `bow` pixels at the middle.
 */
export function bow(points: Pt[], amount: number): Pt[] {
  if (!amount || points.length < 3) return points;
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;
  return points.map((p, i) => {
    const k = Math.sin((Math.PI * i) / (points.length - 1)) * amount;
    return { x: p.x + nx * k, y: p.y + ny * k };
  });
}

export const pathOf = (points: Pt[]) => points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');

/** Point at fraction t of a polyline's length. */
export function along(points: Pt[], t: number): Pt {
  if (points.length < 2) return points[0] ?? { x: 0, y: 0 };
  const seg = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  let left = seg.reduce((s, d) => s + d, 0) * Math.min(1, Math.max(0, t));
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i]! || i === seg.length - 1) {
      const k = seg[i]! ? left / seg[i]! : 0;
      const p = points[i]!;
      const q = points[i + 1]!;
      return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
    }
    left -= seg[i]!;
  }
  return points[points.length - 1]!;
}

/** Packet travel time: the slower the chain, the slower the light moves. */
export const packetSeconds = (latencyMs: number) => Math.min(6, Math.max(1.2, (latencyMs * 10) / 1000));
