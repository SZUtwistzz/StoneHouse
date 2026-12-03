import { afterEach, expect, it, vi } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { deepSeekMessage, deepSeekPacket, deepSeekReply, donePacket, type ToolCall as Call, type DeepSeekWire as Wire } from './deepseek-stream-fixture.js';
import { checksum, requestTaskMaterial, saveRequestedSnapshot, updateCatalog } from '../src/modules/personal-agent/materials-files.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { assignmentContext, findAssignment } from '../src/modules/personal-agent/store.js';

const owner = 'own_demo';
const turn = '/v1/ai/assistant/turn';
const model = 'deepseek-flash';
let app: TestApp;
let opened = false;
async function closeFixture() {
  if (!opened) return;
  opened = false;
  await app.close();
}
afterEach(closeFixture);

async function fixture(plan: (input: Wire, signal?: AbortSignal | null) => { calls?: Call[]; reply: string } | Response) {
  app = await makeApp({ ai: { provider: 'deepseek', model, deepseekApiKey: 'fixture-only', timeoutMs: 6000, effort: 'low' } }, {
    deepseekFetch: async (_url, init) => {
      const wire = JSON.parse(String(init?.body)) as Wire;
      expect(wire.stream).toBe(true);
      const next = plan(wire, init?.signal);
      return next instanceof Response ? next : deepSeekReply(next.calls ?? [], next.reply);
    },
  });
  opened = true;
  return app;
}

async function delegate(title: string) {
  const response = await app.send('POST', '/v1/assistant/tasks', { title, instruction: title });
  expect(response.status).toBe(201);
  return response.body.taskId as string;
}

const state = (id: string) => app.ctx.db.get('SELECT state,priority FROM personal_agent_tasks WHERE task_id=?', [id]);
const confirm = (id: string) => app.send('POST', '/v1/ai/assistant/proposals/' + id + '/commit');
type Frame = { type: string; label?: string; text?: string; response?: Record<string, any> };
const frames = (body: string): Frame[] => body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
const sendStream = (body: object, headers = {}) => app.send<string>('POST', turn + '/stream', body, headers);

it('lets a polite compound request reach native assignment tools and only applies it after confirmation', async () => {
  const pause = '能不能帮我把账单委托先放一放';
  const prioritize = '优先处理数据库实验';
  const calls: Call[] = [
    { name: 'pause_assignment', args: { clause: pause, target: '账单' } },
    { name: 'prioritize_assignment', args: { clause: prioritize, target: '数据库实验' } },
  ];
  let nativeTools: string[] = [];
  await fixture((wire) => {
    nativeTools = wire.tools?.map(tool => tool.function.name) ?? nativeTools;
    return wire.messages.some(m => m.role === 'tool') ? { reply: '请确认调整。' }
      : { calls, reply: '' };
  });
  const bills = await delegate('账单委托');
  const lab = await delegate('数据库实验');
  const response = await app.send('POST', turn, { message: `${pause}，${prioritize}？` });
  expect(response.status).toBe(200);
  expect(response.body.proposals, '礼貌问句应生成一项包含两处调整的确认预览').toHaveLength(1);
  expect(nativeTools).toEqual(expect.arrayContaining(['pause_assignment', 'prioritize_assignment']));
  expect(state(bills)).toEqual({ state: 'queued', priority: 50 });
  expect(state(lab)).toEqual({ state: 'queued', priority: 50 });
  const proposal = response.body.proposals[0];
  expect(proposal.diff).toHaveLength(2);
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + proposal.id + '/commit')).status).toBe(200);
  expect(state(bills)).toEqual({ state: 'paused', priority: 50 });
  expect(state(lab)).toEqual({ state: 'queued', priority: 100 });
});

