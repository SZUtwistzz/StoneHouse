import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { afterEach, expect, it } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { assertDeliveryRuns, executeMaterialScript } from '../src/modules/personal-agent/materials-runs.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { ExecutionDecisionSchema, type ExecutionInput } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
const campus = { label: '校园作业', href: '/assignments' };
const delivery = { kind: 'deliver', body: '已核对本次准备。', citations: [campus], runIds: [] } as const;
const checklist = { type: 'checklist', title: '提交前核对', items: [
  { itemId: 'receipt', text: '检查提交回执' },
  { itemId: 'file', text: '确认附件能打开' },
] };
const columns = [{ label: '项目' }, { label: '金额', align: 'right' }, { label: '备注' }];
const table = { type: 'table', title: '材料对比', columns, rows: [['材料', '38.00', '已登记']] };
const chart = (value: number) => ({ type: 'chart', chartType: 'bar', title: '金额走势', unit: '元', points: [{ label: '本次', value }] });
const oversizedBlocks = [{ ...table, columns: Array.from({ length: 6 }, (_, i) => ({ label: String(i) })),
  rows: Array.from({length:20}, () => Array.from({length:6}, () => '材料'.repeat(48))) }];
const badBlocks = [
  [{ type: 'callout', tone: 'info', text: '<svg aria-label="不应出现"></svg>' }],
  [{ type: 'callout', tone: 'warning', text: '纯文本', html: '<b>不应出现</b>' }],
  [{ type: 'metrics', items: [{ label: '来源', value: '38.00', citation: { label: '原件', href: 'javascript:void(0)' } }] }],
  [{ ...checklist, items: [{ itemId: 'file', text: '原件', citation: { label: '原件', href: 'data:text/plain,inert' } }] }],
  [{ type: 'callout', tone: 'info', text: '[未读原件](https://unseen.example)' }],
  [{ ...table, rows: [['列数不符']], highlightRows: [99] }],
  [{ ...chart(42), points: Array.from({ length: 25 }, () => ({ label: '一天', value: 42 })) }],
  oversizedBlocks,
  Array.from({ length: 1000 }, () => table),
  [{ ...checklist, items: [...checklist.items, checklist.items[0]] }],
];
let app: TestApp | undefined;
let dir: string | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function delegate(title: string) {
  const response = await app!.send('POST', '/v1/assistant/tasks', { title, instruction: title });
  expect(response.status).toBe(201);
  return '/v1/assistant/tasks/' + response.body.taskId;
}
const detail = async (path: string) => {
  const response = await app!.get(path);
  expect(response.status).toBe(200);
  return response.body.assignment;
};

it('拒绝可执行结构、不安全链接、畸形和超限块，保留合法块及旧正文', () => {
  for (const blocks of badBlocks) expect(ExecutionDecisionSchema.safeParse({ ...delivery, blocks }).success).toBe(false);
  expect(ExecutionDecisionSchema.parse({ ...delivery, blocks: [table, checklist] })).toMatchObject({ blocks: [table, checklist] });
  expect(ExecutionDecisionSchema.parse(delivery)).not.toHaveProperty('blocks');
});

