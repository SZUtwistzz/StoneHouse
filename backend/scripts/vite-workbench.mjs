import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

/** Vite dev/preview and Fastify share a single HTTP server (including SSE and cookies). */
export async function mountWorkbench(server) {
  const { createLocalWorkbench } = await tsImport('./local-workbench.ts', import.meta.url);
  const db = fileURLToPath(new URL('../data/integration/workbench.db', import.meta.url));
  const built = await createLocalWorkbench(db);
  await built.app.ready();
  built.startWorkers();
  server.middlewares.use((req, res, next) => {
    if (!req.url?.startsWith('/v1/')) return next();
    built.app.routing(req, res);
  });
  server.httpServer?.once('close', () => void built.close());
}
