import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { serveMailFrontend } from '../src/platform/mail-frontend.js';

const noStore = 'private, no-store';
const immutable = 'private, max-age=31536000, immutable';

it('serves the map renderer in an opaque frame while keeping dynamic evaluation out of the workbench', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-map-'));
  const app = Fastify();
  try {
    writeFileSync(join(dist, 'index.html'), '<title>Workbench</title>');
    writeFileSync(join(dist, 'footprint-map.html'), '<title>Map frame</title>');
    mkdirSync(join(dist, 'footprint-map'));
    writeFileSync(join(dist, 'footprint-map/frame.js'), '/* public renderer */');
    serveMailFrontend(app, dist);
    const frame = await app.inject('/footprint-map.html');
    expect(frame.body).toContain('<title>Map frame</title>');
    const policy = String(frame.headers['content-security-policy']);
    expect(policy.split(';').map(s => s.trim())).toContain('sandbox allow-scripts');
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).toContain("frame-ancestors 'self'");
    const workbench = await app.inject('/footprints');
    expect(workbench.headers['content-security-policy']).not.toContain("'unsafe-eval'");
    expect((await app.inject({ url: '/footprint-map/frame.js', headers: { origin: 'null' } })).headers['access-control-allow-origin']).toBe('*');
    expect(workbench.headers['access-control-allow-origin']).toBeUndefined();
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('installs from public static files and caches only successful manifest-listed hashed build assets', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-web-'));
  const app = Fastify();
  try {
    for (const dir of ['.vite', 'assets', 'icons', 'assets/broken-abc67890.js']) mkdirSync(join(dist, dir));
    const index = '<html><title>Stone House</title></html>';
    writeFileSync(join(dist, 'index.html'), index);
    writeFileSync(join(dist, '.vite', 'manifest.json'), JSON.stringify({
      'index.html': {
        file: 'assets/index-AbCd1234.js',
        css: ['assets/index-XY_ab987.css'],
        assets: [
          'assets/source-serif-4-latin-500-CUHe9xxf.woff2',
          'assets/apple-tv.app-DUHLTpE-.svg',
          'assets/claude-tdbpwYy-.webp',
        ],
      },
      'lazy.ts': { file: 'assets/lazy-Zzx11223.js' },
      'noto.woff2': { file: 'assets/noto-serif-sc-100-BmwpzPjQ.woff2' },
      'missing.ts': { file: 'assets/missing-abc12345.js' },
      'broken.ts': { file: 'assets/broken-abc67890.js' },
      'plain.ts': { file: 'assets/plain.js' },
    }));
    for (const file of [
      'index-AbCd1234.js', 'index-XY_ab987.css', 'lazy-Zzx11223.js',
      'source-serif-4-latin-500-CUHe9xxf.woff2', 'apple-tv.app-DUHLTpE-.svg',
      'claude-tdbpwYy-.webp', 'noto-serif-sc-100-BmwpzPjQ.woff2',
      'forged-12345678.js', 'forged-12345678.woff2', 'plain.js', 'icon-XY_ab987.png',
    ]) {
      writeFileSync(join(dist, 'assets', file), 'bundle: ' + file);
    }
    writeFileSync(join(dist, 'manifest.webmanifest'), '{"display":"standalone"}');
    writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("push", () => {});');
    for (const file of ['favicon.ico', 'icons/stone-house-icon.svg', 'icons/stone-house-favicon.svg', 'icons/stone-house-apple-180.png', 'icons/stone-house-192.png', 'icons/stone-house-maskable-512.png']) {
      writeFileSync(join(dist, file), 'brand fixture: ' + file);
    }
    serveMailFrontend(app, dist);

    for (const [path, mime] of [
      ['/manifest.webmanifest', 'application/manifest+json'],
      ['/sw.js', 'text/javascript'],
      ['/icons/stone-door-512.png', 'image/png'],
      ['/icons/stone-house-icon.svg', 'image/svg+xml'],
      ['/icons/stone-house-favicon.svg', 'image/svg+xml'],
      ['/icons/stone-house-apple-180.png', 'image/png'],
      ['/icons/stone-house-192.png', 'image/png'],
      ['/icons/stone-house-maskable-512.png', 'image/png'],
      ['/favicon.ico', 'image/x-icon'],
    ] as const) {
      const response = await app.inject(path);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain(mime);
      expect(response.headers['cache-control']).toBe(noStore);
      expect(response.body).not.toBe(index);
      if (path === '/icons/stone-door-512.png') expect(response.body).toBe('brand fixture: icons/stone-house-maskable-512.png');
    }
    for (const file of [
      'index-AbCd1234.js', 'index-XY_ab987.css', 'lazy-Zzx11223.js',
      'source-serif-4-latin-500-CUHe9xxf.woff2', 'apple-tv.app-DUHLTpE-.svg',
      'claude-tdbpwYy-.webp', 'noto-serif-sc-100-BmwpzPjQ.woff2',
    ]) {
      const response = await app.inject('/assets/' + file);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('bundle: ' + file);
      expect(response.headers['cache-control']).toBe(immutable);
      expect((await app.inject({ method: 'HEAD', url: '/assets/' + file })).headers['cache-control']).toBe(immutable);
    }
    for (const file of ['forged-12345678.js', 'forged-12345678.woff2', 'plain.js', 'icon-XY_ab987.png']) {
      const response = await app.inject('/assets/' + file);
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe(noStore);
    }
    for (const path of ['/assets/missing-abc12345.js', '/assets/broken-abc67890.js', '/assets/..%2findex.html', '/assets/foo..bar-12345678.js', '/icons/other.png', '/.vite/manifest.json', '/v1/unknown']) {
      const response = await app.inject(path);
      expect(response.statusCode).toBe(404);
      expect(response.headers['cache-control']).toBe(noStore);
    }
    for (const path of ['/', '/settings']) {
      const response = await app.inject(path);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(index);
      expect(response.headers['cache-control']).toBe(noStore);
    }
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

it.each([undefined, '{broken', 'null'])('fails closed if the Vite manifest is unavailable or invalid: %s', async manifest => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-web-'));
  const app = Fastify();
  try {
    mkdirSync(join(dist, 'assets'));
    if (manifest !== undefined) {
      mkdirSync(join(dist, '.vite'));
      writeFileSync(join(dist, '.vite', 'manifest.json'), manifest);
    }
    writeFileSync(join(dist, 'index.html'), '<html></html>');
    writeFileSync(join(dist, 'assets/bundle-aBC12345.js'), 'bundle');
    serveMailFrontend(app, dist);
    const response = await app.inject('/assets/bundle-aBC12345.js');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(noStore);
    const missing = await app.inject('/sw.js');
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['cache-control']).toBe(noStore);
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('exposes the install files before authentication on the production domain', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-web-'));
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent', CREDENTIALS_KEY: Buffer.alloc(32, 7).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: 'A'.repeat(32) }, { mail: new ProviderMailGateway(() => null) });
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)', ['owner', 'Test', 'unused', 0]);
    mkdirSync(join(dist, 'icons'));
    for (const file of ['index.html', 'manifest.webmanifest', 'sw.js', 'theme-init.js', 'icons/stone-house-maskable-512.png']) {
      writeFileSync(join(dist, file), 'test fixture');
    }
    serveMailFrontend(service.app, dist);
    const publicRequest = (url: string) => service.app.inject({ url, headers: { host: 'stonehousedesk.cn' } });
    // The login screen applies the saved theme before authentication.
    for (const path of ['/settings', '/manifest.webmanifest', '/sw.js', '/theme-init.js', '/icons/stone-door-512.png']) {
      const response = await publicRequest(path);
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe(noStore);
    }
    const unauthorized = await publicRequest('/v1/auth/session');
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers['cache-control']).toBe(noStore);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('serves static portfolio projects publicly with trailing-slash redirect, relaxed project CSP, and traversal protection', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-projects-'));
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent', CREDENTIALS_KEY: Buffer.alloc(32, 7).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: 'A'.repeat(32) }, { mail: new ProviderMailGateway(() => null) });
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)', ['owner', 'Test', 'unused', 0]);
    const spaIndex = '<html><title>Stone House SPA</title></html>';
    const projectHtml = '<html><head><script>window.ok=1;</script></head><body>CS336</body></html>';
    writeFileSync(join(dist, 'index.html'), spaIndex);
    mkdirSync(join(dist, 'projects', 'cs336-assignment1', 'figures'), { recursive: true });
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', 'index.html'), projectHtml);
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', 'cs336-data.js'), 'window.CS336={};');
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', 'cover.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', 'figures', 'no-rmsnorm.png'), Buffer.from([137, 80, 78, 71]));
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', '.secret.txt'), 'hidden');
    for (const [folder, file] of [
      ['ants-runtime', 'pyodide.asm.wasm'], ['ants-runtime', 'python_stdlib.zip'], ['ngordnet', 'words.gz'],
    ] as const) {
      const path = join(dist, 'projects', 'course-assets', folder);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, file), Buffer.from([0, 1, 2]));
    }
    writeFileSync(join(dist, 'projects', 'cs336-assignment1', 'other.zip'), 'private package');
    serveMailFrontend(service.app, dist);

    const get = (url: string) => service.app.inject({ url, headers: { host: 'stonehousedesk.cn' } });

    // Public portfolio gallery route falls through to SPA index.html
    const gallery = await get('/projects');
    expect(gallery.statusCode).toBe(200);
    expect(gallery.body).toBe(spaIndex);

    // Missing trailing slash redirects 301 to directory URL (preserving query string)
    const bare = await get('/projects/cs336-assignment1?ref=resume');
    expect(bare.statusCode).toBe(301);
    expect(bare.headers.location).toBe('/projects/cs336-assignment1/?ref=resume');

    // Static project index.html has relaxed CSP for inline scripts & Google Fonts
    const htmlRes = await get('/projects/cs336-assignment1/');
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.body).toBe(projectHtml);
    expect(htmlRes.headers['content-type']).toContain('text/html');
    expect(htmlRes.headers['cache-control']).toBe('public, max-age=300, must-revalidate');
    expect(htmlRes.headers['content-security-policy']).toContain("'unsafe-inline'");
    expect(htmlRes.headers['content-security-policy']).toContain('https://fonts.googleapis.com');

    // Static project JS, JPG, PNG assets
    const jsRes = await get('/projects/cs336-assignment1/cs336-data.js');
    expect(jsRes.statusCode).toBe(200);
    expect(jsRes.headers['content-type']).toContain('text/javascript');
    expect(jsRes.headers['cache-control']).toBe('public, max-age=86400');

    const imgRes = await get('/projects/cs336-assignment1/figures/no-rmsnorm.png');
    expect(imgRes.statusCode).toBe(200);
    expect(imgRes.headers['content-type']).toBe('image/png');

    const coverRes = await get('/projects/cs336-assignment1/cover.jpg');
    expect(coverRes.statusCode).toBe(200);
    expect(coverRes.headers['content-type']).toBe('image/jpeg');
    for (const [file, mime] of [
      ['ants-runtime/pyodide.asm.wasm', 'application/wasm'],
      ['ants-runtime/python_stdlib.zip', 'application/zip'],
      ['ngordnet/words.gz', 'application/gzip'],
    ]) {
      const runtime = await get('/projects/course-assets/' + file);
      expect(runtime.statusCode).toBe(200);
      expect(runtime.headers['content-type']).toContain(mime);
      expect([...runtime.rawPayload]).toEqual([0, 1, 2]);
    }

    // Traversal, hidden files, unknown slugs and missing assets must return 404 (not SPA fallback)
    for (const bad of [
      '/projects/nonexistent',
      '/projects/nonexistent/',
      '/projects/cs336-assignment1/missing.js',
      '/projects/cs336-assignment1/.secret.txt',
      '/projects/cs336-assignment1/other.zip',
      '/projects/cs336-assignment1/..%2f..%2findex.html',
      '/projects/..%2findex.html',
    ]) {
      const res = await get(bad);
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toBe(spaIndex);
    }

    // Workbench auth boundary remains intact
    expect((await get('/v1/auth/session')).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('serves static /housebot/* artwork and frame manifests while keeping /housebot on the SPA shell', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-housebot-'));
  const app = Fastify();
  try {
    mkdirSync(join(dist, 'housebot', 'rig'), { recursive: true });
    mkdirSync(join(dist, 'housebot', 'frames'), { recursive: true });
    const index = '<html><title>Stone House</title></html>';
    writeFileSync(join(dist, 'index.html'), index);
    writeFileSync(join(dist, 'housebot', 'house.webp'), Buffer.from([0x52, 0x49, 0x46, 0x46]));
    writeFileSync(join(dist, 'housebot', 'rig', 'atlas.webp'), Buffer.from([0x52, 0x49, 0x46, 0x46, 0x01]));
    writeFileSync(join(dist, 'housebot', 'frames', 'manifest.json'), '{"version":1}');
    writeFileSync(join(dist, 'housebot', 'evil.js'), 'alert(1)');
    serveMailFrontend(app, dist);

    const spa = await app.inject('/housebot');
    expect(spa.statusCode).toBe(200);
    expect(spa.body).toBe(index);
    expect(spa.headers['content-type']).toContain('text/html');

    const navIcon = await app.inject('/housebot/house.webp');
    expect(navIcon.statusCode).toBe(200);
    expect(navIcon.headers['content-type']).toContain('image/webp');
    expect(navIcon.headers['cache-control']).toBe(noStore);
    expect([...navIcon.rawPayload]).toEqual([0x52, 0x49, 0x46, 0x46]);

    const atlas = await app.inject('/housebot/rig/atlas.webp');
    expect(atlas.statusCode).toBe(200);
    expect(atlas.headers['content-type']).toContain('image/webp');

    const manifest = await app.inject('/housebot/frames/manifest.json');
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['content-type']).toContain('application/json');
    expect(manifest.body).toBe('{"version":1}');

    for (const bad of ['/housebot/missing.webp', '/housebot/evil.js', '/housebot/..%2findex.html', '/housebot/.hidden.webp', '/housebot/rig']) {
      const res = await app.inject(bad);
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toBe(index);
    }
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('applies the first-paint theme from a same-origin script so the workbench policy stays free of inline scripts', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-theme-'));
  const app = Fastify();
  const frontend = new URL('../../frontend/', import.meta.url);
  try {
    const page = readFileSync(new URL('index.html', frontend), 'utf8');
    const script = readFileSync(new URL('public/theme-init.js', frontend), 'utf8');
    writeFileSync(join(dist, 'index.html'), page);
    writeFileSync(join(dist, 'theme-init.js'), script);
    serveMailFrontend(app, dist);

    const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attributes, body] of scripts) {
      expect(attributes).toMatch(/\bsrc="\/[^"]+"/);
      expect(body!.trim()).toBe('');
    }
    expect(page).toContain('<script src="/theme-init.js"></script>');

    const theme = await app.inject('/theme-init.js');
    expect(theme.statusCode).toBe(200);
    expect(theme.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(theme.headers['cache-control']).toBe(noStore);
    expect(theme.body).toBe(script);
    expect(theme.body).toContain("localStorage.getItem('stonehouse.ui.appearance')");

    const shell = await app.inject('/housebot');
    expect(shell.body).toBe(page);
    const policy = String(shell.headers['content-security-policy']).split(';').map(part => part.trim());
    const scriptSrc = policy.find(part => part.startsWith('script-src '));
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(policy.find(part => part.startsWith('default-src '))).not.toContain("'unsafe-inline'");

    rmSync(join(dist, 'theme-init.js'));
    const missing = await app.inject('/theme-init.js');
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toBe(page);
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

it('serves /evals and /evals/ directly from the public stonehouse-benchmarks report and rejects unknown /evals subpaths', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'stone-house-evals-'));
  const app = Fastify();
  try {
    writeFileSync(join(dist, 'index.html'), '<html>SPA</html>');
    mkdirSync(join(dist, 'projects', 'stonehouse-benchmarks'), { recursive: true });
    const evalHtml = '<!doctype html><html><title>Stone House Benchmark</title></html>';
    writeFileSync(join(dist, 'projects', 'stonehouse-benchmarks', 'index.html'), evalHtml);
    serveMailFrontend(app, dist);

    for (const path of ['/evals', '/evals/']) {
      const res = await app.inject(path);
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe(evalHtml);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['content-security-policy']).toContain("'unsafe-inline'");
    }
    const unknown = await app.inject('/evals/secret.json');
    expect(unknown.statusCode).toBe(404);
  } finally {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  }
});
