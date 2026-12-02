import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Side = 'bottom' | 'top' | 'right' | 'left';
type Tip = { text: string; anchor: HTMLElement; warm: boolean };

const DELAY = 350;
/** Moving from one labelled control to the next within this window shows the next label at once. */
const WARM_MS = 400;
const GAP = 6;
const EDGE = 8;

/**
 * Draws the label of whichever `[data-tooltip]` element is under the mouse or has keyboard focus, as one
 * fixed ink chip on top of the page. Living outside every scroller, it is never cut by a panel's overflow,
 * and it is placed against the viewport: under the anchor, flipped above near the bottom, nudged back in at
 * the sides. Desktop pointers only (touch has no hover); anchors keep their own accessible names.
 * Mounted once by the app shell; listens with passive pointer/focus/scroll listeners (no key handling).
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const chip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!window.matchMedia?.('(hover: hover)').matches) return;
    let timer: number | undefined;
    let current: HTMLElement | null = null;
    let shownAt = 0;
    let visible = false;

    const hide = () => {
      window.clearTimeout(timer);
      if (visible) shownAt = Date.now();
      visible = false;
      setTip(null);
    };
    const target = (el: HTMLElement | null) => {
      if (el === current) return;
      current = el;
      window.clearTimeout(timer);
      const warm = visible || Date.now() - shownAt < WARM_MS;
      if (!el) { hide(); return; }
      if (visible) setTip(null);
      timer = window.setTimeout(() => {
        const text = el.dataset.tooltip;
        if (!text || !el.isConnected) return;
        visible = true;
        setTip({ text, anchor: el, warm });
      }, warm ? 0 : DELAY);
    };
    const anchorOf = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>('[data-tooltip]') : null;

    const over = (event: PointerEvent) => { if (event.pointerType === 'mouse') target(anchorOf(event.target)); };
    const leaveWindow = (event: PointerEvent) => { if (!event.relatedTarget) { current = null; hide(); } };
    // A press acts on the control; its label steps aside until the mouse moves on to something else.
    const press = () => hide();
    const focus = (event: FocusEvent) => {
      const el = event.target instanceof Element && event.target.matches(':focus-visible') ? anchorOf(event.target) : null;
      target(el);
    };
    const blur = () => { current = null; hide(); };
    const away = () => { current = null; hide(); };

    document.addEventListener('pointerover', over, { passive: true });
    document.addEventListener('pointerout', leaveWindow, { passive: true });
    document.addEventListener('pointerdown', press, { passive: true, capture: true });
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', blur);
    window.addEventListener('scroll', away, { passive: true, capture: true });
    window.addEventListener('resize', away, { passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', leaveWindow);
      document.removeEventListener('pointerdown', press, { capture: true });
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', blur);
      window.removeEventListener('scroll', away, { capture: true });
      window.removeEventListener('resize', away);
    };
  }, []);

  useLayoutEffect(() => {
    const el = chip.current;
    if (!el || !tip) return;
    const r = tip.anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    let side: Side = tip.anchor.dataset.tooltipSide === 'right' ? 'right' : 'bottom';
    let x: number, y: number;
    if (side === 'right') {
      x = r.right + GAP + 2;
      if (x + w > vw - EDGE) { side = 'left'; x = r.left - GAP - 2 - w; }
      y = r.top + r.height / 2 - h / 2;
    } else {
      y = r.bottom + GAP;
      if (y + h > vh - EDGE && r.top - GAP - h >= EDGE) { side = 'top'; y = r.top - GAP - h; }
      x = r.left + r.width / 2 - w / 2;
    }
    x = Math.min(Math.max(EDGE, x), vw - EDGE - w);
    y = Math.min(Math.max(EDGE, y), vh - EDGE - h);
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    el.dataset.side = side;
  }, [tip]);

  if (!tip) return null;
  return createPortal(<div ref={chip} className={'ui-tip' + (tip.warm ? ' is-warm' : '')} aria-hidden="true">{tip.text}</div>, document.body);
}
