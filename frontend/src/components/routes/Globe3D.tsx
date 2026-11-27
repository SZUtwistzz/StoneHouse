/**
 * 路由与代理 globe (three.js, lazy-loaded): a satellite-textured Earth with a soft atmosphere in a field of
 * stars. Each proxy chain is a great-circle arc lifted off the surface, coloured by its quality grade; a light
 * runs along it at a speed set by the measured latency. The globe turns slowly until the owner drags it.
 *
 * Per-frame work (camera, packets, label placement) happens imperatively in the render loop; React renders
 * the container and the label elements once per data change. Read-only: nothing here changes any proxy.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import earthUrl from '../../assets/earth/earth-blue-marble-2048.jpg';
import type { LonLat } from './coast';
import type { Overview, RouteView } from './FlightMap';
import { HOME, LA, inInset, packetSeconds, regionPoint } from './geo';
import { direction, liftedArc, spread, toVec } from './globeGeo';
import { chainColor, type Grade } from './palette';

const R = 100;
const SPACE = '#04060C';
const ATMOSPHERE = '#6FA8FF';
const ALERT = '#D97757';
/** Camera rests over the North Pacific, where the Shenzhen → Los Angeles arcs bend, so both shores stay in view. */
const START: LonLat = [180, 36];
/** Idle motion: a slow sway either side of the Pacific rather than a full spin that would hide the chains half the time. */
const SWAY_DEG = 18;
const RESUME_AFTER_MS = 6000;

type Hop = RouteView['hops'][number];
export type GlobeProps = {
  routes: RouteView[];
  services: Overview['services'];
  selected: string | null;
  motion: boolean;
  quality: 'high' | 'low';
  onSelect: (key: string) => void;
  onFail: () => void;
};

