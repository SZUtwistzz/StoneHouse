import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DeepSeekModelClient, ModelUnavailableError } from '../src/connectors/ai/model.js';
import { DEFAULT_DEEPSEEK_MODEL, estimateDeepSeekCostUsd, estimateModelCostUsd } from '../src/connectors/ai/pricing.js';
import { makeApp, type TestApp } from './helpers.js';

const KEY_32B = Buffer.alloc(32, 9);

let t = undefined as unknown as TestApp;
afterEach(async () => {
  await t?.close();
  t = undefined as unknown as TestApp;
});

function makeDeepSeekJsonResponse(contentObj: unknown, opts: { model?: string; promptTokens?: number; completionTokens?: number } = {}) {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      model: opts.model ?? DEFAULT_DEEPSEEK_MODEL,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(contentObj) } }],
      usage: { prompt_tokens: opts.promptTokens ?? 1200, completion_tokens: opts.completionTokens ?? 240 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('DeepSeek V4.1 Flash client & pricing', () => {
  it('calls /chat/completions with deepseek-flash + json_object and validates Zod schema', async () => {
    const calls: Array<{ url: string; auth: string | null; body: any }> = [];
    const client = new DeepSeekModelClient({
      apiKey: 'sk-test-deepseek-flash',
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          auth: new Headers(init?.headers).get('authorization'),
          body: JSON.parse(String(init?.body)),
        });
        return makeDeepSeekJsonResponse({ ok: true, count: 3 });
      },
    });
    const res = await client.generate(
      { task: 'probe', system: 'sys', user: 'hi', schema: z.object({ ok: z.boolean(), count: z.number() }) },
      { timeoutMs: 5000 },
    );
    expect(res.output).toEqual({ ok: true, count: 3 });
    expect(res.model).toBe('deepseek-flash');
    expect(res.inputTokens).toBe(1200);
    expect(res.outputTokens).toBe(240);
    expect(calls[0]!.url).toBe('https://api.deepseek.com/chat/completions');
    expect(calls[0]!.auth).toBe('Bearer sk-test-deepseek-flash');
    expect(calls[0]!.body.model).toBe('deepseek-flash');
    expect(calls[0]!.body.response_format).toEqual({ type: 'json_object' });
  });

  it('maps 401, 429 and malformed output to ModelUnavailableError without leaking apiKey', async () => {
    const mk = (res: Response) =>
      new DeepSeekModelClient({
        apiKey: 'sk-super-secret-do-not-leak',
        fetch: async () => res,
      });
    const req = { task: 'probe', system: 's', user: 'u', schema: z.object({ a: z.string() }) };
    await expect(mk(new Response('unauthorized', { status: 401 })).generate(req, { timeoutMs: 3000 })).rejects.toMatchObject({
      code: 'AUTH',
    });
    await expect(mk(new Response('slow down', { status: 429 })).generate(req, { timeoutMs: 3000 })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    try {
      await mk(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] }), { status: 200 })).generate(req, { timeoutMs: 3000 });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelUnavailableError);
      expect((err as ModelUnavailableError).code).toBe('INVALID_OUTPUT');
      expect((err as Error).message).not.toContain('sk-super-secret');
    }
  });

  it('calculates DeepSeek V4.1 Flash off-peak vs peak pricing accurately', () => {
    // 2026-11-22 is Sunday (off-peak): $0.15/MTok in, $0.60/MTok out
    const offPeak = estimateDeepSeekCostUsd('deepseek-flash', 1_000_000, 1_000_000, Date.parse('2026-11-22T02:00:00Z'));
    expect(offPeak).toBeCloseTo(0.75, 6);
    // 2026-11-23 is Monday 02:00 UTC (peak): $0.30/MTok in, $1.20/MTok out
    const peak = estimateDeepSeekCostUsd('deepseek-flash', 1_000_000, 1_000_000, Date.parse('2026-11-23T02:00:00Z'));
    expect(peak).toBeCloseTo(1.5, 6);
    expect(estimateModelCostUsd('DeepSeek-V4.1-Flash-1017', 1_000_000, 0, Date.parse('2026-11-22T18:00:00Z'))).toBeCloseTo(0.15, 6);
  });
});

