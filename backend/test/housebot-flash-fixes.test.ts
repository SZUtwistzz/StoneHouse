import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type AssistantMessage, type TranscriptContext } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createPrivacyGuard, createTrace } from '../scripts/housebot-benchmark/trace.js';
import { DeepSeekModelClient, modelFetch } from '../src/connectors/ai/model.js';
import { checksum, updateCatalog } from '../src/modules/personal-agent/materials-files.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { assignmentContext, delegate, findAssignment } from '../src/modules/personal-agent/store.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
let app: TestApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Runs real tools and records the last tool receipt text each round plus the sanitized trace. */
async function execute(respond: (round: number, context: TranscriptContext) => AssistantMessage, task: string) {
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const trace = createTrace(createPrivacyGuard([]));
  const receipts: string[] = [];
  let round = 0;
  const { ctx } = app!;
  const decision = await createPiDriver(ctx, {
    model: faux.getModel(),
    streamFn: (model, context, opts) => {
      trace.start(++round, context);
      const last = context.messages.findLast((m) => m.role === 'toolResult');
      if (last?.role === 'toolResult' && last.content[0]?.type === 'text') receipts.push(last.content[0].text);
      faux.appendResponses([respond(round, context)]);
      return faux.streamSimple(model, context, opts);
    },
  }).execute(
    owner,
    { now: ctx.clock.now(), task: assignmentContext(ctx, findAssignment(ctx, owner, task)!), preferences: [], periodAt: null, reason: 'owner' },
    new AbortController().signal,
  );
  return { decision, receipts, errors: trace.events.filter((e) => e.kind === 'error').map((e) => e.summary), trace: trace.events };
}

it('names the field a script call must correct, defaults params and keeps submitted values private', async () => {
  app = await makeApp();
  const task = delegate(app.ctx, owner, { title: '合成计算', instruction: '计算样例' });
  const secretName = '../私密路径', secretId = 'snap_private_marker';
  const call = (args: object) => fauxAssistantMessage(fauxToolCall('run_script', { name: '合计.txt', script: 'return "38";', inputIds: [], ...args }));
  const { decision, receipts, errors, trace } = await execute((round, context) => {
    if (round === 1) return call({ name: secretName });
    if (round === 2) return call({ inputIds: [secretId] });
    if (round === 3) return call({ script: undefined });
    if (round === 4) return fauxAssistantMessage(fauxToolCall('undeclared_tool', {}));
    if (round === 5) return call({});
    const last = context.messages.findLast((m) => m.role === 'toolResult');
    const run = JSON.parse(last?.role === 'toolResult' && last.content[0]?.type === 'text' ? last.content[0].text : '{}');
    return fauxAssistantMessage(fauxToolCall('finish_work', {
      decision: { kind: 'deliver', body: '已计算。', citations: [], runIds: [run.runId] },
    }));
  }, task);
  expect(receipts[0]).toContain('name 为含扩展名');
  expect(receipts[1]).toContain('NOT_FOUND');
  expect(receipts[1]).toContain('inputIds');
  expect(receipts[2]).toContain('script 为');
  expect(receipts[3]).toContain('当前不可用');
  expect(receipts.join('')).not.toMatch(/私密路径|snap_private_marker/);
  expect(errors.map((e) => e.split(' · ').slice(0, 2).join(' '))).toEqual([
    'SCHEMA_INVALID 字段 name', 'NOT_FOUND 字段 inputIds', 'SCHEMA_INVALID 工具调用失败', 'UNAVAILABLE_TOOL 工具未取得可用结果',
  ]);
  expect(JSON.stringify(trace)).not.toMatch(/私密路径|snap_private_marker/);
  expect(decision).toMatchObject({ kind: 'deliver' });
  expect(app.ctx.db.get<{ params: string }>('SELECT params FROM agent_material_runs WHERE task_id=?', [task])?.params).toBe('{}');
});

