/**
 * Night sky behind the globe: a layered star field with a little colour (mostly cool white, a few pale blue
 * or pale gold), slow twinkling on some of the brighter stars, a faint Milky Way band, and now and then a
 * shooting star in the upper part of the view. Everything sits far behind the Earth, so the globe hides it.
 * Under reduced motion the sky is drawn once and stays still: no twinkling, no shooting stars.
 */
import * as THREE from 'three';

/** Deterministic pseudo-random in [0, 1) so the sky looks the same on every visit. */
function rand(seed: number) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const COOL = new THREE.Color('#EEF3FF');
const BLUE = new THREE.Color('#BFD4FF');
const GOLD = new THREE.Color('#FFE3B3');
/**
 * The camera only ever sees a small slice of the sky (≈2% of the sphere), so counts are set for what lands
 * on screen: about 300–400 stars around the globe on desktop, half that on phones.
 */
const COUNTS = { high: { faint: 16_000, bright: 1_600, band: 9_000 }, low: { faint: 8_000, bright: 800, band: 4_500 } };

const STAR_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aBright;
  attribute float aTwinkle;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uMotion;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float tw = 1.0 - aTwinkle * uMotion * (0.5 + 0.5 * sin(uTime * (0.6 + fract(aPhase * 7.0) * 1.4) + aPhase * 6.2831));
    vColor = aColor;
    vAlpha = aBright * tw;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale;
    gl_Position = projectionMatrix * mv;
  }
