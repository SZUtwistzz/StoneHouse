import { describe, expect, it } from 'vitest';
import { CHART_RATIO, HOME, LA, along, bow, greatCircle, packetSeconds, project, regionPoint } from './geo';

describe('flight chart geometry', () => {
  it('projects the chart corners and keeps Shenzhen left of Los Angeles', () => {
    expect(project([100, 56], 1000, 400)).toEqual({ x: 0, y: 0 });
    expect(project([256, 0], 1000, 400)).toEqual({ x: 1000, y: 400 });
    expect(project(HOME, 1000, 400).x).toBeLessThan(project(LA, 1000, 400).x);
    expect(CHART_RATIO).toBeGreaterThan(2);
  });

  it('Shenzhen → Los Angeles bends north across the date line, staying in 0–360 longitudes', () => {
    const arc = greatCircle(HOME, LA);
    expect(arc[0]![0]).toBeCloseTo(HOME[0], 5);
    expect(arc.at(-1)![1]).toBeCloseTo(LA[1], 5);
    const peak = Math.max(...arc.map(p => p[1]));
    expect(peak).toBeGreaterThan(45);
    expect(peak).toBeLessThan(56);
    expect(arc.every(([lon]) => lon >= 100 && lon <= 256)).toBe(true);
    for (let i = 1; i < arc.length; i++) expect(arc[i]![0]).toBeGreaterThan(arc[i - 1]![0]); // eastward, no wrap jump
  });

  it('bow keeps both ends and pushes the middle sideways', () => {
    const line = Array.from({ length: 11 }, (_, i) => ({ x: i * 10, y: 0 }));
    const bent = bow(line, 12);
    expect(bent[0]).toEqual(line[0]);
    expect(bent.at(-1)!.x).toBeCloseTo(100);
    expect(bent.at(-1)!.y).toBeCloseTo(0);
    expect(Math.abs(bent[5]!.y)).toBeCloseTo(12);
    expect(bow(line, 0)).toBe(line);
  });

  it('walks a polyline by length and maps latency to packet speed', () => {
    expect(along([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 0.75)).toEqual({ x: 10, y: 5 });
    expect(packetSeconds(20)).toBe(1.2);
    expect(packetSeconds(300)).toBe(3);
    expect(packetSeconds(5000)).toBe(6);
  });

  it('places regions, falling back to the country and then home', () => {
    expect(regionPoint('JP-TYO')).toEqual(regionPoint('JP'));
    expect(regionPoint('US-XYZ')).toEqual(regionPoint('US'));
    expect(regionPoint('ZZ')).toEqual(HOME);
  });
});
