import React from 'react';
import ReactDOM from 'react-dom/client';
// D1: self-hosted serif. Latin Source Serif 4 everywhere; Noto Serif SC only where the system has
// no Songti SC (Windows / Android), loaded as a separate chunk so Apple devices never pay for it.
import '@fontsource/source-serif-4/latin-400.css';
import '@fontsource/source-serif-4/latin-500.css';
import '@fontsource/source-serif-4/latin-600.css';
import './styles/tokens.css';
import './styles/global.css';
import './styles/ui.css';
import { App } from './App';
import { MotionRoot } from './components/ui/motion';
import { prefetchRouteChunk } from './routeChunks';

if (typeof navigator !== 'undefined' && !/Mac|iPhone|iPad|iPod/.test(navigator.userAgent)) void import('./styles/serif-cjk');
prefetchRouteChunk(window.location.pathname);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MotionRoot>
      <App />
    </MotionRoot>
  </React.StrictMode>
);
