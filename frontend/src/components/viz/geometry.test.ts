import { describe, expect, it } from 'vitest';
import { categorySlot, colorSlots, dayDiff, initial, monthEnd, niceTicks, packCircles, shiftDate, shiftMonth, splitAmount, stackTimeline, streamLayers, untilLabel, weekdayMon } from './geometry';

describe('viz geometry', () => {
  it('packs circles without overlap, largest in the middle, normalised to width 1', () => {
    const { bubbles, height } = packCircles([14500, 9900, 6600, 3000, 2500, 1800, 1500, 1200, 1000, 0]);
    expect(bubbles).toHaveLength(9); // zero values are dropped
    expect(bubbles[0]!.i).toBe(0);
    for (const a of bubbles) for (const b of bubbles) {
      if (a === b) continue;
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r - 1e-9);
    }
    expect(Math.min(...bubbles.map(b => b.x - b.r))).toBeCloseTo(0);
    expect(Math.max(...bubbles.map(b => b.x + b.r))).toBeCloseTo(1);
    expect(height).toBeGreaterThan(0);
    expect(packCircles([]).bubbles).toEqual([]);
  });

  it('gives every name a stable colour, avoiding collisions while slots remain', () => {
    const names = ['云存储', '音乐会员', '视频会员', 'AI 助手 Pro', '域名'];
    const a = colorSlots(names);
    const b = colorSlots([...names].reverse());
    expect([...a]).toEqual([...b]);
    expect(new Set(a.values()).size).toBe(names.length);
    expect(categorySlot('餐饮')).not.toBe(categorySlot('交通'));
  });

  it('stacks timeline icons in three rows and folds the rest into +N', () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({ item: i, date: '2026-11-25' }));
    const marks = stackTimeline(entries, () => 100, 26, 3);
    expect(marks.map(m => m.level)).toEqual([0, 1, 2]);
    expect(marks.at(-1)!.extra).toBe(2);
    const spread = stackTimeline([{ item: 'a', date: '2026-11-01' }, { item: 'b', date: '2026-11-10' }], d => dayDiff('2026-11-01', d) * 12, 26, 3);
    expect(spread.map(m => m.level)).toEqual([0, 0]);
  });

  it('stream layers are stacked and centred', () => {
    const layers = streamLayers([[1, 1], [2, 0]], 100, 0);
    expect(layers[0]![0]).toEqual([0, 50]);
    expect(layers[1]![0]).toEqual([50, 100]);
    expect(layers[0]![1]![0]).toBe(0);
  });

  it('formats and walks dates without time zones', () => {
    expect(splitAmount('¥142.00')).toEqual(['¥142', '.00']);
    expect(splitAmount('¥12.00 / 月')).toEqual(['¥12', '.00 / 月']);
    expect(splitAmount('免费')).toEqual(['免费', '']);
    expect(initial('ai 助手')).toBe('A');
    expect(shiftDate('2026-11-30', 1)).toBe('2026-12-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    expect(weekdayMon('2026-11-23')).toBe(0);
    expect(niceTicks(4200, 3)).toEqual([0, 2000, 4000, 6000]);
    expect(untilLabel(0)).toBe('今天');
    expect(untilLabel(6)).toBe('6 天后');
  });
});
