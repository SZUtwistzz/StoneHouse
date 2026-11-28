/**
 * 足迹 · 一生 globe (three.js, lazy): every city you've been to is a warm light,
 * every trip an arc from home; upcoming trips are dashed. A first visit plays
 * once: the camera turns to the city, a light falls and lands with a ripple.
 * Clicking a trip flies down towards it before the page swaps in the trip map.
 * Built from the 路由 globe's pieces (sky, Blue Marble texture, arc maths).
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import earthUrl from '../../assets/earth/earth-blue-marble-2048.jpg';
import { direction, liftedArc, toVec } from '../routes/globeGeo';
import { createSky } from '../routes/sky';

const R = 100;
const SPACE = '#04060C';
const ATMOSPHERE = '#8FB4FF';
const CITY = '#FFE2A8';
const ARC = '#F2C46D';
const ARC_TRAIN = '#E9B48A';
const UPCOMING = '#A7C7FF';
const START: [number, number] = [116, 28];
const REST = R * 3.1;
const SWAY_DEG = 10;
const RESUME_AFTER_MS = 6000;

export type GlobeCity = { id: string; name: string; center: [number, number]; days: number; isHome: boolean };
export type GlobeArc = { id: string; tripId: string; from: [number, number]; to: [number, number]; mode: 'flight' | 'train' | 'unknown'; upcoming: boolean };
export type GlobeMoment = { key: string; label: string; detail: string; center: [number, number] | null };

export interface LifeGlobeProps {
  cities: GlobeCity[];
  arcs: GlobeArc[];
  moments: GlobeMoment[];
  diveTo: [number, number] | null;
  motion: boolean;
  quality: 'high' | 'low';
  onPickTrip: (tripId: string) => void;
  onPickCity: (cityId: string) => void;
  onCaption: (moment: GlobeMoment | null) => void;
  onMomentsDone: (keys: string[]) => void;
  onDove: () => void;
  onFail: () => void;
}

function glowTexture(ring = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  if (ring) {
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    g.beginPath(); g.arc(32, 32, 28, 0, Math.PI * 2); g.stroke();
  } else {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.22, 'rgba(255,255,255,0.75)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const same = (a: [number, number] | null, b: [number, number]) => !!a && Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;

export default function LifeGlobe(props: LifeGlobeProps) {
  const { cities, arcs, quality } = props;
  const host = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  const api = useRef<{ dive: (to: [number, number] | null) => void } | null>(null);
  const labelled = [...cities].sort((a, b) => Number(b.isHome) - Number(a.isHome) || b.days - a.days).slice(0, 14);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: quality === 'high', powerPreference: 'high-performance' });
    } catch {
      live.current.onFail();
      return;
    }
    const low = quality === 'low';
    const motion = live.current.motion;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, low ? 1.5 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = 'globe-canvas';
    el.prepend(renderer.domElement);
    const canvas = renderer.domElement;
    const disposables: Array<{ dispose: () => void }> = [renderer];

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(SPACE);
    const camera = new THREE.PerspectiveCamera(34, 1, 1, 6000);
    const startDir = new THREE.Vector3(...direction(START));
    camera.position.copy(startDir.clone().multiplyScalar(REST));

    const sky = createSky(scene, { low, motion, pixelRatio: renderer.getPixelRatio(), viewDir: startDir });
    disposables.push(sky);

    // ---------- earth + atmosphere ----------
    const earthGeo = new THREE.SphereGeometry(R, low ? 64 : 96, low ? 48 : 64);
    const earthMat = new THREE.MeshPhongMaterial({ color: new THREE.Color('#0D2238'), specular: new THREE.Color('#2A3F5C'), shininess: 14 });
    let textureAt = 0;
    new THREE.TextureLoader().load(earthUrl, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      earthMat.map = t;
      earthMat.color.set('#000000');
      earthMat.needsUpdate = true;
      textureAt = performance.now();
      disposables.push(t);
    });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earth);
    disposables.push(earthGeo, earthMat);
    scene.add(new THREE.AmbientLight('#ffffff', 1.2));
    const sun = new THREE.DirectionalLight('#ffffff', 0.9);
    scene.add(sun);
    const atmoGeo = new THREE.SphereGeometry(R * 1.08, 64, 48);
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: { glow: { value: new THREE.Color(ATMOSPHERE) } },
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
      fragmentShader: 'uniform vec3 glow; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 4.5); gl_FragColor = vec4(glow, f * 0.55); }',
      side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    scene.add(new THREE.Mesh(atmoGeo, atmoMat));
    disposables.push(atmoGeo, atmoMat);

    const glow = glowTexture();
    const ringTex = glowTexture(true);
    disposables.push(glow, ringTex);
    const pickables: THREE.Object3D[] = [];

    // ---------- trip arcs ----------
    type ArcMesh = { tripId: string; mesh: THREE.Mesh | null; dots: THREE.Sprite[]; mat: THREE.Material & { opacity: number }; count: number; base: number };
    const arcMeshes: ArcMesh[] = [];
    arcs.forEach((a, i) => {
      const pts = liftedArc(a.from, a.to, R, a.mode === 'train' ? 0 : 1 + (i % 3), 96).map((v) => new THREE.Vector3(...v));
      const curve = new THREE.CatmullRomCurve3(pts);
      if (a.upcoming) {
        // Not travelled yet: a dotted line of small lights instead of a solid arc.
        const mat = new THREE.SpriteMaterial({ map: glow, color: UPCOMING, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
        const n = Math.max(14, Math.round(curve.getLength() / 4));
        const dots = Array.from({ length: n + 1 }, (_, k) => {
          const dot = new THREE.Sprite(mat);
          dot.position.copy(curve.getPointAt(k / n));
          dot.scale.setScalar(1.8);
          dot.userData.trip = a.tripId;
          scene.add(dot);
          pickables.push(dot);
          return dot;
        });
        disposables.push(mat);
        arcMeshes.push({ tripId: a.tripId, mesh: null, dots, mat, count: dots.length, base: 0.9 });
        return;
      }
      const geo = new THREE.TubeGeometry(curve, 128, 0.34, 6, false);
      const mat = new THREE.MeshBasicMaterial({ color: a.mode === 'train' ? ARC_TRAIN : ARC, transparent: true, opacity: 0.85, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      disposables.push(geo, mat);
      mesh.userData.trip = a.tripId;
      scene.add(mesh);
      pickables.push(mesh);
      arcMeshes.push({ tripId: a.tripId, mesh, dots: [], mat, count: geo.index?.count ?? 0, base: 0.85 });
    });

    // ---------- cities ----------
    type CityLight = { city: GlobeCity; sprite: THREE.Sprite; mat: THREE.SpriteMaterial; size: number };
    const lights: CityLight[] = cities.map((c) => {
      const mat = new THREE.SpriteMaterial({ map: glow, color: c.isHome ? '#FFFFFF' : CITY, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(...toVec(c.center, R * 1.004));
      const size = c.isHome ? 8 : Math.min(7.5, 3.6 + Math.log2(1 + c.days) * 1.1);
      sprite.scale.setScalar(size);
      sprite.userData.city = c.id;
      scene.add(sprite);
      pickables.push(sprite);
      disposables.push(mat);
      return { city: c, sprite, mat, size };
    });

    // ---------- bloom ----------
    let composer: EffectComposer | null = null;
    if (!low) {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.55, 0.45, 0.86);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      disposables.push(composer, bloom);
    }

    // ---------- controls ----------
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.rotateSpeed = 0.45;
    controls.minDistance = R * 1.45;
    controls.maxDistance = R * 5.2;
    controls.enableZoom = matchMedia('(pointer: coarse)').matches;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const d = camera.position.length() * Math.exp(e.deltaY * 0.0025);
      camera.position.setLength(Math.min(controls.maxDistance, Math.max(controls.minDistance, d)));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    let swaying = motion;
    let swayClock = 0;
    let resumeTimer = 0;
    const onStart = () => { swaying = false; window.clearTimeout(resumeTimer); };
    const onEnd = () => {
      window.clearTimeout(resumeTimer);
      if (motion) resumeTimer = window.setTimeout(() => { if (!fly && !show) swaying = true; }, RESUME_AFTER_MS);
    };
    controls.addEventListener('start', onStart);
    controls.addEventListener('end', onEnd);

    // ---------- labels ----------
    const labels = [...el.querySelectorAll<HTMLElement>('[data-anchor]')].map((node) => {
      const [lon, lat] = node.dataset.anchor!.split(',').map(Number) as [number, number];
      return { node, ll: [lon, lat] as [number, number], pos: new THREE.Vector3(...toVec([lon, lat], R * 1.01)), w: node.offsetWidth || 40, h: node.offsetHeight || 16 };
    });
    const tip = el.querySelector<HTMLElement>('[data-tip]');

    // ---------- picking ----------
    const ray = new THREE.Raycaster();
    ray.params.Line = { threshold: 1.6 };
    const mouse = new THREE.Vector2(9, 9);
    let hoverTrip: string | null = null;
    let down: { x: number; y: number } | null = null;
    const toNdc = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      mouse.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      if (tip) { tip.style.left = `${e.clientX - rect.left + 14}px`; tip.style.top = `${e.clientY - rect.top - 10}px`; }
    };
    const pick = () => {
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects([earth, ...pickables], false)[0];
      if (!hit || hit.object === earth) return null;
      return { trip: hit.object.userData.trip as string | undefined, city: hit.object.userData.city as string | undefined };
    };
    const onMove = (e: PointerEvent) => {
      toNdc(e);
      const p = pick();
      hoverTrip = p?.trip ?? null;
      canvas.style.cursor = p ? 'pointer' : 'grab';
      if (tip) {
        const city = p?.city ? live.current.cities.find((c) => c.id === p.city) : null;
        tip.hidden = !city;
        if (city) tip.textContent = city.isHome ? `${city.name} · 常驻` : `${city.name} · ${city.days} 天`;
      }
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
        toNdc(e);
        const p = pick();
        if (p?.trip) live.current.onPickTrip(p.trip);
        else if (p?.city) live.current.onPickCity(p.city);
      }
      down = null;
    };
    const onLeave = () => { hoverTrip = null; if (tip) tip.hidden = true; };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);

    // ---------- flights of the camera ----------
    let fly: { from: THREE.Vector3; to: THREE.Vector3; d0: number; d1: number; t0: number; ms: number; done?: () => void } | null = null;
    const flyTo = (ll: [number, number] | null, dist: number, ms: number, done?: () => void) => {
      swaying = false;
      const to = ll ? new THREE.Vector3(...direction([ll[0], ll[1] - 3])).normalize() : camera.position.clone().normalize();
      // No animation when motion is reduced or the globe isn't on screen (its loop is paused).
      if (!motion || !raf) { camera.position.copy(to.multiplyScalar(dist)); controls.update(); done?.(); return; }
      fly = { from: camera.position.clone().normalize(), to, d0: camera.position.length(), d1: dist, t0: performance.now(), ms, done };
    };
    api.current = {
      dive: (to) => {
        if (to) flyTo(to, R * 1.55, 1000, () => live.current.onDove());
        else flyTo(null, REST, 900, onEnd);
      },
    };

    // ---------- first-visit moments ----------
    const moments = live.current.moments.filter((m) => m.center);
    const drop = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: '#FFFFFF', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    const ripple = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTex, color: CITY, transparent: true, depthWrite: false }));
    drop.visible = ripple.visible = false;
    scene.add(drop, ripple);
    disposables.push(drop.material, ripple.material);
    let show: { i: number; phase: 'fly' | 'fall' | 'ripple' | 'hold'; t0: number } | null = null;
    const hidden = new Set(moments.map((m) => m.center!.join(',')));
    for (const l of lights) if ([...hidden].some((h) => same(l.city.center, h.split(',').map(Number) as [number, number]))) l.sprite.visible = false;
    const startMoment = (i: number) => {
      const m = moments[i];
      if (!m) {
        show = null;
        live.current.onCaption(null);
        live.current.onMomentsDone(live.current.moments.map((x) => x.key));
        onEnd();
        return;
      }
      show = { i, phase: 'fly', t0: performance.now() };
      flyTo(m.center, R * 2.3, 1100, () => { if (show) { show.phase = 'fall'; show.t0 = performance.now(); } });
    };
    if (moments.length && !motion) {
      for (const l of lights) l.sprite.visible = true;
      live.current.onCaption(moments[0]!);
    }

    const onLost = (e: Event) => { e.preventDefault(); live.current.onFail(); };
    canvas.addEventListener('webglcontextlost', onLost);

    // ---------- size & visibility ----------
    let w = 1, h = 1;
    const resize = () => {
      w = el.clientWidth || 1;
      h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      composer?.setSize(w, h);
      camera.aspect = w / h;
      camera.fov = w / h < 1 ? 40 : 34;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    let visible = true;
    let raf = 0;
    let last = performance.now();
    let started = false;
    const io = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; schedule(); }, { threshold: 0.2 });
    io.observe(el);
    const onVis = () => schedule();
    document.addEventListener('visibilitychange', onVis);
    function schedule() {
      const run = visible && document.visibilityState === 'visible';
      if (run && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
      if (!run && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        // A flight can't finish while paused: land it now so whatever waits on it (a trip opening) still happens.
        if (fly) { camera.position.copy(fly.to.clone().multiplyScalar(fly.d1)); const done = fly.done; fly = null; done?.(); }
      }
      // The first-visit moment waits until the globe is actually on screen.
      if (run && !started && moments.length && motion) { started = true; window.setTimeout(() => startMoment(0), 600); }
    }

    const born = performance.now();
    const tmp = new THREE.Vector3();
    function loop(now: number) {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (fly) {
        const k = Math.min(1, (now - fly.t0) / fly.ms);
        const e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
        tmp.copy(fly.from).lerp(fly.to, e).normalize().multiplyScalar(fly.d0 + (fly.d1 - fly.d0) * e);
        camera.position.copy(tmp);
        if (k >= 1) { const done = fly.done; fly = null; done?.(); }
      }
      if (swaying && !fly) {
        swayClock += dt;
        const sph = new THREE.Spherical().setFromVector3(camera.position);
        const base = new THREE.Spherical().setFromVector3(startDir);
        const target = base.theta + Math.sin(swayClock * 0.08) * SWAY_DEG * (Math.PI / 180);
        sph.theta += (target - sph.theta) * 0.02;
        camera.position.setFromSpherical(sph);
      }
      controls.update(dt);
      sun.position.copy(camera.position).add(new THREE.Vector3(R * 1.2, R * 1.6, 0));
      sky.update(now, camera);
      if (textureAt) {
        const k = motion ? Math.min(1, (now - textureAt) / 600) : 1;
        earthMat.color.setScalar(k);
        if (k >= 1) textureAt = 0;
      }
      for (const [i, a] of arcMeshes.entries()) {
        const grow = motion ? Math.min(1, Math.max(0, (now - born - 300 - i * 160) / 1000)) : 1;
        if (a.mesh) a.mesh.geometry.setDrawRange(0, Math.floor((a.count * grow) / 3) * 3);
        a.dots.forEach((d, k) => { d.visible = k < a.count * grow; });
        const dim = hoverTrip && hoverTrip !== a.tripId;
        a.mat.opacity += ((dim ? 0.18 : hoverTrip === a.tripId ? 1 : a.base) - a.mat.opacity) * 0.15;
      }
      if (show && show.phase !== 'fly') {
        const m = moments[show.i]!;
        const surface = new THREE.Vector3(...toVec(m.center!, R * 1.004));
        const k = (now - show.t0) / 1000;
        if (show.phase === 'fall') {
          const f = Math.min(1, k / 0.75);
          drop.visible = true;
          drop.position.copy(surface).multiplyScalar(1 + 0.6 * (1 - f * f));
          drop.scale.setScalar(4 + 6 * (1 - f));
          if (f >= 1) {
            drop.visible = false;
            for (const l of lights) if (same(l.city.center, m.center!)) l.sprite.visible = true;
            live.current.onCaption(m);
            show = { i: show.i, phase: 'ripple', t0: now };
          }
        } else if (show.phase === 'ripple') {
          const f = Math.min(1, k / 1.6);
          ripple.visible = true;
          ripple.position.copy(surface);
          ripple.scale.setScalar(4 + f * 26);
          (ripple.material as THREE.SpriteMaterial).opacity = 0.9 * (1 - f);
          if (f >= 1) { ripple.visible = false; show = { i: show.i, phase: 'hold', t0: now }; }
        } else if (k > 1.4) {
          startMoment(show.i + 1);
        }
      }
      const camDir = camera.position.clone().normalize();
      for (const l of lights) {
        const facing = l.sprite.position.clone().normalize().dot(camDir);
        l.mat.opacity = facing > 0 ? 1 : 0.15;
      }
      const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
      for (const lb of labels) {
        const facing = lb.pos.clone().normalize().dot(camDir);
        tmp.copy(lb.pos).project(camera);
        let x = ((tmp.x + 1) / 2) * w + 8;
        if (x + lb.w > w - 6) x = Math.max(6, x - lb.w - 16);
        let y = ((1 - tmp.y) / 2) * h - lb.h / 2;
        // Neighbouring cities (Shenzhen and Hong Kong) stack instead of overlapping; home is placed first.
        for (let guard = 0; guard < 6; guard++) {
          const hit = boxes.find((b) => x < b.x + b.w && x + lb.w > b.x && y < b.y + b.h && y + lb.h > b.y);
          if (!hit) break;
          y = hit.y + hit.h + 1;
        }
        if (facing > 0.2) boxes.push({ x, y, w: lb.w, h: lb.h });
        const hiddenNow = show != null && moments.slice(show.i).some((m) => same(m.center, lb.ll)) && show.phase !== 'ripple' && show.phase !== 'hold';
        lb.node.style.transform = `translate(${x}px, ${y}px)`;
        lb.node.style.opacity = facing > 0.2 && !hiddenNow ? String(Math.min(1, (facing - 0.2) * 4)) : '0';
      }
      if (composer) composer.render(); else renderer.render(scene, camera);
    }
    schedule();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.clearTimeout(resumeTimer);
      controls.removeEventListener('start', onStart);
      controls.removeEventListener('end', onEnd);
      controls.dispose();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('wheel', onWheel);
      for (const d of disposables) d.dispose();
      canvas.remove();
      api.current = null;
    };
  }, [cities, arcs, quality]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fly down to a trip, or back out to space once it closes (not on first render).
  const dove = useRef(false);
  useEffect(() => {
    if (!props.diveTo && !dove.current) return;
    dove.current = !!props.diveTo;
    api.current?.dive(props.diveTo);
  }, [props.diveTo]);

  return <div className="globe-stage fp-globe-stage" ref={host}>
    <div className="globe-labels" aria-hidden="true">
      {labelled.map((c) => <span key={c.id} className={'globe-label' + (c.isHome ? ' is-home' : '')} data-anchor={c.center.join(',')}>{c.name}</span>)}
      <span className="globe-tip" data-tip hidden />
    </div>
  </div>;
}
