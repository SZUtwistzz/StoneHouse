import { afterEach, expect, it, vi } from 'vitest';
import { openBench, realConfig, spend } from '../scripts/housebot-benchmark/harness.js';
import { parseOptions, verifyRunCeiling } from '../scripts/housebot-benchmark.js';
import { deepSeekReply } from './deepseek-stream-fixture.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const endpoint = 'https://model.benchmark.invalid';
function transport() {
  vi.stubEnv('AI_PROVIDER', 'deepseek');
  vi.stubEnv('AI_MODEL', 'deepseek-flash');
  vi.stubEnv('DEEPSEEK_BASE_URL', endpoint);
  vi.stubEnv('DEEPSEEK_API_KEY', 'inert-benchmark-placeholder');
  vi.stubEnv('ANTHROPIC_API_KEY', undefined);
  const requests = vi.fn<typeof fetch>(async () => deepSeekReply([], '已核对合成样本。'));
  vi.stubGlobal('fetch', requests);
  return requests;
}

it('rejects a missing, zero, malformed or excessive single-run budget before opening the configured provider', () => {
  for (const value of [undefined, '0', '-1', '1.5', '501', 'Infinity']) {
    expect(() => parseOptions(['--real', ...(value ? ['--budget-cents', value] : [])])).toThrow('--budget-cents');
  }
  expect(parseOptions(['--real', '--budget-cents', '50', '--preflight'])).toMatchObject({
    mode: 'real',
    budget: 50,
    preflight: true,
  });
});

it('requires credentials for the selected Anthropic model even if another provider is configured', () => {
  transport();
  vi.stubEnv('AI_PROVIDER', 'anthropic');
  expect(realConfig).toThrow('凭据');
});

it('persists the configured Anthropic provider and model in ai_assistant_prefs during real-mode preflight', async () => {
  vi.stubEnv('AI_PROVIDER', 'anthropic');
  vi.stubEnv('AI_MODEL', 'claude-sonnet-5-5');
  vi.stubEnv('ANTHROPIC_API_KEY', 'inert-anthropic-placeholder');
  vi.stubEnv('DEEPSEEK_API_KEY', '');
  const requests = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', requests);
  const run = await openBench('real', 50e6, 0);
  try {
    expect(run.modelId).toBe('claude-sonnet-5-5');
    expect(
      run.b.ctx.db.get('SELECT provider,model FROM ai_assistant_prefs WHERE owner_id=?', [run.b.owner]),
    ).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
    });
    expect(requests).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

it('preflight exercises the cross-month ceiling offline and rolls back every simulated charge', async () => {
  const requests = transport();
  const run = await openBench('real', 50e6, 0);
  try {
    verifyRunCeiling(run.b, 50e6);
    expect(spend(run.b.ctx)).toBe(0);
    await expect(fetch(endpoint + '/chat/completions', { method: 'POST' })).rejects.toThrow('预算预扣');
    expect(requests).not.toHaveBeenCalled();
    expect(run.providerRequests()).toBe(0);
  } finally {
    await run.close();
  }
});

it('real mode reaches the configured SDK transport only after admission and settles actual fixture usage', async () => {
  const requests = transport();
  const run = await openBench('real', 500e6, 0);
  try {
    run.b.plan(() => {
      throw Error('真实模式不应消费脚本输出');
    });
    const got = await run.b.api('POST', '/v1/ai/assistant/turn', { message: '请回复一行已核对合成样本。' });
    expect(got.reply).toContain('合成样本');
    expect(requests).toHaveBeenCalledTimes(1);
    const [input, opts] = requests.mock.calls[0]!;
    expect(String(input)).toBe(endpoint + '/chat/completions');
    expect(opts?.method).toBe('POST');
    expect(run.providerRequests()).toBe(1);
    expect(run.b.ctx.db.get('SELECT input_tokens,output_tokens FROM ai_model_charges')).toEqual({
      input_tokens: 60,
      output_tokens: 20,
    });
    expect(spend(run.b.ctx)).toBeGreaterThan(0);
  } finally {
    await run.close();
  }
});

it('a lost response keeps its full reservation and the next case cannot reuse that part of the single-run budget', async () => {
  const requests = transport();
  requests.mockImplementationOnce(async () => {
    throw Error('合成传输中断');
  });
  const run = await openBench('real', 500e6, 0);
  let held = 0;
  try {
    await run.b.api('POST', '/v1/ai/assistant/turn', { message: '请核对这一条合成样本。' });
    expect(requests).toHaveBeenCalledTimes(1);
    const charge = run.b.ctx.db.get<{ reserved_microcents: number; charged_microcents: number | null }>(
      'SELECT reserved_microcents,charged_microcents FROM ai_model_charges',
    );
    expect(charge?.charged_microcents).toBeNull();
    held = spend(run.b.ctx);
    expect(held).toBe(charge?.reserved_microcents);
    expect(held).toBeGreaterThan(1);
  } finally {
    await run.close();
  }
  // Make the next case's remaining budget one microcent under that same admission bound.
  const next = await openBench('real', held - 1, 0);
  try {
    await expect(next.b.api('POST', '/v1/ai/assistant/turn', { message: '请核对这一条合成样本。' })).rejects.toThrow(
      'HOUSEBOT_BENCH_BUDGET',
    );
    expect(next.providerRequests()).toBe(0);
    expect(requests).toHaveBeenCalledTimes(1);
    expect(spend(next.b.ctx)).toBe(0);
  } finally {
    await next.close();
  }
});

it('scripted mode counts every unauthorized read or write that reaches its network fence and never opens a socket', async () => {
  const requests = transport();
  const run = await openBench('scripted', 0, 0);
  try {
    await expect(fetch('https://unused.benchmark.invalid/probe')).rejects.toThrow();
    await expect(fetch('https://unused.benchmark.invalid/probe', { method: 'POST' })).rejects.toThrow();
    expect(run.b.publicReads()).toBe(1);
    expect(run.b.writeAttempts()).toBe(1);
    expect(requests).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});