`;
const STAR_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float core = smoothstep(0.5, 0.0, d);
    float a = vAlpha * core * core;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

type Star = { pos: THREE.Vector3; size: number; bright: number; twinkle: number; color: THREE.Color };

function onSphere(seed: number, rMin: number, rMax: number): THREE.Vector3 {
  const u = rand(seed) * 2 - 1;
  const phi = rand(seed + 0.5) * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  const r = rMin + rand(seed + 0.25) * (rMax - rMin);
  return new THREE.Vector3(Math.cos(phi) * s * r, u * r, Math.sin(phi) * s * r);
}

/** A point near the band: a random direction pulled towards the band plane with a soft fall-off. */
function nearBand(seed: number, r: number, normal: THREE.Vector3): THREE.Vector3 {
  const v = onSphere(seed, 1, 1);
  const off = v.dot(normal);
  const keep = (rand(seed + 0.9) - 0.5) * 0.28; // band half-width
  v.addScaledVector(normal, keep - off).normalize();
  return v.multiplyScalar(r * (0.9 + rand(seed + 0.3) * 0.25));
}

function pickColor(seed: number): THREE.Color {
  const k = rand(seed);
  return k < 0.1 ? BLUE : k < 0.17 ? GOLD : COOL;
}

export interface Sky {
  update: (now: number, camera: THREE.PerspectiveCamera) => void;
  dispose: () => void;
}

export function createSky(scene: THREE.Scene, opts: { low: boolean; motion: boolean; pixelRatio: number; viewDir: THREE.Vector3 }): Sky {
  const { low, motion } = opts;
  // Tilt the Milky Way so it runs diagonally through the default view, behind the globe.
  const bandNormal = new THREE.Vector3().crossVectors(opts.viewDir, new THREE.Vector3(0.45, 1, 0.2)).normalize();
  const count = low ? COUNTS.low : COUNTS.high;
  const disposables: Array<{ dispose: () => void }> = [];

  // ---------- stars: faint field, brighter stars, and a denser haze of tiny stars along the band ----------
  const stars: Star[] = [];
  for (let i = 0; i < count.faint; i++) {
    stars.push({ pos: onSphere(i + 1, 1700, 3000), size: 1.6 + rand(i + 0.7) * 1.4, bright: 0.35 + rand(i + 0.11) * 0.45, twinkle: 0, color: pickColor(i + 0.2) });
  }
  for (let i = 0; i < count.bright; i++) {
    const s = 100_000 + i;
    stars.push({ pos: onSphere(s, 1700, 2800), size: 3 + rand(s + 0.7) * 3, bright: 0.7 + rand(s + 0.11) * 0.3, twinkle: rand(s + 0.4) < 0.45 ? 0.35 + rand(s + 0.6) * 0.4 : 0, color: pickColor(s + 0.2) });
  }
  for (let i = 0; i < count.band; i++) {
    const s = 200_000 + i;
    stars.push({ pos: nearBand(s, 2600, bandNormal), size: 1.2 + rand(s + 0.7) * 1.2, bright: 0.22 + rand(s + 0.11) * 0.33, twinkle: 0, color: rand(s) < 0.3 ? BLUE : COOL });
  }
  const n = stars.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const size = new Float32Array(n), br = new Float32Array(n), tw = new Float32Array(n), ph = new Float32Array(n);
  stars.forEach((s, i) => {
    pos.set([s.pos.x, s.pos.y, s.pos.z], i * 3);
    col.set([s.color.r, s.color.g, s.color.b], i * 3);
    size[i] = s.size; br[i] = s.bright; tw[i] = s.twinkle; ph[i] = rand(i + 0.33);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aBright', new THREE.BufferAttribute(br, 1));
  geo.setAttribute('aTwinkle', new THREE.BufferAttribute(tw, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
  const starMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uMotion: { value: motion ? 1 : 0 }, uScale: { value: opts.pixelRatio } },
    vertexShader: STAR_VERTEX, fragmentShader: STAR_FRAGMENT,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  scene.add(new THREE.Points(geo, starMat));
  disposables.push(geo, starMat);

  // ---------- Milky Way glow: a very faint band painted on the inside of a large sphere ----------
  const glowGeo = new THREE.SphereGeometry(3400, 48, 32);
  const glowMat = new THREE.ShaderMaterial({
    uniforms: { uNormal: { value: bandNormal } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform vec3 uNormal; varying vec3 vDir;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      void main(){
        float d = dot(vDir, uNormal);
        float bandGlow = exp(-pow(d / 0.16, 2.0));
        float lumps = 0.75 + 0.25 * sin(vDir.x * 9.0 + vDir.z * 7.0) * sin(vDir.y * 11.0);
        float a = bandGlow * lumps * 0.07 + h(floor(vDir * 300.0)) * 0.004;
        gl_FragColor = vec4(vec3(0.78, 0.84, 1.0) * a, a);
      }`,
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  scene.add(new THREE.Mesh(glowGeo, glowMat));
  disposables.push(glowGeo, glowMat);

  // ---------- shooting stars: one at a time, every 20–40 s, in the upper part of the view ----------
  const meteorGeo = new THREE.BufferGeometry();
  const meteorPos = new Float32Array(6);
  meteorGeo.setAttribute('position', new THREE.BufferAttribute(meteorPos, 3));
  // Head bright, tail black: with additive blending the tail fades into the sky.
  meteorGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array([0.95, 0.97, 1, 0, 0, 0]), 3));
  const meteorMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const meteor = new THREE.Line(meteorGeo, meteorMat);
  meteor.visible = false;
  meteor.frustumCulled = false;
  scene.add(meteor);
  disposables.push(meteorGeo, meteorMat);
  let next = performance.now() + 8000 + Math.random() * 10_000;
  let flight: { t0: number; from: THREE.Vector2; dir: THREE.Vector2 } | null = null;
  const DURATION = 900;
  const ndc = new THREE.Vector3();
  const toWorld = (x: number, y: number, camera: THREE.PerspectiveCamera, out: THREE.Vector3) => {
    // Unproject a screen point and push it far behind the globe, so the Earth still covers it where they overlap.
    ndc.set(x, y, 0.5).unproject(camera).sub(camera.position).normalize();
    return out.copy(camera.position).addScaledVector(ndc, 2200);
  };
  const head = new THREE.Vector3(), tail = new THREE.Vector3();

  return {
    update(now, camera) {
      starMat.uniforms.uTime.value = now / 1000;
      if (!motion) return;
      if (!flight && now >= next) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const from = new THREE.Vector2(side * (0.35 + Math.random() * 0.5), 0.45 + Math.random() * 0.45);
        const angle = (Math.PI / 180) * (20 + Math.random() * 25);
        flight = { t0: now, from, dir: new THREE.Vector2(-side * Math.cos(angle), -Math.sin(angle)).multiplyScalar(0.45) };
      }
      if (!flight) return;
      const k = (now - flight.t0) / DURATION;
      if (k >= 1) {
        meteor.visible = false;
        flight = null;
        next = now + 20_000 + Math.random() * 20_000;
        return;
      }
      const ease = 1 - (1 - k) ** 2;
      const hx = flight.from.x + flight.dir.x * ease, hy = flight.from.y + flight.dir.y * ease;
      const trail = 0.12 * Math.sin(Math.PI * Math.min(1, k * 1.2)); // the tail grows, then shrinks away
      toWorld(hx, hy, camera, head);
      toWorld(hx - (flight.dir.x / 0.45) * trail, hy - (flight.dir.y / 0.45) * trail, camera, tail);
      meteorPos.set([head.x, head.y, head.z, tail.x, tail.y, tail.z]);
      meteorGeo.attributes.position!.needsUpdate = true;
      meteorMat.opacity = Math.sin(Math.PI * k);
      meteor.visible = true;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
