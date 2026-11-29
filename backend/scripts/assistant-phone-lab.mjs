import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { setOwnerPassword } from '../src/modules/auth/routes.ts';
import { ownerState } from '../src/modules/personal-agent/store.ts';
import { sha256 } from '../src/platform/crypto.ts';
import { serveMailFrontend } from '../src/platform/mail-frontend.ts';
import { DEMO_IDS, DEMO_NOW, seedDemo1119 } from '../src/scenarios/demo-1119.ts';
import { AssistantRelay } from '../../deploy/monitor/assistant-relay.mjs';
import { boundedRequest, createPorts } from '../../deploy/monitor/transport.mjs';

const frontend = fileURLToPath(new URL('../../frontend/dist', import.meta.url));
const backend = fileURLToPath(new URL('../', import.meta.url));
const monitorRequire = createRequire(new URL('../../deploy/monitor/package.json', import.meta.url));

// Keep all three pieces of evidence in one synthetic, disposable owner database. The same
// service worker, Apple transport and Pi worker used in production handle the delivery.
export async function startPhoneLab() {
  process.umask(0o077);
  const origin = process.env.STONEHOUSE_ASSISTANT_LAB_ORIGIN;
  const password = process.env.STONEHOUSE_ASSISTANT_LAB_PASSWORD;
  const otp = process.env.STONEHOUSE_ASSISTANT_LAB_TOTP;
  if (!origin || !password || password.length < 12 || password.length > 200 || !/^[A-Z2-7]{32}$/.test(otp ?? '')) {
    throw Error('请在本机配置独立真机验收域名、12～200 位密码和 32 位 Base32 验证器密钥。');
  }
  await access(join(frontend, 'index.html')).catch(() => {
    throw Error('请先构建 frontend。');
  });
  const { publicKey, privateKey } = monitorRequire('web-push').generateVAPIDKeys();
  const token = randomBytes(32).toString('base64url');
  const credentialsKey = randomBytes(32);
  const dir = await mkdtemp(join(tmpdir(), 'stonehouse-iphone-exam-'));
  const path = join(dir, 'workbench.db');
  let built, relayDb, worker, pending, timer;
  let shuttingDown = false;
  const close = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(timer);
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const exited = new Promise((resolve) => worker.once('exit', resolve));
      worker.kill('SIGTERM');
      const limit = setTimeout(() => worker.kill('SIGKILL'), 8000);
      await exited;
      clearTimeout(limit);
    }
    await pending?.catch(() => {});
    await built?.close();
    relayDb?.close();
    await rm(dir, { recursive: true, force: true });
  };
  try {
    built = await buildApp(
      loadConfig(
        { ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' },
        {
          databasePath: path,
          demoClockMs: DEMO_NOW,
          credentialsKey,
          cookieSecure: true,
          ownerTotp: otp,
          devAutoLogin: false,
          devRoutesEnabled: false,
        },
      ),
      { assistantLabOrigin: origin, pushConfig: () => ({ publicKey, tokenHash: sha256(token) }) },
    );
    await seedDemo1119(built.ctx);
    await setOwnerPassword(built.ctx, DEMO_IDS.owner, password);
    ownerState(built.ctx, DEMO_IDS.owner);
    built.ctx.db.run('UPDATE personal_agent_owners SET enabled=0 WHERE owner_id=?', [DEMO_IDS.owner]);
    serveMailFrontend(built.app, frontend, true);
    await built.app.listen({ host: '127.0.0.1', port: 5181 });

    // Only the two private relay calls loop back into Fastify. The real encrypted
    // notification still goes to the validated Apple push endpoint over verified TLS.
    const ports = createPorts({ publicKey, privateKey, token }, async (url, options) => {
      const endpoint = new URL(url);
      if (
        endpoint.origin === 'http://127.0.0.1:5175' &&
        ['/v1/ops/push/assistant-claim', '/v1/ops/push/assistant-receipt'].includes(endpoint.pathname)
      ) {
        const reply = await built.app.inject({
          method: 'POST',
          url: endpoint.pathname,
          headers: options.headers,
          payload: options.body,
        });
        return { status: reply.statusCode, headers: reply.headers, body: reply.rawPayload };
      }
      return boundedRequest(url, options);
    });
    relayDb = new DatabaseSync(join(dir, 'relay.db'));
    const relay = new AssistantRelay(relayDb, ports);
    let enrolled = false;
    async function poll() {
      if (
        !enrolled &&
        built.ctx.db.get('SELECT 1 FROM ops_assistant_devices WHERE owner_id=? AND sealed IS NOT NULL', [
          DEMO_IDS.owner,
        ])
      ) {
        enrolled = true;
        built.ctx.db.run('UPDATE personal_agent_owners SET enabled=1 WHERE owner_id=?', [DEMO_IDS.owner]);
        console.log('这台 iPhone 已登记助手通知。现在可以创建验收委托。');
      }
      if (enrolled) await relay.tick();
    }
    timer = setInterval(() => {
      if (!shuttingDown && !pending)
        pending = poll()
          .catch(() => {
            console.error('通知中继本轮未取得回执，稍后重试。');
          })
          .finally(() => {
            pending = undefined;
          });
    }, 1500);
    // The independent worker only needs its own credential key and model configuration.
    const workerEnv = {
      ...process.env,
      STONE_HOUSE_CLOUD: '0',
      STONE_HOUSE_PUBLIC: '0',
      NODE_ENV: 'development',
      LOG_LEVEL: 'silent',
      DATABASE_PATH: path,
      DEMO_CLOCK: new Date(DEMO_NOW).toISOString(),
      DEV_AUTO_LOGIN: 'false',
      CREDENTIALS_KEY: credentialsKey.toString('base64'),
    };
    delete workerEnv.STONEHOUSE_ASSISTANT_LAB_TOTP;
    delete workerEnv.STONEHOUSE_ASSISTANT_LAB_PASSWORD;
    worker = spawn(process.execPath, ['--import', 'tsx', 'src/cli/personal-agent.ts'], {
      cwd: backend,
      env: workerEnv,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    worker.once('exit', () => {
      if (!shuttingDown) {
        console.error('验收助手进程意外退出。');
        process.exitCode = 1;
        void close();
      }
    });
    process.once('SIGINT', () => void close());
    process.once('SIGTERM', () => void close());
    console.log('真机验收监听 127.0.0.1:5181，由你的 HTTPS 隧道保留 Host 转发至 ' + origin + '。');
    console.log('在 iPhone 添加到主屏幕，登录并在设置里开启助手通知。场次数据库 ' + path);
    console.log('请在此进程运行期间执行 prepare 和 verify。停止后将清除本场密钥和合成数据。');
  } catch (error) {
    await close();
    throw error;
  }
}
