import { useEffect, useRef } from 'react';
import { prefersReducedMotion, type Daypart } from '../sessionTransition';

interface Props {
  daypart: Daypart;
  theme: 'light' | 'dark';
  unlocking: boolean;
  pulseCount: number;
}

interface BranchLeaf {
  t: number; // position along branch 0..1
  side: -1 | 1;
  len: number;
  wid: number;
  spread: number;
  phase: number;
}

interface BranchSpec {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  swayAmp: number;
  swaySpeed: number;
  phase: number;
  partDir: -1 | 1;
  leaves: BranchLeaf[];
}

interface MoteSpec {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  phase: number;
  alpha: number;
}

/** Deterministic graceful olive/ficus branches overhanging the sunlit skylight aperture. */
function createBranches(): BranchSpec[] {
  let seed = 29;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const makeLeaves = (count: number, scale: number): BranchLeaf[] => {
    const out: BranchLeaf[] = [];
    for (let i = 0; i < count; i++) {
      const t = 0.2 + (i / Math.max(1, count - 1)) * 0.78;
      const side: -1 | 1 = i % 2 === 0 ? 1 : -1;
      out.push({
        t,
        side,
        len: (48 + rand() * 44) * scale,
        wid: (13 + rand() * 11) * scale,
        spread: 0.48 + rand() * 0.34,
        phase: rand() * Math.PI * 2,
      });
    }
    return out;
  };

  return [
    // Primary overhanging branch sweeping gracefully from upper-right across the sunlit wall
    {
      x0: 0.96, y0: -0.04,
      cx: 0.78, cy: 0.14,
      x1: 0.56, y1: 0.36,
      swayAmp: 0.032,
      swaySpeed: 0.42,
      phase: 0.4,
      partDir: 1,
      leaves: makeLeaves(11, 1.05),
    },
    // Secondary slender sprig lower-right for layered botanical depth
    {
      x0: 1.02, y0: 0.22,
      cx: 0.86, cy: 0.34,
      x1: 0.69, y1: 0.50,
      swayAmp: 0.038,
      swaySpeed: 0.52,
      phase: 2.1,
      partDir: 1,
      leaves: makeLeaves(8, 0.86),
    },
    // Soft counter-balance canopy whisper from upper-left window edge
    {
      x0: -0.02, y0: 0.04,
      cx: 0.12, cy: 0.12,
      x1: 0.24, y1: 0.22,
      swayAmp: 0.028,
      swaySpeed: 0.36,
      phase: 3.7,
      partDir: -1,
      leaves: makeLeaves(7, 0.92),
    },
  ];
}

function createMotes(): MoteSpec[] {
  const motes: MoteSpec[] = [];
  let seed = 131;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 28; i++) {
    motes.push({
      x: 0.14 + rand() * 0.74,
      y: 0.06 + rand() * 0.86,
      r: 0.85 + rand() * 1.45,
      vx: 0.000014 + rand() * 0.00002,
      vy: -0.000014 + (rand() - 0.5) * 0.000018,
      phase: rand() * Math.PI * 2,
      alpha: 0.12 + rand() * 0.22,
    });
  }
  return motes;
}

/** Tactile offscreen limestone / Japanese washi plaster grain pattern (2-3% contrast). */
function createPlasterPattern(ctx: CanvasRenderingContext2D, isDark: boolean): CanvasPattern | null {
  const size = 160;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  let seed = isDark ? 701 : 313;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 1800; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 0.8 + rand() * 1.4;
    const bright = rand() > 0.52;
    tctx.fillStyle = isDark
      ? (bright ? 'rgba(241, 236, 228, 0.018)' : 'rgba(8, 7, 6, 0.032)')
      : (bright ? 'rgba(255, 255, 252, 0.12)' : 'rgba(54, 46, 36, 0.018)');
    tctx.fillRect(x, y, w, w);
  }
  return ctx.createPattern(tile, 'repeat');
}

function quadPoint(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, t: number) {
  const u = 1 - t;
  const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
  const y = u * u * y0 + 2 * u * t * cy + t * t * y1;
  const dx = 2 * u * (cx - x0) + 2 * t * (x1 - cx);
  const dy = 2 * u * (cy - y0) + 2 * t * (y1 - cy);
  return { x, y, angle: Math.atan2(dy, dx) };
}

/**
 * Style 1 · Dappled Sanctuary: museum-grade architectural plaster wall with real perspective-angled
 * skylight window mullions, swaying botanical olive branches, warm limestone grain, floating dust motes,
 * and an unrushed louver-opening daylight sweep when crossing into the workbench.
 */
