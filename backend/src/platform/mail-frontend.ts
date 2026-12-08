import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const noStore = 'private, no-store';
const immutable = 'private, max-age=31536000, immutable';
const projectHtmlCache = 'public, max-age=300, must-revalidate';
const projectAssetCache = 'public, max-age=86400';
const buildAsset = /^assets\/(?!.*\.\.)[a-zA-Z0-9_-][a-zA-Z0-9._-]*-[a-zA-Z0-9_-]{8,}\.(js|css|woff|woff2|svg|png|webp|jpg)$/;
const safeAssetFile = /^(?!.*\.\.)[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.[a-zA-Z0-9]+$/;
const projectSlug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const projectSegment = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
// 高德地图 (足迹) loads its script, tiles and workers from 高德's own hosts; its security code stays behind the server proxy.
const AMAP = 'https://*.amap.com https://*.autonavi.com';
const spaCsp =
  `default-src 'self'; script-src 'self' ${AMAP}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${AMAP}; connect-src 'self' ${AMAP}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
// The SDK compiles its renderer at runtime. Only this credentialless, opaque document may do so.
const mapFrameCsp =
  `sandbox allow-scripts; default-src 'none'; script-src 'self' ${AMAP} 'unsafe-eval'; style-src 'self' 'unsafe-inline' ${AMAP}; img-src data: blob: ${AMAP}; connect-src ${AMAP}; worker-src blob:; frame-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'`;
const projectHtmlCsp =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

const types: Record<string, string> = {
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg',
};

const housebotTypes: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  svg: 'image/svg+xml',
  json: 'application/json; charset=utf-8',
};

const projectTypes: Record<string, string> = {
  ...types,
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

function immutableAssets(dist: string): Set<string> {
  const assets = new Set<string>();
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return assets;
    for (const entry of Object.values(manifest)) {
      if (entry === null || typeof entry !== 'object') continue;
      const record = entry as { file?: unknown; css?: unknown; assets?: unknown };
      const candidates = [
        record.file,
        ...(Array.isArray(record.css) ? record.css : []),
        ...(Array.isArray(record.assets) ? record.assets : []),
      ];
      for (const asset of candidates) {
        if (typeof asset === 'string' && buildAsset.test(asset)) assets.add(asset);
      }
    }
  } catch {
    // Older builds and incomplete manifests stay on no-store.
  }
  return assets;
}

