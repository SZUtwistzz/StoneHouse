import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

/** Vite dev/preview and Fastify share a single HTTP server (including SSE and cookies). */
export async function mountWorkbench(server) {
  // Map keys and other local secrets (never committed) for the simulated workbench.
  const env = fileURLToPath(new URL('../.env.local', import.meta.url));
  try { process.loadEnvFile(env); } catch { /* no local env file */ }
  const { createLocalWorkbench } = await tsImport('./local-workbench.ts', import.meta.url);
  const db = fileURLToPath(new URL('../data/integration/workbench.db', import.meta.url));
  const built = await createLocalWorkbench(db);
  await built.app.ready();
  built.startWorkers();
  server.middlewares.use((req, res, next) => {
    if (!req.url?.startsWith('/v1/') && req.url?.split('?')[0] !== '/_AMapService/v3/log/init') return next();
    built.app.routing(req, res);
  });
  server.httpServer?.once('close', () => void built.close());
}
