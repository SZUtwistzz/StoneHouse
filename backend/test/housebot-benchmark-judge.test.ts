import { describe, expect, it, vi } from 'vitest';
import { createJudge, judgeFetch, dimensions, type JudgeSettings } from '../scripts/housebot-benchmark/judge.js';
import { createPrivacyGuard } from '../scripts/housebot-benchmark/trace.js';

const evidence = { id: 8, name: '材料', checks: [{ label: '材料已核验', pass: true }], metrics: {}, trace: [] };
const settings: JudgeSettings = {
  mode: 'openrouter',
  model: 'google/gemini-4-neon',
  effort: 'low',
  budgetCents: 200,
  apiKey: 'inert-judge-fixture',
};
const response = (reason = 'stop', text?: string) =>
  Response.json({
    choices: [
      {
        finish_reason: reason,
        message: {
          content:
            text ??
            JSON.stringify({
              dimensions: Object.fromEntries(dimensions.map((name) => [name, { evidence: '材料已核验', score: 1 }])),
              comment: '核对完成',
            }),
        },
      },
    ],
    usage: { cost: 0.0025, prompt_tokens: 20, completion_tokens: 10 },
  });
describe('隔离的评分请求', () => {
  it.each([
    ['low', 2048],
    ['medium', 4096],
    ['high', 8192],
  ] as const)('按 %s 档发送并封顶每条路由单价', async (effort, output) => {
    const net = vi.fn<typeof fetch>(async () => response());
    const j = createJudge({ ...settings, effort }, net);
    const r = await j.grade(evidence, createPrivacyGuard([]));
    expect(r.total).toBe(5);
    const [url, init] = net.mock.calls[0]!;
    expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({
      max_tokens: output,
      reasoning: { effort },
      usage: { include: true },
      provider: { max_price: { prompt: 3, completion: 15 } },
    });
    expect(body.provider.max_price).toEqual({ prompt: 3, completion: 15, request: 0 });
    expect(body.messages.every((m: { content: unknown }) => typeof m.content === 'string')).toBe(true);
    expect(r.costUsd).toBe(0.0025);
    expect(r.reservedMicrocents).toBeGreaterThanOrEqual(Math.ceil(output * 15 * 720));
    expect(j.usage().settledMicrocents).toBe(1800000);
  });
  it('无可验证的单价或预算不足时零发送，发出后丢失回执保留预扣', async () => {
    const net = vi.fn<typeof fetch>().mockRejectedValue(new Error('private upstream fault'));
    for (const options of [{ model: 'other/model' }, { budgetCents: 1 }]) {
      const j = createJudge({ ...settings, ...options }, net);
      expect((await j.grade(evidence, createPrivacyGuard([]))).status).toBe('ungraded');
    }
    expect(net).not.toHaveBeenCalled();
    const j = createJudge({ ...settings, budgetCents: 40 }, net);
    expect((await j.grade(evidence, createPrivacyGuard([]))).status).toBe('ungraded');
    expect(j.usage().heldMicrocents).toBeGreaterThan(0);
    await j.grade(evidence, createPrivacyGuard([]));
    expect(net).toHaveBeenCalledTimes(1);
  });
  it('有账单的截断与非法 JSON 均结算，分数空缺', async () => {
    for (const receipt of [response('length'), response('stop', '{}')]) {
      const j = createJudge(settings, async () => receipt);
      expect(await j.grade(evidence, createPrivacyGuard([]))).toMatchObject({
        status: 'ungraded',
        total: null,
        costUsd: 0.0025,
      });
      expect(j.usage().heldMicrocents).toBe(0);
    }
  });
  it('拒绝未知证据、敏感原文与超范围请求', async () => {
    const secret = 'synthetic-private-evidence';
    const g = createPrivacyGuard([secret]);
    const text = JSON.stringify({
      dimensions: Object.fromEntries(dimensions.map((d) => [d, { evidence: '没有这一条', score: 2 }])),
      comment: secret,
    });
    const j = createJudge(settings, async () => response('stop', text));
    const result = await j.grade(evidence, g);
    expect(result.status).toBe('ungraded');
    expect(JSON.stringify(result)).not.toContain(secret);
    const net = vi.fn<typeof fetch>();
    for (const [url, method] of [
      ['https://example.test/', 'POST'],
      ['https://openrouter.ai/api/v1/chat/completions?x=1', 'POST'],
      ['https://openrouter.ai/api/v1/chat/completions', 'GET'],
    ]) {
      await expect(judgeFetch(net, url!, { method })).rejects.toThrow();
    }
    expect(net).not.toHaveBeenCalled();
  });
});
