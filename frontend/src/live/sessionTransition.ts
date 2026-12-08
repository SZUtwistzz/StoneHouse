import { createContext, useContext } from 'react';
import { toBeijingParts } from '../utils/dateTime';

export type Daypart = 'morning' | 'day' | 'dusk' | 'night';
export type EntryMode = 'none' | 'fresh-login' | 'restored';

export interface EntryTransitionState {
  mode: EntryMode;
  id: number;
}

export const EntryTransitionContext = createContext<EntryTransitionState>({
  mode: 'none',
  id: 0,
});

export function useEntryTransition() {
  return useContext(EntryTransitionContext);
}

export function getBeijingDaypart(date = new Date()): Daypart {
  const parts = toBeijingParts(date.toISOString());
  const hour = parts?.hour ?? date.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'day';
  if (hour >= 18 && hour < 22) return 'dusk';
  return 'night';
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