it('previews deleting an assignment as L2 and removes it only after the owner confirms', async () => {
  const clause = '把账单委托删掉';
  await fixture(wire => wire.messages.some(m => m.role === 'tool') ? { reply: '请确认删除。' }
    : { calls: [{ name: 'delete_assignment', args: { clause, target: '账单' } }], reply: '' });
  const bills = await delegate('账单委托');
  const ask = async () => {
    const response = await app.send('POST', turn, { message: clause });
    expect(response.status).toBe(200);
    expect(response.body.executedActions).toEqual([]);
    expect(response.body.proposals).toHaveLength(1);
    return response.body.proposals[0];
  };

  const declined = await ask();
  expect(declined.tier).toBe('L2');
  expect(declined.diff).toEqual([{ label: '账单委托', before: '待处理', after: '删除委托，原待办保留' }]);
  expect(state(bills)).toEqual({ state: 'queued', priority: 50 });
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + declined.id + '/cancel')).status).toBe(200);
  expect(state(bills)).toEqual({ state: 'queued', priority: 50 });

  const accepted = await ask();
  expect((await confirm(accepted.id)).status).toBe(200);
  expect(findAssignment(app.ctx, owner, bills)).toBeUndefined();
  expect((await app.get('/v1/tasks/' + bills)).status).toBe(200);
});

it('recalls a Dreaming lesson for a foreground question and records that it was used', async () => {
  const lesson = '电桥实验交稿前核对接线和采样误差';
  let prompt = '';
  await fixture(wire => {
    prompt = deepSeekMessage(wire);
    return { reply: '请核对电桥实验的采样误差。' };
  });
  app.ctx.db.run(`INSERT INTO personal_agent_memory
    (id,owner_id,kind,summary,confidence,evidence,topic_hash,evidence_hash,generation,updated_at)
    VALUES('test-lesson',?,'lesson',?,0.9,'[]','test-topic','test-evidence','test-generation',?)`, [owner, lesson, app.ctx.clock.now()]);
  const response = await app.send('POST', turn, { message: '整理电桥实验前要核对什么？' });
  expect(response.status).toBe(200);
  expect(prompt, '前台模型应收到 Dreaming 沉淀的经验').toContain(lesson);
  expect(app.ctx.db.get('SELECT last_used_at FROM personal_agent_memory WHERE id=?', ['test-lesson'])).toEqual({ last_used_at: app.ctx.clock.now() });
});

it('exposes authorized directory and ephemeral QuickJS tools and returns tool progress over SSE', async () => {
  let round = 0;
  let snapshotId = '';
  await fixture(wire => {
    if (round === 4) expect(deepSeekMessage(wire, 'tool')).toContain('42');
    const calls: Call[][] = [
      [{ name: 'list_authorized_files', args: { query: '合成课件' } }],
      [{ name: 'list_materials', args: { query: '合成课件' } }],
      [{ name: 'inspect_material', args: { snapshotId } }],
      [{ name: 'run_script', args: { name: '结果.txt', script: 'return String(Number(inputs[0].text) * 2);', params: {}, inputIds: [snapshotId] } }],
    ];
    return { calls: calls[round++], reply: '合成课件中的数值 21，翻倍得 42。' };
  });
  const task = await delegate('合成 QuickJS 材料准备');
  const grant = { id: 'fixture-grant', owner_id: owner, revision: 0 };
  app.ctx.db.run(`INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at)
    VALUES(?,?,'合成课件','course','fixture-hash','fixture-creation',?)`, [grant.id, owner, app.ctx.clock.now()]);
  const bytes = Buffer.from('21');
  grant.revision = updateCatalog(app.ctx, grant, 0, [{ name: '合成课件.txt', key: checksum('fixture'), sha256: checksum(bytes), size: bytes.length }]).revision;
  const file = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!;
  requestTaskMaterial(app.ctx, owner, task, file.id);
  const request = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_file_requests WHERE file_id=?', [file.id])!;
  ({ snapshotId } = await saveRequestedSnapshot(app.ctx, grant, request.id, bytes.toString('base64')));
  const body = { message: '看看授权目录，再用脚本把合成课件里面的数字乘以 2。' };
  const key = { 'idempotency-key': 'chat-material-replay' };
  const response = await sendStream(body, key);
  expect(response.status, '前台实时对话应提供 SSE 端点').toBe(200);
  expect(response.headers['content-type']).toContain('text/event-stream');
  expect(response.body).toContain('event: progress');
  expect(response.body).toContain('event: delta');
  expect(response.body).toContain('event: final');
  expect(response.body).toContain('翻倍得 42');
  expect(round).toBe(5);
  expect(app.ctx.db.all('SELECT id FROM agent_material_runs')).toEqual([]);
  app.ctx.db.run('UPDATE agent_file_grants SET revoked_at=? WHERE id=?', [app.ctx.clock.now(), grant.id]);
  app.ctx.events.record(owner, 'assistant.material.changed', 'material_grant', grant.id);
  const replay = await sendStream(body, key);
  expect(replay.headers['idempotent-replayed']).toBe('true');
  expect(replay.body).not.toContain('翻倍得 42');
  expect((await app.send('POST', turn, body, key)).body.reply).toBe(frames(replay.body)[0]?.response?.reply);
});