export function DappledSunlightCanvas({ daypart, theme, unlocking, pulseCount }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    daypart,
    theme,
    unlocking,
    pulse: 0,
    openProgress: 0,
    targetX: 0,
    targetY: 0,
    curX: 0,
    curY: 0,
  });

  useEffect(() => {
    stateRef.current.daypart = daypart;
    stateRef.current.theme = theme;
    stateRef.current.unlocking = unlocking;
  }, [daypart, theme, unlocking]);

  useEffect(() => {
    if (pulseCount > 0) stateRef.current.pulse = 1;
  }, [pulseCount]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    const branches = createBranches();
    const motes = createMotes();
    const reduced = prefersReducedMotion();
    let lightGrain = createPlasterPattern(ctx, false);
    let darkGrain = createPlasterPattern(ctx, true);
    let raf = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      lightGrain = createPlasterPattern(ctx!, false);
      darkGrain = createPlasterPattern(ctx!, true);
    };
    resize();

    const onMove = (e: PointerEvent) => {
      stateRef.current.targetX = (e.clientX / Math.max(1, width) - 0.5) * 2;
      stateRef.current.targetY = (e.clientY / Math.max(1, height) - 0.5) * 2;
    };
    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', onMove, { passive: true });

    let lastTime = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const t = now / 1000;
      const st = stateRef.current;

      st.curX += (st.targetX - st.curX) * Math.min(1, dt * 3.8);
      st.curY += (st.targetY - st.curY) * Math.min(1, dt * 3.8);
      st.pulse = Math.max(0, st.pulse - dt * 1.9);

      // Unrushed, silky louver opening (~580ms smooth ease)
      const targetOpen = st.unlocking ? 1 : 0;
      st.openProgress += (targetOpen - st.openProgress) * Math.min(1, dt * 4.4);
      const open = st.openProgress * st.openProgress * (3 - 2 * st.openProgress);

      const isDark = st.theme === 'dark';
      ctx!.clearRect(0, 0, width, height);

      // 1. Calm architectural travertine / smoked plaster base
      const base = ctx!.createLinearGradient(0, 0, width, height);
      if (isDark) {
        base.addColorStop(0, st.daypart === 'dusk' ? '#2A2522' : '#262422');
        base.addColorStop(0.55, '#23211E');
        base.addColorStop(1, '#1E1C1A');
      } else {
        base.addColorStop(0, st.daypart === 'dusk' ? '#FBF7F0' : '#FAF9F5');
        base.addColorStop(0.55, '#F5F2EA');
        base.addColorStop(1, '#EFECE3');
      }
      ctx!.fillStyle = base;
      ctx!.fillRect(0, 0, width, height);

      const px = st.curX * 16;
      const py = st.curY * 11;
      const pulseWarmth = st.pulse * 0.032;

      // 2. Real perspective-angled architectural skylight aperture + soft window mullion shadows
      ctx!.save();
      ctx!.translate(width * 0.14 + px * 0.55, -height * 0.12 + py * 0.4);
      ctx!.rotate(0.36 - open * 0.06);

      const paneW = width * (0.29 + open * 0.26);
      const paneH = height * 1.38;
      const mullionGap = Math.max(12, width * 0.022) * (1 - open * 0.85);

      const sunRGB = isDark
        ? (st.daypart === 'dusk' ? [226, 152, 114] : [232, 224, 210])
        : (st.daypart === 'dusk' ? [242, 198, 162] : [255, 253, 245]);

      const sunAlpha = (isDark ? 0.055 : 0.42) + open * (isDark ? 0.06 : 0.34) + pulseWarmth;

      if ('filter' in ctx!) ctx!.filter = `blur(${Math.round(18 + open * 16)}px)`;

      // Two tall architectural window bays separated by a horizontal transom & vertical mullion
      const bays = [
        { x: width * 0.02 - open * width * 0.14, y: 0, w: paneW, h: paneH * 0.54, a: sunAlpha },
        { x: width * 0.02 - open * width * 0.14, y: paneH * 0.54 + mullionGap * 1.3, w: paneW, h: paneH * 0.52, a: sunAlpha * 0.86 },
        { x: width * 0.02 + paneW + mullionGap + open * width * 0.06, y: -height * 0.04, w: paneW * 0.82, h: paneH * 0.54, a: sunAlpha * 0.82 },
        { x: width * 0.02 + paneW + mullionGap + open * width * 0.06, y: paneH * 0.50 + mullionGap * 1.3, w: paneW * 0.82, h: paneH * 0.54, a: sunAlpha * 0.68 },
      ];

      for (const b of bays) {
        const g = ctx!.createLinearGradient(b.x, b.y, b.x + b.w * 0.8, b.y + b.h);
        g.addColorStop(0, `rgba(${sunRGB[0]}, ${sunRGB[1]}, ${sunRGB[2]}, ${b.a})`);
        g.addColorStop(0.65, `rgba(${sunRGB[0]}, ${sunRGB[1]}, ${sunRGB[2]}, ${b.a * 0.58})`);
        g.addColorStop(1, `rgba(${sunRGB[0]}, ${sunRGB[1]}, ${sunRGB[2]}, 0)`);
        ctx!.fillStyle = g;
        ctx!.fillRect(b.x, b.y, b.w, b.h);
      }
      if ('filter' in ctx!) ctx!.filter = 'none';

      // Subtle warm terracotta architectural light bounce on the sunlit wall
      const bounce = ctx!.createRadialGradient(
        width * 0.32, height * 0.52, 24,
        width * 0.32, height * 0.52, Math.max(width, height) * (0.48 + open * 0.25),
      );
      const bounceA = (isDark ? 0.075 : 0.068) + open * 0.075 + pulseWarmth;
      bounce.addColorStop(0, `rgba(217, 119, 87, ${bounceA})`);
      bounce.addColorStop(1, 'rgba(217, 119, 87, 0)');
      ctx!.fillStyle = bounce;
      ctx!.fillRect(-width * 0.4, -height * 0.2, width * 1.8, height * 1.8);
      ctx!.restore();

      // 3. Real swaying botanical olive branches & slender paired leaves (part gracefully on unlock)
      const foliageAlpha = (isDark ? 0.24 : 0.062) * (1 - open * 0.92);
      if (foliageAlpha > 0.003) {
        ctx!.save();
        if ('filter' in ctx!) ctx!.filter = `blur(${Math.round(9 + open * 14)}px)`;
        const shadowColor = isDark
          ? `rgba(8, 7, 6, ${foliageAlpha})`
          : `rgba(42, 36, 28, ${foliageAlpha})`;
        ctx!.fillStyle = shadowColor;
        ctx!.strokeStyle = shadowColor;
        ctx!.lineCap = 'round';

        for (const br of branches) {
          const breeze = reduced ? 0 : Math.sin(t * br.swaySpeed + br.phase) * br.swayAmp;
          const partShift = br.partDir * open * width * 0.22;
          const liftShift = -open * height * 0.08;

          const x0 = br.x0 * width + px * 0.9 + partShift;
          const y0 = br.y0 * height + py * 0.7 + liftShift;
          const cx = br.cx * width + px * 1.15 + breeze * width * 0.45 + partShift;
          const cy = br.cy * height + py * 0.9 + breeze * height * 0.35 + liftShift;
          const x1 = br.x1 * width + px * 1.35 + breeze * width * 0.95 + partShift;
          const y1 = br.y1 * height + py * 1.05 + breeze * height * 0.72 + liftShift;

          ctx!.lineWidth = 3.2;
          ctx!.beginPath();
          ctx!.moveTo(x0, y0);
          ctx!.quadraticCurveTo(cx, cy, x1, y1);
          ctx!.stroke();

          for (const lf of br.leaves) {
            const pt = quadPoint(x0, y0, cx, cy, x1, y1, lf.t);
            const flutter = reduced ? 0 : Math.sin(t * (br.swaySpeed * 1.9) + lf.phase) * 0.065;
            const leafAngle = pt.angle + lf.side * lf.spread + flutter;
            ctx!.save();
            ctx!.translate(pt.x, pt.y);
            ctx!.rotate(leafAngle);
            // Tapered botanical olive leaf silhouette
            ctx!.beginPath();
            ctx!.moveTo(0, 0);
            ctx!.quadraticCurveTo(lf.len * 0.45, -lf.wid, lf.len, 0);
            ctx!.quadraticCurveTo(lf.len * 0.45, lf.wid, 0, 0);
            ctx!.fill();
            ctx!.restore();
          }
        }
        ctx!.restore();
      }

      // 4. Tactile architectural limestone / washi grain overlay
      const grain = isDark ? darkGrain : lightGrain;
      if (grain) {
        ctx!.fillStyle = grain;
        ctx!.fillRect(0, 0, width, height);
      }

      // 5. Whisper-soft sun-lit dust motes (lift gently upward as the window opens)
      if (!reduced) {
        for (const m of motes) {
          m.x = (m.x + m.vx * (dt * 60) + 1) % 1;
          m.y = (m.y + (m.vy - open * 0.00055) * (dt * 60) + 1) % 1;
          const twinkle = 0.45 + 0.55 * Math.sin(t * 0.85 + m.phase);
          const a = m.alpha * twinkle * (1 - open * 0.55);
          ctx!.fillStyle = isDark
            ? `rgba(241, 232, 218, ${a * 0.7})`
            : `rgba(217, 119, 87, ${a * 0.52})`;
          ctx!.beginPath();
          ctx!.arc(m.x * width + px * 0.35, m.y * height + py * 0.25, m.r, 0, Math.PI * 2);
          ctx!.fill();
        }
      }

      if (!reduced && !document.hidden) {
        raf = window.requestAnimationFrame(draw);
      }
    };

    const onVisibility = () => {
      if (!document.hidden && !reduced && !raf) {
        lastTime = performance.now();
        raf = window.requestAnimationFrame(draw);
      } else if (document.hidden && raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    raf = window.requestAnimationFrame(draw);

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className="session-sunlight-canvas" aria-hidden="true" />;
}
