/**
 * Time of day is the colour of the route: night indigo → dawn teal → noon gold
 * → dusk rose → night violet. The timeline under the map uses the same ramp,
 * so a colour on the map always points to an hour on the bar.
 */
type Day = { segments: { mode: 'walk' | 'ride'; points: [number, number, number][] }[] };

const STOPS: [number, [number, number, number]][] = [
  [0, [96, 110, 196]],
  [6 * 60, [127, 214, 224]],
  [12 * 60, [242, 196, 109]],
  [18 * 60, [233, 143, 132]],
  [24 * 60, [150, 128, 220]],
];

export function timeRgb(minute: number): [number, number, number] {
  const m = Math.max(0, Math.min(1440, minute));
  for (let i = 1; i < STOPS.length; i++) {
    const [b, cb] = STOPS[i]!;
    const [a, ca] = STOPS[i - 1]!;
    if (m <= b) {
      const f = (m - a) / (b - a);
      return [0, 1, 2].map((k) => Math.round(ca[k]! + (cb[k]! - ca[k]!) * f)) as [number, number, number];
    }
  }
  return STOPS.at(-1)![1];
}

export const timeColor = (minute: number, alpha = 1) => {
  const [r, g, b] = timeRgb(minute);
  return alpha === 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** CSS gradient of the full day, for the timeline. */
export const DAY_GRADIENT = `linear-gradient(90deg, ${STOPS.map(([m]) => `${timeColor(m)} ${(m / 1440) * 100}%`).join(', ')})`;

export const hm = (minute: number) => {
  const m = Math.max(0, Math.min(1439, Math.floor(minute)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** Where the owner was at `minute`, interpolated along the route; null before the first point. */
export function positionAt(day: Day, minute: number): [number, number] | null {
  let last: [number, number] | null = null;
  for (const seg of day.segments) {
    for (let i = 0; i < seg.points.length; i++) {
      const p = seg.points[i]!;
      if (p[0] > minute) {
        const prev = seg.points[i - 1];
        if (!prev) return last;
        const f = (minute - prev[0]) / Math.max(0.0001, p[0] - prev[0]);
        return [prev[1] + (p[1] - prev[1]) * f, prev[2] + (p[2] - prev[2]) * f];
      }
      last = [p[1], p[2]];
    }
  }
  return last;
}

/** First and last minute that has a drawn point. */
export function routeSpan(day: Day): [number, number] | null {
  const all = day.segments.flatMap((s) => s.points);
  if (!all.length) return null;
  return [all[0]![0], all.at(-1)![0]];
}
