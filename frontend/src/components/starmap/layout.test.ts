import { describe, expect, it } from 'vitest';
import { buildGraph, layoutGraph, MAX_TOPICS, NEUTRAL_STAR } from './layout';

const item = (id: string, categories: string[], extra: Partial<{ readMinutes: number; durationLabel: string }> = {}) => ({
  id, title: id, categories, format: 'article', formatLabel: '文章', sourceName: '网页', readMinutes: extra.readMinutes ?? 6, durationLabel: extra.durationLabel ?? null, href: '/collection/article/' + id,
});
const topics = (names: string[]) => names.map(name => ({ name, count: 1, isSystem: name === '未分类' }));

describe('star map layout', () => {
  it('builds topics, items and one link per topic membership; reading state comes from the server map', () => {
    const g = buildGraph([item('a', ['技术', 'AI']), item('b', ['AI']), item('c', ['未分类'])], topics(['技术', 'AI', '未分类']), new Map([['a', 'done']]));
    expect(g.topics.map(t => t.name).sort()).toEqual(['AI', '技术', '未分类']);
    expect(g.links).toHaveLength(4);
    expect(g.items.find(i => i.id === 'a')!.state).toBe('done');
    expect(g.items.find(i => i.id === 'b')!.state).toBe('unread');
    expect(g.topics.find(t => t.name === '未分类')!.color).toBe(NEUTRAL_STAR);
  });

  it('folds topics beyond the 12 largest into 其他', () => {
    const names = Array.from({ length: 15 }, (_, i) => `主题${i}`);
    const g = buildGraph(names.map((n, i) => item('x' + i, [n])), names.map((name, i) => ({ name, count: 20 - i, isSystem: false })), new Map());
    expect(g.topics).toHaveLength(MAX_TOPICS);
    expect(g.topics.at(-1)!.name).toBe('其他');
    expect(g.topics.at(-1)!.count).toBe(4);
  });

  it('is deterministic and puts a bridge item between its two topics', () => {
    const lib = [item('bridge', ['技术', '理财']), ...Array.from({ length: 8 }, (_, i) => item('t' + i, ['技术'])), ...Array.from({ length: 8 }, (_, i) => item('m' + i, ['理财']))];
    const g = buildGraph(lib, topics(['技术', '理财']), new Map());
    const a = layoutGraph(g), b = layoutGraph(g);
    expect(a).toEqual(b);
    const tech = a.topics[0]!, money = a.topics[1]!;
    const bridge = a.items[g.items.findIndex(i => i.id === 'bridge')]!;
    const loner = a.items[g.items.findIndex(i => i.id === 't0')]!;
    const d = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
    expect(d(bridge, money)).toBeLessThan(d(loner, money));
    expect(d(bridge, tech)).toBeLessThan(d(tech, money));
    for (const p of [...a.topics, ...a.items]) expect(p.every(Number.isFinite)).toBe(true);
  });
});
