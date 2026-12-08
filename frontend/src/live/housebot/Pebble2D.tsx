import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { PebbleSprite } from './PebbleActor';
import type { PebbleSceneProps } from './Pebble';
import { canStroll, CONVERSATION_BODIES, deliveredMore, IDLE_ACT_MS, OFFER_MS, resolvePose, RUN_IN_MS, shouldYawn, type Body, type Face, type PebblePose } from './pebbleBehavior';
import { celebrateLift, frameAt, type FrameStripSpec } from './pebbleFrames';
import { faceRects, plinthRects } from './pebblePixels';
import { RIG, type RigLayer } from './pebbleRig.generated';

export type Pebble2DProps = PebbleSceneProps & { reduced: boolean; phone: boolean; onFail: () => void };
type Mode = PebbleSceneProps['mode'];

const YAWN_KEY = 'stonehouse.ui.housebot.yawnedOn';
const FRAMES_URL = '/housebot/frames/manifest.json';
const [FW, FH] = RIG.size;
const CX = RIG.center;
const BASE = RIG.baseline;
const TOP = RIG.box.top;
const PLINTH_TOP = BASE - 12;
const STROLL = 52;
const LIFT = 120;
const HOP = 44;
/** Texture pixels per figure unit. */
const TEX = RIG.layers.body.sw / RIG.layers.body.w;
/** Clay below this line (figure units) is the backpack and strap; the roof sits above it. */
const ROOF_LINE = 176;
/** Visible world per mode, in figure units: [left, top, width, height]. */
const VIEW: Record<Mode, readonly [number, number, number, number]> = {
  stage: [CX - 215, BASE - 513, 430, 560],
  preview: [CX - 180, BASE - 440, 360, 470],
  perch: [RIG.box.left - 12, TOP - 36, RIG.box.right - RIG.box.left + 24, BASE - TOP + 43],
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));

/** Scene light by Beijing hour, as a tint over the figure. Character art, not UI tokens (design-system §1.1 exception 7). */
function tintFor(hour: number) {
  if (hour >= 6 && hour < 10) return { color: 'rgba(255, 214, 160, 0.10)', night: 0 };
  if (hour >= 10 && hour < 16) return { color: '', night: 0 };
  if (hour >= 16 && hour < 19) return { color: 'rgba(255, 140, 70, 0.16)', night: 0.3 };
  return { color: 'rgba(38, 48, 110, 0.34)', night: 1 };
}

const ROOF_FILTER: Record<string, [number, number]> = { moss: [49, 0.68], slate: [162, 0.48] };

/**
 * Recolour clay roof tiles (hue rotate + saturation, the same matrices as CSS) in a copy of `source`.
 * `where(x, y)` limits it to the roof, in the copy's pixels.
 */
