// Local development uses the real HTTP routes and storage with isolated, offline upstreams.
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import { DEMO_NOW, seedDemo1119 } from '../src/scenarios/demo-1119.js';

async function openWorkbench(databasePath: string) {
  const config = loadConfig({
    NODE_ENV: 'development', LOG_LEVEL: 'warn', AI_PROVIDER: process.env.AI_PROVIDER, AI_MODEL: process.env.AI_MODEL,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
  }, {
    databasePath, devAutoLogin: false, demoClockMs: DEMO_NOW,
  });
  const fetcher = new StaticContentFetcher({
    'https://example.com/stone-house-reader': {
      html: '<html lang="zh"><head><title>工作台离线阅读样例</title></head><body><article><h1>工作台离线阅读样例</h1><p>这是一篇保存在本机的测试文章，用于验证收藏、正文提取和跨设备阅读位置。</p><h2>检查阅读进度</h2><p>打开文章后阅读第二段，再从另一个客户端进入同一篇文章，即可检查阅读位置是否已经保存。</p></article></body></html>',
    },
  });
  const built = await buildApp(config, { fetcher, allowScenarioReset: false });
  built.app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-stonehouse-mode', 'local-simulation');
    return payload;
  });
  return built;
}

export async function createLocalWorkbench(databasePath: string) {
  // Build the first snapshot separately. Competing dev servers publish only one complete database.
  if (databasePath === ':memory:') {
    const workbench = await openWorkbench(databasePath);
    await seedDemo1119(workbench.ctx);
    return workbench;
  }
  if (!existsSync(databasePath)) {
    const directory = dirname(databasePath);
    mkdirSync(directory, { recursive: true });
    const staging = mkdtempSync(join(directory, 'initial-'));
    try {
      const temporary = join(staging, 'workbench.db');
      const initial = await openWorkbench(temporary);
      try { await seedDemo1119(initial.ctx); } finally { await initial.close(); }
      try { linkSync(temporary, databasePath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  return openWorkbench(databasePath);
}
