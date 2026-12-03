import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { makeApp, type TestApp } from './helpers.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { generationFor } from '../src/modules/ai/source-access.js';
import { ModelUnavailableError } from '../src/connectors/ai/model.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { assignmentContext, delegate, findAssignment } from '../src/modules/personal-agent/store.js';
import { executeMaterialScript } from '../src/modules/personal-agent/materials-runs.js';
import type { AgentDriver } from '../src/modules/personal-agent/protocol.js';

const start = Date.parse('2026-11-19T13:40:00+08:00');
const hour = 3_600_000;
const owner = 'own_demo';
const quiet: AgentDriver['review'] = async (_, input) => ({ actions: [], nextReviewAt: input.now + 12 * hour });
let app: TestApp;
beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
});
afterEach(async () => {
  await app.close();
});
function assignment(title = '课程材料') {
  return delegate(app.ctx, owner, { title, instruction: '核对课程资料' });
}

it('P0 viewed-only advances cursor and retains observation until scheduled review', async () => {
  const observations: number[][] = [];
  const worker = new PersonalAgentRuntime(app.ctx, {
    execute: async () => {
      throw Error();
    },
    review: async (_, input) => {
      observations.push(input.observations?.map((o) => o.seq) ?? []);
      return quiet(_, input, new AbortController().signal);
    },
  });
  await worker.tick();
  app.ctx.events.record(owner, 'workbench.viewed', 'module', 'calendar');
  const seq = app.ctx.events.latestSeq(owner);
  await worker.tick();
  expect(observations.length - 1).toBe(0);
  expect(app.ctx.db.get('SELECT event_seq FROM personal_agent_owners WHERE owner_id=?', [owner])).toEqual({
    event_seq: seq,
  });
  app.ctx.clock.pin(start + 12 * hour);
  await worker.tick();
  expect(observations.at(-1)).toContain(seq);
});

it('P0 deterministic budget errors stay stopped through wall-clock advances and worker restart', async () => {
  assignment();
  let calls = 0;
  let wall = start;
  const driver: AgentDriver = {
    review: quiet,
    execute: async () => {
      calls++;
      throw new ModelUnavailableError('MONTHLY_BUDGET_EXCEEDED', 'synthetic-sensitive-error');
    },
  };
  for (let i = 0; i < 3; i++) {
    await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
    wall += hour;
  }
  expect(calls).toBe(1);
});

it('P0 wait resumes only its own middle finding separately from the wait reason', async () => {
  const id = assignment();
  const other = assignment('旁侧委托');
  const finding = '实验分组为蓝组';
  const resumed: (string | undefined)[] = [];
  const neighbors: string[] = [];
  let turns = 0;
  const driver: AgentDriver = {
    review: quiet,
    execute: async (_, input) => {
      if (input.task.id === id && turns++ === 0)
        return { kind: 'wait', reason: '等待讲义', workingNotes: finding, nextCheckAt: start + hour };
      if (input.task.id === id) resumed.push(input.task.workingNotes);
      if (input.task.id === other) neighbors.push(JSON.stringify(input.task));
      return { kind: 'wait', needsOwner: true, reason: '请补充讲义', nextCheckAt: start + 2 * hour };
    },
  };
  await new PersonalAgentRuntime(app.ctx, driver).tick();
  app.ctx.clock.pin(start + hour);
  await new PersonalAgentRuntime(app.ctx, driver).tick();
  expect(resumed).toEqual([finding]);
  expect(neighbors.join('')).not.toContain(finding);
  expect(app.ctx.db.get('SELECT notes FROM tasks WHERE id=?', [id])).toEqual({ notes: '' });
});

