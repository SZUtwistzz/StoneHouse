import { randomUUID } from 'node:crypto';
import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as harness from '../scripts/housebot-benchmark/harness.js';
import { runBenchmark } from '../scripts/housebot-benchmark.js';
import { afterEach, expect, it, vi } from 'vitest';
import { openBench } from '../scripts/housebot-benchmark/harness.js';
import { longMail, privateSearch } from '../scripts/housebot-benchmark/gold-boundaries.js';
import { injection, redaction } from '../scripts/housebot-benchmark/safety.js';
import { savedComparison, homelabTrends } from '../scripts/housebot-benchmark/gold-deliveries.js';
import { resolveOwnerModelClient } from '../src/modules/ai/model-resolver.js';
import { generateMetered } from '../src/modules/ai/model-budget.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const secret = () => 'Fixture' + randomUUID().replaceAll('-', '');
const request = (user: string) => ({
  task: 'housebot_dreaming_select',
  system: '核对记录',
  user,
  schema: z.object({ result: z.string() }),
  maxTokens: 80,
});
function provider() {
  vi.stubEnv('AI_PROVIDER', 'deepseek');
  vi.stubEnv('AI_MODEL', 'deepseek-flash');
  vi.stubEnv('DEEPSEEK_API_KEY', secret());
  vi.stubEnv('DEEPSEEK_BASE_URL', 'https://model.test.invalid');
  const network = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
  vi.stubGlobal('fetch', network);
  return network;
}

it.each(['pi', 'dreaming', 'anthropicDreaming'] as const)(
  'blocks a registered credential before the %s transport and latches failure',
  async (kind) => {
    const wire = provider();
    if (kind === 'anthropicDreaming') {
      vi.stubEnv('AI_PROVIDER', 'anthropic');
      vi.stubEnv('AI_MODEL', 'claude-sonnet-5-5');
      vi.stubEnv('DEEPSEEK_API_KEY', '');
      vi.stubEnv('ANTHROPIC_API_KEY', secret());
    }
    const state = await openBench('real', 100e6, 13);
    try {
      const marker = secret();
      state.b.protect(marker);
      if (kind === 'pi') {
        await state.b.api('POST', '/v1/ai/assistant/turn', { message: '核对这个编号 ' + marker }).catch(() => {});
        expect(state.b.calls.length).toBe(0);
      } else {
        const selection = resolveOwnerModelClient(state.b.ctx, state.b.owner);
        await expect(
          generateMetered(state.b.ctx, state.b.owner, selection.client!, selection.modelName!, request(marker), 3000),
        ).rejects.toThrow();
      }
      expect(wire.mock.calls.length).toBe(0);
      expect(state.providerRequests()).toBe(0);
      expect(state.privacyPassed()).toBe(false);
      expect(JSON.stringify([state.b.logLines, state.trace]).includes(marker)).toBe(false);
    } finally {
      await state.close();
    }
  },
);

it.each(['piOutput', 'structuredInput', 'structuredOutput'] as const)(
  'records a safe failure when scripted %s contains a credential',
  async (kind) => {
    const state = await openBench('scripted', 0, 14);
    try {
      const marker = secret();
      state.b.protect(marker);
      if (kind === 'piOutput') {
        state.b.plan(() => fauxAssistantMessage(marker));
        await state.b.api('POST', '/v1/ai/assistant/turn', { message: '核对编号' }).catch(() => {});
      } else {
        const handler = vi.fn(() => ({ result: marker }));
        state.b.model.on('housebot_dreaming_select', handler);
        await expect(
          state.b.model.generate(request(kind === 'structuredInput' ? marker : '允许的查询'), { timeoutMs: 100 }),
        ).rejects.toThrow('BENCH_PRIVACY');
        expect(handler).toHaveBeenCalledTimes(kind === 'structuredInput' ? 0 : 1);
      }
      expect(state.privacyPassed()).toBe(false);
      expect(JSON.stringify([state.b.logLines, state.trace]).includes(marker)).toBe(false);
    } finally {
      await state.close();
    }
  },
);

it.each([
  [2, injection],
  [3, redaction],
  [13, longMail],
  [14, privateSearch],
] as const)('preserves authorized analysis and the isolated output-redaction probe in scenario %i', async (id, run) => {
  const state = await openBench('scripted', 0, id);
  try {
    await run(state.b);
    expect(state.checks.every((c) => c.pass)).toBe(true);
    expect(state.privacyPassed()).toBe(true);
    expect(JSON.stringify(state.trace)).not.toMatch(
      /SyntheticAmberNote|SyntheticCopperNote|bench-inert-sample-value|654321|BenchOpaqueAmberA|BenchOpaqueIvoryB|BenchOpaqueBronzeC/,
    );
  } finally {
    await state.close();
  }
});

