/** A hand-drawn action as listed in public/housebot/frames/manifest.json (written by scripts/build-pebble-rig.mjs). */
export interface FrameStripSpec {
  frames: number;
  /** How long each frame shows, in ms. */
  durations: number[];
  loop: boolean;
  /** For a jump: the frames (start inclusive, end exclusive) during which the page lifts 小石 into the air. */
  airborne?: [number, number];
  /** Each frame's head and body offset from idle, in figure units, so accessories and the roof colour follow. */
  head: Array<[number, number]>;
  body: Array<[number, number]>;
}

const total = (durations: number[], end = durations.length) => durations.slice(0, end).reduce((sum, d) => sum + d, 0);

/** Which frame shows `elapsed` ms into the action. A one-shot action holds its last frame. */
export function frameAt(spec: Pick<FrameStripSpec, 'frames' | 'durations' | 'loop'>, elapsed: number) {
  const length = total(spec.durations);
  let t = spec.loop ? ((elapsed % length) + length) % length : Math.max(0, elapsed);
  for (let i = 0; i < spec.frames; i++) {
    const d = spec.durations[i] ?? 0;
    if (t < d) return { index: i, done: false };
    t -= d;
  }
  return { index: spec.frames - 1, done: !spec.loop };
}

/**
 * Jump height (0…1) for a celebration strip: zero on the ground frames, one smooth arc across the airborne frames,
 * peaking in their middle. The drawn frames keep only their pose (pointed toes, tucked feet); the page adds the height.
 */
export function celebrateLift(spec: Pick<FrameStripSpec, 'durations' | 'airborne'>, elapsed: number) {
  if (!spec.airborne) return 0;
  const start = total(spec.durations, spec.airborne[0]);
  const end = total(spec.durations, spec.airborne[1]);
  const u = (elapsed - start) / (end - start);
  return u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u);
}
