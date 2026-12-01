import { closeSync, constants, fstatSync, futimesSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readGoogleClient } from '../platform/mail-local.js';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { DEMO_NOW } from '../scenarios/demo-1119.js';
import { PersonalAgentRuntime } from '../modules/personal-agent/runtime.js';
import { createPiDriver } from '../modules/personal-agent/pi.js';
import { assertDeliveryRuns } from '../modules/personal-agent/materials.js';

process.umask(0o077);
const cloud = process.env.STONE_HOUSE_CLOUD === '1';
const local = process.argv.includes('--local');
if (cloud && local) throw new Error('模拟时钟仅供本机联调。');
const env = { ...process.env };
if (cloud) {
  env.NODE_ENV = 'production';
  env.DATABASE_PATH = '/data/mail.db';
  env.CREDENTIALS_KEY = readFileSync('/run/secrets/credentials', 'utf8').trim();
} else if (local) {
  env.DATABASE_PATH = env.DATABASE_PATH ?? resolve('data/integration/workbench.db');
  env.DEMO_CLOCK = new Date(DEMO_NOW).toISOString();
}
const built = await buildApp(loadConfig(env), { assistantWorker: true });
if (cloud) {
  const { ProviderMailGateway } = await import('../connectors/mail/gateway.js');
  const mailPaths = { directory: '/data', database: '/data/mail.db', google: '/data/google-client.enc' };
  const provider = new ProviderMailGateway(() => readGoogleClient(mailPaths, built.ctx.secrets));
  built.ctx.assistantMailReader = { readBody: provider.readBody.bind(provider) };
}
const heartbeatName = 'stone-house-assistant-heartbeat';
const testHeartbeat = join(tmpdir(), heartbeatName);
const heartbeatPath = cloud
  ? join('/tmp', heartbeatName)
  : env.NODE_ENV === 'test' && env.STONE_HOUSE_ASSISTANT_HEARTBEAT === testHeartbeat
    ? testHeartbeat
    : undefined;
let lastHeartbeat = Number.NEGATIVE_INFINITY;
const worker = new PersonalAgentRuntime(built.ctx, createPiDriver(built.ctx), {
  validateRuns: assertDeliveryRuns,
  onHeartbeat: (wall) => {
    if (heartbeatPath && (wall - lastHeartbeat >= 3_000 || wall < lastHeartbeat)) {
      const fd = openSync(
        heartbeatPath,
        constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        0o600,
      );
      try {
        const stat = fstatSync(fd);
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== 0 ||
          stat.uid !== process.getuid?.() ||
          (stat.mode & 0o777) !== 0o600
        )
          throw new Error('助手心跳文件不可用。');
        const at = new Date(wall);
        futimesSync(fd, at, at);
        lastHeartbeat = wall;
      } finally {
        closeSync(fd);
      }
    }
  },
});
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await worker.stop();
  await built.close();
}
if (process.argv.includes('--once')) {
  try {
    await worker.tick();
  } finally {
    await stop();
  }
} else {
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
  // Vite owns only the local child. Cloud runs this entry point as its own service.
  if (process.send) process.once('disconnect', () => void stop());
  worker.start();
}