it('Pi 只接受已经观察的块引用，拒绝伪造链接并脱敏块内文本', async () => {
  app = await makeApp();
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const unobserved = { ...campus, href: 'https://unseen.example/report' };
  const call = (decision: object) => fauxAssistantMessage(fauxToolCall('finish_work', { decision: z.json().parse(decision) }));
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'campus' })),
    call({ ...delivery, blocks: [{ type: 'callout', tone: 'info', text: '详见核对原件', citation: unobserved }] }),
    call({ ...delivery, blocks: badBlocks[0] }),
    call({ ...delivery, blocks: badBlocks[2] }),
    call({ ...delivery, blocks: oversizedBlocks }),
    call({ ...delivery, citations: [], blocks: [{
      type: 'callout', tone: 'info', text: '验证码：841732\n已核对', citation: { label: '伪造标题', href: campus.href },
    }] }),
  ]);
  const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
  const input: ExecutionInput = {
    now: app.ctx.clock.now(), preferences: [], periodAt: null, reason: 'owner',
    task: { id: 'task_fixture', title: '实验准备', instruction: '核对作业', kind: 'once',
      priority: 50, state: 'running', origin: 'user', lastResult: null },
  };
  const result = await driver.execute(owner, input, new AbortController().signal);
  expect(faux.state.callCount).toBe(6);
  expect(result).toMatchObject({ kind: 'deliver', blocks: [{
    type: 'callout', text: '[REDACTED]\n已核对', citation: { href: campus.href },
  }] });
  expect(JSON.stringify(result)).not.toMatch(/841732|伪造标题|unseen\.example/);
});

it('Pi 在打开公开原文后才接受块里的搜索链接', async () => {
  app = await makeApp();
  const href = 'https://www.sqlite.org/atomiccommit.html';
  const paragraph = 'Atomic commits record the rollback information before changing the original database. ';
  app.fetcher.set(href, { html: '<html><head><title>SQLite atomic commit</title></head><body><article><p>' +
    paragraph.repeat(8) + '</p></article></body></html>' });
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const finish = fauxAssistantMessage(fauxToolCall('finish_work', { decision: {
    ...delivery, citations: [],
    blocks: [{ type: 'callout', tone: 'info', text: '先记录回滚信息。', citation: { label: 'SQLite 原文', href } }],
  } }));
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('search_public_web', { query: 'SQLite atomic commit', recent: true })),
    finish,
    fauxAssistantMessage(fauxToolCall('read_public_page', { url: href })),
    finish,
  ]);
  const driver = createPiDriver(app.ctx, {
    model: faux.getModel(), streamFn: faux.streamSimple,
    searchFetch: async () => Response.json({
      hits: [{ url: href, title: 'Search hit', created_at: '2026-11-18' }],
      web: { results: [{ url: href, title: 'Search hit' }] },
    }),
  });
  const result = await driver.execute(owner, {
    now: app.ctx.clock.now(), preferences: [], periodAt: null, reason: 'owner',
    task: { id: 'task_public', title: '核对公开资料', instruction: '近期公开搜索「SQLite atomic commit」并核对原文。',
      kind: 'once', priority: 50, state: 'running', origin: 'user', lastResult: null },
  }, new AbortController().signal);
  expect(app.fetcher.calls).toEqual([href]);
  expect(result).toMatchObject({ kind: 'deliver', blocks: [{ citation: { href } }],
    evidence: [{ href, excerpt: expect.stringContaining('rollback information') }],
  });
});

