import { spawn } from 'node:child_process';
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
  // The independent worker shares only the local simulation database. Closing browser
  // tabs never interrupts a run. Shutting down the dev server also disposes its child.
  const worker = spawn(process.execPath, ['--import', 'tsx', 'src/cli/personal-agent.ts', '--local'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, DATABASE_PATH: db }, stdio: ['ignore','inherit','inherit','ipc'],
  });
  worker.on('error', () => server.config.logger.warn('本机助手进程未能启动。'));
  worker.on('exit', (code) => { if (code) server.config.logger.warn('本机助手进程已退出，可使用 assistant:worker 单独重启。'); });
  server.httpServer?.once('close', () => { if (worker.connected) worker.disconnect(); });
  server.middlewares.use((req, res, next) => {
    if (!req.url?.startsWith('/v1/') && req.url?.split('?')[0] !== '/_AMapService/v3/log/init') return next();
    built.app.routing(req, res);
  });
  server.httpServer?.once('close', () => void built.close());
}
