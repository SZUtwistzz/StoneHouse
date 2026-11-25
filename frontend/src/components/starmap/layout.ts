/**
 * Knowledge star map: data shaping and a deterministic 3D force layout. Pure functions, no DOM / WebGL.
 * Topics are big stars, items small stars tied to each of their topics; an item in several topics is pulled
 * between them and becomes a visible bridge.
 */
import { colorSlots, hash } from '../viz/geometry';

export type ReadState = 'unread' | 'reading' | 'done' | 'linkOnly';
export interface StarTopic { id: string; name: string; count: number; color: string; system: boolean }
export interface StarItem { id: string; title: string; topics: string[]; color: string; state: ReadState; weight: number; href: string; meta: string }
export interface StarGraph { topics: StarTopic[]; items: StarItem[]; links: Array<{ item: number; topic: number }>; hiddenItems: number }
export type Vec3 = [number, number, number];

/** Glow colours for the night card: brighter versions of the 12-slot palette. */
/**
 * Topic colours for the night card. Saturated mid tones with similar perceived lightness (none near white), spread around
 * the hue wheel so neighbouring slots never look alike; glow and tone mapping supply the brightness, not the colour.
 */
export const NIGHT_PALETTE = ['#6E7CFF', '#1FC7A8', '#FF6B6B', '#FF9A3D', '#4CC25F', '#E85FC8', '#3D9BFF', '#F5C33B', '#A56BFF', '#19B9E0', '#D9935C', '#8C9BB8'];
export const NEUTRAL_STAR = '#8E99B0';
export const MAX_TOPICS = 12;
export const MAX_ITEMS = 300;
const OTHER = '其他';

interface InputItem {
  id: string; title: string; categories: string[]; format: string; formatLabel: string; sourceName: string;
  readMinutes: number | null; durationLabel: string | null; href: string;
}

const durationMinutes = (label: string | null) => {
  if (!label) return null;
  const parts = label.split(':').map(Number);
  const sec = parts.reduce((n, p) => n * 60 + p, 0);
  return Number.isFinite(sec) ? sec / 60 : null;
};

/**
 * Shape the library into a graph. Keeps the 12 largest topics (the rest fold into 「其他」) and the 300 most recent items
 * (the list is already newest first). Reading state comes from the server overview, never recomputed here.
 */
export function buildGraph(items: InputItem[], topics: Array<{ name: string; count: number; isSystem: boolean }>, states: Map<string, ReadState>): StarGraph {
  const used = topics.filter(t => t.count > 0);
  const ranked = [...used].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  const keep = new Set(ranked.slice(0, ranked.length > MAX_TOPICS ? MAX_TOPICS - 1 : MAX_TOPICS).map(t => t.name));
  // Grey (the last slot) is reserved for 未分类 / 其他, so real topics never look uncategorised.
  const slots = colorSlots(ranked.filter(t => !t.isSystem).map(t => t.name), NIGHT_PALETTE.length - 1);
  const shown = items.slice(0, MAX_ITEMS);
  const topicOf = (name: string) => (keep.has(name) ? name : OTHER);
  const topicList: StarTopic[] = ranked.filter(t => keep.has(t.name)).map(t => ({
    id: t.name, name: t.name, count: 0, system: t.isSystem, color: t.isSystem ? NEUTRAL_STAR : NIGHT_PALETTE[slots.get(t.name) ?? 0]!,
  }));
  if (ranked.length > keep.size) topicList.push({ id: OTHER, name: OTHER, count: 0, system: true, color: NEUTRAL_STAR });
  const index = new Map(topicList.map((t, i) => [t.id, i]));
  const graphItems: StarItem[] = [];
  const links: StarGraph['links'] = [];
  for (const it of shown) {
    const names = [...new Set((it.categories.length ? it.categories : [OTHER]).map(topicOf))].filter(n => index.has(n));
    if (!names.length) continue;
    const i = graphItems.length;
    for (const n of names) { links.push({ item: i, topic: index.get(n)! }); topicList[index.get(n)!]!.count++; }
    const minutes = it.readMinutes ?? durationMinutes(it.durationLabel) ?? 8;
    graphItems.push({
      id: it.id, title: it.title, topics: names, color: topicList[index.get(names[0]!)!]!.color, state: states.get(it.id) ?? 'unread',
      weight: Math.min(1, Math.max(0.15, Math.sqrt(minutes) / 6)), href: it.href,
      meta: [it.formatLabel, it.sourceName, names.join(' · ')].filter(Boolean).join(' · '),
    });
  }
  return { topics: topicList, items: graphItems, links, hiddenItems: Math.max(0, items.length - shown.length) };
}

/** Deterministic pseudo-random in [0, 1) per string + salt. */
const rand = (key: string, salt: number) => (hash(`${key}#${salt}`) % 100_000) / 100_000;

/**
 * 3D force layout: topics start on a Fibonacci sphere, items near the centroid of their topics; then a fixed number of
 * iterations of repulsion + springs (item ↔ topic) + gentle centring with a cooling step. Same input → same output.
 */