it('从前台 SSE 确认局部修订后发布 V2，两个版本共用独立勾选状态', async () => {
  const message = '把对比表第三列删掉，并加上打印交接单';
  const nextChecklist = { ...checklist, items: [...checklist.items, { itemId: 'print', text: '打印交接单' }] };
  const revisedTable = { ...table, columns: columns.slice(0, 2), rows: [['材料', '38.00']] };
  let usedPriorBlocks = false;
  const model = new ScriptedPiModel().on('housebot_critic', () => ({ issues: [] }));
  model.chat(({ message: request, user }) => {
    if (request === message) return { toolCalls: [{ name: 'amend_assignment', args: { clause: message } }] };
    const input = JSON.parse(user.split('\n')[0]!);
    if (input.reason === 'events' || input.reason === 'review') return { toolCalls: [{
      name: 'finish_review', args: { decision: { nextReviewAt: input.now + 86400000, actions: [] } },
    }] };
    const revising = input.task.instruction.includes(message);
    if (revising) usedPriorBlocks = input.task.lastResult === delivery.body &&
      input.task.lastBlocks?.[0]?.columns.length === 3;
    if (!revising && !user.includes('工具 read_workspace 返回')) return { toolCalls: [{ name: 'read_workspace', args: { domain: 'campus' } }] };
    return { toolCalls: [{ name: 'finish_work', args: { decision: { ...delivery,
      blocks: revising ? [revisedTable, nextChecklist] : [table, checklist],
    } } }] };
  });
  dir = await mkdtemp(join(tmpdir(), 'housebot-checklist-'));
  const dbPath = join(dir, 'workbench.db');
  app = await makeApp({}, { dbPath, model });
  const path = await delegate('安排实验准备');
  const worker = new PersonalAgentRuntime(app.ctx, createPiDriver(app.ctx));
  await worker.tick();
  const first = (await detail(path)).revisions[0];
  expect(first).toMatchObject({ number: 1, blocks: [table, checklist] });
  const check = (item: string, checked: boolean, key: string, revisionId = first.id) =>
    app!.send('PUT', path + '/checklist/' + item, { revisionId, checked }, { 'idempotency-key': key });
  expect((await check('missing', true, 'unknown-item-fixture')).status).toBe(404);
  expect((await check('receipt', true, 'desktop-check-fixture')).status).toBe(200);
  expect((await check('receipt', true, 'desktop-check-fixture')).headers['idempotent-replayed']).toBe('true');
  expect((await check('file', true, 'phone-check-fixture')).status).toBe(200);

  const response = await app.send<string>('POST', '/v1/ai/assistant/turn/stream', { message, focusTaskId: path.split('/').at(-1) });
  expect(response.status).toBe(200);
  const frames = response.body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  const proposal = frames.at(-1)?.response?.proposals[0];
  expect(proposal.diff[0].after).toBe(message);
  await worker.tick();
  expect((await detail(path)).revisions).toEqual([first]);
  expect((await app.send('POST', '/v1/ai/assistant/proposals/' + proposal.id + '/commit')).status).toBe(200);
  await worker.tick();
  expect(usedPriorBlocks).toBe(true);
  const result = await detail(path);
  expect(result.revisions).toMatchObject([{ number: 2, body: delivery.body, blocks: [revisedTable, nextChecklist] }, first]);
  expect(result.revisions[1]).toEqual(first);
  expect(result.checkedItemIds).toEqual(['file', 'receipt']);
  expect((await check('file', false, 'phone-uncheck-fixture', result.revisions[0].id)).status).toBe(200);
  expect((await check('file', true, 'phone-check-fixture')).headers['idempotent-replayed']).toBe('true');
  expect((await check('file', false, 'desktop-noop-fixture')).status).toBe(200);
  await app.close();
  app = undefined;
  app = await makeApp({}, { dbPath, seed: false });
  expect(await detail(path)).toMatchObject({ checkedItemIds: ['receipt'], revisions: result.revisions });
});