/** Serve only the built web client and static portfolio projects. Database files live elsewhere. */
export function serveMailFrontend(app: FastifyInstance, dist: string, assistantLab = false) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const index = assistantLab ? html.replace('</head>', '<meta name="stonehouse-assistant-lab" content="1"></head>') : html;
  const bundled = immutableAssets(dist);
  const housebotRoot = resolve(dist, 'housebot');
  const projectsRoot = resolve(dist, 'projects');
  const options = { schema: { hide: true } };

  async function serveHousebotFile(reply: FastifyReply, rawSubpath: string) {
    reply.header('cache-control', noStore);
    if (!rawSubpath) return reply.callNotFound();
    const segments = rawSubpath.split('/');
    if (!segments.length || segments.some(seg => !projectSegment.test(seg))) {
      return reply.callNotFound();
    }
    const ext = segments.at(-1)!.split('.').at(-1)?.toLowerCase() ?? '';
    const mime = Object.hasOwn(housebotTypes, ext) ? housebotTypes[ext] : undefined;
    if (!mime) return reply.callNotFound();
    const targetPath = resolve(housebotRoot, ...segments);
    if (!targetPath.startsWith(housebotRoot + sep)) return reply.callNotFound();
    let bytes: Buffer;
    try {
      const info = await stat(targetPath);
      if (!info.isFile()) return reply.callNotFound();
      bytes = await readFile(targetPath);
    } catch {
      return reply.callNotFound();
    }
    return reply.type(mime).send(bytes);
  }

  async function serveFile(reply: FastifyReply, path: string, type: string) {
    reply.header('cache-control', noStore);
    let bytes: Buffer;
    try {
      bytes = await readFile(join(dist, path));
    } catch {
      return reply.callNotFound();
    }
    if (bundled.has(path)) reply.header('cache-control', immutable);
    return reply.type(type).send(bytes);
  }

  async function serveProjectFile(reply: FastifyReply, slug: string, rawSubpath: string) {
    reply.header('cache-control', noStore);
    if (!projectSlug.test(slug)) return reply.callNotFound();
    const rel = rawSubpath === '' ? 'index.html' : rawSubpath;
    const segments = rel.split('/');
    if (!segments.length || segments.some(seg => !projectSegment.test(seg))) {
      return reply.callNotFound();
    }
    const ext = segments.at(-1)!.split('.').at(-1)?.toLowerCase() ?? '';
    let mime = Object.hasOwn(projectTypes, ext) ? projectTypes[ext] : undefined;
    if (slug === 'course-assets' && segments[0] === 'ants-runtime') {
      if (ext === 'wasm') mime = 'application/wasm';
      if (ext === 'zip') mime = 'application/zip';
    }
    if (slug === 'course-assets' && segments[0] === 'ngordnet' && ext === 'gz') mime = 'application/gzip';
    if (!mime) return reply.callNotFound();

    const projectDir = resolve(projectsRoot, slug);
    const targetPath = resolve(projectDir, ...segments);
    if (!targetPath.startsWith(projectDir + sep)) return reply.callNotFound();

    let bytes: Buffer;
    try {
      const info = await stat(targetPath);
      if (!info.isFile()) return reply.callNotFound();
      bytes = await readFile(targetPath);
    } catch {
      return reply.callNotFound();
    }

    if (ext === 'html') {
      reply.header('cache-control', projectHtmlCache).header('content-security-policy', projectHtmlCsp);
    } else {
      reply.header('cache-control', projectAssetCache);
    }
    return reply.type(mime).send(bytes);
  }

  app.get('/manifest.webmanifest', options, (_req, reply) => serveFile(reply, 'manifest.webmanifest', 'application/manifest+json; charset=utf-8'));
  app.get('/sw.js', options, (_req, reply) => serveFile(reply, 'sw.js', types.js!));
  // The first-paint theme script is a same-origin file, so spaCsp keeps script-src free of 'unsafe-inline'.
  app.get('/theme-init.js', options, (_req, reply) => serveFile(reply, 'theme-init.js', types.js!));
  app.get('/footprint-map.html', options, (_req, reply) => {
    reply.header('content-security-policy', mapFrameCsp).header('x-frame-options', 'SAMEORIGIN').header('referrer-policy', 'strict-origin');
    return serveFile(reply, 'footprint-map.html', 'text/html; charset=utf-8');
  });
  for (const file of ['frame.js', 'frame.css']) {
    app.get('/footprint-map/' + file, options, (_req, reply) => {
      reply.header('access-control-allow-origin', '*');
      return serveFile(reply, 'footprint-map/' + file, file.endsWith('.js') ? types.js! : types.css!);
    });
  }
  app.get('/favicon.ico', options, (_req, reply) => serveFile(reply, 'favicon.ico', 'image/x-icon'));
  for (const file of ['stone-house-icon.svg', 'stone-house-favicon.svg', 'stone-house-apple-180.png', 'stone-house-192.png', 'stone-house-maskable-512.png']) {
    const type = file.endsWith('.svg') ? types.svg! : types.png!;
    app.get('/icons/' + file, options, (_req, reply) => serveFile(reply, 'icons/' + file, type));
  }
  // Existing installed manifests may still request the previous icon URL.
  app.get('/icons/stone-door-512.png', options, (_req, reply) => serveFile(reply, 'icons/stone-house-maskable-512.png', types.png!));
  app.get<{ Params: { file: string } }>('/assets/:file', options, (req, reply) => {
    const file = req.params.file;
    const ext = file.split('.').at(-1)!;
    if (!safeAssetFile.test(file) || !Object.hasOwn(types, ext)) {
      return reply.header('cache-control', noStore).callNotFound();
    }
    return serveFile(reply, 'assets/' + file, types[ext]!);
  });
  app.get<{ Params: { '*': string } }>('/housebot/*', options, (req, reply) =>
    serveHousebotFile(reply, req.params['*'] ?? ''),
  );
  app.get<{ Params: { slug: string } }>('/projects/:slug', options, async (req, reply) => {
    reply.header('cache-control', noStore);
    const { slug } = req.params;
    if (!projectSlug.test(slug)) return reply.callNotFound();
    const indexPath = resolve(projectsRoot, slug, 'index.html');
    if (!indexPath.startsWith(projectsRoot + sep)) return reply.callNotFound();
    try {
      const info = await stat(indexPath);
      if (!info.isFile()) return reply.callNotFound();
    } catch {
      return reply.callNotFound();
    }
    const queryIdx = req.url.indexOf('?');
    const query = queryIdx >= 0 ? req.url.slice(queryIdx) : '';
    return reply.header('cache-control', projectHtmlCache).redirect(`/projects/${slug}/${query}`, 301);
  });
  app.get<{ Params: { slug: string; '*': string } }>('/projects/:slug/*', options, (req, reply) =>
    serveProjectFile(reply, req.params.slug, req.params['*'] ?? ''),
  );
  app.get('/evals', options, (_req, reply) => serveProjectFile(reply, 'stonehouse-benchmarks', 'index.html'));
  app.get('/evals/', options, (_req, reply) => serveProjectFile(reply, 'stonehouse-benchmarks', 'index.html'));
  app.get('/*', options, (req, reply) => {
    reply.header('cache-control', noStore);
    const pathname = req.url.split('?')[0] ?? '';
    if (/^\/(v1|assets|icons|\.vite)(?:\/|$)/.test(pathname) || /^\/(projects|housebot|evals)\/.+/.test(pathname)) {
      return reply.callNotFound();
    }
    return reply.header('content-security-policy', spaCsp).type('text/html; charset=utf-8').send(index);
  });
}