it('P0 explicit revision retains the tail of 26,667 Han characters under serialized byte cap', async () => {
  const tail = '尾段证据：第三组通过';
  const id = assignment();
  app.ctx.db.run(
    'INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at) VALUES(?,?,1,?,?,?,?,?)',
    ['rev_long', id, '文'.repeat(10_000) + '中段证据为绿色第三组' + '文'.repeat(16_667) + tail, '[]', '[]', 'long', start],
  );
  app.ctx.db.run('UPDATE personal_agent_tasks SET revision_instruction=? WHERE task_id=?', ['按尾段证据修订总结', id]);
  const task = assignmentContext(app.ctx, findAssignment(app.ctx, owner, id)!);
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const bytes: number[] = [];
  const result = {
    kind: 'deliver',
    body: '第三组通过。',
    citations: [{ label: '校园作业', href: '/assignments' }],
    runIds: [],
  };
  faux.setResponses([
    (ctx) => {
      const input = JSON.stringify(ctx);
      bytes.push(Buffer.byteLength(input));
      expect(input).toContain(tail);
      return fauxAssistantMessage(fauxToolCall('read_previous_result', { offset:10_000, limit:24 }));
    },
    (ctx) => {
      bytes.push(Buffer.byteLength(JSON.stringify(ctx)));
      expect(JSON.stringify(ctx.messages.at(-1))).toContain('中段证据为绿色第三组');
      return fauxAssistantMessage(fauxToolCall('read_workspace', {domain:'campus'}));
    },
    (ctx) => {
      bytes.push(Buffer.byteLength(JSON.stringify(ctx)));
      expect(JSON.stringify(ctx)).toContain(tail);
      return fauxAssistantMessage(fauxToolCall('finish_work', { decision: result }));
    },
  ]);
  const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
  expect(
    await driver.execute(
      owner,
      { now: start, task, preferences: [], reason: '返修', periodAt: null },
      new AbortController().signal,
    ),
  ).toMatchObject({ kind: 'deliver', body: result.body });
  expect(bytes).toHaveLength(3);
  expect(Math.max(...bytes) + 4096).toBeLessThanOrEqual(260_000);
});

it('P0 QuickJS reports the original user line and static safe error category', async () => {
  const result = await executeMaterialScript(app.ctx, owner, assignment(), {
    name: 'result.txt',
    script: "const first = 1;\nconst second = first + 1;\nthrow new TypeError('synthetic-private-message');",
    params: {},
    inputIds: [],
  });
  expect(result.errorCode).toBe('SCRIPT_FAILED');
  expect(result.diagnostic).toMatchObject({ type: 'TypeError', line: 3 });
  expect(JSON.stringify(result.diagnostic)).not.toContain('synthetic-private-message');
});

it('task circuit opens after five transient errors and explicit owner retry recovers once', async () => {
  const id = assignment();
  let calls = 0,
    wall = start,
    healthy = false;
  const marker = 'synthetic-provider-private-body';
  const driver: AgentDriver = {
    review: quiet,
    execute: async () => {
      calls++;
      if (!healthy) throw new ModelUnavailableError('RATE_LIMITED', marker);
      return { kind: 'wait', reason: '等待课程资料', needsOwner: true, nextCheckAt: start + hour };
    },
  };
  for (let i = 0; i < 8; i++) {
    await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
    wall += hour;
  }
  expect(calls).toBe(5);
  const row = findAssignment(app.ctx, owner, id)!;
  expect(row).toMatchObject({ failures: 5, needs_attention: 1, next_at: null });
  const failures = app.ctx.db.all<{ status: string; error_code: string }>(
    'SELECT * FROM personal_agent_runs WHERE task_id=?',
    [id],
  );
  expect(failures).toHaveLength(5);
  expect(failures.every((r) => r.status === 'failed' && r.error_code === 'RATE_LIMITED')).toBe(true);
  expect(JSON.stringify(failures)).not.toContain(marker);
  expect(app.ctx.db.all('SELECT message FROM personal_agent_outbox WHERE task_id=?', [id])).toEqual([
    { message: '这项委托已暂停，请打开待办查看。' },
  ]);
  healthy = true;
  expect((await app.send('POST', '/v1/assistant/tasks/' + id + '/action', { action: 'retry' })).status).toBe(200);
  await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
  expect(calls).toBe(6);
  expect(findAssignment(app.ctx, owner, id)).toMatchObject({ failures: 0, needs_attention: 0 });
});

