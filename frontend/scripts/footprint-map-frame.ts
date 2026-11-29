import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

const html = fileURLToPath(new URL('../public/footprint-map.html', import.meta.url));
const entry = fileURLToPath(new URL('../src/components/footprints/map-frame-entry.tsx', import.meta.url));

// A self-contained classic script keeps the opaque frame independent of the app's session,
// shared module graph and Vite's development client. Only these two files need anonymous CORS.
export function footprintMapFrame(): Plugin {
  const compile = () => build({
    entryPoints: [entry], outfile: 'frame.js', bundle: true, format: 'iife', platform: 'browser',
    target: 'es2022', jsx: 'automatic', minify: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  let bundle: ReturnType<typeof compile> | undefined;
  function serve(server: ViteDevServer | PreviewServer) {
    if ('watcher' in server) server.watcher.on('change', () => { bundle = undefined; });
    server.middlewares.use(async (req, res, next) => {
      const path = req.url?.split('?')[0];
      if (path !== '/footprint-map.html' && path !== '/footprint-map/frame.js' && path !== '/footprint-map/frame.css') return next();
      try {
        res.setHeader('Cache-Control', 'no-store');
        if (path === '/footprint-map.html') {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Content-Security-Policy', "sandbox allow-scripts; frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
          res.end(await readFile(html));
        } else {
          const result = await (bundle ??= compile());
          const file = result.outputFiles.find(f => basename(f.path) === basename(path))!;
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css');
          res.end(file.contents);
        }
      } catch (error) { bundle = undefined; next(error); }
    });
  }
  return {
    name: 'stone-house-footprint-map-frame',
    configureServer: serve,
    configurePreviewServer: serve,
    async generateBundle() {
      for (const file of (await compile()).outputFiles) {
        this.emitFile({ type: 'asset', fileName: 'footprint-map/' + basename(file.path), source: file.contents });
      }
    },
  };
}
