#!/usr/bin/env node
// Cuts 小石's sprites into the layers the 2D rig animates (see scripts/pebble-rig.json) and packs them into one atlas.
//   node scripts/build-pebble-rig.mjs            → writes public/housebot/rig/atlas.png and src/live/housebot/pebbleRig.generated.ts
//   node scripts/build-pebble-rig.mjs --preview  → also writes pebble-rig-preview.png (every layer on a tinted ground) to the OS temp folder
// Offline tool, not part of the gates. It borrows sharp from the backend's dependencies.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));
const sharp = createRequire(join(root, '../backend/package.json'))('sharp');
const config = JSON.parse(readFileSync(join(root, 'scripts/pebble-rig.json'), 'utf8'));
const [W, H] = config.size;

async function load(name) {
  const { data, info } = await sharp(join(root, config.sources[name])).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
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

const idle = await load('idle');
const pixel = (img, x, y) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], 255]; };
const colors = Object.fromEntries(Object.entries(config.samples).map(([k, [x, y]]) => [k, pixel(idle, x, y)]));

// Assign every opaque idle pixel to its layer.
const owner = new Array(W * H).fill(null);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const o = (y * W + x) * 4;
  if (idle.data[o + 3] < 8) continue;
  for (const name of config.order) {
    const layer = config.layers[name];
    if (!inPoly(layer.poly, x + 0.5, y + 0.5)) continue;
    if (layer.keepCreamIn && isCream(idle.data, o) && !layer.keepCreamIn.some(b => inBox(b, x, y))) continue;
    owner[y * W + x] = name;
    break;
  }
}

function blank() { return new Uint8Array(W * H * 4); }
function put(buf, x, y, rgba) { const o = (y * W + x) * 4; buf.set(rgba, o); }

const layers = {};
for (const name of config.order) {
  const layer = config.layers[name];
  const buf = blank();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    if (owner[y * W + x] === name) buf.set(idle.data.subarray(o, o + 4), o);
  }
  // Paint the parts hidden behind other layers, so moving parts never reveal a hole.
  for (const under of layer.under ?? []) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (owner[y * W + x] !== under.of) continue;
    if (under.within ? !inBox(under.within, x, y) : !inPoly(layer.poly, x + 0.5, y + 0.5)) continue;
    put(buf, x, y, colors[under.color]);
  }
  for (const [x0, y0, x1, y1, color] of layer.erase ?? []) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const o = (y * W + x) * 4;
    if (buf[o + 3]) put(buf, x, y, colors[color]);
  }
  layers[name] = buf;
}
for (const [name, hold] of Object.entries(config.holds)) {
  const img = await load(hold.source);
  const buf = blank();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    if (img.data[o + 3] >= 8 && inPoly(hold.poly, x + 0.5, y + 0.5)) buf.set(img.data.subarray(o, o + 4), o);
  }
  layers[name] = buf;
}

// Crop each layer to its opaque bounds and pack them in one row.
const entries = [];
for (const [name, buf] of Object.entries(layers)) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (buf[(y * W + x) * 4 + 3]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const crop = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) crop.set(buf.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + w) * 4), y * w * 4);
  entries.push({ name, x: x0, y: y0, w, h, input: await sharp(crop, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer() });
}
for (const [name, extra] of Object.entries(config.extras)) {
  const meta = await sharp(join(root, config.sources[name])).metadata();
  const h = Math.round(meta.height * extra.width / meta.width);
  entries.push({ name, x: extra.at[0], y: extra.at[1], w: extra.width, h,
    input: await sharp(join(root, config.sources[name])).resize(extra.width, h, { kernel: 'nearest' }).png().toBuffer() });
}
let cursor = 0;
for (const entry of entries) { entry.sx = cursor; cursor += entry.w + 2; }
const atlasH = Math.max(...entries.map(e => e.h));
const outDir = join(root, 'public/housebot/rig');
mkdirSync(outDir, { recursive: true });
await sharp({ create: { width: cursor, height: atlasH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite(entries.map(e => ({ input: e.input, left: e.sx, top: 0 }))).png({ compressionLevel: 9 }).toFile(join(outDir, 'atlas.png'));

const hex = rgba => '#' + rgba.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('');
const pivots = Object.fromEntries(Object.entries(config.layers).map(([k, v]) => [k, v.pivot]));
const ts = `// Generated by scripts/build-pebble-rig.mjs from scripts/pebble-rig.json. Do not edit by hand.
export const RIG = {
  size: [${W}, ${H}] as const,
  atlas: '/housebot/rig/atlas.png',
  layers: {
${entries.map(e => `    ${e.name}: { sx: ${e.sx}, w: ${e.w}, h: ${e.h}, x: ${e.x}, y: ${e.y} },`).join('\n')}
  },
  pivots: ${JSON.stringify(pivots).replace(/"(\w+)":/g, '$1: ')} as Record<string, [number, number]>,
  colors: { screen: '${hex(colors.screen)}', eye: '${hex(colors.eye)}', cream: '${hex(colors.cream)}' },
  face: ${JSON.stringify(config.face).replace(/"(\w+)":/g, '$1: ')},
  window: ${JSON.stringify(config.window)} as [number, number, number, number],
  chimney: ${JSON.stringify(config.chimney)} as [number, number],
};
export type RigLayer = keyof typeof RIG.layers;
`;
writeFileSync(join(root, 'src/live/housebot/pebbleRig.generated.ts'), ts);

if (process.argv.includes('--preview')) {
  const cell = 300, cols = 4, rows = Math.ceil(entries.length / cols);
  const tiles = [];
  for (const [i, e] of entries.entries()) tiles.push({ input: await sharp(e.input).resize({ width: Math.min(cell - 20, e.w * 2), kernel: 'nearest' }).png().toBuffer(), left: (i % cols) * cell + 10, top: Math.floor(i / cols) * cell + 10 });
  await sharp({ create: { width: cell * cols, height: cell * rows, channels: 3, background: '#9fb8c8' } }).composite(tiles).png().toFile(join(tmpdir(), 'pebble-rig-preview.png'));
  console.log('preview: ' + join(tmpdir(), 'pebble-rig-preview.png'));
}
console.log(`pebble rig: ${entries.length} layers → public/housebot/rig/atlas.png (${cursor}×${atlasH})`);