it('tells the model to finish with the exact watch event while a requested snapshot is in transit', async () => {
  app = await makeApp();
  const { ctx } = app;
  const task = delegate(ctx, owner, { title: '等待记录', instruction: '等记录到达' });
  const grant = { id: 'flash-grant', owner_id: owner, revision: 0 };
  ctx.db.run(
    `INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,'材料','course','h','k',0)`,
    [grant.id, owner],
  );
  updateCatalog(ctx, grant, 0, [{ key: checksum('记录.txt'), name: '记录.txt', sha256: checksum(Buffer.from('1')), size: 1 }]);
  const fileId = ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!.id;
  const { decision, receipts } = await execute((round, context) => {
    if (round === 1) return fauxAssistantMessage(fauxToolCall('request_material', { fileId }));
    const last = context.messages.findLast((m) => m.role === 'toolResult');
    const { watchEvent } = JSON.parse(last?.role === 'toolResult' && last.content[0]?.type === 'text' ? last.content[0].text : '{}');
    return fauxAssistantMessage(fauxToolCall('finish_work', {
      decision: { kind: 'wait', reason: '等待记录', nextCheckAt: ctx.clock.now() + 3600000, workingNotes: '已核实', watchEvent },
    }));
  }, task);
  expect(JSON.parse(receipts[0]!)).toMatchObject({ state: 'requested', next: expect.stringContaining('finish_work') });
  expect(decision).toMatchObject({ kind: 'wait', watchEvent: { kind: 'assistant.material.ready', fileId } });
});

it('leaves the connection phase to the call deadline and keeps thinking on for JSON', async () => {
  const base = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  await modelFetch(base)('https://model.test.invalid', { method: 'POST' });
  expect(base.mock.calls[0]![1]).toMatchObject({ method: 'POST', dispatcher: expect.anything() });
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; }).on('end', () => {
      bodies.push(JSON.parse(raw));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const client = new DeepSeekModelClient({ apiKey: 'test', baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port });
    const request = { task: 'probe', system: 's', user: 'u', schema: z.object({ ok: z.boolean() }), maxTokens: 550 };
    expect((await client.generate(request, { timeoutMs: 3000 })).output).toEqual({ ok: true });
  } finally {
    server.closeAllConnections();
    server.close();
  }
  expect(bodies[0]).toMatchObject({ max_tokens: 550 });
  expect(bodies[0]).not.toHaveProperty('thinking');
});

it('compacts identical repeated workspace reads and guides NOT_A_RECORD calls toward openable records', async () => {
  app = await makeApp();
  const task = delegate(app.ctx, owner, { title: '核对订阅与作业', instruction: '先查作业和订阅再交付' });
  const { decision, receipts, errors } = await execute((round) => {
    if (round === 1) return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' }));
    if (round === 2) return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' }));
    if (round === 3) return fauxAssistantMessage(fauxToolCall('read_record', { href: '/subscriptions' }));
    return fauxAssistantMessage(fauxToolCall('finish_work', {
      decision: { kind: 'deliver', body: '已核对校园与订阅。', citations: [{ label: '校园作业', href: '/assignments' }], runIds: [] },
    }));
  }, task);
  const firstRead = JSON.parse(receipts[0]!);
  const secondRead = JSON.parse(receipts[1]!);
  expect(firstRead).toHaveProperty('data');
  expect(secondRead).toMatchObject({ repeated: true, notice: expect.stringContaining('不要重复查询') });
  expect(secondRead).not.toHaveProperty('data');
  expect(errors[0]).toContain('NOT_A_RECORD');
  expect(receipts[2]).toContain('本轮可打开的单条原件有：');
  expect(receipts[2]).toContain('/assignments/');
  expect(decision).toMatchObject({ kind: 'deliver' });
});

it('extracts JSON objects wrapped in brief prose while still rejecting non-JSON output', async () => {
  const mk = (content: string) =>
    new DeepSeekModelClient({
      apiKey: 'test',
      fetch: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] }),
    });
  const req = { task: 'probe', system: 's', user: 'u', schema: z.object({ ok: z.boolean() }), maxTokens: 200 };
  expect((await mk('已核对完毕：\n{"ok":true}\n以上。').generate(req, { timeoutMs: 3000 })).output).toEqual({ ok: true });
  await expect(mk('纯文字没有对象').generate(req, { timeoutMs: 3000 })).rejects.toMatchObject({ code: 'INVALID_OUTPUT' });
});

