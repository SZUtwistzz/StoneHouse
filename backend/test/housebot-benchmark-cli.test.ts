import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadModelSettings, parseOptions, runBenchmark, selectedScenarios } from '../scripts/housebot-benchmark.js';

it('从全部稳定题号选择子集，同时保留 core 默认值', () => {
  expect(selectedScenarios(parseOptions([])).map((s) => s.id)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(selectedScenarios(parseOptions(['--scenarios', '8,12,16'])).map((s) => s.id)).toEqual([8, 12, 16]);
  expect(selectedScenarios(parseOptions(['--suite', 'full']))).toHaveLength(25);
  for (const bad of ['0', '26', '8,,12', '8,8', 'x']) expect(() => parseOptions(['--scenarios', bad])).toThrow();
});
it('只读注入的临时配置，环境覆盖文件，CLI 选择覆盖环境', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-settings-'));
  try {
    const path = join(dir, '.env.local');
    await writeFile(path, 'OPENROUTER_API_KEY=fixture-only\nOPENROUTER_JUDGE_MODEL=file/model\n');
    const env: NodeJS.ProcessEnv = {};
    await loadModelSettings(path, env);
    expect(env.OPENROUTER_API_KEY).toBe('fixture-only');
    expect(parseOptions(['--judge', 'openrouter', '--judge-budget-cents', '600', '--preflight'], env).judgeModel).toBe(
      'file/model',
    );
    const external = { OPENROUTER_JUDGE_MODEL: 'env/model' };
    await loadModelSettings(path, external);
    expect(external.OPENROUTER_JUDGE_MODEL).toBe('env/model');
    expect(parseOptions(['--judge-model', 'cli/model'], external).judgeModel).toBe('cli/model');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('逐阶段保留闲置浏览和真实复用入参、运行 ID 与成本凭证', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-phase-metrics-'));
  try {
    const report = await runBenchmark(['--scenarios', '5,12', '--out-dir', dir]);
    expect(report?.summary.scenarios).toMatchObject({ count: 2, total: 2 });
    expect(report?.scenarios[0]?.metrics).toMatchObject({
      initialReviewRounds: 1,
      browsingProviderRequests: 0,
      browsingCostMicrocents: 0,
    });
    const metrics = report?.scenarios[1]?.metrics;
    expect(metrics).toMatchObject({
      firstScriptCalls: 1,
      reuseSkillCalls: 1,
      reuseCategory: '课程',
      reuseInputCount: 1,
      firstCostMicrocents: 0,
      reuseCostMicrocents: 0,
    });
    expect(metrics?.firstRunId).toEqual(expect.any(String));
    expect(metrics?.reuseRunId).toEqual(expect.any(String));
    expect(metrics?.firstRunId).not.toEqual(metrics?.reuseRunId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
