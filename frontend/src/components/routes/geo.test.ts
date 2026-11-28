import { describe, expect, it } from 'vitest';
import { CHART_RATIO, EXTENT, HOME, LA, along, bow, chartRegionPoint, greatCircle, packetSeconds, project, regionPoint } from './geo';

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

  it('places regions at true global coordinates, falling back to the country and then home', () => {
    expect(regionPoint('JP-TYO')).toEqual(regionPoint('JP'));
    expect(regionPoint('US-XYZ')).toEqual(regionPoint('US'));
    expect(regionPoint('ZZ')).toEqual(HOME);
    // New York sits on the US east coast (~74°W = 286°E), well east of Los Angeles (~118.24°W = 241.76°E).
    const nyc = regionPoint('US-NYC');
    expect(nyc[0]).toBeCloseTo(286.0, 1);
    expect(nyc[1]).toBeCloseTo(40.71, 1);
    expect(nyc[0] - LA[0]).toBeGreaterThan(40);
    expect(regionPoint('US-NY')).toEqual(nyc);
    // Europe sits at real longitudes rather than clamped to 100.5°E.
    expect(regionPoint('GB')[0]).toBeCloseTo(359.87, 1);
    expect(regionPoint('DE')[0]).toBeCloseTo(8.68, 1);
  });

  it('clamps off-Pacific cities onto the nearest 2D chart edge without moving Pacific hubs', () => {
    expect(chartRegionPoint('US-LAX')).toEqual(LA);
    expect(chartRegionPoint('SG')).toEqual(regionPoint('SG'));
    expect(chartRegionPoint('US-NYC')).toEqual([EXTENT.east - 0.5, 40.71]);
    expect(chartRegionPoint('GB')).toEqual([EXTENT.west + 0.5, 51.51]);
    expect(chartRegionPoint('DE')).toEqual([EXTENT.west + 0.5, 50.11]);
  });
});
