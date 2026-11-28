import { describe, expect, it } from 'vitest';
import { HOME, LA, regionPoint } from './geo';
import { angleBetween, liftedArc, spread, toVec } from './globeGeo';

const len = (v: number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);

describe('globe geometry', () => {
  it('maps lon/lat onto the sphere (north pole up, radius kept)', () => {
    expect(toVec([0, 90], 100)[1]).toBeCloseTo(100);
    expect(len(toVec(HOME, 100))).toBeCloseTo(100);
    expect(len(toVec(LA, 100))).toBeCloseTo(100);
  });

  it('arcs start and end on the surface and rise in the middle; higher layers rise more', () => {
    const a = liftedArc(HOME, LA, 100, 0);
    expect(len(a[0]!)).toBeCloseTo(100, 3);
    expect(len(a.at(-1)!)).toBeCloseTo(100, 3);
    const mid = len(a[32]!);
    expect(mid).toBeGreaterThan(110);
    expect(len(liftedArc(HOME, LA, 100, 3)[32]!)).toBeGreaterThan(mid);
  });

  it('fan swings the middle sideways but keeps both ends in place', () => {
    const left = liftedArc(HOME, LA, 100, 0, 64, -1);
    const right = liftedArc(HOME, LA, 100, 0, 64, 1);
    const d = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
    expect(d(left[0]!, right[0]!)).toBeCloseTo(0, 5);
    expect(d(left.at(-1)!, right.at(-1)!)).toBeCloseTo(0, 5);
    expect(d(left[32]!, right[32]!)).toBeGreaterThan(15);
  });

  it('measures distance and spreads co-located nodes north–south', () => {
    expect(angleBetween(HOME, LA)).toBeGreaterThan(1.8);
    expect(spread(LA, 0, 1)).toEqual(LA);
    expect(spread(LA, 0, 3)[1]).toBeCloseTo(LA[1] - 0.9);
    expect(spread(LA, 2, 3)[1]).toBeCloseTo(LA[1] + 0.9);
  });

  it('places US-NYC at true east-coast longitude (-74° / 286°E) on the 3D sphere', () => {
    const nyc = regionPoint('US-NYC');
    const a = toVec(nyc, 100);
    const b = toVec([-74.0, 40.71], 100);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(1e-6);
    // LA → NYC is ~3,940 km (~0.62 rad), not ~1,340 km (Denver).
    expect(angleBetween(LA, nyc)).toBeGreaterThan(0.58);
  });
});
