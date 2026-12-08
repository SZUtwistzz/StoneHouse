import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import type { PreviewServer, ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { footprintMapFrame } from './scripts/footprint-map-frame';

const PUBLIC_PROJECTS_DIR = fileURLToPath(new URL('./public/projects', import.meta.url));
const PROJECT_BARE_PATH = /^\/projects\/([a-z0-9][a-z0-9-]{0,63})(\?.*)?$/;
const PROJECT_INDEX_PATH = /^\/projects\/([a-z0-9][a-z0-9-]{0,63})\/(?:index\.html)?(\?.*)?$/;
const EVALS_INDEX_PATH = /^\/evals\/?(?:index\.html)?(\?.*)?$/;

function serveStaticProjects(server: ViteDevServer | PreviewServer) {
  server.middlewares.use((req, res, next) => {
    const url = req.url ?? '';
    if (EVALS_INDEX_PATH.test(url)) {
      const evalsIndex = join(PUBLIC_PROJECTS_DIR, 'stonehouse-benchmarks', 'index.html');
      if (existsSync(evalsIndex)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(readFileSync(evalsIndex));
        return;
      }
    }
    const bare = PROJECT_BARE_PATH.exec(url);
    if (bare && existsSync(join(PUBLIC_PROJECTS_DIR, bare[1], 'index.html'))) {
      res.statusCode = 301;
      res.setHeader('Location', `/projects/${bare[1]}/${bare[2] ?? ''}`);
      res.end();
      return;
    }
    const indexMatch = PROJECT_INDEX_PATH.exec(url);
    if (indexMatch) {
      const indexPath = join(PUBLIC_PROJECTS_DIR, indexMatch[1], 'index.html');
      if (existsSync(indexPath)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(readFileSync(indexPath));
        return;
      }
    }
    next();
  });
}

// Lazy-load the backend only for dev/preview, keeping Node and SQLite out of the browser bundle.
async function serveWorkbench(server: ViteDevServer | PreviewServer) {
  if (server.config.mode === 'test' || process.env.VITEST) return;
  const pluginUrl = new URL('../backend/scripts/vite-workbench.mjs', import.meta.url);
  const { mountWorkbench } = await import(/* @vite-ignore */ pluginUrl.href);
  await mountWorkbench(server);
}

// Libraries that change only on dependency upgrades ship as one long-cached chunk, so an app-only
// release re-downloads just the app code. Only list packages the first screen loads in full:
// anything listed here becomes part of the first download. lucide-react and motion stay out
// because their page icons and animation features load lazily with the pages that use them.
// Keep it one chunk: the integration check's module loader creates a second React when two
// startup chunks import a third at once.
const VENDOR_PACKAGES = new Set([
  'react', 'react-dom', 'scheduler', 'react-router', 'react-router-dom', 'cookie', 'set-cookie-parser',
  '@base-ui', '@floating-ui',
]);
const PACKAGE = /\/node_modules\/((@[^/]+)\/[^/]+|[^/]+)\//;
function vendorChunk(id: string) {
  const [, name = '', scope = ''] = PACKAGE.exec(id) ?? [];
  return VENDOR_PACKAGES.has(name) || VENDOR_PACKAGES.has(scope) ? 'vendor' : undefined;
}

export default defineConfig({
  plugins: [
    react(),
    footprintMapFrame(),
    {
      name: 'stone-house-static-projects',
      configureServer: serveStaticProjects,
      configurePreviewServer: serveStaticProjects,
    },
    { name: 'stone-house-local-api', configureServer: serveWorkbench, configurePreviewServer: serveWorkbench },
  ],
  build: {
    manifest: true,
    // Subscription brand logos stay separate hashed files, fetched only when a matching subscription is on screen.
    assetsInlineLimit: (file: string) => (file.includes('/assets/brands/') ? false : undefined),
    rollupOptions: { output: { manualChunks: vendorChunk } },
  },
  server: { host: '127.0.0.1', port: 5173 },
  test: { environment: 'jsdom', setupFiles: ['./src/test/setup.ts'], globals: true },
});