function glowTexture(ring = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  if (ring) {
    g.strokeStyle = '#fff';
    g.lineWidth = 5;
    g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.stroke();
  } else {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(255,255,255,0.7)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Where every hop sits on the globe: entry cities at their region, Los Angeles landings spread a little apart. */
function placeHops(routes: RouteView[]) {
  const la = new Map<string, Hop>();
  const entry = new Map<string, Hop>();
  for (const r of routes) for (const h of r.hops) (inInset(h.regionCode) ? la : entry).set(h.nodeKey, h);
  const order = { vps: 0, airport: 1, residential: 2 } as const;
  const laList = [...la.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, 'zh'));
  const at = new Map<string, LonLat>();
  laList.forEach((h, i) => at.set(h.nodeKey, spread(LA, laList.length - 1 - i, laList.length)));
  const used = new Map<string, number>();
  for (const h of entry.values()) {
    const base = regionPoint(h.regionCode);
    const key = base.join(',');
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    at.set(h.nodeKey, [base[0] + n * 1.4, base[1] - n * 1.1]);
  }
  return { at, laList, entryList: [...entry.values()] };
}

function routePoints(route: RouteView, at: Map<string, LonLat>, layer: number, fan: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  let from: LonLat = HOME;
  for (const h of route.hops) {
    const to = at.get(h.nodeKey) ?? regionPoint(h.regionCode);
    const seg = liftedArc(from, to, R, layer, 64, fan);
    (pts.length ? seg.slice(1) : seg).forEach(v => pts.push(new THREE.Vector3(...v)));
    from = to;
  }
  return pts;
}

export default function Globe3D(props: GlobeProps) {
  const { routes, services, quality } = props;
  const host = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  const api = useRef<{ select: (key: string | null) => void } | null>(null);
  const placed = placeHops(routes);
  const alerting = new Set(services.filter(s => s.alert).map(s => s.key));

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
    camera.position.copy(startDir.clone().multiplyScalar(R * 3.7));

    // ---------- stars ----------
    const starTex = glowTexture();
    disposables.push(starTex);
    const starLayer = (count: number, size: number, opacity: number, seed: number) => {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(count * 3);
      for (let k = 0; k < count; k++) {
        const u = (((k + seed) * 0.754877666) % 1) * 2 - 1;
        const phi = ((k + seed) * 2.399963) % (Math.PI * 2);
        const rr = 1600 + (((k + seed) * 0.5698403) % 1) * 1400;
        const s = Math.sqrt(1 - u * u);
        pos.set([Math.cos(phi) * s * rr, u * rr, Math.sin(phi) * s * rr], k * 3);
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ size, map: starTex, color: '#DCE6FF', transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
      disposables.push(geo, mat);
      const pts = new THREE.Points(geo, mat);
      scene.add(pts);
      return mat;
    };
    starLayer(low ? 600 : 1500, 7, 0.55, 0);
    const twinkle = starLayer(low ? 120 : 360, 12, 0.7, 977);

    // ---------- earth ----------
    const earthGeo = new THREE.SphereGeometry(R, low ? 64 : 96, low ? 48 : 64);
    const earthMat = new THREE.MeshPhongMaterial({ color: '#ffffff', specular: new THREE.Color('#2A3F5C'), shininess: 14 });
    new THREE.TextureLoader().load(earthUrl, t => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      earthMat.map = t;
      earthMat.needsUpdate = true;
      disposables.push(t);
    });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earth);
    disposables.push(earthGeo, earthMat);
    scene.add(new THREE.AmbientLight('#ffffff', 1.35));
    const sun = new THREE.DirectionalLight('#ffffff', 0.9);
    scene.add(sun);

    // ---------- atmosphere (fresnel rim) ----------
    const atmoGeo = new THREE.SphereGeometry(R * 1.08, 64, 48);
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: { glow: { value: new THREE.Color(ATMOSPHERE) } },
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
      fragmentShader: 'uniform vec3 glow; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 4.5); gl_FragColor = vec4(glow, f * 0.55); }',
      side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    scene.add(new THREE.Mesh(atmoGeo, atmoMat));
    disposables.push(atmoGeo, atmoMat);

    // ---------- chains ----------
    const glow = glowTexture();
    const ringTex = glowTexture(true);
    disposables.push(glow, ringTex);
    type Chain = { key: string; mesh: THREE.Mesh | THREE.Line; mat: THREE.Material & { opacity: number }; curve: THREE.CatmullRomCurve3; count: number; packet: THREE.Sprite | null; period: number; down: boolean; current: boolean };
    const chains: Chain[] = [];
    const pickables: THREE.Object3D[] = [];
    routes.forEach((r, i) => {
      // Spread chains evenly from −1 to 1 across the corridor and give each its own height.
      const fan = routes.length > 1 ? (i / (routes.length - 1)) * 2 - 1 : 0;
      const pts = routePoints(r, placed.at, i, fan);
      const curve = new THREE.CatmullRomCurve3(pts);
      const color = chainColor(r.quality.grade as Grade | null, r.status);
      const down = r.status === 'down';
      let mesh: THREE.Mesh | THREE.Line;
      let mat: THREE.Material & { opacity: number };
      let count: number;
      if (down) {
        const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(160));
        mat = new THREE.LineDashedMaterial({ color, dashSize: 2.2, gapSize: 2.6, transparent: true, opacity: 0.75 });
        mesh = new THREE.Line(geo, mat);
        (mesh as THREE.Line).computeLineDistances();
        count = 161;
        disposables.push(geo);
      } else {
        const geo = new THREE.TubeGeometry(curve, Math.max(64, pts.length * 2), r.current ? 0.62 : 0.36, 6, false);
        mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92, depthWrite: false });
        mesh = new THREE.Mesh(geo, mat);
        count = geo.index?.count ?? 0;
        disposables.push(geo);
      }
      disposables.push(mat);
      mesh.userData.key = r.key;
      scene.add(mesh);
      pickables.push(mesh);
      let packet: THREE.Sprite | null = null;
      if (!down && r.latencyMs != null && motion) {
        const pm = new THREE.SpriteMaterial({ map: glow, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
        packet = new THREE.Sprite(pm);
        packet.scale.setScalar(r.current ? 5.2 : 3.8);
        scene.add(packet);
        disposables.push(pm);
      }
      chains.push({ key: r.key, mesh, mat, curve, count, packet, period: packetSeconds(r.latencyMs ?? 300), down, current: r.current });
    });

    // ---------- markers ----------
    const marker = (ll: LonLat, size: number, color = '#ffffff') => {
      const m = new THREE.SpriteMaterial({ map: glow, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const s = new THREE.Sprite(m);
      s.position.set(...toVec(ll, R * 1.004));
      s.scale.setScalar(size);
      scene.add(s);
      disposables.push(m);
      return s;
    };
    marker(HOME, 7);
    for (const [, ll] of placed.at) marker(ll, 4.2, '#EAF2FF');
    const rings: THREE.Sprite[] = [];
    for (const r of routes) for (const h of r.hops) {
      if (!alerting.has(h.serviceKey) || rings.some(x => x.userData.key === h.nodeKey)) continue;
      const m = new THREE.SpriteMaterial({ map: ringTex, color: ALERT, transparent: true, depthWrite: false });
      const s = new THREE.Sprite(m);
      s.position.set(...toVec(placed.at.get(h.nodeKey)!, R * 1.006));
      s.scale.setScalar(6);
      s.userData.key = h.nodeKey;
      scene.add(s);
      rings.push(s);
      disposables.push(m);
    }

    // ---------- bloom (desktop) ----------
    let composer: EffectComposer | null = null;
    if (!low) {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      // High threshold: only the moving lights and markers glow, not the bright clouds in the satellite image.
      const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.5, 0.45, 0.88);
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
    controls.zoomSpeed = 0.6;
    controls.minDistance = R * 1.6;
    controls.maxDistance = R * 4.6;
    // A plain scroll over the globe scrolls the page. Zoom needs ⌘/Ctrl + scroll or a trackpad pinch
    // (browsers report a pinch as a wheel event with ctrlKey); touch screens keep two-finger pinch.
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
    let selectedKey: string | null = null;
    const onStart = () => { swaying = false; window.clearTimeout(resumeTimer); };
    const onEnd = () => {
      window.clearTimeout(resumeTimer);
      if (motion && !selectedKey) resumeTimer = window.setTimeout(() => { swaying = true; }, RESUME_AFTER_MS);
    };
    controls.addEventListener('start', onStart);
    controls.addEventListener('end', onEnd);

    // ---------- labels (HTML, placed every frame) ----------
    const labels = [...el.querySelectorAll<HTMLElement>('[data-anchor]')].map(node => {
      const [lon, lat] = node.dataset.anchor!.split(',').map(Number) as [number, number];
      return { node, pos: new THREE.Vector3(...toVec([lon, lat], R * 1.01)), w: node.offsetWidth || 60, h: node.offsetHeight || 18 };
    });
    const tip = el.querySelector<HTMLElement>('[data-tip]');

    // ---------- picking ----------
    const ray = new THREE.Raycaster();
    ray.params.Line = { threshold: 1.6 };
    const mouse = new THREE.Vector2(9, 9);
    let hover: string | null = null;
    let down: { x: number; y: number } | null = null;
    const toNdc = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      mouse.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      if (tip) { tip.style.left = `${e.clientX - rect.left + 14}px`; tip.style.top = `${e.clientY - rect.top - 10}px`; }
    };
    const pick = (): string | null => {
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects([earth, ...pickables], false)[0];
      return hit && hit.object !== earth ? (hit.object.userData.key as string) : null;
    };
    const onMove = (e: PointerEvent) => {
      toNdc(e);
      hover = pick();
      canvas.style.cursor = hover ? 'pointer' : 'grab';
      if (tip) {
        const r = live.current.routes.find(x => x.key === hover);
        tip.hidden = !r;
        if (r) tip.textContent = `${r.name} · ${r.quality.score != null ? r.quality.score + ' 分' : r.statusLabel}${r.latencyLabel ? ' · ' + r.latencyLabel : ''}`;
      }
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
        toNdc(e);
        const key = pick();
        if (key) live.current.onSelect(key);
      }
      down = null;
    };
    const onLeave = () => { hover = null; if (tip) tip.hidden = true; };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);

    // ---------- fly to a chain ----------
    let fly: { from: THREE.Vector3; to: THREE.Vector3; t0: number; dist: number } | null = null;
    api.current = {
      select: (key) => {
        selectedKey = key;
        const c = chains.find(x => x.key === key);
        if (!c) { onEnd(); return; }
        swaying = false;
        window.clearTimeout(resumeTimer);
        const to = c.curve.getPointAt(0.5).normalize();
        const dist = camera.position.length();
        if (!motion) { camera.position.copy(to.multiplyScalar(dist)); controls.update(); return; }
        fly = { from: camera.position.clone().normalize(), to, t0: performance.now(), dist };
      },
    };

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
      // Keep the whole globe in frame on narrow screens.
      camera.fov = w / h < 1 ? 40 : 34;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    let visible = true;
    let raf = 0;
    let last = performance.now();
    const io = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; schedule(); }, { threshold: 0.02 });
    io.observe(el);
    const onVis = () => schedule();
    document.addEventListener('visibilitychange', onVis);
    function schedule() {
      const run = visible && document.visibilityState === 'visible';
      if (run && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
      if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    const born = performance.now();
    const order = [...routes].sort((a, b) => (a.latencyMs ?? 1e6) - (b.latencyMs ?? 1e6)).map(r => r.key);
    const tmp = new THREE.Vector3();
    function loop(now: number) {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      if (fly) {
        const k = Math.min(1, (now - fly.t0) / 900);
        const e = 1 - (1 - k) ** 3;
        tmp.copy(fly.from).lerp(fly.to, e).normalize().multiplyScalar(fly.dist);
        camera.position.copy(tmp);
        if (k >= 1) fly = null;
      }
      if (swaying && !fly) {
        // Ease the camera's longitude towards a slowly swinging target; latitude and distance stay where the owner left them.
        swayClock += dt;
        const sph = new THREE.Spherical().setFromVector3(camera.position);
        const base = new THREE.Spherical().setFromVector3(startDir);
        const target = base.theta + Math.sin(swayClock * 0.09) * SWAY_DEG * (Math.PI / 180);
        sph.theta += (target - sph.theta) * 0.02;
        camera.position.setFromSpherical(sph);
      }
      controls.update(dt);
      sun.position.copy(camera.position).add(new THREE.Vector3(R * 1.2, R * 1.6, 0));
      twinkle.opacity = motion ? 0.55 + Math.sin(t * 1.7) * 0.2 : 0.7;

      const active = hover ?? selectedKey;
      for (const c of chains) {
        // Grow once, shortest first.
        const rank = order.indexOf(c.key);
        const grow = motion ? Math.min(1, Math.max(0, (now - born - 250 - rank * 140) / 900)) : 1;
        if (c.mesh instanceof THREE.Mesh) c.mesh.geometry.setDrawRange(0, Math.floor(c.count * grow / 3) * 3);
        else c.mesh.geometry.setDrawRange(0, Math.floor(c.count * grow));
        const dim = active && active !== c.key;
        c.mat.opacity += ((dim ? 0.16 : c.down ? 0.75 : 0.92) - c.mat.opacity) * 0.15;
        if (c.packet) {
          c.packet.visible = grow >= 1;
          c.packet.position.copy(c.curve.getPointAt((t / c.period) % 1));
          (c.packet.material as THREE.SpriteMaterial).opacity = dim ? 0.15 : 1;
        }
      }
      for (const ring of rings) {
        const p = motion ? (t * 0.45) % 1 : 0;
        ring.scale.setScalar(6 + p * 7);
        (ring.material as THREE.SpriteMaterial).opacity = motion ? 0.85 * (1 - p) : 0.85;
      }

      // Labels follow their anchors and hide on the far side of the globe.
      const camDir = camera.position.clone().normalize();
      const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
      for (const l of labels) {
        const facing = l.pos.clone().normalize().dot(camDir);
        tmp.copy(l.pos).project(camera);
        // Keep labels inside the card: one that would run off the right edge flips to the left of its point.
        let x = ((tmp.x + 1) / 2) * w;
        if (x + l.w > w - 6) x = Math.max(6, x - l.w - 12);
        let y = ((1 - tmp.y) / 2) * h;
        // Nudge a label down until it no longer overlaps one already placed (Shenzhen and Hong Kong sit side by side).
        for (let guard = 0; guard < 6; guard++) {
          const hit = boxes.find(b => x < b.x + b.w && x + l.w > b.x && y < b.y + b.h && y + l.h > b.y);
          if (!hit) break;
          y = hit.y + hit.h + 1;
        }
        if (facing > 0.15) boxes.push({ x, y, w: l.w, h: l.h });
        l.node.style.transform = `translate(${x}px, ${y}px)`;
        l.node.style.opacity = facing > 0.15 ? String(Math.min(1, (facing - 0.15) * 4)) : '0';
      }
      if (composer) composer.render(); else renderer.render(scene, camera);
    }
    schedule();
    if (live.current.selected) api.current.select(live.current.selected);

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
  }, [routes, services, quality]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { api.current?.select(props.selected); }, [props.selected]);

  const laAnchor = placed.laList.length ? LA : null;
  return <div className="globe-stage" ref={host}>
    <div className="globe-labels" aria-hidden="true">
      <span className="globe-label is-home" data-anchor={HOME.join(',')}>深圳</span>
      {placed.entryList.map(h => {
        const ll = placed.at.get(h.nodeKey)!;
        return <span key={h.nodeKey} className="globe-label" data-anchor={ll.join(',')}>{h.name}</span>;
      })}
      {laAnchor && <span className="globe-label is-stack" data-anchor={laAnchor.join(',')}>
        <strong>洛杉矶</strong>
        {placed.laList.map(h => <span key={h.nodeKey}>{h.name}</span>)}
      </span>}
      <span className="globe-tip" data-tip hidden />
    </div>
  </div>;
}
