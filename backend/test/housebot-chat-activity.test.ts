import { createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from '@earendil-works/pi-ai';
import { afterEach, expect, it } from 'vitest';
import type { PiProvider } from '../src/modules/personal-agent/pi-provider.js';
import { makeApp, type TestApp } from './helpers.js';
import { deepSeekPacket, deepSeekReply } from './deepseek-stream-fixture.js';

const owner = 'own_demo';
const turn = '/v1/ai/assistant/turn';
let app: TestApp | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

type Frame = { type: string; [key: string]: any };
const frames = (body: string): Frame[] => body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
type Block = ReturnType<typeof fauxText> | ReturnType<typeof fauxThinking> | ReturnType<typeof fauxToolCall>;

/** A scripted provider whose rounds may carry real reasoning blocks, as DeepSeek Reasoner or extended thinking would. */
function rounds(plan: (round: number) => Block[]): PiProvider {
  let round = 0;
  const create = () => createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  return { model: create().getModel(), engine: 'scripted', streamFn: (model, context, opts) => {
    const fixture = create();
    const blocks = plan(round++);
    fixture.setResponses([async () => fauxAssistantMessage(blocks)]);
    return fixture.streamSimple(model, context, opts);
  } };
}

async function scripted(plan: (round: number) => Block[]) {
  app = await makeApp();
  app.ctx.piProvider = rounds(plan);
  return app;
}

it('streams thinking, Chinese tool steps and answer text in order, and keeps the trace with the reply', async () => {
  await scripted(round => round === 0
    ? [fauxThinking('先看看今天的课表。'), fauxToolCall('read_workspace', { domain: 'campus' })]
    : [fauxThinking('课表已经拿到，整理成一句话。'), fauxText('今天的课已经核对好了。')]);
  const response = await app!.send<string>('POST', turn + '/stream', { message: '今天有什么课？' }, { 'idempotency-key': 'activity-order' });
  expect(response.status).toBe(200);
  const events = frames(response.body);
  const kinds = events.map(event => event.type === 'thinking' ? 'thinking:' + event.phase + (event.text ? ':text' : '') : event.type)
    .filter((kind, i, all) => kind !== all[i - 1]);
  expect(kinds).toEqual(['thinking:plan:text', 'progress', 'tool_start', 'tool_end', 'thinking:compose', 'thinking:compose:text', 'delta', 'final']);
  const start = events.find(event => event.type === 'tool_start')!;
  const end = events.find(event => event.type === 'tool_end')!;
  expect(start).toEqual({ type: 'tool_start', stepId: 's1', title: '核对课表', status: 'running' });
  expect(end).toMatchObject({ stepId: 's1', title: '核对课表', status: 'done' });
  expect(end.summary).toMatch(/^(找到 \d+ 节课|没有找到相关记录)$/);
  expect(end.durationMs).toBeGreaterThanOrEqual(0);
  const steps = JSON.stringify(events.filter(event => event.type.startsWith('tool_')));
  for (const internal of ['read_workspace', 'campus', 'domain', 'href']) expect(steps).not.toContain(internal);

  const final = events.at(-1)!.response;
  expect(final.activity).toMatchObject({
    thinking: '先看看今天的课表。\n\n课表已经拿到，整理成一句话。',
    steps: [{ id: 's1', title: '核对课表', status: 'done', summary: end.summary }],
  });
  expect(final.activity.thinkingMs).toBeGreaterThanOrEqual(0);
  const detail = await app!.get('/v1/ai/assistant/conversations/' + final.conversationId);
  expect(detail.body.turns.at(-1).response.activity).toEqual(final.activity);
  // The JSON route shares the receipt, so a replay or a second device sees the same trace.
  expect((await app!.send('POST', turn, { message: '今天有什么课？' }, { 'idempotency-key': 'activity-order' })).body.activity).toEqual(final.activity);
});

it('redacts credentials and codes from streamed and stored reasoning', async () => {
  const secret = 'API Key: sk-live-canary1234567890，验证码：654321';
  await scripted(() => [fauxThinking('核对时看到 ' + secret + ' 这类内容，不能复述。'), fauxText('已核对。')]);
  const response = await app!.send<string>('POST', turn + '/stream', { message: '帮我看下今天' });
  const thinking = frames(response.body).filter(event => event.type === 'thinking' && event.text).map(event => event.text).join('');
  expect(thinking).toContain('[REDACTED]');
  const stored = app!.ctx.db.all<{ response_json: string | null }>('SELECT response_json FROM assistant_conversation_turns');
  for (const leak of ['canary', '654321', 'sk-live']) {
    expect(response.body).not.toContain(leak);
    expect(JSON.stringify(stored)).not.toContain(leak);
  }
});

it('does not save a half trace when the client disconnects mid-turn', async () => {
  let round = 0;
  let providerAborted = false;
  app = await makeApp({ ai: { provider: 'deepseek', model: 'deepseek-flash', deepseekApiKey: 'fixture-only', timeoutMs: 6000, effort: 'low' } }, {
    deepseekFetch: async (_url, init) => {
      if (++round === 1) return deepSeekReply([{ name: 'read_workspace', args: { domain: 'campus' } }], '');
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(deepSeekPacket({ role: 'assistant', reasoning_content: '正在比对课程。' })));
        init?.signal?.addEventListener('abort', () => { providerAborted = true; controller.close(); }, { once: true });
      } }), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const addr = await app.app.listen({ port: 0, host: '127.0.0.1' });
  const abort = new AbortController();
  const connected = await fetch(addr + turn + '/stream', { method: 'POST', signal: abort.signal,
    headers: { 'idempotency-key': 'activity-abort', 'content-type': 'application/json' }, body: JSON.stringify({ message: '今天有什么课？' }) });
  const reader = connected.body!.getReader();
  const decoder = new TextDecoder();
  let received = '';
  while (!received.includes('正在比对课程')) {
    const part = await reader.read();
    if (part.done) break;
    received += decoder.decode(part.value, { stream: true });
  }
  expect(frames(received).map(event => event.type)).toEqual(expect.arrayContaining(['tool_start', 'tool_end', 'thinking']));
  expect(frames(received)).toContainEqual({ type: 'thinking', phase: 'compose', text: '正在比对课程。' });
  abort.abort();
  await expect.poll(() => app!.ctx.db.get("SELECT status FROM personal_agent_runs WHERE mode='chat'")).toEqual({ status: 'interrupted' });
  expect(providerAborted).toBe(true);
  expect(app.ctx.db.all('SELECT id FROM assistant_conversation_turns')).toEqual([]);
  expect(app.ctx.db.all("SELECT key FROM idempotency_keys WHERE key='activity-abort' AND status_code=200")).toEqual([]);
});

