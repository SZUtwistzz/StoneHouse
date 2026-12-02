/**
 * Appearance outside the signed-in workspace. The server setting stays the source of truth; this
 * local mirror (`stonehouse.ui.appearance`) only lets the login screen render in the last theme.
 * public/theme-init.js (loaded from index.html) runs the same resolution before the bundle loads, so there is no light flash.
 */
export const APPEARANCE_KEY = 'stonehouse.ui.appearance';
export type AppearanceChoice = 'light' | 'dark' | 'system';

export function resolveTheme(choice: string | null | undefined): 'light' | 'dark' {
  if (choice === 'light' || choice === 'dark') return choice;
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function rememberAppearance(choice: string) {
  try { localStorage.setItem(APPEARANCE_KEY, choice); } catch { /* storage unavailable: login falls back to the system theme */ }
}

/** Re-apply the remembered choice (used when the workspace unmounts, e.g. after signing out). */
export function applyStoredTheme() {
  let stored: string | null = null;
  try { stored = localStorage.getItem(APPEARANCE_KEY); } catch { /* ignore */ }
  document.documentElement.dataset.theme = resolveTheme(stored);
}