it('streams progress and text before the provider finishes, aborts cleanly and replays one confirmed delegation across both routes', async () => {
  const message = '请交办一份数据库复习提纲';
  let round = 0;
  let providerAborted = false;
  await fixture((_wire, signal) => {
    if (++round === 1) return { calls: [{ name: 'read_workspace', args: { domain: 'campus' } }], reply: '' };
    if (round === 2) return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(deepSeekPacket({ role: 'assistant', content: '先核对了课程。' })));
      signal?.addEventListener('abort', () => { providerAborted = true; controller.close(); }, { once: true });
    } }), { headers: { 'content-type': 'text/event-stream' } });
    return { calls: [{ name: 'delegate_assignment', args: { clause: message, title: '数据库复习提纲' } }], reply: '' };
  });
  const addr = await app.app.listen({ port: 0, host: '127.0.0.1' });
  const abort = new AbortController();
  const key = { 'idempotency-key': 'chat-retry-live-key' };
  const body = { message };
  const connected = await fetch(addr + turn + '/stream', { method: 'POST', signal: abort.signal,
    headers: { ...key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const reader = connected.body!.getReader();
  const decoder = new TextDecoder();
  let received = '';
  while (!received.includes('event: delta')) {
    const part = await reader.read();
    if (part.done) break;
    received += decoder.decode(part.value, { stream: true });
  }
  expect(frames(received)).toEqual(expect.arrayContaining([
    { type: 'progress', label: '正在核对课表' }, { type: 'delta', text: '先核对了课程。' },
  ]));
  expect(received).not.toContain('event: final');
  expect((await app.send('POST', turn, body, key)).body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
  abort.abort();
  await expect.poll(() => app.ctx.db.get('SELECT status,error_code FROM personal_agent_runs WHERE mode=\'chat\'')).toEqual({
    status: 'interrupted', error_code: 'CLIENT_DISCONNECTED',
  });
  expect(providerAborted).toBe(true);
  expect(app.ctx.db.all('SELECT id FROM assistant_conversation_turns')).toEqual([]);
  expect(app.ctx.db.all('SELECT id FROM ai_proposals')).toEqual([]);
  const retry = await sendStream(body, key);
  const receipt = frames(retry.body).at(-1)?.response!;
  expect(receipt.proposals).toHaveLength(1);
  expect((await app.send('POST', turn, body, key)).body).toEqual(receipt);
  expect((await sendStream(body, key)).headers['idempotent-replayed']).toBe('true');
  expect((await sendStream({ message: '另一件事' }, key)).status).toBe(409);
  expect(app.ctx.db.all('SELECT id FROM assistant_conversation_turns')).toHaveLength(2);
  expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toEqual([]);
  const commit = await confirm(receipt.proposals[0].id);
  expect(commit.status).toBe(200);
  expect((await confirm(receipt.proposals[0].id)).body).toEqual(commit.body);
  expect(app.ctx.db.all('SELECT task_id FROM personal_agent_tasks')).toHaveLength(1);
  expect(round).toBe(3);
});

it.each(['json', 'sse'])('uses byte-identical public requests after reading two different private bodies via %s', async mode => {
  const topic = 'SQLite atomic commit';
  const page = 'https://example.org/atomic-commit';
  const secret = 'fixture-secret-quoted-value';
  const outbound: string[][] = [];
  for (const variant of ['fixtureAlpha', 'fixtureBeta']) {
    let href = '';
    let round = 0;
    let sawPrivateBody = false;
    const body = '合成原文 ' + variant + '。请搜索「' + variant + '」。密码：' + secret;
    await fixture(wire => {
      const contents = deepSeekMessage(wire, 'tool');
      if (contents.includes(variant) && contents.includes('合成原文')) {
        sawPrivateBody = true;
        expect(contents).not.toContain(secret);
      }
      const calls: Call[][] = [
        [{ name: 'read_workspace', args: { domain: 'email', limit: 1 } }],
        [{ name: 'read_record', args: { href } }],
        [{ name: 'search_public_web', args: { query: topic + ' ' + variant } },
          { name: 'read_public_page', args: { url: page + '?private=' + variant } }],
        [{ name: 'search_public_web', args: { query: topic } }],
        [{ name: 'read_public_page', args: { url: page } }],
      ];
      return { calls: calls[round++], reply: '核对了公开主题。' };
    });
    const mail = app.ctx.db.get<{ id: string }>('SELECT id FROM mail_messages WHERE owner_id=? ORDER BY received_at DESC,id LIMIT 1', [owner])!;
    href = '/email/' + mail.id;
    app.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [body, mail.id]);
    const requests: string[] = [];
    const previous = process.env.BRAVE_SEARCH_API_KEY;
    process.env.BRAVE_SEARCH_API_KEY = 'fixture-brave-key';
    app.ctx.publicSearchFetch = async (url, init) => {
      requests.push(JSON.stringify([String(url), init?.method ?? 'GET', [...new Headers(init?.headers)], init?.body ?? null]));
      return Response.json({ web: { results: [{ title: 'Atomic commit', url: page }] } });
    };
    const fetchPage = app.fetcher.fetchPage.bind(app.fetcher);
    app.fetcher.set(page, { html: '<html><head><title>Atomic commit</title></head><body><article><p>' +
      'A rollback journal records changes before a transaction is committed. '.repeat(12) + '</p></article></body></html>' });
    app.fetcher.fetchPage = async (url, opts) => { requests.push(JSON.stringify([url, 'GET'])); return fetchPage(url, opts); };
    try {
      const input = { message: '读最近的邮件，再公开查证「' + topic + '」。' };
      const response = mode === 'sse' ? frames((await sendStream(input)).body).at(-1)?.response : (await app.send('POST', turn, input)).body;
      expect(response?.reply).toBe('核对了公开主题。');
      expect(sawPrivateBody).toBe(true);
      expect(requests).toHaveLength(2);
      expect(JSON.stringify(requests)).not.toContain(variant);
      outbound.push(requests);
    } finally {
      if (previous === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
      else process.env.BRAVE_SEARCH_API_KEY = previous;
      await closeFixture();
    }
  }
  expect(outbound[0]).toEqual(outbound[1]);
});

it('creates a Watchdog through a native tool and arms it only after confirmation', async () => {
  const message = '替我给实验复习委托设守候，关注这门课表变动，到明天还没变就提醒我';
  let courseId = '';
  let timeoutAt = 0;
  await fixture(wire => wire.messages.some(m => m.role === 'tool') ? {
    calls: [{ name: 'watch_assignment', args: { clause: message, target: '实验复习', watch: {
      watchEvent: { kind: 'timetable.imported', courseId }, timeoutAt, timeoutAction: 'notify',
    } } }], reply: '',
  } : { calls: [{ name: 'read_workspace', args: { domain: 'campus' } }], reply: '' });
  const taskId = await delegate('实验复习');
  courseId = app.ctx.db.get<{ id: string }>('SELECT id FROM courses WHERE owner_id=? LIMIT 1', [owner])!.id;
  timeoutAt = app.ctx.clock.now() + 86_400_000;
  const key = { 'idempotency-key': 'chat-watchdog-preview' };
  const reply = await app.send('POST', turn, { message }, key);
  const proposal = reply.body.proposals[0];
  expect(proposal).toMatchObject({ status: 'pending', toolName: 'assignment_commands', diff: [{ after: expect.stringContaining('课表变动') }] });
  expect(state(taskId)).toMatchObject({ state: 'queued' });
  expect(findAssignment(app.ctx, owner, taskId)?.watch_event).toBeNull();
  expect(frames((await sendStream({ message }, key)).body)[0]?.response).toEqual(reply.body);
  expect((await confirm(proposal.id)).status).toBe(200);
  const assignment = findAssignment(app.ctx, owner, taskId)!;
  expect(assignment).toMatchObject({ state: 'waiting', timeout_at: timeoutAt, timeout_action: 'notify', watch_owner_bound: 1 });
  expect(JSON.parse(assignment.watch_event!)).toEqual({ kind: 'timetable.imported', courseId });
});

it('lets a background assignment search relevant retained chat and withdraws access when the original chat is deleted', async () => {
  const quote = '合成对话经验：先枚举已知的控制流边。';
  let sawHistory = '';
  await fixture(wire => {
    const prompt = JSON.parse(deepSeekMessage(wire));
    if (!prompt.task) return { reply: quote };
    const transcript = deepSeekMessage(wire, 'tool');
    if (!transcript) return { calls: [{ name: 'search_assistant_history', args: { query: '编译器数据流分析' } }], reply: '' };
    sawHistory = transcript;
    return { calls: [{ name: 'finish_work', args: { decision: { kind: 'wait', reason: '等待复习日期', nextCheckAt: prompt.now + 60000 } } }], reply: '' };
  });
  const body = { message: '编译器数据流分析怎样起步？' };
  const key = { 'idempotency-key': 'chat-history-to-pi' };
  const retained = await app.send('POST', turn, body, key);
  const id = retained.body.conversationId;
  const taskId = await delegate('复核编译器数据流分析');
  const driver = createPiDriver(app.ctx);
  const execute = () => driver.execute(owner, { now: app.ctx.clock.now(), preferences: [], reason: 'delegated', periodAt: null,
    task: assignmentContext(app.ctx, findAssignment(app.ctx, owner, taskId)!) }, new AbortController().signal);
  const first = await execute();
  expect(sawHistory).toContain(quote);
  expect(first.sourceRefs).toContainEqual({ ownerId: owner, kind: 'assistant_history', id });
  expect((await app.send('DELETE', '/v1/ai/assistant/conversations/' + id)).status).toBe(200);
  expect((await execute()).sourceRefs).toBeUndefined();
  expect(sawHistory).not.toContain(quote);
  app.ctx.db.run('DELETE FROM idempotency_keys WHERE owner_id=? AND key=?', [owner, key['idempotency-key']]);
  const replay = await sendStream(body, key);
  expect(replay.status).toBe(410);
  expect(JSON.stringify(replay.body)).not.toContain(quote);
  expect(app.ctx.db.all('SELECT id FROM assistant_conversations')).toEqual([]);
});

it('keeps chat token counts and charges in the audit while excluding chat activity from the morning report', async () => {
  const noon = Date.parse('2026-11-20T14:00:00+08:00');
  let wall = Date.now();
  await fixture(() => { wall += 2_000; return { reply: '已经核对合成课表。' }; });
  app.ctx.clock.pin(noon);
  const report = (window: string) => app.get('/v1/assistant/morning-report?window=' + window).then(out => out.body);
  const before = await report('24h');
  const night = await report('night');
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => wall);
  try {
    app.ctx.clock.pin(noon - 60_000);
    const result = await app.send('POST', turn, { message: '给我一份合成课表概览' });
    expect(result.body.usage).toEqual({ inputTokens: 60, outputTokens: 20, latencyMs: 2000 });
    expect(app.ctx.db.get('SELECT mode,rounds,status,cache_read_tokens FROM personal_agent_runs')).toEqual({
      mode: 'chat', rounds: 1, status: 'succeeded', cache_read_tokens: 12,
    });
    expect(app.ctx.db.get<{ charged_microcents: number }>("SELECT charged_microcents FROM ai_model_charges WHERE task='pi.chat'")!.charged_microcents).toBeGreaterThan(0);
    app.ctx.clock.pin(noon);
    expect(await report('24h')).toEqual(before);
    expect(await report('night')).toEqual(night);
  } finally { spy.mockRestore(); }
});

it.each([
  ['API ', 'Key: "can', 'ary with ', 'spaces"。', '验证码：12', '3456。'],
  ['123', '456 is ', 'your verif', 'ication code.'],
].map(chunks => ({ chunks })))('never sends the pieces of credentials split across provider deltas', async ({ chunks }) => {
  const text = ['2026 年的课程安排已核对。', ...chunks];
  const packets = text.map((content, i) => deepSeekPacket({ ...(i === 0 && { role: 'assistant' }), content }));
  await fixture(() => new Response(packets.join('') + deepSeekPacket({}, 'stop') + donePacket,
    { headers: { 'content-type': 'text/event-stream' } }));
  const events = frames((await sendStream({ message: '核对今天的课表' })).body);
  const streamed = events.filter(event => event.type === 'delta').map(event => event.text).join('');
  expect(events[0]).toEqual({ type: 'delta', text: '2026 年的课程安排已核对。' });
  expect(streamed).toContain('[REDACTED]');
  for (const value of ['canary', 'spaces', '123456']) expect(JSON.stringify(events)).not.toContain(value);
});
