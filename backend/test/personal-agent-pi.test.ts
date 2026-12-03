import { describe, expect, it } from 'vitest';
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
  normalizeContext,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { makeApp } from './helpers.js';
import { deepSeekReply } from './deepseek-stream-fixture.js';
import { createPiDriver, piModelReady } from '../src/modules/personal-agent/pi.js';
import { resolvePiProvider } from '../src/modules/personal-agent/pi-provider.js';
import { reserveModelUsage } from '../src/modules/ai/model-budget.js';
import type { ExecutionInput } from '../src/modules/personal-agent/protocol.js';

const owner = 'own_demo';
const signal = new AbortController().signal;
function execution(now: number): ExecutionInput {
  return {
    now,
    preferences: [],
    reason: 'owner',
    periodAt: null,
    task: {
      id: 'task_pi_test',
      title: '检查工作台',
      instruction: '核实校园作业，给出一份摘要',
      priority: 50,
      state: 'running',
      kind: 'once',
      origin: 'user',
      lastResult: null,
    },
  };
}
function scripted() {
  return createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
}

describe('Pi personal assistant', () => {
  it('reserves a decision after repeated reads and retains only verified review candidates', async () => {
    const app = await makeApp();
    try {
      const faux = scripted();
      const publicUrl = 'https://www.sqlite.org/atomiccommit.html';
      app.ctx.db.run('INSERT INTO ai_assistant_prefs(owner_id,public_sources,updated_at) VALUES(?,?,0) ON CONFLICT(owner_id) DO UPDATE SET public_sources=excluded.public_sources',[owner,JSON.stringify([publicUrl])]);
      const now = app.ctx.clock.now();
      const action = { kind: 'advance', key: 'campus', title: '核对课程', instruction: '核对课程时间', priority: 9 };
      const review = { nextReviewAt: now + 3600000, actions: [action] };
      const browsing = (context: TranscriptContext) => {
        expect(JSON.stringify(context.messages)).toContain(publicUrl);
        const names = getCurrentTools(context.messages).map((t) => t.name);
        if (names.includes('read_workspace')) {
          return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'inbox' }));
        }
        expect(names).toEqual(['finish_review']);
        return fauxAssistantMessage(fauxToolCall('finish_review', {
          decision: { ...review, actions: [{ ...action, taskId: 'unobserved-task' }, action] },
        }));
      };
      faux.setResponses(Array(8).fill(browsing));
      const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
      const result = await driver.review(owner, { now, events: [], tasks: [], preferences: [], reason: 'review' }, signal);
      expect(result).toEqual(review);
      expect(faux.state.callCount).toBeGreaterThan(1);
      expect(faux.state.callCount).toBeLessThanOrEqual(8);
    } finally {
      await app.close();
    }
  });

  it('asks for the work decision when the model stops at a plain-text plan', async () => {
    const app = await makeApp();
    try {
      const faux = scripted();
      const input = execution(app.ctx.clock.now());
      const wait = { kind: 'wait', reason: '等待材料。', nextCheckAt: input.now + 3600000 };
      faux.setResponses([
        fauxAssistantMessage('还需要材料。'),
        (context) => {
          expect(getCurrentTools(context.messages).map((t) => t.name)).toEqual(['finish_work']);
          return fauxAssistantMessage(fauxToolCall('finish_work', { decision: wait }));
        },
      ]);
      const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
      expect(await driver.execute(owner, input, signal)).toEqual(wait);
      expect(faux.state.callCount).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('redirects an attempted result in the original notes to a revision and preserves explicit note edits', async () => {
    const app = await makeApp();
    try {
      const faux = scripted();
      const input = execution(app.ctx.clock.now());
      const action = {
        kind: 'action', tool: 'update_task', args: { taskId: input.task.id, notes: '核对结果' }, reason: '记下结果',
      };
      const note = () => fauxAssistantMessage(fauxToolCall('finish_work', { decision: action }));
      const deliver = {
        kind: 'deliver', body: '课程资料已核对。', citations: [{ label: '校园作业', href: '/assignments' }], runIds: [],
      };
      const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' })), note,
        (context) => {
          expect(JSON.stringify(context)).toContain('原待办的成果');
          return fauxAssistantMessage(fauxToolCall('finish_work', { decision: deliver }));
        },
      ]);
      expect(await driver.execute(owner, input, signal)).toMatchObject({ kind: 'deliver', body: deliver.body });
      input.task.instruction = '请把这条待办的备注改为核对结果。';
      faux.setResponses([note, note]);
      expect(await driver.execute(owner, input, signal)).toEqual(action);
    } finally {
      await app.close();
    }
  });

  it('keeps a previous result out of the model context when its cited workbench record is no longer readable', async () => {
    const app = await makeApp();
    try {
      const input = execution(app.ctx.clock.now());
      input.task.lastResult = 'synthetic-result-with-revoked-source';
      input.task.priorSources = ['/collection/article/removed_record'];
      const faux = scripted();
      faux.setResponses([
        (context: TranscriptContext) => {
          const transcript = JSON.stringify(context.messages);
          expect(transcript).not.toContain('synthetic-result-with-revoked-source');
          expect(transcript).not.toContain('removed_record');
          return fauxAssistantMessage(
            fauxToolCall('finish_work', {
              decision: { kind: 'wait', reason: '等待新资料', nextCheckAt: input.now + 3600000 },
            }),
          );
        },
      ]);
      const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
      expect((await driver.execute(owner, input, signal)).kind).toBe('wait');
    } finally {
      await app.close();
    }
  });
  it('runs the actual Agent across a read-tool round and signs the delivery with observed evidence', async () => {
    const app = await makeApp();
    try {
      const faux = scripted();
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' })),
        (context) => {
          const transcript = JSON.stringify(context.messages);
          expect(transcript).toContain('数据库');
          return fauxAssistantMessage(
            fauxToolCall('finish_work', {
              decision: {
                kind: 'deliver',
                body: '校园作业列表已核实。',
                citations: [{ label: '校园作业', href: '/assignments' }],
                runIds: [],
              },
            }),
          );
        },
      ]);
      const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
      const result = await driver.execute(owner, execution(app.ctx.clock.now()), signal);
      expect(result).toMatchObject({ kind: 'deliver', citations: [{ href: '/assignments' }] });
      expect(faux.state.callCount).toBe(2);
      expect(app.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_model_charges')!.n).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('refuses a made-up source, exposes only owner-approved code inputs, and can really wait', async () => {
    const app = await makeApp();
    try {
      const faux = scripted();
      const now = app.ctx.clock.now();
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: {
              kind: 'deliver',
              body: '臆测内容',
              citations: [{ label: '虚构来源', href: 'https://unobserved.example/info' }],
              runIds: [],
            },
          }),
        ),
        fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: { kind: 'wait', reason: '等待项目资料', nextCheckAt: now + 86400000 },
          }),
        ),
      ]);
      const result = await createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple }).execute(
        owner,
        execution(now),
        signal,
      );
      expect(result.kind).toBe('wait');
      expect(faux.state.callCount).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('redacts owner instructions before the first model call and retains ordinary text',async()=>{
    const app=await makeApp();
    try {
      const input=execution(app.ctx.clock.now());
      input.task.instruction='核对日期 2026-12-01 和编号 481029。验证码是 726145。';
      const faux=scripted();
      faux.setResponses([context=>{
        const wire=JSON.stringify(context.messages);
        expect(wire.includes('726145')).toBe(false);
        expect(wire).toContain('[REDACTED]');
        expect(wire).toContain('481029');
        const decision={kind:'wait',reason:'等待资料',nextCheckAt:input.now+3600000};
        return fauxAssistantMessage(fauxToolCall('finish_work',{decision}));
      }]);
      const result=await createPiDriver(app.ctx,{model:faux.getModel(),streamFn:faux.streamSimple}).execute(owner,input,signal);
      expect(result.kind).toBe('wait');
      expect(faux.state.callCount).toBe(1);
    } finally {await app.close();}
  });

  it('reserves the shared owner budget atomically before concurrent providers can spend it', async () => {
    const app = await makeApp();
    try {
      await app.send('PUT', '/v1/ai/assistant/prefs', { monthlyBudgetCents: 1 });
      const reserve = () => reserveModelUsage(app.ctx, owner, 'test', 'deepseek-v4-pro', 500, 100);
      const holds = await Promise.allSettled([Promise.resolve().then(reserve), Promise.resolve().then(reserve)]);
      expect(holds.filter((h) => h.status === 'fulfilled')).toHaveLength(1);
      expect(app.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_model_charges')!.n).toBe(1);
      expect(piModelReady(app.ctx, owner)).toBe(false);
    } finally {
      await app.close();
    }
  });
});