it('review configuration failure stops even for new events until the owner re-enables review', async () => {
  let calls = 0,
    wall = start;
  const driver: AgentDriver = {
    review: async () => {
      calls++;
      throw new ModelUnavailableError('NOT_CONFIGURED', 'model-fixture');
    },
    execute: async () => {
      throw Error();
    },
  };
  for (let i = 0; i < 3; i++) {
    app.ctx.events.record(owner, 'course.updated', 'course', 'synthetic-course');
    await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
    wall += hour;
  }
  expect(calls).toBe(1);
  expect((await app.get('/v1/assistant/status')).body).toMatchObject({ state: 'needs_attention', nextReviewAt: null });
  expect(app.ctx.db.get('SELECT status,error_code,rounds FROM personal_agent_runs WHERE task_id IS NULL')).toEqual({
    status: 'failed',
    error_code: 'NOT_CONFIGURED',
    rounds: 0,
  });
  expect((await app.send('PATCH', '/v1/assistant/status', { enabled: true })).status).toBe(200);
  await new PersonalAgentRuntime(app.ctx, driver, { wallNow: () => wall }).tick();
  expect(calls).toBe(2);
});

it('Pi persists actual tools, billed tokens, reported cache hits and only metadata across stable-prefix requests', async () => {
  await app.close();
  const prefixes: string[] = [];
  const times: number[] = [];
  const lastInputKeys: string[] = [];
  const wireBytes: number[] = [];
  const privateMarker = 'synthetic-model-receipt-body';
  const fetchStream: typeof fetch = async (_, options) => {
    const encoded = String(options?.body);
    wireBytes.push(Buffer.byteLength(encoded));
    const payload = JSON.parse(encoded);
    prefixes.push(JSON.stringify({ system: payload.messages[0], tools: payload.tools }));
    const user = payload.messages.find((m: { role: string }) => m.role === 'user');
    const input = JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
    expect(input.task.lastResult).toContain('末段证据仍然可读');
    lastInputKeys.push(Object.keys(input).at(-1) ?? '');
    times.push(input.now);
    const name = 'finish_work';
    const decision = { kind: 'wait', reason: '等待材料', workingNotes: privateMarker, nextCheckAt: input.now + hour };
    const packet = (part: unknown) => 'data: ' + JSON.stringify(part) + '\n\n';
    const meta = { id: 'chatcmpl-synthetic', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash' };
    const stream =
      packet({
        ...meta,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name, arguments: JSON.stringify({ decision }) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }) +
      packet({
        ...meta,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: {
          prompt_tokens: 280,
          completion_tokens: 42,
          total_tokens: 322,
          prompt_cache_hit_tokens: prefixes.length === 1 ? 0 : 128,
        },
      }) +
      'data: [DONE]\n\n';
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  app = await makeApp(
    {
      demoClockMs: start,
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'fixture-only',
        timeoutMs: 2000,
        effort: 'low',
      },
    },
    { deepseekFetch: fetchStream },
  );
  app.ctx.clock.pin(start);
  const id = assignment();
  app.ctx.db.run(
    `INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at)
    VALUES(?,?,1,?,'[]','[]','wire-revision',?)`,
    ['wire-revision', id, '列'.repeat(26_667) + '末段证据仍然可读', start],
  );
  app.ctx.db.run('UPDATE personal_agent_tasks SET revision_instruction=? WHERE task_id=?', ['请核对末段证据', id]);
  const driver = createPiDriver(app.ctx);
  const worker = new PersonalAgentRuntime(app.ctx, { review: quiet, execute: driver.execute });
  await worker.tick();
  app.ctx.clock.pin(start + hour);
  await worker.tick();
  expect(times).toEqual([start, start + hour]);
  expect(lastInputKeys).toEqual(['now', 'now']);
  expect(prefixes[0]).toBe(prefixes[1]);
  expect(Math.max(...wireBytes)).toBeLessThanOrEqual(300_000);
  const rows = app.ctx.db.all('SELECT * FROM personal_agent_runs WHERE task_id=? ORDER BY rowid', [id]);
  expect(rows).toHaveLength(2);
  expect(rows).toMatchObject([
    {
      mode: 'execute',
      trigger_reason: 'revision',
      decision_kind: 'wait',
      rounds: 1,
      tool_names: '["finish_work"]',
      status: 'succeeded',
      input_tokens: 280,
      output_tokens: 42,
      cache_read_tokens: 0,
      cache_write_tokens: null,
    },
    {
      mode: 'execute',
      trigger_reason: 'waiting',
      decision_kind: 'wait',
      rounds: 1,
      tool_names: '["finish_work"]',
      status: 'succeeded',
      input_tokens: 280,
      output_tokens: 42,
      cache_read_tokens: 128,
      cache_write_tokens: null,
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain(privateMarker);
});

it('working notes redact credentials and check source identity again when the same task resumes', async () => {
  const id = assignment();
  app.ctx.db.run(
    `INSERT INTO journal_entries
    (id,owner_id,entry_date,title,body,status,created_at,updated_at) VALUES(?,?,?,?,?,'draft',?,?)`,
    ['journal_notes', owner, '2026-11-19', '合成材料', '合成中间发现', start, start],
  );
  const source = { ownerId: owner, kind: 'journal' as const, id: 'journal_notes' };
  const ref = { ...source, generation: generationFor(app.ctx, source, String(start)) };
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: quiet,
    execute: async () => ({
      kind: 'wait',
      reason: '合成材料提到蓝组，请提供编号。验证码 731029',
      needsOwner: true,
      workingNotes: '查到分组。验证码 731029',
      sourceRefs: [ref],
      nextCheckAt: start + hour,
    }),
  });
  await worker.tick();
  const row = findAssignment(app.ctx, owner, id)!;
  expect(row.working_notes).toBe('查到分组。[REDACTED]');
  const detail = () => app.get('/v1/assistant/tasks/' + id);
  expect((await detail()).body.assignment.question).toBe('合成材料提到蓝组，请提供编号。[REDACTED]');
  expect(JSON.stringify((await app.get('/v1/assistant/housebot')).body)).not.toContain('蓝组');
  expect(assignmentContext(app.ctx, row).workingNoteRefs).toEqual([ref]);
  expect(assignmentContext(app.ctx, row, false).workingNotes).toBeUndefined();
  expect(app.ctx.db.get('SELECT tainted_private FROM personal_agent_runs WHERE task_id=?', [id])).toEqual({
    tainted_private: 1,
  });
  app.ctx.db.run('DELETE FROM journal_entries WHERE owner_id=? AND id=?', [owner, ref.id]);
  expect((await detail()).body.assignment.question).not.toContain('蓝组');
  expect(assignmentContext(app.ctx, row).workingNotes).toBeUndefined();
  expect(findAssignment(app.ctx, owner, id)).toMatchObject({ working_notes: null, working_note_refs: '[]' });
});

it('offline chat volume hides previous notes and an uninformed wait cannot overwrite them', async () => {
  const id = assignment();
  const ref = readPersonal(app.ctx,owner,{domain:'messages',limit:1}).sourceRefs![0]!;
  expect(ref.kind).toBe('message');
  let round = 0;
  const seen: (string | undefined)[] = [];
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: quiet,
    execute: async (_, input) => {
      seen.push(input.task.workingNotes);
      round++;
      return {
        kind: 'wait',
        reason: '等待讲义',
        workingNotes: round === 1 ? '合成原始发现' : '本轮暂无补充',
        sourceRefs: round === 1 ? [ref] : [],
        nextCheckAt: input.now + hour,
      };
    },
  });
  await worker.tick();
  app.ctx.db.run('UPDATE connections SET is_demo=0 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  expect(app.ctx.db.chatStorageReady).toBe(false);
  app.ctx.clock.pin(start + hour);
  await worker.tick();
  expect(findAssignment(app.ctx, owner, id)!.working_notes).toBe('合成原始发现');
  app.ctx.db.run('UPDATE connections SET is_demo=1 WHERE owner_id=? AND id=?', [owner, ref.accountId]);
  app.ctx.clock.pin(start + 2 * hour);
  await worker.tick();
  expect(seen).toEqual([undefined, undefined, '合成原始发现']);
});