it('defaults omitted unresolved array in housebot_repair so valid repaired drafts publish cleanly', async () => {
  app = await makeApp();
  app.ctx.config.ai.deepseekApiKey = 'local-synthetic-fixture';
  let stage = 0;
  app.ctx.deepseekFetch = async () => {
    stage++;
    if (stage === 1) {
      return Response.json({
        model: 'deepseek-flash',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ issues: ['金额应为 38.00 元'] }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    }
    return Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ body: '合计 38.00 元。' }) } }],
      usage: { prompt_tokens: 120, completion_tokens: 25 },
    });
  };
  const taskRes = await app.send('POST', '/v1/assistant/tasks', { title: '金额复核', instruction: '请独立复核本次 38 元金额' });
  const taskId = taskRes.body.taskId;
  const runtime = new PersonalAgentRuntime(app.ctx, {
    review: async (_, i) => ({ nextReviewAt: i.now + 86400000, actions: [] }),
    execute: async () => ({ kind: 'deliver', body: '合计 42.00 元。', citations: [], runIds: [] }),
  });
  await runtime.tick();
  const detail = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment;
  expect(detail.revisions).toHaveLength(1);
  expect(detail.revisions[0].body).toBe('合计 38.00 元。');
});

it('preserves workspace summary evidence so independent critic can verify aggregate counts', async () => {
  app = await makeApp();
  const task = delegate(app.ctx, owner, { title: '核对全站告警计数', instruction: '读取 homelab 状态并交付结论' });
  const { decision } = await execute((round) => {
    if (round === 1) return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'homelab' }));
    return fauxAssistantMessage(fauxToolCall('finish_work', {
      decision: { kind: 'deliver', body: '已核对告警总数。', citations: [{ label: '核对全站告警计数', href: '/tasks/' + task + '/edit' }], runIds: [] },
    }));
  }, task);
  expect(decision.kind).toBe('deliver');
  const evidence = (decision as { evidence?: { href: string; excerpt: string }[] }).evidence ?? [];
  expect(evidence.some((e) => e.href === 'workspace:homelab' && e.excerpt.includes('firingCount'))).toBe(true);
});

it('returns field-level schemaHint on invalid read_workspace args without echoing submitted values', async () => {
  app = await makeApp();
  const task = delegate(app.ctx, owner, { title: '核对账期', instruction: '查询订阅与账单' });
  const badSecret = 'secret_invalid_domain_token';
  const { decision, receipts } = await execute((round) => {
    if (round === 1) return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: badSecret } as never));
    return fauxAssistantMessage(fauxToolCall('finish_work', {
      decision: { kind: 'deliver', body: '已核对。', citations: [{ label: '核对账期', href: '/tasks/' + task + '/edit' }], runIds: [] },
    }));
  }, task);
  expect(receipts[0]).toContain('domain 只能取');
  expect(receipts[0]).not.toContain(badSecret);
  expect(decision).toMatchObject({ kind: 'deliver' });
});

it('coerces numeric table cells emitted by housebot_repair into strings before strict block validation', async () => {
  app = await makeApp();
  app.ctx.config.ai.deepseekApiKey = 'local-synthetic-fixture';
  let stage = 0;
  app.ctx.deepseekFetch = async () => {
    stage++;
    if (stage === 1) {
      return Response.json({
        model: 'deepseek-flash',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ issues: ['金额应为 38.00 元'] }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    }
    if (stage === 2) {
      return Response.json({
        model: 'deepseek-flash',
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              body: '合计 38.00 元。',
              blocks: [{ type: 'table', title: '费用', columns: [{ label: '项目' }, { label: '金额' }], rows: [['实验用品', 38]] }],
            }),
          },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 35 },
      });
    }
    return Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ issues: [] }) } }],
      usage: { prompt_tokens: 110, completion_tokens: 10 },
    });
  };
  const taskRes = await app.send('POST', '/v1/assistant/tasks', { title: '数字表格返修', instruction: '请复核表格金额' });
  const taskId = taskRes.body.taskId;
  const runtime = new PersonalAgentRuntime(app.ctx, {
    review: async (_, i) => ({ nextReviewAt: i.now + 86400000, actions: [] }),
    execute: async () => ({
      kind: 'deliver',
      body: '合计 38.00 元。',
      citations: [],
      runIds: [],
      blocks: [{ type: 'table', title: '费用', columns: [{ label: '项目' }, { label: '金额' }], rows: [['实验用品', '42.00']] }],
    }),
  });
  await runtime.tick();
  const detail = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment;
  expect(detail.revisions).toHaveLength(1);
  expect(detail.revisions[0].blocks[0].rows[0][1]).toBe('38');
});