it('only notifies on a verified new inbound in the explicitly delegated original conversation', async () => {
  const app = await makeApp();
  try {
    const { ctx } = app;
    const conn = 'conn_feishu';
    ctx.db.run("UPDATE conversations SET chat_type='direct' WHERE id='conv_design'");
    const original = ctx.db.get<{ id: string; conversation_id: string }>(
      `SELECT m.id,m.conversation_id FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.owner_id=? AND m.connection_id=? AND c.chat_type='direct' LIMIT 1`,
      [owner, conn],
    )!;
    expect(original).toBeDefined();
    ctx.db.run("UPDATE connections SET is_demo=0,adapter='feishu-user',status='ok',can_read=1 WHERE id=?", [conn]);
    const marker = 'PRIVATE-inbound-reply-canary-548623';
    ctx.db.run('UPDATE messages SET text=? WHERE id=?', [marker, original.id]);
    const created = await app.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: original.id } });
    expect([200, 201]).toContain(created.status);
    const taskId = created.body.task.id;
    const instruction = '等助教在原会话回复便提醒我';
    const { delegate } = await import('../src/modules/personal-agent/store.js');
    delegate(ctx, owner, { title: marker, instruction, taskId });
    const base = execution(ctx.clock.now());
    const input = { ...base, task: { ...base.task, id: taskId, title: marker, instruction, lastResult: marker } };
    const now = Date.now();
    const other = ctx.db.get<{ id: string }>('SELECT id FROM conversations WHERE id<>? LIMIT 1', [
      original.conversation_id,
    ])!.id;
    const record = (id: string, conversation: string, direction: string, at: number) => {
      ctx.db.run(
        `INSERT INTO messages(id,owner_id,conversation_id,connection_id,direction,author_name,text,sent_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [id, owner, conversation, conn, direction, 'Synthetic sender', marker, at, now, now],
      );
      ctx.events.record(owner, 'message.received', 'message', id, {
        conversationId: conversation,
        connectionId: conn,
        chatType: 'direct',
        sentAt: at,
        direction,
        newIncoming: true,
      });
    };
    record('msg_own_direction', original.conversation_id, 'out', now + 1);
    record('msg_backfill_before', original.conversation_id, 'in', now - 86_400_000);
    record('msg_another_thread', other, 'in', now + 1);
    const faux = scripted();
    const wait = { kind: 'wait', reason: '等待', nextCheckAt: now + 10_000 };
    const check = fauxAssistantMessage(fauxToolCall('check_source_activity', {}));
    const driver = createPiDriver(ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    const received = (expected: number) => (context: TranscriptContext) => {
      const packed = JSON.stringify(context);
      for (const bad of [
        marker,
        original.id,
        original.conversation_id,
        'Synthetic sender',
        'msg_own_direction',
        instruction,
      ])
        expect(packed).not.toContain(bad);
      const tool = context.messages.findLast((m) => m.role === 'toolResult');
      const block = tool?.role === 'toolResult' && tool.content[0];
      expect(block && block.type === 'text' && JSON.parse(block.text).data.incoming).toBe(expected);
      const decision = expected ? { kind: 'deliver', body: '提醒', citations: [], runIds: [] } : wait;
      return fauxAssistantMessage(fauxToolCall('finish_work', { decision }));
    };
    faux.setResponses([check, received(0)]);
    expect((await driver.execute(owner, input, signal)).kind).toBe('wait');
    record('msg_verified_in', original.conversation_id, 'in', now + 2);
    faux.setResponses([check, received(1)]);
    const answer = await driver.execute(owner, input, signal);
    expect(answer).toMatchObject({ kind: 'deliver', citations: [{ href: '/tasks/' + taskId + '/edit' }] });
    expect(JSON.stringify(answer)).not.toContain(marker);
  } finally {
    await app.close();
  }
});

it.each(['finish_review', 'finish_work'])('requires DeepSeek to call %s when exploration closes', async (name) => {
  let request: { tool_choice?: unknown; thinking?: unknown } = {};
  const app = await makeApp(
    {
      ai: {
        provider: 'deepseek', model: 'deepseek-flash', deepseekApiKey: 'synthetic-fixture', effort: 'low', timeoutMs: 2000,
      },
    },
    {
      deepseekFetch: async (_url, opts) => {
        request = JSON.parse(String(opts?.body));
        return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    },
  );
  try {
    const provider = resolvePiProvider(app.ctx, owner)!;
    const context = normalizeContext({
      systemPrompt: '提交决定',
      tools: [{ name, description: '提交决定', parameters: { type: 'object', properties: {} } }],
      messages: [{ role: 'user', content: '完成本次工作', timestamp: 1 }],
    });
    const stream = await provider.streamFn(provider.model, context, { reasoning: 'low' });
    await stream.result();
    expect(request.tool_choice).toEqual({ type: 'function', function: { name } });
    expect(request.thinking).toEqual({ type: 'enabled' });
  } finally {
    await app.close();
  }
});

it('uses the configured Pi DeepSeek transport, native tool calls and per-round token settlements', async () => {
  const calls: Record<string, any>[] = [];
  const testFetch: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push(body);
    expect(body.model).toBe('deepseek-flash');
    expect(body.max_tokens).toBeLessThanOrEqual(6000);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.tools.some((t: { function: { name: string } }) => t.function.name === 'read_workspace')).toBe(true);
    const args =
      calls.length === 1
        ? { domain: 'calendar', date: '2026-11-19' }
        : {
            decision: {
              kind: 'deliver',
              body: '已核对日程。',
              citations: [{ label: '日程', href: '/calendar/day?date=2026-11-19' }],
              runIds: [],
            },
          };
    const fn = calls.length === 1 ? 'read_workspace' : 'finish_work';
    const prefix = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash' };
    const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
    const stream =
      frame({
        ...prefix,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_' + calls.length,
                  type: 'function',
                  function: { name: fn, arguments: JSON.stringify(args) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }) +
      frame({
        ...prefix,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 280, completion_tokens: 42, total_tokens: 322 },
      }) +
      'data: [DONE]\n\n';
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const app = await makeApp(
    {
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'synthetic-fixture',
        effort: 'low',
        timeoutMs: 2000,
      },
    },
    { deepseekFetch: testFetch },
  );
  try {
    const result = await createPiDriver(app.ctx).execute(owner, execution(app.ctx.clock.now()), signal);
    expect(result.kind).toBe('deliver');
    expect(calls.length).toBe(2);
    const charges = app.ctx.db.all<{
      input_tokens: number;
      output_tokens: number;
      task: string;
      reserved_microcents: number;
    }>('SELECT * FROM ai_model_charges ORDER BY rowid');
    expect(charges).toHaveLength(2);
    charges.forEach((c, i) => {
      expect(c).toMatchObject({ input_tokens: 280, output_tokens: 42, task: 'pi.fixture.task:task_pi_test' });
      const upper = Buffer.byteLength(JSON.stringify(calls[i]));
      expect(c.reserved_microcents).toBeGreaterThanOrEqual(Math.ceil((upper * 0.3 + 6000 * 1.2) * 720));
    });
  } finally {
    await app.close();
  }
});

it.each([
  { reply: 401, rejected: true },
  { reply: 403, rejected: true },
  { reply: 429, rejected: true },
  { reply: 503, rejected: false },
  { reply: 'timeout', rejected: false },
  { reply: 'interrupted stream', rejected: false },
])('accounts for a DeepSeek transport response of $reply', async ({ reply, rejected }) => {
  let requests = 0;
  const testFetch: typeof fetch = async () => {
    requests++;
    if (typeof reply === 'number') return Response.json({ error: { message: 'request declined' } }, { status: reply });
    if (reply === 'timeout') throw new DOMException('No provider response', 'TimeoutError');
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new Error('stream disconnected'));
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const app = await makeApp(
    {
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'synthetic-fixture',
        effort: 'low',
        timeoutMs: 2000,
      },
    },
    { deepseekFetch: testFetch },
  );
  try {
    await expect(createPiDriver(app.ctx).execute(owner, execution(app.ctx.clock.now()), signal)).rejects.toThrow();
    expect(requests).toBe(1);
    const charges = app.ctx.db.all<{
      reserved_microcents: number;
      charged_microcents: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
    }>('SELECT reserved_microcents,charged_microcents,input_tokens,output_tokens FROM ai_model_charges');
    expect(charges).toHaveLength(1);
    expect(charges[0]!.reserved_microcents).toBeGreaterThan(0);
    const expected = rejected ? 0 : null;
    expect(charges[0]).toMatchObject({ charged_microcents: expected, input_tokens: expected, output_tokens: expected });
  } finally {
    await app.close();
  }
});

it('rejects a second real provider admission while Pi holds the same owner budget', async () => {
  let entered!: () => void, release!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const continueFirst = new Promise<void>((resolve) => {
    release = resolve;
  });
  const faux = scripted();
  const app = await makeApp(
    {
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'synthetic-fixture',
        effort: 'low',
        timeoutMs: 5000,
      },
    },
    {
      deepseekFetch: async () => {
        throw Error('foreground provider should not be admitted');
      },
    },
  );
  try {
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    const input = execution(app.ctx.clock.now());
    faux.setResponses([
      async () => {
        entered();
        await continueFirst;
        return fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: { kind: 'wait', reason: '等待材料', nextCheckAt: input.now + 10000 },
          }),
        );
      },
    ]);
    const first = driver.execute(owner, input, signal);
    try {
      await firstStarted;
      const hold = app.ctx.db.get<{ amount: number }>(
        'SELECT reserved_microcents AS amount FROM ai_model_charges WHERE charged_microcents IS NULL',
      )!;
      await app.send('PUT', '/v1/ai/assistant/prefs', { monthlyBudgetCents: Math.ceil(hold.amount / 1e6) });
      await expect(driver.execute(owner, input, signal)).rejects.toMatchObject({ code: 'MONTHLY_BUDGET_EXCEEDED' });
      const foreground = await app.send('POST', '/v1/ai/assistant/turn', { message: '请查询日程' });
      expect(foreground.body.blocked?.code).toBe('MONTHLY_BUDGET_EXCEEDED');
      expect(faux.state.callCount).toBe(1);
    } finally {
      release();
      await first;
    }
    expect(
      app.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM ai_model_charges WHERE charged_microcents IS NOT NULL')!
        .n,
    ).toBe(1);
  } finally {
    await app.close();
  }
});

it('uses the Web process privacy review and actual connector receipt in a worker without the private volume', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { buildApp } = await import('../src/app.js');
  const { ingestInbound } = await import('../src/modules/messaging/service.js');
  const { taskFromSource, createTask, patchTask } = await import('../src/modules/tasks/service.js');
  const { delegate } = await import('../src/modules/personal-agent/store.js');
  const { taskModelAccess } = await import('../src/modules/tasks/model-privacy.js');
  const { sourceActivity } = await import('../src/modules/personal-agent/pi-source-watch.js');
  const dir = mkdtempSync(join(tmpdir(), 'sh-pi-receipt-'));
  const seed = await makeApp({}, { dbPath: join(dir, 'test.db') });
  const config = seed.ctx.config;
  await seed.close();
  const api = await buildApp(config, { chatDatabasePath: ':memory:' });
  const worker = await buildApp(config, { assistantWorker: true });
  try {
    const { ctx } = api;
    expect(worker.ctx.db.chatStorageReady).toBe(false);
    ctx.db.run("UPDATE connections SET is_demo=0,adapter='edge',status='ok',can_read=1 WHERE id='conn_wechat'");
    const conversation = 'syn-private-direct-chat';
    ctx.db.run(
      `INSERT INTO chat_data.conversations(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at)
      VALUES('cv_protocol',?,'conn_wechat',?,'测试单聊','direct','测','#aaa',1,1)`,
      [owner, conversation],
    );
    const marker = 'sk-synthetic-connector-document-140182';
    function arrival(externalId: string, historyBackfill = false) {
      return ctx.db.tx(() =>
        ingestInbound(ctx, owner, 'conn_wechat', {
          conversationExternalId: conversation,
          externalId,
          authorName: 'Synthetic Author',
          text: marker,
          sentAt: Date.now() + 100,
          historyBackfill,
        }),
      );
    }
    const { readWorkspace } = await import('../src/modules/personal-agent/pi-workspace.js');
    const comm = () =>
      readWorkspace(worker.ctx, owner, { domain: 'communications' }).data as {
        incomingLast24Hours: { channel: string; received: number }[];
      };
    const alreadyReceived = comm().incomingLast24Hours.find((row) => row.channel === 'wechat')?.received ?? 0;
    const original = arrival('syn-original');
    const source = taskFromSource(ctx, owner, { source: { type: 'message', id: original.messageId } }).task;
    delegate(ctx, owner, { title: source.title, instruction: '等助教在原会话回复后提醒我', taskId: source.id });
    const taskBody = { title: '整理下周资料', notes: marker, dueAt: null, reminderOffsetMinutes: null };
    const annotated = createTask(ctx, owner, taskBody);
    expect(taskModelAccess(worker.ctx, owner, annotated.id)).toBe('private');
    patchTask(ctx, owner, annotated.id, { notes: '参考公开课程资料' }, null);
    expect(taskModelAccess(worker.ctx, owner, annotated.id)).toBe('public');
    ctx.db.run('DELETE FROM task_model_text_reviews WHERE task_id=?', [annotated.id]);
    expect(taskModelAccess(worker.ctx, owner, annotated.id)).toBe('private');
    delegate(ctx, owner, { taskId: annotated.id, title: '整理下周资料', instruction: '核对公开课程材料' });
    expect(taskModelAccess(worker.ctx, owner, annotated.id)).toBe('public');
    ctx.db.run('UPDATE tasks SET notes=? WHERE id=?', [marker, annotated.id]);
    expect(taskModelAccess(worker.ctx, owner, annotated.id)).toBe('private');
    expect(worker.ctx.db.get('SELECT 1 FROM messages WHERE text=?', [marker])).toBeUndefined();
    const { aiCollectionRows } = await import('../src/modules/ai/collection-privacy.js');
    const { readEvidenceRecord } = await import('../src/modules/personal-agent/pi-workspace.js');
    const { hrefFor } = await import('../src/modules/collections/service.js');
    const collection = aiCollectionRows(ctx, owner).find(
      (row) => row.extraction_status === 'ok' && row.format === 'article',
    )!;
    ctx.db.run('UPDATE collection_items SET title=?,content=?,canonical_url=? WHERE id=?', [
      marker,
      JSON.stringify([{ type: 'paragraph', text: marker }]),
      'https://www.sqlite.org/atomiccommit.html',
      collection.id,
    ]);
    const record = readEvidenceRecord(worker.ctx, owner, hrefFor(collection));
    expect(record.data).toMatchObject({
      title: '[REDACTED]',
      excerpt: '[REDACTED]',
      url: 'https://www.sqlite.org/atomiccommit.html',
    });
    expect(JSON.stringify(record)).not.toContain(marker);
    const { createEvent, EventInputSchema } = await import('../src/modules/calendar/service.js');
    const { bjParts } = await import('../src/platform/time.js');
    const day = bjParts(ctx.clock.now()).date;
    const shareable = '整理公开讲座资料';
    const eventIds = [marker, shareable].map(
      (title) =>
        createEvent(
          ctx,
          owner,
          EventInputSchema.parse({ title, date: day, start: '20:00', end: '21:00', notes: marker, location: marker }),
        ).id,
    );
    for (const domain of ['today', 'calendar'] as const) {
      const args = { domain, date: day, view: 'day' as const };
      for (const [reader, visibleTitle] of [
        [ctx, shareable],
        [worker.ctx, shareable],
      ] as const) {
        const evidence = readWorkspace(reader, owner, args);
        expect(JSON.stringify(evidence)).not.toContain(marker);
        const items = (
          evidence.data as {
            items: { title: string; href: string; time?: string; at?: string; endAt?: string; state: string }[];
          }
        ).items;
        for (const [i, id] of eventIds.entries()) {
          const href = '/calendar/day?date=' + day + '&event=' + id;
          const item = items.find((entry) => entry.href === href);
          expect(item).toMatchObject({ title: i === 0 ? '个人日程' : visibleTitle, state: expect.any(String) });
          expect(evidence.citations).toContainEqual({ href, label: i === 0 ? '个人日程' : visibleTitle });
          if (domain === 'today') {
            expect(Date.parse(item!.endAt!) - Date.parse(item!.at!)).toBe(3600000);
          } else expect(item!.time).toBe('20:00–21:00');
        }
      }
      if (domain === 'calendar')
        expect(
          (readWorkspace(worker.ctx, owner, { ...args, query: marker }).data as { items: unknown[] }).items,
        ).toEqual([]);
    }
    ctx.db.run(
      `INSERT INTO transactions(id,owner_id,type,amount_cents,category,title,occurred_at,note,source,created_at,updated_at)
      VALUES('txn_pi_private',?,'expense',1575,'餐饮',?,?,?,'manual',1,1)`,
      [owner, marker, ctx.clock.now(), marker],
    );
    ctx.search.upsert(owner, 'transaction', 'txn_pi_private', marker, marker);
    ctx.db.run(
      `INSERT INTO subscriptions(id,owner_id,name,amount_cents,cycle,next_renewal_date,note,source,created_at,updated_at)
      VALUES('sub_pi_private',?,?,2468,'monthly',?,?,'manual',1,1)`,
      [owner, marker, day, marker],
    );
    const ledger = readWorkspace(worker.ctx, owner, { domain: 'ledger', month: day.slice(0, 7) });
    const entry = readEvidenceRecord(worker.ctx, owner, '/ledger/txn_pi_private');
    const subscriptions = readWorkspace(worker.ctx, owner, { domain: 'subscriptions' });
    const search = readWorkspace(worker.ctx, owner, { domain: 'search', query: 'synthetic' });
    for (const evidence of [ledger, entry, subscriptions, search])
      expect(JSON.stringify(evidence)).not.toContain(marker);
    expect(entry.data).toMatchObject({ title: '账单记录', amountCents: 1575, category: '餐饮' });
    expect(ledger.citations).toContainEqual({ href: '/ledger/txn_pi_private', label: '账单记录' });
    expect(subscriptions.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'sub_pi_private', name: '手工订阅', monthlyEquivalentCents: 2468 }),
      ]),
    );
    arrival('syn-archived', true);
    expect(sourceActivity(worker.ctx, owner, source.id)?.incoming).toBe(0);
    arrival('syn-new');
    expect(arrival('syn-new').created).toBe(false);
    expect(sourceActivity(worker.ctx, owner, source.id)?.incoming).toBe(1);
    const communication = comm();
    expect(communication).toMatchObject({
      unreadAvailable: false,
      messages: null,
      incomingLast24Hours: expect.arrayContaining([{ channel: 'wechat', received: alreadyReceived + 2 }]),
    });
    const payload = JSON.stringify(
      worker.ctx.db.all("SELECT payload FROM domain_events WHERE type='message.received'"),
    );
    expect(payload).not.toContain(marker);
    expect(payload).not.toContain('Synthetic Author');
  } finally {
    await worker.close();
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('honors a revoked worker lease before a provider or tool call', async () => {
  const app = await makeApp();
  try {
    const faux = scripted();
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    const now = app.ctx.clock.now();
    let active = false;
    function assertActive() {
      if (!active) throw Error('lease revoked');
    }
    const input = { ...execution(now), assertActive };
    await expect(driver.execute(owner, input, signal)).rejects.toThrow('lease revoked');
    expect(faux.state.callCount).toBe(0);
    active = true;
    faux.setResponses([
      () => {
        active = false;
        return fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'tasks' }));
      },
    ]);
    await expect(driver.execute(owner, input, signal)).rejects.toThrow('lease revoked');
    expect(faux.state.callCount).toBe(1);
  } finally {
    await app.close();
  }
});

it('discovers and reads an approved public source and refuses a private redirect', async () => {
  const app = await makeApp();
  try {
    const link = 'https://www.sqlite.org/atomiccommit.html';
    const reference = 'https://sqlite.org/lockingv3.html';
    const other = 'https://www.sqlite.org/bad-redirect';
    const source = 'SQLite uses a rollback journal during an atomic commit. ';
    app.fetcher.set(link, {
      html:
        '<html><head><title>Atomic commit</title></head><body><article><h1>Atomic commit</h1><p>' +
        source.repeat(12) +
        '</p><a href="' +
        reference +
        '">Locking</a><a href="https://127.0.0.1/secret">private</a></article></body></html>',
    });
    app.fetcher.set(reference, {
      html:
        '<html><head><title>Locking</title></head><body><article><p>' +
        source.repeat(10) +
        '</p></article></body></html>',
    });
    app.fetcher.set(other, { html: '<p>should not be read</p>', finalUrl: 'https://127.0.0.1/private' });
    const faux = scripted();
    const searchFetch: typeof fetch = async (url) => {
      const u = new URL(String(url));
      const entries = [
        { title: 'Atomic commit', url: link },
        { title: 'Elsewhere', url: other },
      ];
      if (u.hostname === 'hn.algolia.com')
        return Response.json({ hits: entries.map((e) => ({ ...e, created_at: '2026-11-01' })) });
      if (u.hostname === 'api.search.brave.com') return Response.json({ web: { results: entries } });
      throw Error('unexpected search provider');
    };
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('search_public_web', { query: 'SQLite atomic commits', recent: true })),
      fauxAssistantMessage(fauxToolCall('read_public_page', { url: other })),
      (context) => {
        expect(JSON.stringify(context)).not.toContain('https://127.0.0.1/private');
        return fauxAssistantMessage(fauxToolCall('read_public_page', { url: link }));
      },
      (context) => {
        expect(JSON.stringify(context)).toContain('rollback journal');
        expect(JSON.stringify(context)).toContain(reference);
        expect(JSON.stringify(context)).not.toContain('https://127.0.0.1/secret');
        return fauxAssistantMessage(fauxToolCall('read_public_page', { url: reference }));
      },
      () => {
        return fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: {
              kind: 'deliver',
              body: 'SQLite 通过回滚日志保障事务的原子提交。',
              citations: [{ label: '原文', href: link }],
              runIds: [],
            },
          }),
        );
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple, searchFetch });
    const input=execution(app.ctx.clock.now());
    input.task.instruction='近期公开搜索「SQLite atomic commits」，打开原文核实。';
    const result = await driver.execute(owner, input, signal);
    expect(result).toMatchObject({ kind: 'deliver', citations: [{ href: link }] });
    expect(app.fetcher.calls).toEqual([other, link, reference]);
  } finally {
    await app.close();
  }
});

it('remembers a declined habit and asks for fresh choices using its previous stable key', async () => {
  const app = await makeApp();
  try {
    const now = app.ctx.clock.now();
    const faux = scripted();
    const key = 'weekly-course-review';
    const review = { nextReviewAt: now + 86400000, actions: [] };
    faux.setResponses([
      (context) => {
        expect(JSON.stringify(context)).toContain(key);
        return fauxAssistantMessage(
          fauxToolCall('finish_review', {
            decision: {
              ...review,
              actions: [
                {
                  kind: 'suggest',
                  key,
                  title: '每周看课程',
                  instruction: '核对每周课程表',
                  cadence: { unit: 'week', every: 1 },
                  firstAt: now + 86400000,
                },
              ],
            },
          }),
        );
      },
      (context) => {
        expect(JSON.stringify(context)).toContain('主人已收到这个周期建议');
        return fauxAssistantMessage(fauxToolCall('finish_review', { decision: review }));
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    const observations = [1, 2].map((seq) => ({
      seq,
      type: 'workbench.viewed',
      entityType: 'area',
      entityId: 'calendar',
      createdAt: now - seq * 1000,
    }));
    expect(
      await driver.review(
        owner,
        {
          now,
          tasks: [],
          events: [],
          preferences: [],
          reason: 'review',
          observations,
          previousSuggestions: [{ key, state: 'dismissed' }],
        },
        signal,
      ),
    ).toEqual(review);
  } finally {
    await app.close();
  }
});

it('narrows wake delivery fields and safely corrects SDK and internal validation errors in the next transcript', async () => {
  const app = await makeApp();
  try {
    const input = execution(app.ctx.clock.now());
    const citations = [{ label: '材料原件', href: '/tasks/task_pi_test/edit' }];
    input.watchdog = {
      kind: 'event',
      watchEvent: { kind: 'assistant.material.ready' },
      sourceRefs: [],
      eventSeq: 1,
      evidence: { data: {}, citations },
    };
    const faux = scripted();
    const responses: string[] = [];
    const body = '已从课程材料核实提交日期。';
    const bad = 'SYNTHETIC_PRIVATE_ARGUMENT';
    const resultText = (ctx: TranscriptContext) => {
      const errors = ctx.messages.filter((m) => m.role === 'toolResult' && m.isError);
      expect(errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(errors)).not.toContain(bad);
      const last = errors.at(-1)!;
      responses.push(JSON.stringify(last.content));
    };
    faux.setResponses([
      (ctx) => {
        const tool = getCurrentTools(ctx.messages).find((t) => t.name === 'finish_work')!;
        const branches = (tool.parameters as any).properties.decision.oneOf;
        const deliver = branches.find((b: any) => b.properties.kind.const === 'deliver');
        expect(deliver.required).toEqual(['kind', 'body']);
        return fauxAssistantMessage(fauxToolCall('list_skills', {}, { id: 'repeated-id' }));
      },
      () => fauxAssistantMessage(fauxToolCall('unknown_' + bad, { value: bad }, { id: 'repeated-id' })),
      (ctx) => {
        const original = ctx.messages.find((m) => m.role === 'toolResult' && m.toolCallId === 'repeated-id');
        expect(original).toMatchObject({ role: 'toolResult', toolName: 'list_skills', isError: false });
        expect(JSON.stringify(ctx.messages)).not.toContain(bad);
        resultText(ctx);
        return fauxAssistantMessage(fauxToolCall('finish_work', { decision: { kind: 'deliver', body, tool: bad } }));
      },
      (ctx) => {
        resultText(ctx);
        return fauxAssistantMessage(
          fauxToolCall('finish_work', { decision: { kind: 'deliver', body: {}, blocks: bad } }),
        );
      },
      (ctx) => {
        resultText(ctx);
        return fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: { kind: 'wait', reason: '等待授权', nextCheckAt: input.now, timeoutAt: input.now + 20000 },
          }),
        );
      },
      (ctx) => {
        resultText(ctx);
        return fauxAssistantMessage(
          fauxToolCall('finish_work', { decision: { kind: 'deliver', body, runIds: ['not-observed'] } }),
        );
      },
      (ctx) => {
        resultText(ctx);
        return fauxAssistantMessage(fauxToolCall('finish_work', { decision: { kind: 'deliver', body } }));
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    expect(await driver.execute(owner, input, signal)).toMatchObject({ kind: 'deliver', body, runIds: [], citations });
    expect(responses).toHaveLength(5);
    expect(responses[0]).toContain('finish_work');
    expect(responses[1]).toContain('body');
    expect(responses[2]).toContain('body');
    expect(responses[3]).toContain('timeoutAction');
    expect(responses[4]).toContain('runIds');
  } finally {
    await app.close();
  }
});

it('directs the twentieth read and the refused twenty-first call to the closing tool', async () => {
  const app = await makeApp();
  try {
    const input = execution(app.ctx.clock.now());
    const faux = scripted();
    const closing = { kind: 'wait', reason: '等待下一次核对', nextCheckAt: input.now + 3600000 };
    faux.setResponses([
      fauxAssistantMessage(Array.from({ length: 21 }, () => fauxToolCall('read_workspace', { domain: 'inbox' }))),
      (ctx) => {
        expect(getCurrentTools(ctx.messages).map((t) => t.name)).toEqual(['finish_work']);
        const results = ctx.messages.filter((m) => m.role === 'toolResult');
        expect(results).toHaveLength(21);
        expect(JSON.stringify(results[19]!.content)).toContain('finish_work');
        expect(results[20]!.isError).toBe(true);
        expect(JSON.stringify(results[20]!.content)).toContain('finish_work');
        return fauxAssistantMessage(fauxToolCall('finish_work', { decision: closing }));
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    expect(await driver.execute(owner, input, signal)).toEqual(closing);
  } finally {
    await app.close();
  }
});

it('rejects artifact claims on a non-material wake and retains its event citation', async () => {
  const app = await makeApp();
  try {
    const input = execution(app.ctx.clock.now());
    const citations = [{ href: '/assignments', label: '作业原件' }];
    input.watchdog = {
      kind: 'event',
      watchEvent: { kind: 'assignment.updated', assignmentId: 'synthetic-assignment' },
      eventSeq: 1,
      sourceRefs: [],
      evidence: { data: {}, citations },
    };
    const faux = scripted();
    const deliver = { kind: 'deliver', body: '作业截止变更已核对。' };
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('finish_work', { decision: { ...deliver, runIds: ['unrelated-run'] } })),
      (context) => {
        const last = context.messages.findLast((m) => m.role === 'toolResult');
        expect(last?.role === 'toolResult' && last.isError).toBe(true);
        expect(JSON.stringify(last?.content)).toContain('省略 runIds');
        return fauxAssistantMessage(fauxToolCall('finish_work', { decision: deliver }));
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    expect(await driver.execute(owner, input, signal)).toMatchObject({ ...deliver, citations, runIds: [] });
  } finally {
    await app.close();
  }
});

it('turns thinking off for the next closing request after DeepSeek ignores the named choice', async () => {
  const requests: { tool_choice?: unknown; thinking?: unknown; tools?: { function: { name: string } }[] }[] = [];
  const app = await makeApp(
    { ai: { provider: 'deepseek', model: 'deepseek-flash', deepseekApiKey: 'synthetic-fixture', effort: 'low', timeoutMs: 2000 } },
    {
      // The model keeps reading after exploration closed, as Flash did in the real benchmark.
      deepseekFetch: async (_url, opts) => {
        requests.push(JSON.parse(String(opts?.body)));
        return deepSeekReply([{ name: 'read_workspace', args: { domain: 'tasks', query: '仪器' + requests.length } }], '');
      },
    },
  );
  try {
    await expect(createPiDriver(app.ctx).execute(owner, execution(app.ctx.clock.now()), signal)).rejects.toThrow();
    const closing = requests.filter((r) => r.tools?.length === 1);
    expect(closing.length).toBeGreaterThan(1);
    expect(closing.every((r) => JSON.stringify(r.tool_choice) === JSON.stringify({ type: 'function', function: { name: 'finish_work' } }))).toBe(true);
    // The first forced request keeps thinking. Each one after an ignored choice is sent without it.
    expect(closing.map((r) => r.thinking)).toEqual([{ type: 'enabled' }, ...closing.slice(1).map(() => ({ type: 'disabled' }))]);
    expect(requests.filter((r) => (r.tools?.length ?? 0) > 1).every((r) => JSON.stringify(r.thinking) === JSON.stringify({ type: 'enabled' }))).toBe(true);
  } finally {
    await app.close();
  }
});
