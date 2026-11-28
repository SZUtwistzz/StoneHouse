/**
 * Year-in-review share card, drawn on a 1080×1440 canvas so the preview and the
 * saved PNG are the same picture. Only city-level places come from the server;
 * nothing here can reveal a street or a building.
 */
export interface Recap {
  year: number;
  title: string;
  stepsLabel: string;
  distanceLabel: string;
  floors: number;
  activeDays: number;
  bestDay: { label: string; stepsLabel: string } | null;
  cities: { name: string; center: [number, number]; isNew: boolean }[];
  newCities: number;
  provinces: number;
  countries: number;
  trips: { title: string; rangeLabel: string }[];
  topPlaces: { name: string; minutesLabel: string }[];
  conversions: { key: string; label: string; detail: string }[];
}

export const CARD_W = 1080;
export const CARD_H = 1440;

const NIGHT = '#0B1424';
const INK = '#EEF2FA';
const MUTED = 'rgba(238, 242, 250, 0.62)';
const GOLD = '#F2C46D';
const SERIF = '"Songti SC", "Source Han Serif SC", "Noto Serif SC", "Source Serif 4", serif';
const SANS = '"PingFang SC", -apple-system, "Microsoft YaHei", system-ui, sans-serif';

function stars(ctx: CanvasRenderingContext2D, seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 220; i++) {
    ctx.fillStyle = `rgba(230, 236, 255, ${0.15 + rnd() * 0.5})`;
    ctx.beginPath();
    ctx.arc(rnd() * CARD_W, rnd() * CARD_H, rnd() * 1.6 + 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function cityMap(ctx: CanvasRenderingContext2D, cities: Recap['cities'], x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.strokeStyle = 'rgba(160, 184, 230, 0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (!cities.length) { ctx.restore(); return; }
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of cities) { west = Math.min(west, c.center[0]); east = Math.max(east, c.center[0]); south = Math.min(south, c.center[1]); north = Math.max(north, c.center[1]); }
  const spanX = Math.max(8, east - west) * 1.25;
  const spanY = Math.max(5, north - south) * 1.35;
  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  const k = Math.min(w / spanX, h / spanY);
  const px = (lng: number) => x + w / 2 + (lng - cx) * k;
  const py = (lat: number) => y + h / 2 - (lat - cy) * k;
  // Graticule every 10°.
  ctx.strokeStyle = 'rgba(160, 184, 230, 0.07)';
  for (let lng = Math.ceil((cx - spanX / 2) / 10) * 10; lng < cx + spanX / 2; lng += 10) { ctx.beginPath(); ctx.moveTo(px(lng), y); ctx.lineTo(px(lng), y + h); ctx.stroke(); }
  for (let lat = Math.ceil((cy - spanY / 2) / 10) * 10; lat < cy + spanY / 2; lat += 10) { ctx.beginPath(); ctx.moveTo(x, py(lat)); ctx.lineTo(x + w, py(lat)); ctx.stroke(); }
  ctx.globalCompositeOperation = 'lighter';
  for (const c of cities) {
    const [X, Y] = [px(c.center[0]), py(c.center[1])];
    const g = ctx.createRadialGradient(X, Y, 0, X, Y, c.isNew ? 34 : 24);
    g.addColorStop(0, c.isNew ? 'rgba(242, 196, 109, 0.9)' : 'rgba(255, 236, 200, 0.7)');
    g.addColorStop(1, 'rgba(242, 196, 109, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(X, Y, c.isNew ? 34 : 24, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.font = `500 26px ${SANS}`;
  ctx.textBaseline = 'middle';
  for (const c of cities) {
    const [X, Y] = [px(c.center[0]), py(c.center[1])];
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); ctx.arc(X, Y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = c.isNew ? GOLD : INK;
    const tw = ctx.measureText(c.name).width;
    const right = X + 14 + tw < x + w - 8;
    ctx.textAlign = right ? 'left' : 'right';
    ctx.fillText(c.name, right ? X + 14 : X - 14, Y);
  }
  ctx.restore();
}

export function drawRecap(ctx: CanvasRenderingContext2D, r: Recap) {
  ctx.save();
  ctx.fillStyle = NIGHT;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = ctx.createRadialGradient(CARD_W * 0.3, CARD_H * 0.18, 0, CARD_W * 0.3, CARD_H * 0.18, CARD_W);
  glow.addColorStop(0, 'rgba(46, 70, 120, 0.55)');
  glow.addColorStop(1, 'rgba(11, 20, 36, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  stars(ctx, r.year);

  const L = 88;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.font = `500 168px ${SERIF}`;
  ctx.fillText(String(r.year), L - 6, 230);
  ctx.font = `500 52px ${SERIF}`;
  ctx.fillText('我的足迹', L, 310);

  cityMap(ctx, r.cities, L, 360, CARD_W - L * 2, 420);

  // Three numbers that matter, then the trips.
  const stat = (x: number, label: string, value: string) => {
    ctx.fillStyle = MUTED;
    ctx.font = `400 26px ${SANS}`;
    ctx.fillText(label, x, 850);
    ctx.fillStyle = INK;
    ctx.font = `500 56px ${SERIF}`;
    ctx.fillText(value, x, 920);
  };
  const third = (CARD_W - L * 2) / 3;
  stat(L, '走了', r.stepsLabel.replace(' 步', ''));
  stat(L + third, '距离', r.distanceLabel);
  stat(L + third * 2, '城市', `${r.cities.length} 座`);

  ctx.fillStyle = GOLD;
  ctx.font = `500 40px ${SERIF}`;
  const conv = r.conversions[0]?.label ?? '';
  ctx.fillText(conv, L, 1010);

  ctx.font = `400 30px ${SANS}`;
  let y = 1090;
  for (const t of r.trips.slice(0, 4)) {
    ctx.fillStyle = INK;
    ctx.fillText(t.title, L, y);
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'right';
    ctx.fillText(t.rangeLabel.replace(/^\d{4} 年 /, ''), CARD_W - L, y);
    ctx.textAlign = 'left';
    y += 52;
  }
  const extra = [
    r.newCities ? `新去了 ${r.newCities} 座城市` : null,
    r.provinces ? `${r.provinces} 个省份` : null,
    r.countries > 1 ? `${r.countries} 个国家和地区` : null,
    r.bestDay ? `最多的一天 ${r.bestDay.stepsLabel}` : null,
  ].filter(Boolean).join('    ');
  ctx.fillStyle = MUTED;
  ctx.font = `400 26px ${SANS}`;
  ctx.fillText(extra, L, CARD_H - 120);
  ctx.fillStyle = 'rgba(238, 242, 250, 0.4)';
  ctx.font = `500 24px ${SERIF}`;
  ctx.fillText('Stone House', L, CARD_H - 64);
  ctx.restore();
}