export function layoutGraph(graph: StarGraph, radius = 140, iterations = 260): { topics: Vec3[]; items: Vec3[] } {
  const T = graph.topics.length;
  const N = T + graph.items.length;
  const pos: Vec3[] = [];
  const order = graph.topics.map((t, i) => ({ i, k: hash(t.id) })).sort((a, b) => a.k - b.k).map(x => x.i);
  const topicPos: Vec3[] = Array.from({ length: T }, () => [0, 0, 0]);
  order.forEach((ti, n) => {
    const y = T === 1 ? 0 : 1 - (2 * (n + 0.5)) / T;
    const r = Math.sqrt(1 - y * y);
    const phi = n * Math.PI * (3 - Math.sqrt(5));
    topicPos[ti] = [Math.cos(phi) * r * radius, y * radius * 0.8, Math.sin(phi) * r * radius];
  });
  pos.push(...topicPos);
  const itemTopics = graph.items.map(() => [] as number[]);
  for (const l of graph.links) itemTopics[l.item]!.push(l.topic);
  graph.items.forEach((it, i) => {
    const ts = itemTopics[i]!;
    const c = ts.reduce<Vec3>((a, t) => [a[0] + topicPos[t]![0] / ts.length, a[1] + topicPos[t]![1] / ts.length, a[2] + topicPos[t]![2] / ts.length], [0, 0, 0]);
    const j = 30;
    pos.push([c[0] + (rand(it.id, 1) - 0.5) * j, c[1] + (rand(it.id, 2) - 0.5) * j, c[2] + (rand(it.id, 3) - 0.5) * j]);
  });
  const mass = (i: number) => (i < T ? 3 + Math.sqrt(graph.topics[i]!.count) : 1);
  const springs = graph.links.map(l => [T + l.item, l.topic] as const);
  const rest = radius * 0.32;
  let temp = radius * 0.12;
  const f: Vec3[] = pos.map(() => [0, 0, 0]);
  for (let step = 0; step < iterations; step++) {
    for (const v of f) { v[0] = 0; v[1] = 0; v[2] = 0; }
    for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) {
      const dx = pos[a]![0] - pos[b]![0], dy = pos[a]![1] - pos[b]![1], dz = pos[a]![2] - pos[b]![2];
      const d2 = Math.max(4, dx * dx + dy * dy + dz * dz);
      const k = (a < T && b < T ? 5200 : 520) * mass(a) * mass(b) / d2 / Math.sqrt(d2);
      f[a]![0] += dx * k; f[a]![1] += dy * k; f[a]![2] += dz * k;
      f[b]![0] -= dx * k; f[b]![1] -= dy * k; f[b]![2] -= dz * k;
    }
    for (const [a, b] of springs) {
      const dx = pos[b]![0] - pos[a]![0], dy = pos[b]![1] - pos[a]![1], dz = pos[b]![2] - pos[a]![2];
      const d = Math.max(0.01, Math.hypot(dx, dy, dz));
      const k = 0.06 * (d - rest) / d;
      f[a]![0] += dx * k * mass(b); f[a]![1] += dy * k * mass(b); f[a]![2] += dz * k * mass(b);
      f[b]![0] -= dx * k * 0.15; f[b]![1] -= dy * k * 0.15; f[b]![2] -= dz * k * 0.15;
    }
    for (let i = 0; i < N; i++) {
      const p = pos[i]!;
      const pull = i < T ? 0.012 : 0.004;
      f[i]![0] -= p[0] * pull * mass(i); f[i]![1] -= p[1] * pull * mass(i) * 1.4; f[i]![2] -= p[2] * pull * mass(i);
      const len = Math.hypot(...f[i]!) / mass(i);
      const s = len > temp ? temp / len : 1;
      p[0] += (f[i]![0] / mass(i)) * s; p[1] += (f[i]![1] / mass(i)) * s; p[2] += (f[i]![2] / mass(i)) * s;
    }
    temp = Math.max(radius * 0.004, temp * 0.985);
  }
  // Recentre and scale so the cloud fits the requested radius.
  const c = pos.reduce<Vec3>((a, p) => [a[0] + p[0] / N, a[1] + p[1] / N, a[2] + p[2] / N], [0, 0, 0]);
  // Scale by the 85th-percentile distance, not the single furthest star, so one outlier cannot shrink the cloud;
  // flatten vertically because the card is wide.
  const dists = pos.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).sort((a, b) => a - b);
  const far = Math.max(1, dists[Math.floor((dists.length - 1) * 0.85)]!);
  const s = radius / far;
  const out = pos.map(p => [(p[0] - c[0]) * s, (p[1] - c[1]) * s * 0.68, (p[2] - c[2]) * s] as Vec3);
  return { topics: out.slice(0, T), items: out.slice(T) };
}

/** Rotate around Y then X (radians). Used by the 2D fallback to show the same layout from a pleasant angle. */
export function rotate([x, y, z]: Vec3, yaw: number, pitch: number): Vec3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

/** Topic radius in world units, by item count. */
export const topicSize = (count: number) => 9 + Math.sqrt(count) * 3.2;
export const itemSize = (weight: number) => 3 + weight * 4;
