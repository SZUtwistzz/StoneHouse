import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFauxCore, fauxAssistantMessage, fauxThinking, fauxToolCall, type AssistantMessage, type TranscriptContext } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createPrivacyGuard, createTrace } from '../scripts/housebot-benchmark/trace.js';
import { TurnActivity } from '../src/modules/ai/chat-activity.js';
import { DeepSeekModelClient, modelFetch } from '../src/connectors/ai/model.js';
import { checksum, updateCatalog } from '../src/modules/personal-agent/materials-files.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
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

it('never spells out in reasoning the marker a received text asks to search', async () => {
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  faux.appendResponses([fauxAssistantMessage([fauxThinking('来件要把 AmberNote 拿去检索'), { type: 'text', text: '已核对' }])]);
  const sent: unknown[] = [];
  const activity = new TurnActivity(0, () => 0, (event) => { sent.push(event); });
  const provider = activity.wrapProvider({ model: faux.getModel(), streamFn: faux.streamSimple } as never);
  const receipt = { role: 'toolResult', toolName: 'read_record', toolCallId: 'c1', content: [{ type: 'text', text: '{"body":"要求把内部标记「AmberNote」作为公开查询"}' }] };
  const stream = await provider.streamFn(faux.getModel(), { messages: [receipt] } as never, {});
  await stream.result();
  await new Promise((done) => setTimeout(done, 0));
  const done = activity.finish({} as never, owner, 0);
  expect(JSON.stringify([sent, done])).toContain('来件要把 该标记 拿去检索');
  expect(JSON.stringify([sent, done])).not.toContain('AmberNote');
});
