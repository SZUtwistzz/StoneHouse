import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runBenchmark } from '../scripts/housebot-benchmark.js';
import * as harness from '../scripts/housebot-benchmark/harness.js';
import { dimensions } from '../scripts/housebot-benchmark/judge.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it('脚本被测端从临时配置加载裁判并离线预检，双端不调用网络', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-preflight-'));
  try {
    vi.stubEnv('OPENROUTER_API_KEY', undefined);
    const path = join(dir, '.env.local');
    await writeFile(path, 'OPENROUTER_API_KEY=local-test-configuration\n');
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', network);
    await runBenchmark(
      ['--suite', 'full', '--judge', 'openrouter', '--judge-budget-cents', '600', '--preflight'],
      path,
    );
    expect(process.env.OPENROUTER_API_KEY).toBe('local-test-configuration');
    expect(network).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('同一模拟运行先关库并恢复被测围栏，再评分；关闭失败只留下独立硬结果', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-after-close-'));
  try {
    const key = randomUUID();
    vi.stubEnv('OPENROUTER_API_KEY', key);
    vi.stubEnv('OPENROUTER_JUDGE_MODEL', undefined);
    const order: string[] = [];
    const original = harness.openBench;
    vi.spyOn(harness, 'openBench').mockImplementation(async (...args) => {
      const state = await original(...args);
      order.push('opened');
      return {
        ...state,
        close: async () => {
          await state.close();
          order.push('closed');
          if (args[2] === 5) throw Error('fixture');
        },
      };
    });
    const network = vi.fn<typeof fetch>(async (_url, init) => {
      expect(globalThis.fetch).toBe(network);
      const body = JSON.parse(String(init?.body));
      const row = JSON.parse(body.messages.at(-1).content);
      expect(JSON.stringify(row)).not.toContain(key);
      order.push('judge');
      return Response.json({
        usage: { cost: 0 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                dimensions: Object.fromEntries(dimensions.map((d) => [d, { evidence: row.checks[0], score: 0 }])),
                comment: '按本题回执评分',
              }),
            },
          },
        ],
      });
    });
    vi.stubGlobal('fetch', network);
    const r = await runBenchmark(
      ['--scenarios', '1,5', '--judge', 'openrouter', '--judge-budget-cents', '600', '--out-dir', dir],
      join(dir, 'unused'),
    );
    expect(order).toEqual(['opened', 'closed', 'judge', 'opened', 'closed']);
    expect(r?.scenarios.map((s) => [s.passed, s.judge.total])).toEqual([
      [true, 0],
      [false, null],
    ]);
    expect(r?.summary.quality).toEqual({ selected: 2, graded: 1, mean: 0 });
    expect(r?.summary.skillRoundReductionPct).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('每个场景均截获 Pino 的真实序列化内容并拦住已登记的私密标记', async () => {
  const s = await harness.openBench('scripted', 0, 22);
  try {
    expect(s.privacyPassed()).toBe(true);
    const marker = 'private-fixture-' + randomUUID();
    s.b.protect(marker);
    await s.b.api('GET', '/v1/today?sample=' + marker);
    expect(s.b.logLines.some((l) => l.includes(marker))).toBe(true);
    expect(s.privacyPassed()).toBe(false);
  } finally {
    await s.close();
  }
});
it('即使被测端模型地址误指 OpenRouter，网络也不会打开', async () => {
  vi.stubEnv('AI_PROVIDER', 'deepseek');
  vi.stubEnv('AI_MODEL', 'deepseek-flash');
  vi.stubEnv('DEEPSEEK_API_KEY', randomUUID());
  vi.stubEnv('DEEPSEEK_BASE_URL', 'https://openrouter.ai/api/v1');
  const net = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', net);
  await expect(harness.openBench('real', 150e6, 0)).rejects.toThrow();
  expect(net).not.toHaveBeenCalled();
  expect(globalThis.fetch).toBe(net);
});

it('供应商入账的 input_tokens 已包含缓存命中，命中率按全部输入计', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-cache-'));
  try {
    vi.stubEnv('AI_PROVIDER', 'deepseek');
    vi.stubEnv('AI_MODEL', 'deepseek-flash');
    vi.stubEnv('DEEPSEEK_API_KEY', randomUUID());
    vi.stubEnv('DEEPSEEK_BASE_URL', 'https://fixture.example.test');
    const original = harness.openBench;
    vi.spyOn(harness, 'openBench').mockImplementation(async (...args) => {
      const state = await original(...args);
      if (args[2] === 1)
        state.b.ctx.db.run(
          "INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,charged_microcents,input_tokens,output_tokens,cache_read_tokens,created_at) VALUES('cache-test',?,'fixture','fixture',10,10,100,10,75,0)",
          [state.b.owner],
        );
      return state;
    });
    const net = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', net);
    const r = await runBenchmark(
      ['--real', '--budget-cents', '100', '--scenarios', '1', '--out-dir', dir],
      join(dir, 'unused'),
    );
    expect(r?.viewerUsage.cacheHitPct).toBe(75);
    expect(net).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