function recolor(source: CanvasImageSource & { width: number; height: number }, hueDeg: number, sat: number, where: (x: number, y: number) => boolean = () => true) {
  const out = document.createElement('canvas');
  out.width = source.width; out.height = source.height;
  const ctx = out.getContext('2d');
  if (!ctx) return out;
  ctx.drawImage(source, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const a = (hueDeg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const h = [0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072];
  const s = [0.213 + 0.787 * sat, 0.715 - 0.715 * sat, 0.072 - 0.072 * sat, 0.213 - 0.213 * sat, 0.715 + 0.285 * sat, 0.072 - 0.072 * sat,
    0.213 - 0.213 * sat, 0.715 - 0.715 * sat, 0.072 + 0.928 * sat];
  const d = img.data, w = out.width;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
    // Only the clay tiles change: dark outlines and the cream chimney stay as drawn.
    if (!(r > 120 && r - b > 55 && r - g > 25)) continue;
    const p = i / 4;
    if (!where(p % w, Math.floor(p / w))) continue;
    const r1 = h[0]! * r + h[1]! * g + h[2]! * b, g1 = h[3]! * r + h[4]! * g + h[5]! * b, b1 = h[6]! * r + h[7]! * g + h[8]! * b;
    d[i] = clamp(s[0]! * r1 + s[1]! * g1 + s[2]! * b1, 0, 255);
    d[i + 1] = clamp(s[3]! * r1 + s[4]! * g1 + s[5]! * b1, 0, 255);
    d[i + 2] = clamp(s[6]! * r1 + s[7]! * g1 + s[8]! * b1, 0, 255);
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

type FrameAction = 'walk' | 'yawn' | 'stretch' | 'doze' | 'celebrate' | 'think' | 'offer' | 'listen' | 'sorry' | 'run'
  | 'read-book' | 'read-mail' | 'calc';
const ACTION_OF: Partial<Record<Body, FrameAction>> = { walk: 'walk', yawn: 'yawn', stretch: 'stretch', doze: 'doze', hop: 'celebrate',
  think: 'think', offer: 'offer', listen: 'listen', sorry: 'sorry', run: 'run', book: 'read-book', mail: 'read-mail', calc: 'calc' };
/** Listening while the owner types; reading, posting or adding up while a lookup runs. */
const TYPING_MS = 1500;
interface FrameStrip extends FrameStripSpec { image: HTMLImageElement; tinted: Record<string, HTMLCanvasElement> }
interface Particle { born: number; life: number; x: number; y: number; vx: number; vy: number; size: number; kind: 'smoke' | 'z' | 'star' }

/**
 * 小石 in 2D. Idle, holding work, being lifted and the small habits are a puppet: the art cut into layers
 * (scripts/build-pebble-rig.mjs) and moved, with the face drawn on the screen frame by frame. Walking, yawning,
 * stretching, dozing, celebrating and the conversation (thinking, looking things up with a prop, listening, handing a
 * reply over, apologising, running in with a delivery) play hand-drawn frame strips (public/housebot/frames, see
 * docs/architecture/housebot-pebble-frames.md); the page adds only the stroll, the jump height, the hop between the
 * composer and a reply, and the particles.
 * One render loop, throttled by what 小石 is doing and paused when hidden; under reduced motion each change draws one
 * still frame.
 */
export default function Pebble2D(props: Pebble2DProps) {
  const live = useRef(props);
  live.current = props;
  const [shown, setShown] = useState(false);
  const api = useRef<{ setHost: (host: HTMLElement | null, mode: Mode) => void; refresh: () => void } | null>(null);
  const events = useRef({ pokeAt: 0, completedAt: 0, yawnAt: 0, handoverAt: 0, lastInteraction: performance.now() });
  const grab = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const hit = useRef<HTMLButtonElement | null>(null);
  const previousDeliveries = useRef<number | null>(null);
  const liftApi = useRef<{ start: (x: number, y: number) => void; move: (x: number, y: number) => void; end: () => void } | null>(null);

  useEffect(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) { live.current.onFail(); return; }
    canvas.className = 'pebble-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    const phone = live.current.phone;
    let disposed = false;

    // ---------- art ----------
    const atlas = new Image();
    const parts: Partial<Record<RigLayer, HTMLCanvasElement>> = {};
    const roofs: Record<string, HTMLCanvasElement> = {};
    const plinth = document.createElement('canvas');
    const strips: Partial<Record<FrameAction, FrameStrip>> = {};
    let specs: Partial<Record<FrameAction, FrameStripSpec & { src: string }>> = {};
    const loading = new Set<FrameAction>();
    atlas.onload = () => {
      if (disposed) return;
      for (const [name, l] of Object.entries(RIG.layers) as Array<[RigLayer, (typeof RIG.layers)[RigLayer]]>) {
        const c = document.createElement('canvas');
        c.width = l.sw; c.height = l.sh;
        c.getContext('2d')?.drawImage(atlas, l.sx, 0, l.sw, l.sh, 0, 0, l.sw, l.sh);
        parts[name] = c;
      }
      roofs.clay = parts.roof!;
      for (const [key, [hue, sat]] of Object.entries(ROOF_FILTER)) roofs[key] = recolor(parts.roof!, hue, sat);
      request(true);
    };
    atlas.onerror = () => live.current.onFail();
    atlas.src = RIG.atlas;
    plinth.width = 440; plinth.height = 80;
    const pctx = plinth.getContext('2d');
    if (pctx) for (const [[x, y, w, h], color] of plinthRects(220, 20)) { pctx.fillStyle = color; pctx.fillRect(x, y, w, h); }
    // Frame strips load on first use; walking and celebrating are fetched ahead once the page settles.
    const loadStrip = (action: FrameAction) => {
      const spec = specs[action];
      if (!spec || strips[action] || loading.has(action)) return;
      loading.add(action);
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => { if (!disposed) { strips[action] = { ...spec, image, tinted: {} }; request(true); } };
      image.src = new URL(spec.src, new URL(FRAMES_URL, location.href)).href;
    };
    fetch(FRAMES_URL).then(r => (r.ok ? r.json() : null)).then((manifest: { actions?: Record<string, FrameStripSpec & { src: string }> } | null) => {
      if (disposed || !manifest?.actions) return;
      specs = manifest.actions as typeof specs;
      window.setTimeout(() => { for (const action of ['think', 'offer', 'listen', 'walk', 'celebrate'] as const) loadStrip(action); }, 2500);
    }).catch(() => { /* no frames: the puppet does everything */ });
    /** A strip with the owner's roof colour, recoloured once per colour and only above each frame's roof line. */
    const stripArt = (strip: FrameStrip, color: string) => {
      if (color === 'clay' || !ROOF_FILTER[color]) return strip.image;
      if (!strip.tinted[color]) {
        const cell = strip.image.width / strip.frames;
        const [hue, sat] = ROOF_FILTER[color]!;
        strip.tinted[color] = recolor(strip.image, hue, sat, (x, y) => y < (ROOF_LINE + (strip.head[Math.floor(x / cell)]?.[1] ?? 0)) * TEX);
      }
      return strip.tinted[color]!;
    };

    // ---------- host, size and visibility ----------
    let host: HTMLElement | null = null;
    let mode: Mode = 'stage';
    let cw = 1, ch = 1, dpr = 1;
    const resize = () => {
      if (!host) return;
      cw = Math.max(1, host.clientWidth); ch = Math.max(1, host.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      request(true);
    };
    const ro = new ResizeObserver(resize);
    let io: IntersectionObserver | null = null;
    let visible = true;
    const setHost = (next: HTMLElement | null, nextMode: Mode) => {
      if (next === host && nextMode === mode) return;
      const before = host && canvas.isConnected ? canvas.getBoundingClientRect() : null;
      if (host) ro.unobserve(host);
      io?.disconnect();
      host = next; mode = nextMode;
      if (!host) { canvas.remove(); return; }
      host.prepend(canvas);
      ro.observe(host);
      io = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; schedule(); }, { threshold: 0.01 });
      io.observe(host);
      state.x = 0; state.y = 0; walk = null;
      resize();
      const after = canvas.getBoundingClientRect();
      if (before && before.width && after.width && !live.current.reduced && typeof canvas.animate === 'function') {
        // Between the composer and a reply 小石 hops in a small arc; to a delivery that just arrived it runs.
        const running = live.current.signals?.current.settle?.kind === 'run';
        const dx = before.left - after.left, dy = before.top - after.top, sx = before.width / after.width, sy = before.height / after.height;
        const at = (k: number, lift: number) => ({ transformOrigin: 'top left', offset: k,
          transform: `translate(${dx * (1 - k)}px, ${dy * (1 - k) - lift}px) scale(${sx + (1 - sx) * k}, ${sy + (1 - sy) * k})` });
        const far = Math.hypot(dx, dy) > 40;
        canvas.animate(running ? [at(0, 0), at(1, 0)] : far ? [at(0, 0), at(0.5, 28), at(1, 0)] : [at(0, 0), at(1, 0)],
          running ? { duration: RUN_IN_MS, easing: 'linear' } : { duration: 460, easing: 'cubic-bezier(.3,.7,.3,1)' });
      }
    };
    const view = () => {
      const [vx, vy, vw, vh] = VIEW[mode];
      const scale = Math.min(cw / vw, ch / vh);
      return { scale, ox: (cw - vw * scale) / 2 - vx * scale, oy: ch - vh * scale - vy * scale };
    };

    // ---------- gaze, pointer and dragging ----------
    const pointer = { x: 0, y: 0, at: 0 };
    let watched: HTMLElement | null = null;
    const onPointer = (event: globalThis.PointerEvent) => {
      pointer.x = event.clientX; pointer.y = event.clientY; pointer.at = performance.now();
      events.current.lastInteraction = pointer.at;
      request();
    };
    const watch = () => {
      const next = mode === 'preview' ? null : host?.closest('.housebot-workspace') as HTMLElement | null;
      if (next === watched) return;
      watched?.removeEventListener('pointermove', onPointer);
      watched?.removeEventListener('pointerdown', onPointer);
      watched = next;
      watched?.addEventListener('pointermove', onPointer, { passive: true });
      watched?.addEventListener('pointerdown', onPointer, { passive: true });
    };
    const toWorld = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const { scale, ox, oy } = view();
      return { x: (clientX - rect.left - ox) / scale, y: (clientY - rect.top - oy) / scale };
    };
    const gaze = (now: number) => {
      if (mode === 'preview') return { x: 0, y: 0 };
      const signals = live.current.signals?.current;
      const recentTyping = !!signals && Date.now() - signals.typingAt < 1500;
      if (recentTyping) events.current.lastInteraction = now;
      let tx = pointer.x, ty = pointer.y, fresh = now - pointer.at < 4000;
      if (signals && (signals.focused || recentTyping)) {
        const composer = host?.closest('.housebot-home')?.querySelector('[data-assistant-composer]')?.getBoundingClientRect();
        if (composer) { tx = composer.left + Math.min(composer.width / 2, 220); ty = composer.top + composer.height / 2; fresh = true; }
      }
      if (!fresh) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      return { x: clamp((tx - (rect.left + rect.width / 2)) / 260, -1, 1), y: clamp((ty - (rect.top + rect.height * 0.35)) / 240, -1, 1) };
    };

    // ---------- state ----------
    const state = { x: 0, y: 0, vy: 0, swing: 0, swingV: 0, dragX: 0, dragY: 0, lastDragX: 0, facing: 1, gx: 0, gy: 0, tilt: 0,
      hold: 0, offer: 0, squash: 0, roof: 0, roofV: 0, lifted: false };
    let walk: { from: number; to: number; start: number; duration: number } | null = null;
    let nextStroll = performance.now() + 5000 + Math.random() * 6000;
    let nextBlink = performance.now() + 2500;
    let blinkUntil = 0;
    let body: Body = 'breathe', bodySince = performance.now();
    let particles: Particle[] = [];
    let lastSmoke = 0, lastZ = 0, lastStars = 0;
    api.current = {
      setHost: (next, nextMode) => { setHost(next, nextMode); schedule(); },
      refresh: () => request(true),
    };
    let grabOffset = { x: 0, y: 0 };
    // Development only (stripped from builds): window.__pebble.play('walk' | 'yawn' | 'stretch' | 'doze' | 'celebrate') and
    // render(action, ms). The conversation strips ('think', 'offer', …) are pinned for render() only; in use the chat drives them.
    let debugHour: number | null = null;
    let debugBody: { body: Body; since: number } | null = null;
    const BODY_OF = Object.fromEntries(Object.entries(ACTION_OF).map(([body, action]) => [action, body])) as Record<FrameAction, Body>;
    if (import.meta.env.DEV) (window as Window & { __pebble?: unknown }).__pebble = {
      play(action: FrameAction) {
        const now = performance.now();
        debugBody = null;
        debugHour = action === 'doze' ? 1 : null;
        if (action === 'walk') { const to = state.x > 0 ? -STROLL : STROLL; walk = { from: state.x, to, start: now, duration: Math.abs(to - state.x) / 40 * 1000 }; }
        if (action === 'yawn') events.current.yawnAt = now;
        if (action === 'celebrate') events.current.completedAt = now;
        if (action === 'stretch') events.current.lastInteraction = now - 45_000;
        if (action === 'doze') events.current.lastInteraction = now - 61_000;
        loadStrip(action);
        request(true);
      },
      /** Draw `action` exactly `ms` into it, synchronously, for frame-by-frame checks. */
      render(action: FrameAction, ms: number) {
        const now = performance.now(), from = now - ms;
        debugHour = action === 'doze' ? 1 : null;
        debugBody = CONVERSATION_BODIES.has(BODY_OF[action]) || action === 'listen' ? { body: BODY_OF[action], since: from } : null;
        walk = action === 'walk' ? { from: -STROLL, to: STROLL, start: from, duration: 4000 } : null;
        if (action === 'yawn') events.current.yawnAt = from;
        if (action === 'celebrate') events.current.completedAt = from;
        if (action === 'stretch') events.current.lastInteraction = from - 45_000;
        if (action === 'doze') { events.current.lastInteraction = now - 61_000; bodySince = from; body = 'doze'; }
        force = true;
        cancelAnimationFrame(raf); raf = 0;
        loop(now);
        return !!strips[action];
      },
    };
    liftApi.current = {
      start: (clientX, clientY) => {
        const p = toWorld(clientX, clientY);
        state.lifted = true; state.dragX = p.x; state.dragY = p.y; state.lastDragX = p.x;
        grabOffset = { x: p.x - (CX + state.x), y: p.y - state.y };
        walk = null;
        request(true);
      },
      move: (clientX, clientY) => { const p = toWorld(clientX, clientY); state.dragX = p.x; state.dragY = p.y; request(); },
      end: () => { state.lifted = false; request(true); },
    };

    // ---------- loop ----------
    let raf = 0, last = performance.now(), lastFrame = 0, force = false;
    function request(now = false) { if (now) force = true; schedule(); }
    function schedule() {
      const run = visible && document.visibilityState === 'visible' && !!host;
      if (run && !raf) raf = requestAnimationFrame(loop);
      if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
    }
    const onVisibility = () => schedule();
    document.addEventListener('visibilitychange', onVisibility);
    const themeWatch = new MutationObserver(() => request(true));
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    function loop(t: number) {
      raf = 0;
      const p = live.current;
      const reduced = p.reduced;
      const ev = events.current;
      watch();
      const lifting = state.lifted || state.y < -0.5;
      const signals = p.signals?.current;
      const pose = resolvePose({ now: t, sending: p.sending, running: p.running, activity: p.activity, deliveries: p.deliveries, hour: debugHour ?? p.hour,
        lastInteraction: ev.lastInteraction, pokeAt: ev.pokeAt, completedAt: ev.completedAt, yawnAt: ev.yawnAt, handoverAt: ev.handoverAt,
        lifted: lifting, walking: !!walk, phase: signals?.phase, prop: signals?.prop,
        listening: mode !== 'preview' && !!signals && Date.now() - signals.typingAt < TYPING_MS, settle: signals?.settle });
      if (debugBody) pose.body = debugBody.body;
      if (pose.body !== body) { body = pose.body; bodySince = t; }
      const busy = pose.body !== 'breathe' || pose.smoke || particles.length > 0 || t - pointer.at < 1200 || Math.abs(state.squash) > 0.002;
      const fps = reduced ? 0 : pose.body === 'doze' ? 12 : busy ? (phone ? 30 : 60) : mode === 'perch' ? 15 : phone ? 15 : 24;
      if (!force && fps && t - lastFrame < 1000 / fps - 2) { raf = requestAnimationFrame(loop); return; }
      force = false;
      const dt = reduced ? 1 : Math.min(0.05, (t - last) / 1000);
      last = t; lastFrame = t;
      step(t, dt, pose, reduced);
      draw(t, pose, reduced);
      setShown(true);
      if (!reduced) raf = requestAnimationFrame(loop);
    }

    function step(t: number, dt: number, pose: PebblePose, reduced: boolean) {
      // Strolling a few steps on the plinth now and then.
      if (!reduced && mode === 'stage' && !walk && !state.lifted && state.y >= -0.5 && t > nextStroll) {
        nextStroll = t + 9000 + Math.random() * 7000;
        if (canStroll(pose)) {
          const to = clamp((Math.random() * 2 - 1) * STROLL, -STROLL, STROLL);
          if (Math.abs(to - state.x) > 18) { walk = { from: state.x, to, start: t, duration: Math.abs(to - state.x) / 40 * 1000 }; loadStrip('walk'); }
        }
      }
      if (walk && pose.body !== 'walk' && pose.body !== 'breathe') walk = null;
      if (walk) {
        const k = clamp((t - walk.start) / walk.duration, 0, 1);
        state.x = walk.from + (walk.to - walk.from) * k;
        state.facing = walk.to < walk.from ? -1 : 1;
        if (k >= 1) { walk = null; state.facing = 1; }
      }
      // Held by the owner: follow the pointer and swing like a pendulum; let go: fall and land with a squash.
      if (state.lifted) {
        const tx = clamp(state.dragX - grabOffset.x - CX, -STROLL - 20, STROLL + 20);
        const ty = clamp(state.dragY - grabOffset.y, -LIFT, 0);
        const vx = (state.dragX - state.lastDragX) / Math.max(dt, 0.001);
        state.lastDragX = state.dragX;
        state.x = ease(state.x, tx, 22, dt); state.y = ease(state.y, ty, 22, dt);
        state.swingV += (-vx * 0.0009 - state.swing * 40) * dt - state.swingV * 4 * dt;
        state.swing = clamp(state.swing + state.swingV * dt * 8, -0.6, 0.6);
        state.vy = 0;
      } else {
        if (state.y < 0) { state.vy += 2600 * dt; state.y = Math.min(0, state.y + state.vy * dt); if (state.y === 0) { state.squash = -0.14; state.vy = 0; state.roofV += 6; } }
        state.x = clamp(state.x, -STROLL, STROLL);
        state.swingV += (-state.swing * 60) * dt - state.swingV * 6 * dt;
        state.swing += state.swingV * dt;
      }
      state.squash = ease(state.squash, pose.body === 'flinch' ? -0.08 : 0, 12, dt);
      state.roofV += (-state.roof * 160) * dt - state.roofV * 9 * dt;
      state.roof += state.roofV * dt;
      const g = reduced ? { x: 0, y: 0 } : gaze(t);
      state.gx = ease(state.gx, pose.body === 'look' ? Math.sin(t / 420) : g.x, 8, dt);
      state.gy = ease(state.gy, g.y, 8, dt);
      state.tilt = ease(state.tilt, pose.body === 'doze' ? 0.08 + Math.sin(t / 900) * 0.04 : pose.body === 'yawn' ? -0.08 : state.gx * 0.05, 6, dt);
      state.hold = ease(state.hold, pose.arms === 'hold' || pose.arms === 'offer' ? 1 : 0, 10, dt);
      state.offer = ease(state.offer, pose.arms === 'offer' ? 1 : 0, 14, dt);
      if (reduced) { state.hold = pose.folders ? 1 : 0; state.swing = 0; state.roof = 0; state.squash = 0; }
      if (!reduced && t > nextBlink) { blinkUntil = t + 140; nextBlink = t + 2800 + Math.random() * 3200; }
      if (!reduced) {
        const strip = stripFor(pose, reduced);
        const head = strip ? strip.head[frameAt(strip, t - stripStart(pose, t)).index] ?? [0, 0] : [0, 0];
        const [mx, my] = RIG.chimney;
        if (pose.smoke && t - lastSmoke > 260) { lastSmoke = t; particles.push({ kind: 'smoke', born: t, life: 1600, x: CX + state.x + (mx + head[0]! - CX) * state.facing, y: my + head[1]! + state.y, vx: (Math.random() - 0.5) * 18, vy: -55, size: 8 + Math.random() * 6 }); }
        if (pose.zzz && t - lastZ > 1500) { lastZ = t; particles.push({ kind: 'z', born: t, life: 2800, x: CX + state.x + 70, y: TOP + 60 + head[1]!, vx: 14, vy: -22, size: 3 }); }
        if (pose.stars && t - lastStars > 1000) {
          lastStars = t;
          for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; particles.push({ kind: 'star', born: t, life: 900, x: CX + state.x, y: TOP + 30 + state.y, vx: Math.cos(a) * 150, vy: -80 + Math.sin(a) * 90, size: 4 }); }
        }
        particles = particles.filter(q => t - q.born < q.life);
        for (const q of particles) { q.x += q.vx * dt; q.y += q.vy * dt; if (q.kind === 'star') q.vy += 260 * dt; }
      } else particles = [];
    }

    /** The frame strip for this pose, if it has one and 小石's hands are free. Holding work or being held stays a puppet. */
    function stripFor(pose: PebblePose, reduced: boolean): FrameStrip | undefined {
      const action = ACTION_OF[pose.body];
      if (!action || reduced || state.lifted || state.y < -0.5 || mode === 'preview') return undefined;
      if (pose.folders && !CONVERSATION_BODIES.has(pose.body)) return undefined;
      if (!strips[action]) loadStrip(action);
      return strips[action];
    }
    /** When the current action began, so its frames play from the first one. */
    const stripStart = (pose: PebblePose, t: number) => {
      const ev = events.current;
      if (debugBody) return debugBody.since;
      const settle = live.current.signals?.current.settle;
      if (settle && (pose.body === 'sorry' || pose.body === 'run')) return settle.at;
      if (settle && pose.body === 'offer') return settle.at + (settle.kind === 'run' ? RUN_IN_MS : 0);
      if (pose.body === 'hop') return ev.completedAt;
      if (pose.body === 'walk' && walk) return walk.start;
      if (pose.body === 'yawn') return ev.yawnAt;
      if (pose.body === 'stretch') return ev.lastInteraction + Math.floor((t - ev.lastInteraction) / IDLE_ACT_MS) * IDLE_ACT_MS;
      return Math.min(t, bodySince);
    };

    function layer(name: RigLayer, image?: HTMLCanvasElement, dx = 0, dy = 0) {
      const l = RIG.layers[name];
      const art = image ?? parts[name];
      if (art) ctx!.drawImage(art, l.x + dx, l.y + dy, l.w, l.h);
    }
    function around(pivot: [number, number], rotate: number, fn: () => void, dx = 0, dy = 0) {
      ctx!.save();
      ctx!.translate(pivot[0] + dx, pivot[1] + dy);
      ctx!.rotate(rotate);
      ctx!.translate(-pivot[0], -pivot[1]);
      fn();
      ctx!.restore();
    }
    /** Root transform: stroll position, jump or lift height, swing while held, facing and squash from the feet. */
    function rootTransform(rise: number) {
      const c = ctx!;
      c.translate(CX + state.x, state.y + rise);
      if (state.lifted || state.y < -0.5) { c.translate(0, BASE - 333); c.rotate(state.swing); c.translate(0, -(BASE - 333)); }
      c.translate(0, BASE);
      c.scale(state.facing * (1 + state.squash * -0.6), 1 + state.squash);
      c.translate(-CX, -BASE);
    }

    function draw(t: number, pose: PebblePose, reduced: boolean) {
      const p = live.current;
      const c = ctx!;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      if (!parts.body) return;
      const { scale, ox, oy } = view();
      hit.current?.style.setProperty('--pebble-shift', `${Math.round(state.x * scale)}px`);
      c.setTransform(scale * dpr, 0, 0, scale * dpr, ox * dpr, oy * dpr);
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = 'high';
      const perch = mode === 'perch';
      const theme = document.documentElement.dataset.theme === 'dark';
      const tint = tintFor(p.hour);

      if (mode !== 'perch') c.drawImage(plinth, CX - 220, PLINTH_TOP - 20);
      const lift = -state.y / LIFT;
      c.fillStyle = theme ? 'rgba(0,0,0,0.32)' : 'rgba(58,42,32,0.16)';
      const sw = 150 * (1 - lift * 0.5);
      for (let i = 0; i < 3; i++) c.fillRect(CX + state.x - sw / 2 + i * 12, BASE - 6 + i * 3 - (perch ? 6 : 0), sw - i * 24, 4);

      const strip = stripFor(pose, reduced);
      const breath = reduced || strip ? 0 : Math.sin(t / (pose.body === 'doze' ? 900 : 560));
      const stepPhase = pose.body === 'walk' ? t / 120 : 0;
      // A drawn strip carries its own bob and squash: the page only moves it along the plinth or up into the air.
      const bob = strip || pose.body !== 'walk' ? 0 : -Math.abs(Math.sin(stepPhase)) * 6;
      const hopAge = t - events.current.completedAt;
      const rise = reduced || pose.body !== 'hop' ? bob
        : strip ? -celebrateLift(strip, hopAge) * HOP
        : -Math.sin(Math.PI * clamp(hopAge / 900, 0, 1)) * HOP;
      const headDrop = pose.body === 'flinch' ? 10 : breath * 1.2;

      c.save();
      rootTransform(rise);
      if (strip) {
        const { index } = frameAt(strip, t - stripStart(pose, t));
        const cell = strip.image.width / strip.frames;
        c.drawImage(stripArt(strip, p.look.color), index * cell, 0, cell, strip.image.height, 0, 0, FW, FH);
        const [hx, hy] = strip.head[index] ?? [0, 0];
        const [bx, by] = strip.body[index] ?? [0, 0];
        if (p.look.accessories.includes('pin')) layer('pin', undefined, bx, by);
        if (p.look.accessories.includes('sprout')) layer('sprout', undefined, hx, hy);
      } else {
        drawPuppet(t, pose, breath, stepPhase, headDrop, tint.night);
      }
      c.restore();

      // Light: tint everything drawn so far (the paper stays untouched), then dim for the dark theme.
      c.save();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'source-atop';
      if (tint.color) { c.fillStyle = tint.color; c.fillRect(0, 0, canvas.width, canvas.height); }
      if (theme) { c.fillStyle = 'rgba(20, 18, 16, 0.18)'; c.fillRect(0, 0, canvas.width, canvas.height); }
      c.restore();

      // The puppet's face, drawn after the tint so it stays bright like a screen.
      if (!strip) {
        c.save();
        rootTransform(rise);
        const [bx2, by2] = RIG.pivots.body!;
        c.translate(bx2, by2); c.scale(1 - breath * 0.006, 1 + breath * 0.012); c.translate(-bx2, -by2);
        around(RIG.pivots.head!, state.tilt, () => {
          const resting: Face = p.look.expression === 'sleepy' ? 'sleepy' : p.look.expression === 'happy' ? 'happy' : 'smile';
          const face: Face = pose.face === 'rest' ? (t < blinkUntil && resting !== 'sleepy' ? 'blink' : resting) : pose.face;
          c.fillStyle = RIG.colors.eye;
          if (tint.night) { c.shadowColor = 'rgba(255, 228, 180, 0.8)'; c.shadowBlur = 6 * scale * dpr; }
          for (const [x, y, w, h] of faceRects(face, RIG.face.center, RIG.face.eyeGap, state.gx * state.facing, state.gy, t / 260, RIG.face.cell)) c.fillRect(x, y, w, h);
        }, 0, headDrop);
        c.restore();
      }
      drawParticles(c);
    }

    function drawPuppet(t: number, pose: PebblePose, breath: number, stepPhase: number, headDrop: number, night: number) {
      const c = ctx!;
      const p = live.current;
      const lifting = state.lifted || state.y < -0.5;
      const perch = mode === 'perch';
      // Legs: walking swing (before its strip loads), dangling when held, swinging while waiting on the perch.
      // Small angles only: past ~5° the top of the leg turns out from under the body.
      const legSwing = pose.body === 'walk' ? Math.sin(stepPhase) * 0.1
        : lifting ? Math.sin(t / 160) * 0.07
        : perch && pose.smoke ? Math.sin(t / 220) * 0.08 : 0;
      around(RIG.pivots.legL!, legSwing, () => layer('legL'), 0, pose.body === 'walk' ? Math.min(0, Math.sin(stepPhase)) * 5 : 0);
      around(RIG.pivots.legR!, -legSwing, () => layer('legR'), 0, pose.body === 'walk' ? Math.min(0, -Math.sin(stepPhase)) * 5 : 0);
      // Torso: breathing from the hips.
      const [bx, by] = RIG.pivots.body!;
      c.save();
      c.translate(bx, by);
      c.scale(1 - breath * 0.006, 1 + breath * 0.012 + (pose.body === 'stretch' ? 0.04 : 0));
      c.translate(-bx, -by);
      around(RIG.pivots.backpack!, (pose.body === 'walk' ? Math.sin(stepPhase - 0.6) * 0.05 : 0) + state.swing * -0.3 + (pose.arms === 'rummage' ? Math.sin(t / 140) * 0.04 : 0), () => layer('backpack'));
      // Holding the finished work: the whole torso comes from the holding picture (arms, folders and all) until the owner
      // opens it; it lifts a little when 小石 hands it over.
      const holding = state.hold > 0.5;
      if (holding) { c.save(); c.translate(0, state.offer * -10); layer('hold'); c.restore(); }
      else layer('body');
      if (night) {
        const [x0, y0, x1, y1] = RIG.window;
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.fillStyle = `rgba(255, 170, 80, ${0.35 * night})`;
        c.fillRect(x0, y0, x1 - x0, y1 - y0);
        c.restore();
      }
      if (p.look.accessories.includes('pin')) layer('pin');
      // Arms: hanging and swinging (the holding torso already has its own). Angles stay small (≤ 16°): beyond that
      // the cut at the shoulder shows. Positive turns the left arm outward and the right arm inward.
      if (!holding) {
        const spread = lifting ? 0.24 + Math.sin(t / 200) * 0.04 : breath * 0.025;
        const swing = pose.body === 'walk' ? Math.sin(stepPhase) * 0.12 : 0;
        const dig = pose.arms === 'rummage' ? 0.18 + Math.sin(t / 150) * 0.06 : 0;
        around(RIG.pivots.armL!, spread + swing + dig, () => layer('armL'));
        around(RIG.pivots.armR!, -spread + swing, () => layer('armR'));
      }
      // Head: gaze tilt, ducking when poked, and the roof's wobble.
      around(RIG.pivots.head!, state.tilt, () => {
        layer('head');
        around(RIG.pivots.roof!, state.roof * 0.05 + (pose.body === 'walk' ? Math.sin(stepPhase * 2) * 0.015 : 0), () => {
          layer('roof', roofs[p.look.color] ?? parts.roof);
          if (p.look.accessories.includes('sprout')) layer('sprout');
        });
      }, 0, headDrop);
      c.restore();
    }

    function drawParticles(c: CanvasRenderingContext2D) {
      const now = performance.now();
      for (const q of particles) {
        const age = (now - q.born) / q.life;
        const fade = age < 0.2 ? age / 0.2 : 1 - (age - 0.2) / 0.8;
        if (q.kind === 'smoke') {
          const s = Math.round(q.size * (0.6 + age));
          c.fillStyle = `rgba(243, 238, 228, ${0.9 * fade})`;
          c.fillRect(Math.round(q.x - s / 2), Math.round(q.y - s / 2), s, s);
          c.fillStyle = `rgba(160, 140, 120, ${0.35 * fade})`;
          c.fillRect(Math.round(q.x - s / 2), Math.round(q.y + s / 2 - 2), s, 2);
        } else if (q.kind === 'z') {
          c.fillStyle = `rgba(140, 150, 196, ${fade})`;
          const z = ['#####', '...#.', '..#..', '.#...', '#####'];
          z.forEach((row, r) => [...row].forEach((ch2, col) => { if (ch2 === '#') c.fillRect(q.x + col * q.size, q.y + r * q.size, q.size, q.size); }));
        } else {
          c.fillStyle = `rgba(255, 205, 90, ${fade})`;
          const s = q.size;
          c.fillRect(q.x - s / 2, q.y - s * 1.5, s, s * 3);
          c.fillRect(q.x - s * 1.5, q.y - s / 2, s * 3, s);
        }
      }
    }

    api.current.setHost(live.current.host, live.current.mode);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io?.disconnect();
      themeWatch.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      watched?.removeEventListener('pointermove', onPointer);
      watched?.removeEventListener('pointerdown', onPointer);
      canvas.remove();
      api.current = null;
      liftApi.current = null;
      if (import.meta.env.DEV) delete (window as Window & { __pebble?: unknown }).__pebble;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { api.current?.setHost(props.host, props.mode); }, [props.host, props.mode]);
  useEffect(() => { api.current?.refresh(); }, [props.look, props.sending, props.running, props.activity, props.hour, props.deliveries]);

  // A delivery that lands while the page is open gets a celebration; the first load never does.
  useEffect(() => {
    if (!props.ready) return;
    if (deliveredMore(previousDeliveries.current, props.deliveries)) { events.current.completedAt = performance.now(); api.current?.refresh(); }
    previousDeliveries.current = props.deliveries;
  }, [props.ready, props.deliveries]);

  // The first visit of each Beijing day starts with a yawn.
  useEffect(() => {
    if (!props.dateKey || props.reduced || props.mode === 'preview') return;
    let stored: string | null = null;
    try { stored = localStorage.getItem(YAWN_KEY); } catch { /* preference only */ }
    if (!shouldYawn(props.dateKey, stored, props.hour)) return;
    try { localStorage.setItem(YAWN_KEY, props.dateKey); } catch { /* preference only */ }
    events.current.yawnAt = performance.now() + 500;
    api.current?.refresh();
  }, [props.dateKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const { host, mode, deliveries } = props;
  if (!host) return null;
  if (!shown) return <PebbleSprite {...props} />;
  if (mode === 'preview') return null;

  const touch = () => { events.current.lastInteraction = performance.now(); };
  const onClick = () => {
    if (grab.current?.moved) return;
    touch();
    if (deliveries) {
      events.current.handoverAt = performance.now();
      api.current?.refresh();
      window.setTimeout(() => live.current.onReceive(), props.reduced ? 0 : OFFER_MS);
    } else {
      events.current.pokeAt = performance.now();
      api.current?.refresh();
    }
  };
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    touch();
    if (mode !== 'stage' || props.reduced) return;
    grab.current = { x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const g = grab.current;
    if (!g) return;
    if (!g.moved && Math.hypot(event.clientX - g.x, event.clientY - g.y) > 6) {
      g.moved = true;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer already ended */ }
      liftApi.current?.start(g.x, g.y);
    }
    if (g.moved) liftApi.current?.move(event.clientX, event.clientY);
  };
  const onPointerUp = () => {
    if (grab.current?.moved) liftApi.current?.end();
    window.setTimeout(() => { grab.current = null; }, 0);
  };
  return createPortal(<button ref={hit} type="button" className={'pebble-hit is-' + mode}
    aria-label={deliveries ? '接过小石手里的成品，' + deliveries + ' 份成品' : '戳一下小石'}
    title={props.activity === 'urgent' ? '小石有紧急提醒' : props.activity === 'dreaming' ? '小石正在夜间整理' : undefined}
    onClick={onClick} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
    />, host);
}
