import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, migrate } from '../src/platform/db/db.js';

describe('独立进程共用工作台数据库', () => {
  it('助手连接沿用云端工作台 rollback journal，避免干扰双卷事务', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-worker-test-'));
    let second: Db | undefined;
    const first = new Db(join(dir, 'workbench.db'));
    try {
      first.exec('PRAGMA journal_mode=DELETE');
      second = new Db(join(dir, 'workbench.db'), { preserveJournal: true });
      expect(second.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('delete');
      expect(second.get<{ synchronous: number }>('PRAGMA synchronous')?.synchronous).toBe(3);
    } finally {
      second?.close();
      first.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('等待写锁期间由另一个进程完成的迁移仅应用一次', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-migration-test-'));
    const a = new Db(join(dir, 'w.db')),
      b = new Db(join(dir, 'w.db'));
    const migration = { id: 'fresh', sql: 'CREATE TABLE exactly_once(id TEXT PRIMARY KEY)' };
    const tx = a.tx.bind(a);
    let first = true;
    a.tx = <T>(fn: () => T) => {
      if (first) {
        first = false;
        migrate(b, [migration]);
      }
      return tx(fn);
    };
    try {
      expect(migrate(a, [migration])).toEqual([]);
      expect(a.all('SELECT id FROM schema_migrations')).toEqual([{ id: 'fresh' }]);
    } finally {
      a.close();
      b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('进程心跳只更新私有临时文件', () => {
  let dir: string, marker: string, other: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sh-assistant-heartbeat-'));
    marker = join(dir, 'stone-house-assistant-heartbeat');
    other = join(dir, 'other');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(file: string) {
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/personal-agent.ts', '--once'], {
      cwd: new URL('../', import.meta.url),
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_PATH: ':memory:',
        TMPDIR: dir,
        STONE_HOUSE_ASSISTANT_HEARTBEAT: file,
      },
      timeout: 10_000,
    });
    expect(child.error).toBeUndefined();
    return child.status;
  }

  it('首次运行创建仅本人可读写的心跳文件', () => {
    expect(run(marker)).toBe(0);
    expect(statSync(marker).mode & 0o777).toBe(0o600);
  });
  it('拒绝续期带有正文的心跳文件，并保留原内容', () => {
    writeFileSync(marker, 'existing', { mode: 0o600 });
    expect(run(marker)).toBe(1);
    expect(readFileSync(marker, 'utf8')).toBe('existing');
  });
  it('遇到符号链接时拒绝续期，保留目标正文', () => {
    writeFileSync(other, 'preserved');
    symlinkSync(other, marker);
    expect(run(marker)).toBe(1);
    expect(readFileSync(other, 'utf8')).toBe('preserved');
  });
  it('忽略指定目录内的其他文件，即使原心跳路径为符号链接', () => {
    writeFileSync(other, 'preserved');
    symlinkSync(other, marker);
    expect(run(other)).toBe(0);
    expect(readFileSync(other, 'utf8')).toBe('preserved');
  });
});

it('调度成功后生成进程心跳，覆盖无所有者、未配置模型和暂停，读库失败时停止续期', async () => {
  const { makeApp } = await import('./helpers.js');
  const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
  const app = await makeApp({}, { seed: false });
  const heartbeat = vi.fn(),
    review = vi.fn(),
    execute = vi.fn();
  let wall = Date.now();
  const worker = new PersonalAgentRuntime(
    app.ctx,
    { review, execute },
    {
      ready: () => false,
      wallNow: () => wall,
      onHeartbeat: heartbeat,
    },
  );
  try {
    expect(app.ctx.db.all('SELECT id FROM owners')).toEqual([]);
    await worker.tick();
    expect(heartbeat).toHaveBeenLastCalledWith(wall);
    app.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('synthetic','合成用户',?)", [wall]);
    wall += 20_000;
    await worker.tick();
    expect(heartbeat).toHaveBeenLastCalledWith(wall);
    app.ctx.db.run('UPDATE personal_agent_owners SET enabled=0');
    wall += 20_000;
    await worker.tick();
    expect(heartbeat).toHaveBeenLastCalledWith(wall);
    app.ctx.db.exec('ALTER TABLE owners RENAME TO unavailable_owners');
    await expect(worker.tick()).rejects.toThrow();
    expect(heartbeat).toHaveBeenCalledTimes(3);
    expect(review).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it('本机模拟 API 拨钟后，独立进程从同一个数据库读取新的回顾时刻', async () => {
  const { makeApp } = await import('./helpers.js');
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { PersonalAgentRuntime } = await import('../src/modules/personal-agent/runtime.js');
  const dir = mkdtempSync(join(tmpdir(), 'sh-clock-test-')),
    path = join(dir, 'sim.db');
  const api = await makeApp({}, { dbPath: path });
  const worker = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_PATH: path }), {
    assistantWorker: true,
  });
  try {
    const date = '2026-11-21T11:00:00+08:00',
      seen: number[] = [];
    expect((await api.send('PUT', '/v1/dev/clock', { at: date })).status).toBe(200);
    const loop = new PersonalAgentRuntime(worker.ctx, {
      review: async (_, i) => {
        seen.push(i.now);
        return { actions: [], nextReviewAt: i.now + 3600000 };
      },
      execute: async () => {
        throw Error('unexpected task');
      },
    });
    await loop.tick();
    expect(seen).toEqual([Date.parse(date)]);
  } finally {
    await worker.close();
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
