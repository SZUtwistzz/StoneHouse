#!/usr/bin/env node
// Builds 小石's art for the HouseBot page from the 1254×1254 sources (see scripts/pebble-rig.json):
//   node scripts/build-pebble-rig.mjs                      → rig layers: public/housebot/rig/atlas.webp, the still sprites
//                                                             public/housebot/pebble-idle.webp / pebble-hold.webp and
//                                                             src/live/housebot/pebbleRig.generated.ts
//   node scripts/build-pebble-rig.mjs --frames <dir>       → also aligns <action>-<n>.png from <dir>, stitches one strip per
//                                                             action into public/housebot/frames/<action>.webp and writes
//                                                             public/housebot/frames/manifest.json
//   add --preview                                          → writes pebble-rig-preview.png to the OS temp folder
// Offline tool, not part of the gates. It borrows sharp from the backend's dependencies.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sharp = createRequire(join(root, '../backend/package.json'))('sharp');
const config = JSON.parse(readFileSync(join(root, 'scripts/pebble-rig.json'), 'utf8'));
const argv = process.argv.slice(2);
const framesDir = argv.includes('--frames') ? argv[argv.indexOf('--frames') + 1] : null;
const [OX, OY] = config.origin, [CW, CH] = config.size;
const UNIT = config.unit, TEX = config.texture;
const toUnit = ([x, y]) => [round((x - OX) / UNIT), round((y - OY) / UNIT)];
const round = v => Math.round(v * 100) / 100;

async function load(path) {
  const { data, info } = await sharp(join(root, path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
const inPoly = (poly, x, y) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const inBox = (box, x, y) => x >= box[0] && y >= box[1] && x <= box[2] && y <= box[3];
const isCream = (d, o) => d[o] > 215 && d[o + 1] > 170 && d[o + 2] > 135;
// Clay tiles, backpack and strap; not the gold buckles or folder tabs.
const isClay = (d, o) => d[o] > 140 && d[o] - d[o + 1] > 70 && d[o + 1] < 140 && d[o] - d[o + 2] > 90;

const idle = await load(config.sources.idle);
const W = idle.width, H = idle.height;
const pixel = (img, [x, y]) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], 255]; };
const colors = Object.fromEntries(Object.entries(config.samples).map(([k, at]) => [k, pixel(idle, at)]));

// Assign every opaque idle pixel to its layer.
const allows = (layer, d, o, x, y) => {
  if (layer.keepCreamIn && isCream(d, o) && !layer.keepCreamIn.some(b => inBox(b, x, y))) return false;
  if (layer.skipClay && isClay(d, o)) return false;
  if (layer.skipClayIn && isClay(d, o) && layer.skipClayIn.some(b => inBox(b, x, y))) return false;
  return true;
};
const owner = new Array(W * H).fill(null);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const o = (y * W + x) * 4;
  if (idle.data[o + 3] < 8) continue;
  for (const name of config.order) {
    const layer = config.layers[name];
    if (inPoly(layer.poly, x + 0.5, y + 0.5) && allows(layer, idle.data, o, x, y)) { owner[y * W + x] = name; break; }
  }
}
// Pixels no polygon claims (thin seams between parts) go to the head above the neck and to the body below it,
// so nothing shows through when a part moves.
let unowned = 0;
for (let i = 0; i < W * H; i++) if (owner[i] === null && idle.data[i * 4 + 3] >= 8) {
  const x = i % W, y = Math.floor(i / W);
  // Around the shoulder strap (left of the neck) the backpack is drawn in every pose; the body is not while holding.
  owner[i] = y < 600 ? 'head' : x < 500 && y < 720 ? 'backpack' : 'body';
  unowned++;
}

