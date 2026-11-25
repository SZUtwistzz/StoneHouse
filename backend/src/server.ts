import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[stone-house] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const built = await buildApp(config);
  const { app, ctx } = built;

  const owners = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM owners')!.n;
  if (owners === 0 && config.devRoutesEnabled) {
    app.log.warn('database is empty — POST /v1/dev/scenarios/demo-1119/reset to load the demo scenario');
  } else if (owners === 0) {
    app.log.warn('no owner configured — run `npm run owner:create`');
  }

  built.startWorkers();
  await app.listen({ host: config.host, port: config.port });
  app.log.info({ env: config.env, clockPinned: ctx.clock.fixed, devAutoLogin: config.devAutoLogin }, 'stone house backend ready');

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    await built.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
