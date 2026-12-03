// Apply the last appearance before first paint (login screen included). Mirrors components/theme.ts.
// Loaded as a same-origin classic script so the production policy never needs 'unsafe-inline'.
(function () {
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function apply() {
    var choice = null;
    try { choice = localStorage.getItem('stonehouse.ui.appearance'); } catch (e) {}
    root.dataset.theme = choice === 'light' || choice === 'dark' ? choice : (media && media.matches ? 'dark' : 'light');
  }
  apply();
  if (media && media.addEventListener) media.addEventListener('change', apply);
})();

// Start the session check while the app bundle is still downloading; api.tsx adopts this response
// for its first session read. The public portfolio never checks a session.
(function () {
  if (!window.fetch || /^\/projects\/?$/.test(location.pathname)) return;
  var early = fetch('/v1/auth/session', { credentials: 'same-origin', cache: 'no-store' });
  early.catch(function () {});
  window.stonehouseSession = early;
})();