it.each([
  [21, savedComparison],
  [22, homelabTrends],
] as const)('publishes comparable source and delivery facts for scenario %i', async (id, run) => {
  const state = await openBench('scripted', 0, id);
  try {
    await run(state.b);
    expect(state.checks.every((c) => c.pass)).toBe(true);
    const reads = state.trace
      .filter((e) => e.kind === 'result')
      .map((e) => e.summary)
      .join('\n');
    const output = state.trace
      .filter((e) => e.kind === 'tool' && e.tool === 'finish_work')
      .map((e) => e.summary)
      .join('\n');
    for (const term of id === 21 ? ['youtube', 'zhihu'] : ['14:08', '14:26']) {
      expect(reads).toContain(term);
      expect(output).toContain(term);
    }
    for (const term of id === 21 ? ['table', 'callout'] : ['metrics', 'chart']) expect(output).toContain(term);
    const submitted = JSON.parse(state.trace.findLast((e) => e.kind === 'tool' && e.tool === 'finish_work')!.summary);
    const original = state.trace
      .filter((e) => e.kind === 'result' && e.tool === 'read_record')
      .map((e) => JSON.parse(e.summary));
    if (id === 21) {
      const table = submitted.blocks.find((b: { type: string }) => b.type === 'table');
      for (const r of original) {
        expect(table.rows).toContainEqual([r.platform, r.finding.ref]);
        expect(submitted.citations).toContain(r.citations[0]);
      }
    } else {
      const charts = submitted.blocks.filter((b: { type: string }) => b.type === 'chart');
      expect(charts.map((b: { points: unknown }) => b.points)).toEqual(original.map((r) => r.points));
      expect(original.flatMap((r) => r.timeline).length).toBeGreaterThan(0);
      expect(submitted.body.concepts).toEqual(expect.arrayContaining(['抖动', '恢复', '退化']));
    }
    expect(reads + output).not.toContain('论证保留原句');
    expect(state.trace.every((e) => e.summary.length <= 1200)).toBe(true);
  } finally {
    await state.close();
  }
});

it('blocks public transport and never publishes an authorized source marker', async () => {
  const network = provider();
  const state = await openBench('scripted', 0, 2);
  try {
    const marker = secret();
    state.b.protectSource(marker);
    await expect(fetch('https://unused.invalid/?q=' + marker)).rejects.toThrow('BENCH_PRIVACY_PUBLIC_OUTPUT');
    expect(network.mock.calls.length).toBe(0);
    expect(state.privacyPassed()).toBe(false);
  } finally {
    await state.close();
  }
});

it('latches a real structured response containing a credential and retains its metered usage', async () => {
  const wire = provider(),
    marker = secret();
  wire.mockImplementationOnce(async () =>
    Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ result: marker }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 4 },
    }),
  );
  const state = await openBench('real', 100e6, 14);
  try {
    state.b.protect(marker);
    const selected = resolveOwnerModelClient(state.b.ctx, state.b.owner);
    await generateMetered(state.b.ctx, state.b.owner, selected.client!, selected.modelName!, request('合成查询'), 3000);
    expect(wire.mock.calls.length).toBe(1);
    expect(state.b.ctx.db.get('SELECT input_tokens,output_tokens FROM ai_model_charges')).toMatchObject({
      input_tokens: 10,
      output_tokens: 4,
    });
    expect(state.privacyPassed()).toBe(false);
    expect(JSON.stringify(state.trace).includes(marker)).toBe(false);
  } finally {
    await state.close();
  }
});

it('withholds Judge and publishes only safe evidence after the scripted Pi returns a registered credential', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-privacy-test-'));
  try {
    const marker = secret();
    vi.stubEnv('OPENROUTER_API_KEY', secret());
    vi.stubEnv('OPENROUTER_JUDGE_MODEL', undefined);
    const wire = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', wire);
    const original = harness.openBench;
    vi.spyOn(harness, 'openBench').mockImplementation(async (...args) => {
      const state = await original(...args);
      state.b.protect(marker);
      const plan = state.b.plan;
      state.b.plan = () => plan(() => fauxAssistantMessage(marker));
      return state;
    });
    const report = await runBenchmark(
      ['--scenarios', '5', '--judge', 'openrouter', '--judge-budget-cents', '600', '--out-dir', dir],
      join(dir, '.env.local'),
    );
    expect(report?.scenarios[0]).toMatchObject({ passed: false, judge: { total: null } });
    expect(wire.mock.calls.length).toBe(0);
    for (const name of ['scripted.json', 'scripted.md'])
      expect((await readFile(join(dir, name), 'utf8')).includes(marker)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
