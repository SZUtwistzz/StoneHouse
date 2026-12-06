/**
 * Pure layout helpers for the finance / subscription charts. No DOM, no amounts computed here:
 * everything maps server-provided cents to positions.
 *
 * `packCircles` and the timeline stacking follow the approach in Calends (MIT, © 2026 Calends contributors,
 * https://github.com/imetn/calends — app/src/components/charts.tsx and Timeline.tsx), rewritten for Stone House.
 */

export const PALETTE_SIZE = 12;

/** Stable 32-bit string hash (FNV-1a). */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Colour slot per name. Each name starts at its hash slot; collisions probe forward in a stable (sorted) order,
 * so the same set of names always gets the same colours on every page.
 */
export function colorSlots(names: Iterable<string>, size = PALETTE_SIZE): Map<string, number> {
  const unique = [...new Set(names)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const taken = new Set<number>();
  const out = new Map<string, number>();
  for (const name of unique) {
    let slot = hash(name) % size;
    for (let i = 0; i < size && taken.has(slot); i++) slot = (slot + 1) % size;
    if (taken.size < size) taken.add(slot);
    out.set(name, slot);
  }
  return out;
}

/**
 * Fixed colours for the ledger's built-in categories; others fall back to the hash. 15 expense categories share
 * 12 colours, so the pairs that share are related or rarely large together (服饰美容/购物, 旅行/income, 通讯/医疗, 游戏/订阅);
 * the monogram letter still tells them apart.
 */
const LEDGER_SLOTS: Record<string, number> = {
  餐饮: 3, 交通: 6, 订阅: 0, 购物: 5, 日用: 1, 学习: 8, 娱乐: 2, 医疗: 9, 其他: 11,
  住房: 10, 人情转账: 7, 服饰美容: 5, 旅行: 4, 通讯: 9, 游戏: 0,
  生活费: 4, 工资: 4, 奖学金: 4, 红包: 4, 转账收入: 4, 退款: 4, 其他收入: 4,
};
export const categorySlot = (category: string) => LEDGER_SLOTS[category] ?? hash(category) % PALETTE_SIZE;

/** First visible character for a monogram tile ("AI 助手 Pro" → "A", "云存储" → "云"). */
export function initial(name: string): string {
  const ch = [...name.trim()][0] ?? '·';
  return /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
}

/** "¥142.00" → ["¥142", ".00"] so the decimals can be set smaller. Works on any server label. */
export function splitAmount(label: string): [string, string] {
  const m = /^(.*?)(\.\d+)(.*)$/.exec(label);
  return m ? [m[1]!, m[2]! + m[3]!] : [label, ''];
}

/** Display-only formatting for cents that have no server label (e.g. a monthly equivalent). */
export const centsLabel = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

export interface Bubble { x: number; y: number; r: number; i: number }

/**
 * Circle packing: area grows with value (radius ∝ value^0.45, floor 14% of the largest), the largest sits in the centre and
 * every next circle takes the free touching spot closest to the centre of a wide ellipse. Returns coordinates normalised so
 * the packed width is 1; `height` is the packed height in the same unit.
 */
export function packCircles(values: number[], aspect = 1.6): { bubbles: Bubble[]; height: number } {
  const order = values.map((v, i) => ({ v, i })).filter(x => x.v > 0).sort((a, b) => b.v - a.v || a.i - b.i);
  if (!order.length) return { bubbles: [], height: 0 };
  const max = order[0]!.v;
  const radius = (v: number) => 0.14 + 0.86 * Math.pow(v / max, 0.45);
  const gap = 0.04;
  const placed: Bubble[] = [];
  for (const { v, i } of order) {
    const r = radius(v);
    if (!placed.length) { placed.push({ x: 0, y: 0, r, i }); continue; }
    let best: Bubble | null = null;
    let bestD = Infinity;
    for (const p of placed) {
      for (let a = 0; a < 360; a += 10) {
        const t = (a * Math.PI) / 180;
        const d = p.r + r + gap;
        const x = p.x + Math.cos(t) * d;
        const y = p.y + Math.sin(t) * d;
        if (placed.some(q => Math.hypot(q.x - x, q.y - y) < q.r + r + gap - 1e-6)) continue;
        const dc = Math.hypot(x / aspect, y) + r * 0.3;
        if (dc < bestD) { bestD = dc; best = { x, y, r, i }; }
      }
    }
    placed.push(best!);
  }
  const minX = Math.min(...placed.map(p => p.x - p.r));
  const maxX = Math.max(...placed.map(p => p.x + p.r));
  const minY = Math.min(...placed.map(p => p.y - p.r));
  const maxY = Math.max(...placed.map(p => p.y + p.r));
  const w = maxX - minX;
  return {
    bubbles: placed.map(p => ({ i: p.i, r: p.r / w, x: (p.x - minX) / w, y: (p.y - minY) / w })),
    height: (maxY - minY) / w,
  };
}

/** Round axis ticks: 0 and `count` steps of 1/2/5×10ⁿ covering `max`. */
export function niceTicks(max: number, count = 3): number[] {
  if (max <= 0) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= raw) ?? raw;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

/** SVG path through points; `smooth` uses a Catmull-Rom → Bézier curve that never overshoots below 0 by more than the data. */
export function linePath(points: Array<[number, number]>, smooth = false): string {
  if (!points.length) return '';
  if (!smooth || points.length < 3) return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('');
  let d = `M${points[0]![0].toFixed(2)},${points[0]![1].toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0]!.toFixed(2)},${c1[1]!.toFixed(2)} ${c2[0]!.toFixed(2)},${c2[1]!.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d;
}

/** Step path for running totals: flat until the day a charge lands, then up. */
export function stepPath(points: Array<[number, number]>): string {
  return points.map(([x, y], i) => (i ? `H${x.toFixed(2)}V${y.toFixed(2)}` : `M${x.toFixed(2)},${y.toFixed(2)}`)).join('');
}

/** Stream graph layers: each column's categories stacked around a centre line (silhouette offset). */
export function streamLayers(columns: number[][], height: number, pad = 0.06): Array<Array<[number, number]>> {
  const totals = columns.map(c => c.reduce((n, v) => n + v, 0));
  const max = Math.max(1, ...totals);
  const scale = (height * (1 - pad * 2)) / max;
  const layers = (columns[0]?.length ?? 0);
  return Array.from({ length: layers }, (_, k) => columns.map((col, j) => {
    const below = col.slice(0, k).reduce((n, v) => n + v, 0);
    const base = height / 2 - (totals[j]! * scale) / 2;
    return [base + below * scale, base + (below + col[k]!) * scale] as [number, number];
  }));
}

export interface TimelineMark<T> { item: T; date: string; x: number; level: number; extra: number }

/**
 * Lay out icons on a horizontal day axis: each icon takes the lowest of `levels` rows where it does not overlap the previous
 * icon in that row; whatever does not fit is counted into `extra` on the last placed icon of that day ("+N").
 */
export function stackTimeline<T>(entries: Array<{ item: T; date: string }>, xOf: (date: string) => number, icon: number, levels = 3): Array<TimelineMark<T>> {
  const last = Array<number>(levels).fill(-Infinity);
  const marks: Array<TimelineMark<T>> = [];
  const lastOfDay = new Map<string, TimelineMark<T>>();
  for (const e of entries) {
    const x = xOf(e.date);
    const level = last.findIndex(l => x - l >= icon + 4);
    if (level < 0) {
      const host = lastOfDay.get(e.date) ?? marks.at(-1);
      if (host) host.extra++;
      continue;
    }
    last[level] = x;
    const mark = { item: e.item, date: e.date, x, level, extra: 0 };
    marks.push(mark);
    lastOfDay.set(e.date, mark);
  }
  return marks;
}

/** Days between two YYYY-MM-DD dates (calendar days, timezone-free). */
export function dayDiff(from: string, to: string): number {
  return Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86_400_000);
}

export function shiftDate(date: string, days: number): string {
  const t = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days));
  return t.toISOString().slice(0, 10);
}

export function shiftMonth(month: string, n: number): string {
  const total = +month.slice(0, 4) * 12 + (+month.slice(5, 7) - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export const monthEnd = (month: string) => shiftDate(`${shiftMonth(month, 1)}-01`, -1);

/** Weekday index with Monday = 0. */
export const weekdayMon = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/** "in N days" wording for renewals. */
export function untilLabel(days: number): string {
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  if (days < 0) return `${-days} 天前`;
  return `${days} 天后`;
}