/** Grow a layer by `px` source pixels into its neighbours' art, so cut edges overlap instead of meeting edge to edge. */
function bleed(buf, art, px = 2) {
  let edge = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (buf[i * 4 + 3]) edge[i] = 1;
  for (let step = 0; step < px; step++) {
    const next = edge.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (edge[i] || art.data[i * 4 + 3] < 8) continue;
      if (edge[i - 1] || edge[i + 1] || edge[i - W] || edge[i + W]) { next[i] = 1; buf.set(art.data.subarray(i * 4, i * 4 + 4), i * 4); }
    }
    edge = next;
  }
}

const layers = {};
for (const name of config.order) {
  const layer = config.layers[name];
  const buf = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) if (owner[i] === name) buf.set(idle.data.subarray(i * 4, i * 4 + 4), i * 4);
  // Under another layer: the real body from another drawing where one shows it (`source`, from `below` down),
  // else a flat colour, so moving parts never reveal a hole.
  for (const under of layer.under ?? []) {
    const from = under.source ? await load(config.sources[under.source]) : null;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (owner[y * W + x] !== under.of) continue;
      if (under.within ? !inBox(under.within, x, y) : !inPoly(layer.poly, x + 0.5, y + 0.5)) continue;
      const o = (y * W + x) * 4;
      // Leave the other drawing's backpack out (`skipClay`): the real backpack layer sits behind the body.
      if (from && y >= under.below) buf.set(from.data[o + 3] >= 8 && !(under.skipClay && isClay(from.data, o)) ? from.data.subarray(o, o + 4) : [0, 0, 0, 0], o);
      else buf.set(colors[under.color], o);
    }
  }
  // A band taken from another drawing (rows `from`…`to`, inside the listed layers' polygons): its transparent pixels
  // stay transparent, and its clay inside `skipClayIn` (that drawing's backpack) is left out.
  if (layer.replace) {
    const r = layer.replace, from = await load(config.sources[r.source]);
    const polys = r.polys.map(name => config.layers[name].poly);
    for (let y = r.from; y <= r.to; y++) for (let x = 0; x < W; x++) {
      if (!polys.some(poly => inPoly(poly, x + 0.5, y + 0.5))) continue;
      const o = (y * W + x) * 4;
      const keep = from.data[o + 3] >= 8 && !(isClay(from.data, o) && (r.skipClayIn ?? []).some(b => inBox(b, x, y)));
      buf.set(keep ? from.data.subarray(o, o + 4) : [0, 0, 0, 0], o);
    }
  }
  for (const [x0, y0, x1, y1, color] of layer.erase ?? []) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const o = (y * W + x) * 4;
    // The boxes sit inside the screen: flatten everything there (eyes, their rims and anti-aliasing) to the screen colour.
    if (buf[o + 3]) buf.set(colors[color], o);
  }
  bleed(buf, idle);
  layers[name] = buf;
}
for (const [name, hold] of Object.entries(config.holds)) {
  const img = await load(config.sources[hold.source]);
  const buf = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    if (img.data[o + 3] >= 8 && inPoly(hold.poly, x + 0.5, y + 0.5) && allows(hold, img.data, o, x, y)) buf.set(img.data.subarray(o, o + 4), o);
  }
  bleed(buf, img);
  layers[name] = buf;
}

