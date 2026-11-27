import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createSky } from './sky';

function setup(motion: boolean, low = false) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 16 / 9, 1, 6000);
  camera.position.set(0, 0, 370);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const sky = createSky(scene, { low, motion, pixelRatio: 2, viewDir: new THREE.Vector3(0, 0, 1) });
  const points = scene.children.find((c): c is THREE.Points => c instanceof THREE.Points)!;
  const meteor = scene.children.find((c): c is THREE.Line => c instanceof THREE.Line)!;
  return { sky, camera, points, meteor };
}

describe('night sky', () => {
  it('has the agreed density: desktop about 3× the old field, phones half of that', () => {
    expect(setup(true).points.geometry.getAttribute('position').count).toBe(26_600);
    expect(setup(true, true).points.geometry.getAttribute('position').count).toBe(13_300);
  });

  it('mixes cool white with a few pale blue and pale gold stars, and only some bright stars twinkle', () => {
    const { points } = setup(true);
    const col = points.geometry.getAttribute('aColor');
    const tw = points.geometry.getAttribute('aTwinkle');
    const tints = new Set<string>();
    for (let i = 0; i < col.count; i++) tints.add(`${col.getX(i).toFixed(2)},${col.getZ(i).toFixed(2)}`);
    expect(tints.size).toBe(3);
    let twinkling = 0;
    for (let i = 0; i < tw.count; i++) if (tw.getX(i) > 0) twinkling++;
    expect(twinkling).toBeGreaterThan(400);
    expect(twinkling).toBeLessThan(1_000);
  });

  it('a shooting star crosses the view within the first 18 s, then waits at least 20 s', () => {
    const { sky, camera, meteor } = setup(true);
    const t0 = performance.now();
    sky.update(t0 + 18_500, camera); // starts
    sky.update(t0 + 18_900, camera); // mid-flight
    expect(meteor.visible).toBe(true);
    const p = meteor.geometry.getAttribute('position');
    expect(new THREE.Vector3(p.getX(0), p.getY(0), p.getZ(0)).length()).toBeGreaterThan(1_500); // far behind the globe
    sky.update(t0 + 19_500, camera); // done
    expect(meteor.visible).toBe(false);
    sky.update(t0 + 35_000, camera);
    expect(meteor.visible).toBe(false);
  });

  it('under reduced motion nothing moves: no twinkle, no shooting stars', () => {
    const { sky, camera, meteor, points } = setup(false);
    for (let t = 0; t < 120_000; t += 500) sky.update(performance.now() + t, camera);
    expect(meteor.visible).toBe(false);
    expect((points.material as THREE.ShaderMaterial).uniforms.uMotion!.value).toBe(0);
    sky.dispose();
  });
});