it('drops stored reasoning once the cited email is withdrawn, keeping only step titles', async () => {
  const quote = '合成花园有一扇铜色的小门';
  const conclusion = '现场安排值得保留。';
  let href = '';
  await scripted(round => round === 0
    ? [fauxToolCall('read_record', { href })]
    : [fauxThinking('邮件原文说' + quote + '，可以保留。'), fauxText(conclusion), fauxToolCall('retain_conclusion', { summary: conclusion })]);
  const mail = app!.ctx.db.get<{ id: string; connection_id: string }>('SELECT id,connection_id FROM mail_messages WHERE owner_id=? LIMIT 1', [owner])!;
  app!.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [quote, mail.id]);
  href = '/email/' + mail.id;
  const headers = { 'idempotency-key': 'activity-retention' };
  const body = { message: '请阅读这封邮件，判断是否要保留安排', route: href };
  const original = await app!.send('POST', turn, body, headers);
  expect(original.body.activity.thinking).not.toContain(quote);
  expect(original.body.activity.thinking).toContain('可以保留');
  expect(original.body.activity.steps).toEqual([expect.objectContaining({ title: '核对原件', status: 'done' })]);

  app!.ctx.db.run('UPDATE connections SET can_read=0,mail_auth_epoch=mail_auth_epoch+1 WHERE id=?', [mail.connection_id]);
  const detail = await app!.get('/v1/ai/assistant/conversations/' + original.body.conversationId);
  const saved = detail.body.turns.at(-1).response;
  expect(JSON.stringify(detail.body)).not.toContain(quote);
  expect(saved.activity).toEqual({ ...original.body.activity, thinking: null });
  const replay = await app!.send('POST', turn, body, headers);
  expect(JSON.stringify(replay.body)).not.toContain(quote);
  expect(JSON.stringify(app!.ctx.db.all('SELECT response_json FROM assistant_conversation_turns'))).not.toContain(quote);
});

it('reads conversations saved before the trace existed', async () => {
  await scripted(() => [fauxText('好的。')]);
  const first = await app!.send('POST', turn, { message: '你好' });
  expect(first.body.activity).toMatchObject({ steps: [], thinking: null });
  app!.ctx.db.run("UPDATE assistant_conversation_turns SET response_json=json_remove(response_json,'$.activity') WHERE response_json IS NOT NULL");
  app!.ctx.db.run("UPDATE idempotency_keys SET response_body=json_remove(response_body,'$.activity') WHERE status_code=200");
  const detail = await app!.get('/v1/ai/assistant/conversations/' + first.body.conversationId);
  expect(detail.status).toBe(200);
  expect(detail.body.turns.at(-1).response).not.toHaveProperty('activity');
  expect(detail.body.turns.at(-1).text).toBe('好的。');
});

it('answers without a model leave no trace', async () => {
  app = await makeApp();
  app.ctx.piProvider = undefined;
  const response = await app.send('POST', turn, { message: '总结今天重点与待办' });
  expect(response.status).toBe(200);
  expect(response.body).not.toHaveProperty('activity');
});
