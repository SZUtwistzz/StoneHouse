import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, LazyMotion, MotionConfig, type Transition, type Variants } from 'motion/react';

const loadFeatures = () => import('./motionFeatures').then(mod => mod.default);

/**
 * One spring for every floating surface: settles in ≈200 ms with no visible overshoot,
 * so panels feel quick and quiet rather than bouncy. Leaving is a short fade, never a spring.
 */
export const SPRING: Transition = { type: 'spring', stiffness: 520, damping: 42, mass: 1 };
/** Slightly softer, for bottom drawers released by a drag. */
export const SPRING_DRAWER: Transition = { type: 'spring', stiffness: 420, damping: 36, mass: 1 };
const LEAVE: Transition = { duration: 0.12, ease: [0.4, 0, 1, 1] };

/** Menus and pop-overs anchored under (or above) their trigger. */
export const popBelow: Variants = {
  hidden: { opacity: 0, y: -4, scale: 0.98 },
  shown: { opacity: 1, y: 0, scale: 1, transition: SPRING },
  gone: { opacity: 0, y: -4, scale: 0.98, transition: LEAVE },
};
export const popAbove: Variants = {
  hidden: { opacity: 0, y: 4, scale: 0.98 },
  shown: { opacity: 1, y: 0, scale: 1, transition: SPRING },
  gone: { opacity: 0, y: 4, scale: 0.98, transition: LEAVE },
};

/** Centred dialog on desktop. */
export const sheetCentered: Variants = {
  hidden: { opacity: 0, y: 8, scale: 0.985 },
  shown: { opacity: 1, y: 0, scale: 1, transition: SPRING },
  gone: { opacity: 0, y: 6, scale: 0.985, transition: LEAVE },
};
/** ⌘K palette: drops a few pixels from above, where the eye already is, and settles without overshoot. */
export const palette: Variants = {
  hidden: { opacity: 0, y: -10, scale: 0.98 },
  shown: { opacity: 1, y: 0, scale: 1, transition: SPRING },
  gone: { opacity: 0, y: -6, scale: 0.985, transition: LEAVE },
};
/** Sheet docked to the right edge on desktop (the page stays visible beside it). */
export const sheetSide: Variants = {
  hidden: { opacity: 0, x: 32 },
  shown: { opacity: 1, x: 0, transition: SPRING },
  gone: { opacity: 0, x: 24, transition: LEAVE },
};
/** Drawer from the start edge (a conversation list on phones). */
export const sheetStart: Variants = {
  hidden: { x: '-100%' },
  shown: { x: 0, transition: SPRING_DRAWER },
  gone: { x: '-100%', transition: { duration: 0.2, ease: [0.4, 0, 1, 1] } },
};
/** Bottom sheet on phones. */
export const sheetBottom: Variants = {
  hidden: { y: '100%' },
  shown: { y: 0, transition: SPRING_DRAWER },
  gone: { y: '100%', transition: { duration: 0.2, ease: [0.4, 0, 1, 1] } },
};
/**
 * A list row that was ticked off (or brought back): it fades out sliding a few pixels toward the end, then the rows
 * below glide up on the shared spring (give them `layout="position"`). No height animation, so focus rings are never clipped.
 */
export const rowShift: Variants = {
  hidden: { opacity: 0, x: -6 },
  shown: { opacity: 1, x: 0, transition: SPRING },
  gone: { opacity: 0, x: 10, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } },
};
export const fade: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.18, ease: 'easeOut' } },
  gone: { opacity: 0, transition: LEAVE },
};

/** Spread onto an `m.*` element to run the hidden → shown → gone cycle. */
export const PRESENCE = { initial: 'hidden', animate: 'shown', exit: 'gone' } as const;

/** Lets floating children finish their leave animation before they unmount. */
export const Presence = AnimatePresence;

/** Same breakpoint as the phone layout in ui.css. */
export const PHONE_QUERY = '(max-width: 899px)';

export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const sync = () => setMatch(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return match;
}

/**
 * Animation features for one floating surface. Each animated component carries its own scope so it also
 * animates when rendered outside the app root (tests, isolated pages); nested scopes share the same features.
 */
export function MotionScope({ children }: { children: ReactNode }) {
  return <LazyMotion features={loadFeatures}>{children}</LazyMotion>;
}

/** App root: loads the small animation feature set and honours the system "reduce motion" setting. */
export function MotionRoot({ children }: { children: ReactNode }) {
  return <LazyMotion features={loadFeatures} strict>
    <MotionConfig reducedMotion="user">{children}</MotionConfig>
  </LazyMotion>;
}
