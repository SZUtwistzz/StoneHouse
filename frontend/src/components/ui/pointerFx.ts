import type { PointerEvent } from 'react';

/**
 * Pointer-driven light and tilt for a few hero surfaces. Each handler only writes CSS custom properties on the
 * element under the pointer (once per frame); the look itself lives in CSS. Nothing happens on touch screens or
 * when the system asks for reduced motion, so phones and keyboard users see the plain surface.
 */
let fine: MediaQueryList | null = null;
let still: MediaQueryList | null = null;
function enabled() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  fine ??= window.matchMedia('(hover: hover) and (pointer: fine)');
  still ??= window.matchMedia('(prefers-reduced-motion: reduce)');
  return fine.matches && !still.matches;
}

const frames = new WeakMap<HTMLElement, number>();
function onFrame(el: HTMLElement, paint: () => void) {
  if (frames.has(el)) return;
  frames.set(el, window.requestAnimationFrame(() => { frames.delete(el); paint(); }));
}
function clear(el: HTMLElement, names: string[]) {
  const frame = frames.get(el);
  if (frame !== undefined) window.cancelAnimationFrame(frame);
  frames.delete(el);
  names.forEach(name => el.style.removeProperty(name));
}

/** A soft light that follows the pointer: sets `--spot-x` / `--spot-y` in px (CSS draws it in `::after`). */
export function usePointerLight() {
  return {
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (!enabled()) return;
      const el = event.currentTarget;
      const { clientX, clientY } = event;
      onFrame(el, () => {
        const box = el.getBoundingClientRect();
        el.style.setProperty('--spot-x', `${clientX - box.left}px`);
        el.style.setProperty('--spot-y', `${clientY - box.top}px`);
      });
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) { clear(event.currentTarget, ['--spot-x', '--spot-y']); },
  };
}

/** A card that leans a little toward the pointer: `--tilt-x` / `--tilt-y` in degrees, at most `max` either way. */
export function useTilt(max = 3) {
  return {
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (!enabled()) return;
      const el = event.currentTarget;
      const { clientX, clientY } = event;
      onFrame(el, () => {
        const box = el.getBoundingClientRect();
        const x = (clientX - box.left) / box.width - 0.5;
        const y = (clientY - box.top) / box.height - 0.5;
        el.style.setProperty('--tilt-x', `${(-y * 2 * max).toFixed(2)}deg`);
        el.style.setProperty('--tilt-y', `${(x * 2 * max).toFixed(2)}deg`);
      });
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) { clear(event.currentTarget, ['--tilt-x', '--tilt-y']); },
  };
}
