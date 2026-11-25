/**
 * Styles extracted from the demo / acceptance pages (static inline styles moved to CSS).
 * Demo pages only render without a live session, so these load as separate chunks on demand
 * instead of growing the render-blocking stylesheet every signed-in user downloads.
 */
let loaded: Promise<unknown> | null = null;

export function loadDemoStyles() {
  loaded ??= Promise.all([
    import('./CampusPages.extracted.css'),
    import('./MessagesPage.extracted.css'),
    import('./LifeAssetsPages.extracted.css'),
    import('./HomelabPages.extracted.css'),
    import('./CollectionPortfolioPages.extracted.css'),
    import('./WorkbenchPages.extracted.css'),
    import('./SettingsPages.extracted.css'),
    import('./EmailPages.extracted.css'),
    import('../components/SearchModal.extracted.css'),
    import('../components/PageIndexDrawer.extracted.css'),
  ]);
  return loaded;
}