// Crop each layer to its opaque bounds, scale to texture size and pack them in one row.
const entries = [];
for (const [name, buf] of Object.entries(layers)) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (buf[(y * W + x) * 4 + 3]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  // Snap to the texture grid so layers line up exactly with the frames.
  x0 -= (x0 - OX) % TEX; y0 -= (y0 - OY) % TEX;
  const w = Math.ceil((x1 - x0 + 1) / TEX) * TEX, h = Math.ceil((y1 - y0 + 1) / TEX) * TEX;
  const crop = await sharp(Buffer.from(buf), { raw: { width: W, height: H, channels: 4 } }).extract({ left: x0, top: y0, width: Math.min(w, W - x0), height: Math.min(h, H - y0) })
    .resize(Math.round(w / TEX), Math.round(h / TEX), { kernel: 'lanczos3' }).png().toBuffer();
  entries.push({ name, x: x0, y: y0, w, h, tw: Math.round(w / TEX), th: Math.round(h / TEX), input: crop });
}
for (const [name, extra] of Object.entries(config.extras)) {
  const meta = await sharp(join(root, config.sources[name])).metadata();
  const h = Math.round(meta.height * extra.width / meta.width);
  entries.push({ name, x: extra.at[0], y: extra.at[1], w: extra.width, h, tw: Math.round(extra.width / TEX), th: Math.round(h / TEX),
    input: await sharp(join(root, config.sources[name])).resize(Math.round(extra.width / TEX), Math.round(h / TEX), { kernel: 'nearest' }).png().toBuffer() });
}
let cursor = 0;
for (const entry of entries) { entry.sx = cursor; cursor += entry.tw + 2; }
const atlasH = Math.max(...entries.map(e => e.th));
mkdirSync(join(root, 'public/housebot/rig'), { recursive: true });
await sharp({ create: { width: cursor, height: atlasH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite(entries.map(e => ({ input: e.input, left: e.sx, top: 0 }))).webp({ quality: 92, alphaQuality: 100, effort: 6 })
  .toFile(join(root, 'public/housebot/rig/atlas.webp'));

// Still sprites for browsers without canvas and the first paint, cropped like the frames.
const still = async (path, out) => sharp(join(root, path)).extract({ left: OX, top: OY, width: CW, height: CH })
  .resize(Math.round(CW / TEX), Math.round(CH / TEX), { kernel: 'lanczos3' }).webp({ quality: 90, alphaQuality: 100 }).toFile(join(root, out));
await still(config.sources.idle, 'public/housebot/pebble-idle.webp');
await still(config.sources.hold, 'public/housebot/pebble-hold.webp');

// Where the head (face screen) and the body (belly) sit in a drawing, so accessories and the roof colour follow each frame.
function screenCentre({ data, width }) {
  const xs = []; let top = Infinity, bottom = -1;
  for (let y = 100; y < 900; y++) {
    let l = -1, r = -1;
    for (let x = 250; x < 1050; x++) {
      const o = (y * width + x) * 4, d = data;
      if (d[o + 3] > 200 && d[o] < 95 && d[o] > 45 && d[o + 1] < 80 && d[o + 2] > 38 && d[o + 2] < 80 && d[o] - d[o + 2] < 30) { if (l < 0) l = x; r = x; }
    }
    if (l >= 0 && r - l > 200) { xs.push((l + r) / 2); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  xs.sort((a, b) => a - b);
  return [xs[xs.length >> 1] ?? 0, (top + bottom) / 2];
}
function bellyOffset(ref, img) {
  const px = (m, x, y) => { const o = (y * m.width + x) * 4; return m.data[o + 3] < 128 ? null : o; };
  const score = (dx, dy, step) => {
    let ssd = 0, n = 0;
    for (let y = 820; y < 1020; y += step) for (let x = 500; x < 760; x += step) {
      const a = px(ref, x, y), b = px(img, x + dx, y + dy);
      if (a === null && b === null) continue;
      if (a === null || b === null) { ssd += 3 * 65025; n++; continue; }
      for (let k = 0; k < 3; k++) ssd += (ref.data[a + k] - img.data[b + k]) ** 2;
      n++;
    }
    return ssd / Math.max(1, n);
  };
  let best = [Infinity, 0, 0];
  for (let dy = -60; dy <= 60; dy += 3) for (let dx = -30; dx <= 30; dx += 3) { const v = score(dx, dy, 6); if (v < best[0]) best = [v, dx, dy]; }
  const [, cx, cy] = best;
  for (let dy = cy - 3; dy <= cy + 3; dy++) for (let dx = cx - 3; dx <= cx + 3; dx++) { const v = score(dx, dy, 3); if (v < best[0]) best = [v, dx, dy]; }
  return [best[1], best[2]];
}

// Hand-drawn frames: shift, crop to the rig's box, scale like the rig and stitch one strip per action.
let manifest = null;
if (framesDir) {
  const idleScreen = screenCentre(idle);
  // The hand-drawn originals are not kept in the repo, so a directory may hold only some actions: those are rebuilt and
  // the rest keep their strips and manifest entries. An action with some of its frames missing is an error.
  const manifestPath = join(root, 'public/housebot/frames/manifest.json');
  const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).actions ?? {} : {};
  manifest = { $comment: 'Generated by scripts/build-pebble-rig.mjs --frames. Each strip is `frames` cells of the rig box side by side; head and body are each frame\'s offset from idle in figure units.', actions: {} };
  mkdirSync(join(root, 'public/housebot/frames'), { recursive: true });
  const fw = Math.round(CW / TEX), fh = Math.round(CH / TEX);
  for (const [action, spec] of Object.entries(config.frames)) {
    const present = Array.from({ length: spec.count }, (_, i) => existsSync(join(framesDir, `${action}-${i + 1}.png`)));
    if (!present.some(Boolean) && previous[action]) {
      manifest.actions[action] = { ...previous[action], durations: spec.durations, loop: spec.loop, ...(spec.airborne ? { airborne: spec.airborne } : {}) };
      console.log(action.padEnd(10), 'kept');
      continue;
    }
    const cells = [], head = [], body = [];
    for (let n = 1; n <= spec.count; n++) {
      const file = join(framesDir, `${action}-${n}.png`);
      if (!existsSync(file)) throw new Error(`missing frame ${file}`);
      const [dx, dy] = config.shift[`${action}-${n}`] ?? [0, 0];
      const meta = await sharp(file).metadata();
      if (meta.width !== W || meta.height !== H) throw new Error(`${file} is ${meta.width}×${meta.height}, expected ${W}×${H}`);
      // Move the drawing by (dx, dy) on a transparent canvas, then take the rig box.
      const moved = await sharp({ create: { width: W + 200, height: H + 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: file, left: 100 + dx, top: 100 + dy }]).png().toBuffer();
      const placed = await sharp(moved).extract({ left: 100, top: 100, width: W, height: H }).raw().toBuffer({ resolveWithObject: true });
      const drawing = { data: placed.data, width: W };
      const [sx, sy] = screenCentre(drawing);
      const belly = bellyOffset(idle, drawing).map(v => round(v / UNIT));
      // Frames drawn on the idle pose keep the head where the body puts it; the screen finder misreads covered or
      // squinting faces there.
      head.push(spec.headFollowsBody ? belly : [round((sx - idleScreen[0]) / UNIT), round((sy - idleScreen[1]) / UNIT)]);
      body.push(belly);
      cells.push(await sharp(moved).extract({ left: 100 + OX, top: 100 + OY, width: CW, height: CH }).resize(fw, fh, { kernel: 'lanczos3' }).png().toBuffer());
    }
    await sharp({ create: { width: fw * spec.count, height: fh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite(cells.map((input, i) => ({ input, left: i * fw, top: 0 }))).webp({ quality: 90, alphaQuality: 100, effort: 6 })
      .toFile(join(root, `public/housebot/frames/${action}.webp`));
    manifest.actions[action] = { src: `${action}.webp`, frames: spec.count, durations: spec.durations, loop: spec.loop,
      ...(spec.airborne ? { airborne: spec.airborne } : {}), head, body };
    console.log(action.padEnd(10), 'head', JSON.stringify(head), 'body', JSON.stringify(body));
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

const hex = rgba => '#' + rgba.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('');
const pivots = Object.fromEntries(Object.entries(config.layers).map(([k, v]) => [k, toUnit(v.pivot)]));
const [faceX, faceY] = toUnit(config.face.center);
const [wx0, wy0] = toUnit(config.window.slice(0, 2)), [wx1, wy1] = toUnit(config.window.slice(2));
const unitsBox = e => `x: ${round((e.x - OX) / UNIT)}, y: ${round((e.y - OY) / UNIT)}, w: ${round(e.w / UNIT)}, h: ${round(e.h / UNIT)}`;
let bx0 = W, by0 = H, bx1 = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (idle.data[(y * W + x) * 4 + 3] >= 8) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); }
const ts = `// Generated by scripts/build-pebble-rig.mjs from scripts/pebble-rig.json. Do not edit by hand.
// Figure units: one unit is ${UNIT} source pixels; textures carry ${UNIT / TEX}× that resolution.
export const RIG = {
  /** The rig box (and every frame cell) in figure units. */
  size: [${round(CW / UNIT)}, ${round(CH / UNIT)}] as const,
  /** Where the feet stand, and the vertical line the figure turns around. */
  baseline: ${round((config.baseline - OY) / UNIT)},
  center: ${round((config.center - OX) / UNIT)},
  /** The idle figure's left, top and right edges. */
  box: { left: ${round((bx0 - OX) / UNIT)}, top: ${round((by0 - OY) / UNIT)}, right: ${round((bx1 - OX) / UNIT)} },
  atlas: '/housebot/rig/atlas.webp',
  layers: {
${entries.map(e => `    ${e.name}: { sx: ${e.sx}, sw: ${e.tw}, sh: ${e.th}, ${unitsBox(e)} },`).join('\n')}
  },
  pivots: ${JSON.stringify(pivots).replace(/"(\w+)":/g, '$1: ')} as Record<string, [number, number]>,
  colors: { screen: '${hex(colors.screen)}', eye: '${hex(colors.eye)}', cream: '${hex(colors.cream)}' },
  face: { center: [${faceX}, ${faceY}] as [number, number], eyeGap: ${round(config.face.eyeGap / UNIT)}, cell: ${round(config.face.cell / UNIT)} },
  window: [${wx0}, ${wy0}, ${wx1}, ${wy1}] as [number, number, number, number],
  chimney: [${toUnit(config.chimney).join(', ')}] as [number, number],
  stills: { idle: '/housebot/pebble-idle.webp', hold: '/housebot/pebble-hold.webp' },
};
export type RigLayer = keyof typeof RIG.layers;
`;
writeFileSync(join(root, 'src/live/housebot/pebbleRig.generated.ts'), ts);

if (argv.includes('--preview')) {
  const cell = 320, cols = 4, rows = Math.ceil(entries.length / cols);
  const tiles = [];
  for (const [i, e] of entries.entries()) tiles.push({ input: await sharp(e.input).resize({ width: Math.min(cell - 20, e.tw), height: cell - 20, fit: 'inside' }).png().toBuffer(), left: (i % cols) * cell + 10, top: Math.floor(i / cols) * cell + 10 });
  await sharp({ create: { width: cell * cols, height: cell * rows, channels: 3, background: '#9fb8c8' } }).composite(tiles).png().toFile(join(tmpdir(), 'pebble-rig-preview.png'));
  console.log('preview: ' + join(tmpdir(), 'pebble-rig-preview.png'));
  // Which layer owns each pixel; magenta marks idle pixels no layer holds.
  const tint = { roof: [230, 120, 60], head: [250, 225, 120], armL: [90, 160, 240], armR: [60, 110, 220], body: [150, 210, 140], legL: [180, 120, 220], legR: [140, 90, 200], backpack: [200, 80, 80] };
  const map = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    if (idle.data[i * 4 + 3] < 8) continue;
    map.set([...(owner[i] ? tint[owner[i]] : [255, 0, 255]), 255], i * 4);
  }
  await sharp(map, { raw: { width: W, height: H, channels: 4 } }).resize(627, 627).flatten({ background: '#ffffff' }).png().toFile(join(tmpdir(), 'pebble-rig-owners.png'));
  console.log('owners: ' + join(tmpdir(), 'pebble-rig-owners.png'));
}
console.log(`pebble rig: ${entries.length} layers → atlas ${cursor}×${atlasH}; ${unowned} seam pixels given to a neighbouring layer${manifest ? `; frames: ${Object.keys(manifest.actions).join(', ')}` : ''}`);