it.each([false, true])('复核正文 38 元与表图 42 元，用 QuickJS 产物复查返修（修正 %s）', async (correctRepair) => {
  const richBlocks = (value: number) => [{ ...table, rows: [['材料', value.toFixed(2), '已登记']] }, chart(value)];
  let reviews = 0;
  const model = new ScriptedModelClient()
    .on('housebot_critic', ({ user }) => {
      reviews++;
      const input = JSON.parse(user);
      const cents = JSON.parse(input.attachments[0].excerpt).amountCents;
      expect(cents).toBe(3800);
      expect(input.body).toContain('38.00 元');
      const isConsistent = Number(input.blocks?.[0].rows[0][1]) * 100 === cents && input.blocks?.[1].points[0].value * 100 === cents;
      return { issues: isConsistent ? [] : ['原件为 3800 分。表和图都需要核对。'] };
    })
    .on('housebot_repair', ({ user }) => {
      const input = JSON.parse(user);
      expect(input.issues).toContain('原件为 3800 分。表和图都需要核对。');
      return { body: input.body, blocks: richBlocks(correctRepair ? 38 : 42), unresolved: [] };
    });
  app = await makeApp({}, { model });
  const path = await delegate('整理样例');
  const worker = new PersonalAgentRuntime(app.ctx, {
    review: async (_, input) => ({ nextReviewAt: input.now + 86400000, actions: [] }),
    execute: async (_, input) => {
      const run = await executeMaterialScript(app!.ctx, owner, input.task.id, {
        name: 'sum.json', script: 'return JSON.stringify({amountCents: 1900 + 1900});', params: {}, inputIds: [],
      });
      expect(run.status).toBe('succeeded');
      return ExecutionDecisionSchema.parse({ ...delivery, body: '合计 38.00 元。', runIds: [run.id], blocks: richBlocks(42) });
    },
  }, { validateRuns: assertDeliveryRuns });
  await worker.tick();
  const a = await detail(path);
  expect(reviews).toBe(2);
  if (correctRepair) {
    expect(a.candidate).toBeNull();
    expect(a.revisions).toMatchObject([{ blocks: richBlocks(38), body: '合计 38.00 元。' }]);
  } else {
    expect(a.revisions).toEqual([]);
    expect(a.candidate).toMatchObject({ status: 'needs_repair', blocks: richBlocks(42) });
    expect((await app.send('POST', path + '/candidates/' + a.candidate.id, { action: 'confirm', version: a.candidate.version })).status).toBe(409);
  }
});

it.each(['email', 'messages'] as const)('撤回 %s 时清除已交付旧版和候选的块内容', async domain => {
  const quote = '合成验收样本中一条需要撤回的原句';
  let href = '';
  const model = new ScriptedPiModel().chat(({ user }) => {
    if (user.includes('工具 read_record 返回')) return { toolCalls: [{
      name: 'finish_work', args: { decision: {
        ...delivery, citations: [], blocks: [{ type: 'callout', tone: 'info', text: quote, citation: { label: '原记录', href } }],
      } },
    }] };
    if (user.includes('工具 read_workspace 返回')) return { toolCalls: [{ name: 'read_record', args: { href } }] };
    return { toolCalls: [{ name: 'read_workspace', args: { domain, limit: 1 } }] };
  });
  app = await makeApp({}, { model });
  const initial = readPersonal(app.ctx, owner, { domain, limit: 1 });
  const ref = initial.sourceRefs![0]!;
  href = initial.citations[0]!.href;
  app.ctx.db.run(domain === 'email'
    ? "UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?"
    : 'UPDATE messages SET text=? WHERE id=?', [quote, ref.id]);
  const path = await delegate('核对交接安排');
  const pi = createPiDriver(app.ctx);
  const worker = new PersonalAgentRuntime(app.ctx, {
    execute: pi.execute, review: async (_, input) => ({ nextReviewAt: input.now + 86400000, actions: [] }),
  });
  await worker.tick();
  const first = (await detail(path)).revisions[0];
  expect(first.blocks?.[0].text).toBe(quote);
  expect(first.blocks?.[0].citation.href).toBe(href);
  app.ctx.db.run('UPDATE connections SET can_read=0 WHERE id=?', [ref.accountId]);
  app.ctx.events.record(owner, 'connection.updated', 'connection', ref.accountId!);
  const retired = await detail(path);
  expect(retired.revisions[0]).toMatchObject({ id: first.id, citations: [], runIds: [] });
  expect(retired.revisions[0]).not.toHaveProperty('blocks');
  expect(JSON.stringify(retired)).not.toContain(quote);
  const stored = app.ctx.db.all<{ blocks: string | null }>('SELECT blocks,body FROM personal_agent_revisions UNION ALL SELECT blocks,payload FROM personal_agent_candidates');
  expect(JSON.stringify(stored)).not.toContain(quote);
  expect(stored.every(row => row.blocks === null)).toBe(true);
});