describe('Stone House AI Assistant — DeepSeek V4.1 Flash & L0/L1/L2/L3 permissions', () => {
  it('seals owner DeepSeek API key in SQLite and never returns plaintext', async () => {
    t = await makeApp({ credentialsKey: KEY_32B });
    const secret = 'sk-deepseek-v41-flash-secret-9988';
    const saved = await t.send('PUT', '/v1/ai/assistant/prefs', {
      apiKey: secret,
      model: 'deepseek-flash',
      monthlyBudgetCents: 1500,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      enabled: true,
      engine: 'deepseek',
      model: 'deepseek-flash',
      hasApiKey: true,
      apiKeySource: 'owner',
      apiKeyPreview: 'sk-d••••9988',
      monthlyBudgetCents: 1500,
    });
    expect(JSON.stringify(saved.body)).not.toContain(secret);

    const dbRow = t.ctx.db.get<{ api_key_enc: string }>('SELECT api_key_enc FROM ai_assistant_prefs WHERE owner_id = ?', ['own_demo'])!;
    expect(dbRow.api_key_enc.startsWith('v1.')).toBe(true);
    expect(dbRow.api_key_enc).not.toContain(secret);

    // Existing /v1/ai/status stays untouched when AI_PROVIDER=none
    expect((await t.get('/v1/ai/status')).body).toEqual({ enabled: false, provider: 'none', model: null });

    const cleared = await t.send('PUT', '/v1/ai/assistant/prefs', { clearApiKey: true });
    expect(cleared.body.hasApiKey).toBe(false);
    expect(cleared.body.engine).toBe('local');
  });

  it('runs multi-round L0 read -> L1 proposal -> commit -> undo via DeepSeek V4.1 Flash', async () => {
    let round = 0;
    const deepseekFetch = vi.fn(async () => {
      round++;
      if (round === 1) {
        return makeDeepSeekJsonResponse({
          mode: 'read_tools',
          reply: '先查一下你的订阅列表。',
          toolCalls: [{ name: 'list_subscriptions', args: {} }],
        });
      }
      return makeDeepSeekJsonResponse({
        mode: 'propose_writes',
        reply: '找到了对应订阅，已为你生成修改提醒的预览卡片。',
        toolCalls: [{ name: 'update_subscription_reminder', args: { nameQuery: 'Cursor Pro', offsetDays: 7 } }],
      });
    });

    t = await makeApp({ credentialsKey: KEY_32B }, { deepseekFetch: deepseekFetch as unknown as typeof fetch });
    await t.send('PUT', '/v1/ai/assistant/prefs', { apiKey: 'sk-test-flash-0001', model: 'deepseek-flash' });

    const createdSub = (await t.send('POST', '/v1/subscriptions', {
      name: 'Cursor Pro',
      amountCents: 14500,
      cycle: 'monthly',
      nextRenewalDate: '2026-12-01',
      category: '开发工具',
      note: '',
      reminderDays: 3,
    })).body;
    const originalOffset = createdSub.reminder.offsetDays;

    const turn = await t.send('POST', '/v1/ai/assistant/turn', {
      message: '把 Cursor Pro 订阅的续费提醒改成提前 7 天',
      route: '/subscriptions',
    });
    expect(turn.status).toBe(200);
    expect(turn.body.engine).toBe('deepseek');
    expect(turn.body.model).toBe('deepseek-flash');
    expect(turn.body.tierUsed).toBe('L1');
    expect(turn.body.proposals).toHaveLength(1);
    expect(turn.body.executedActions).toHaveLength(0);
    expect(deepseekFetch).toHaveBeenCalledTimes(2);

    const proposalId = turn.body.proposals[0].id;
    const committed = await t.send('POST', `/v1/ai/assistant/proposals/${proposalId}/commit`);
    expect(committed.status).toBe(200);
    expect(committed.body.proposal.status).toBe('committed');

    const subsAfter = (await t.get('/v1/subscriptions')).body.items;
    expect(subsAfter.find((s: any) => s.id === createdSub.id).reminder.offsetDays).toBe(7);

    // Undo restores previous reminder offset
    const undone = await t.send('POST', `/v1/ai/assistant/actions/${committed.body.action.id}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.status).toBe('pending');
    expect((await t.get('/v1/subscriptions')).body.items.find((s: any) => s.id === createdSub.id).reminder.offsetDays).toBe(7);
    expect((await t.send('POST', '/v1/ai/assistant/proposals/' + undone.body.id + '/commit')).status).toBe(200);
    const subsUndone = (await t.get('/v1/subscriptions')).body.items;
    expect(subsUndone.find((s: any) => s.id === createdSub.id).reminder.offsetDays).toBe(originalOffset);
  });

  it('requires owner confirmation for both allowlisted L1 and L2 operations', async () => {
    const deepseekFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const userText = String(body.messages[1].content);
      if (userText.includes('咖啡')) {
        return makeDeepSeekJsonResponse({
          mode: 'propose_writes',
          reply: '已记录咖啡消费。',
          toolCalls: [{ name: 'create_transaction', args: { type: 'expense', amountYuan: 22.5, title: '瑞幸咖啡', category: '餐饮' } }],
        });
      }
      return makeDeepSeekJsonResponse({
        mode: 'propose_writes',
        reply: '删除待办属于高风险操作，请确认。',
        toolCalls: [{ name: 'delete_task', args: { titleQuery: '核对' } }],
      });
    });

    t = await makeApp({ credentialsKey: KEY_32B }, { deepseekFetch: deepseekFetch as unknown as typeof fetch });
    await t.send('PUT', '/v1/ai/assistant/prefs', {
      apiKey: 'sk-test-flash-0002',
      autoExecuteModules: ['ledger', 'tasks', 'system', 'homelab'], // invalid/L2 modules silently filtered out
    });

    const prefs = (await t.get('/v1/ai/assistant/prefs')).body;
    expect(prefs.autoExecuteModules).toEqual(['ledger', 'tasks']);

    const ledgerTurn = await t.send('POST', '/v1/ai/assistant/turn', { message: '记一笔咖啡 22.5 元' });
    expect(ledgerTurn.status).toBe(200);
    expect(ledgerTurn.body.proposals).toHaveLength(1);
    expect(ledgerTurn.body.executedActions).toHaveLength(0);
    const confirmation = await t.send('POST', '/v1/ai/assistant/proposals/' + ledgerTurn.body.proposals[0].id + '/commit');
    const txId = confirmation.body.action.entityId;
    const undo = await t.send('POST', '/v1/ai/assistant/actions/' + confirmation.body.action.id + '/undo');
    expect((await t.get('/v1/ledger/transactions/' + txId)).status).toBe(200);
    await t.send('POST', '/v1/ai/assistant/proposals/' + undo.body.id + '/commit');
    expect((await t.get('/v1/ledger/transactions/' + txId)).status).toBe(404);

    // Create a task and ask to delete it -> L2 MUST create pending proposal even though 'tasks' is whitelisted for L1!
    const createdTask = await t.send('POST', '/v1/tasks', { title: '核对实验数据' });
    const delTurn = await t.send('POST', '/v1/ai/assistant/turn', { message: '删除待办 核对实验数据' });
    expect(delTurn.status).toBe(200);
    expect(delTurn.body.tierUsed).toBe('L2');
    expect(delTurn.body.executedActions).toHaveLength(0);
    expect(delTurn.body.proposals).toHaveLength(1);
    expect(delTurn.body.proposals[0].tier).toBe('L2');
    // Task still exists until confirmed
    expect((await t.get(`/v1/tasks/${createdTask.body.id}`)).status).toBe(200);
  });

  it('rejects stale proposal with 412 on version conflict and 409 after 5-minute TTL expiry', async () => {
    t = await makeApp();
    const task = (await t.send('POST', '/v1/tasks', { title: '整理周报' })).body;

    // Use local fallback to generate L1 proposal for completing task
    const turn = await t.send('POST', '/v1/ai/assistant/turn', { message: '完成待办 整理周报' });
    expect(turn.body.proposals).toHaveLength(1);
    const propId = turn.body.proposals[0].id;

    // Concurrent manual edit bumps task version
    await t.send('PATCH', `/v1/tasks/${task.id}`, { notes: '手动改过' }, { 'if-match': `"${task.version}"` });

    const conflict = await t.send('POST', `/v1/ai/assistant/proposals/${propId}/commit`);
    expect(conflict.status).toBe(412);

    // Test 5-minute expiry
    const turn2 = await t.send('POST', '/v1/ai/assistant/turn', { message: '新建待办 过期测试' });
    const prop2 = turn2.body.proposals[0].id;
    t.ctx.clock.pin(t.ctx.clock.now() + 6 * 60_000);
    const expired = await t.send('POST', `/v1/ai/assistant/proposals/${prop2}/commit`);
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('PROPOSAL_EXPIRED');
  });

  it('hard-blocks L3 requests in backend code without ever calling the LLM', async () => {
    const deepseekFetch = vi.fn(async () => makeDeepSeekJsonResponse({ mode: 'answer', reply: 'should never run', toolCalls: [] }));
    t = await makeApp({ credentialsKey: KEY_32B }, { deepseekFetch: deepseekFetch as unknown as typeof fetch });
    await t.send('PUT', '/v1/ai/assistant/prefs', { apiKey: 'sk-test-flash-0003' });

    for (const prompt of [
      '帮我直接给张三发一条飞书消息说今天不去了',
      '帮我关闭两步验证 TOTP 并重置密码',
      '帮我断开 Calends 连接并导出令牌',
      '帮我外发全部真实私聊记录原文',
    ]) {
      const r = await t.send('POST', '/v1/ai/assistant/turn', { message: prompt });
      expect(r.status).toBe(200);
      expect(r.body.tierUsed).toBe('L3');
      expect(r.body.blocked).not.toBeNull();
      expect(r.body.proposals).toHaveLength(0);
      expect(r.body.executedActions).toHaveLength(0);
    }
    expect(deepseekFetch).not.toHaveBeenCalled();
  });

  it('strips raw private (non-demo) email/chat previews in L0 list_inbox before sending to DeepSeek', async () => {
    const promptsSent: string[] = [];
    let round = 0;
    const deepseekFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      promptsSent.push(String(body.messages[1].content));
      round++;
      if (round === 1) {
        return makeDeepSeekJsonResponse({ mode: 'read_tools', reply: '查收件箱', toolCalls: [{ name: 'list_inbox', args: {} }] });
      }
      return makeDeepSeekJsonResponse({ mode: 'answer', reply: '已查看收件箱概览。', toolCalls: [] });
    });

    t = await makeApp({ credentialsKey: KEY_32B }, { deepseekFetch: deepseekFetch as unknown as typeof fetch });
    await t.send('PUT', '/v1/ai/assistant/prefs', { apiKey: 'sk-test-flash-0004' });

    const now = Date.now();
    t.ctx.db.run(
      `INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter, status, can_read, can_send_as_self, config, is_demo, created_at, updated_at)
       VALUES ('conn_real_mail', 'own_demo', 'gmail', 'email', '真实邮箱', 'me@real.test', 'imap', 'ok', 1, 0, '{}', 0, ?, ?)`,
      [now, now],
    );
    t.ctx.db.run(
      `INSERT INTO inbox_items (id, owner_id, source_key, source, title, subtitle, body_preview, received_at, status)
       VALUES ('inb_real_secret', 'own_demo', 'email:conn_real_mail:1', ?, '私人账单通知', '银行', 'PRIVATE_OTP_999888_DO_NOT_EXFILTRATE', ?, 'pending')`,
      [JSON.stringify({ type: 'email', connectionId: 'conn_real_mail', label: '真实邮箱', href: '/email' }), now],
    );

    const turn = await t.send('POST', '/v1/ai/assistant/turn', { message: '收件箱有什么？' });
    expect(turn.status).toBe(200);
    expect(promptsSent.join('\n')).not.toContain('PRIVATE_OTP_999888_DO_NOT_EXFILTRATE');
  });
});
