import type { Face } from './pebbleBehavior';

/**
 * 小石's pixel art that changes frame by frame: the face on its screen and the stone plinth it stands on.
 * Pure data (lists of rectangles in figure pixels) so it can be tested without a canvas.
 */
export type Rect = [x: number, y: number, w: number, h: number];

const glyph = (rows: string[], cell: number, cx: number, cy: number): Rect[] => {
  const out: Rect[] = [];
  const w = rows[0]!.length, h = rows.length;
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === '#') out.push([cx + (c - w / 2) * cell, cy + (r - h / 2) * cell, cell, cell]);
  }));
  return out;
};

const EYES: Record<string, string[]> = {
  open: ['.##.', '####', '####', '####', '####', '####', '.##.'],
  big: ['.##.', '####', '####', '####', '####', '####', '####', '.##.'],
  blink: ['####'],
  happy: ['.##.', '#..#'],
  sleepy: ['####', '.##.'],
  closed: ['#..#', '.##.'],
};
const MOUTHS: Record<string, string[]> = {
  smile: ['#....#', '.####.'],
  small: ['.##.'],
  o: ['.##.', '#..#', '.##.'],
  yawn: ['.##.', '#..#', '#..#', '#..#', '.##.'],
  grin: ['#....#', '######', '.####.'],
};

/** Face rectangles around the screen centre; `gx`, `gy` (−1…1) nudge the eyes toward where 小石 looks. */
export function faceRects(face: Face, center: [number, number], gap: number, gx = 0, gy = 0, phase = 0, cell = 4): Rect[] {
  const [cx, cy] = [center[0] + Math.round(gx) * cell, center[1] + Math.round(gy) * cell];
  const eyes = (shape: string[], dy = 0) => [...glyph(shape, cell, cx - gap / 2, cy + dy), ...glyph(shape, cell, cx + gap / 2, cy + dy)];
  const mouth = (shape: string[], dy = 14) => glyph(shape, cell, cx + 3, cy + dy);
  switch (face) {
    case 'typing': {
      // Three dots, one hopping at a time: 小石 is thinking.
      const dots: Rect[] = [];
      for (let i = 0; i < 3; i++) dots.push([center[0] - 26 + i * 22, center[1] - 2 - (Math.floor(phase) % 3 === i ? 6 : 0), cell * 2, cell * 2]);
      return dots;
    }
    case 'blink': return [...eyes(EYES.blink!, 4), ...mouth(MOUTHS.smile!)];
    case 'happy': return [...eyes(EYES.happy!, -2), ...mouth(MOUTHS.grin!, 12)];
    case 'sleepy': return [...eyes(EYES.sleepy!, 6), ...mouth(MOUTHS.small!, 16)];
    case 'closed': return [...eyes(EYES.closed!, 6), ...mouth(MOUTHS.small!, 16)];
    case 'surprised': return [...eyes(EYES.big!, -2), ...mouth(MOUTHS.o!, 18)];
    case 'yawn': return [...eyes(EYES.closed!, 0), ...mouth(MOUTHS.yawn!, 16)];
    default: return [...eyes(EYES.open!), ...mouth(MOUTHS.smile!)];
  }
}

/** Deterministic noise, so the plinth looks the same on every visit. */
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

export const PLINTH_COLORS = {
  outline: '#3a2a20', mossDark: '#7d9653', moss: '#98b468', mossLight: '#b6cc84',
  stoneLight: '#e3d9c6', stone: '#cdbfa6', stoneDark: '#ab9b80', stoneDeep: '#8e7d63', pebble: '#bfb3a0',
};

/**
 * A small pixel plinth: a mossy top seen slightly from above and a stone front, `cells` wide, centred on `cx`
 * with its top surface around `top`. Cells are `cell` figure pixels.
 */
export function plinthRects(cx: number, top: number, cells = 64, cell = 6): Array<[Rect, string]> {
  const out: Array<[Rect, string]> = [];
  const c = PLINTH_COLORS;
  const x0 = cx - (cells * cell) / 2;
  const topRows = 4, frontRows = 4;
  for (let r = -1; r < topRows + frontRows + 1; r++) for (let i = -1; i <= cells; i++) {
    // Rounded ends: trim the corners of the slab.
    const inset = r <= 0 || r >= topRows + frontRows - 1 ? 2 : r === 1 || r === topRows + frontRows - 2 ? 1 : 0;
    const inside = i >= inset && i < cells - inset && r >= 0 && r < topRows + frontRows;
    const edge = !inside && (i >= inset - 1 && i <= cells - inset && r >= -1 && r <= topRows + frontRows);
    let color: string | null = null;
    if (inside) {
      const n = hash(i, r);
      if (r < topRows) color = n > 0.86 ? c.mossLight : n < 0.16 ? c.mossDark : r === topRows - 1 && n > 0.6 ? c.stoneLight : c.moss;
      else if (r === topRows) color = c.stoneLight;
      else if (r === topRows + frontRows - 1) color = c.stoneDeep;
      else color = (i + (r % 2) * 3) % 7 === 0 ? c.stoneDark : n > 0.9 ? c.stoneDark : c.stone;
    } else if (edge) color = c.outline;
    if (color) out.push([[x0 + i * cell, top + r * cell, cell, cell], color]);
  }
  // Moss spilling over the front edge and a few pebbles on top.
  for (let i = 3; i < cells - 3; i++) if (hash(i, 99) > 0.78) out.push([[x0 + i * cell, top + topRows * cell, cell, cell * (hash(i, 7) > 0.5 ? 2 : 1)], c.mossDark]);
  for (const i of [6, 11, cells - 9]) out.push([[x0 + i * cell, top + cell, cell * 2, cell], c.pebble]);
  return out;
}
