import { ScriptedPiModel } from './assistant-model-fixture.js';
import { expect, it, onTestFinished } from 'vitest';
import { Db, migrate } from '../src/platform/db/db.js';
import { housebotAsyncMigration } from '../src/platform/db/migrations/housebot-async.js';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { stageCandidate } from '../src/modules/personal-agent/candidates.js';
import { countHousebotDecisions } from '../src/modules/personal-agent/housebot-store.js';
import { requestEffect } from '../src/modules/personal-agent/effects.js';
import { suggestPreference } from '../src/modules/personal-agent/suggestions.js';
import { delegate, findAssignment } from '../src/modules/personal-agent/store.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import type { AgentDriver } from '../src/modules/personal-agent/protocol.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
const minute = 60_000;
const week = 7 * 24 * 60 * minute;
let app: TestApp;
async function setup(model?: ScriptedModelClient) {
  app = await makeApp({}, { model });
  const current = app;
  onTestFinished(() => current.close());
}

function runTask(instruction: string) {
  const id = delegate(app.ctx, owner, { title: '合成资料整理', instruction });
  const driver: AgentDriver = {
    review: async (_, input) => ({ nextReviewAt: input.now + week, actions: [] }),
    execute: async () => ({
      kind: 'deliver',
      body: '整理好的合成摘要。',
      citations: [{ label: '待办', href: '/tasks' }],
      runIds: [],
    }),
  };
  return { id, tick: () => new PersonalAgentRuntime(app.ctx, driver).tick() };
}
const detail = async (id: string) => (await app.get('/v1/assistant/tasks/' + id)).body.assignment;
const notices = (id: string) =>
  app.ctx.db.all<{ message: string }>(
    'SELECT message FROM personal_agent_outbox WHERE owner_id=? AND task_id=? ORDER BY rowid',
    [owner, id],
  );
const commit = (id: string) => app.send('POST', '/v1/ai/assistant/proposals/' + id + '/commit');

it('keeps background decisions after ten minutes and through day seven, while a chat preview expires at five minutes', async () => {
  const model = new ScriptedPiModel().chat(() => ({
    reply: '请核对',
    toolCalls: [{ name: 'create_task', args: { title: '即时预览' } }],
  }));
  await setup(model);
  const start = app.ctx.clock.now();
  const task = delegate(app.ctx, owner, { title: '周末整理', instruction: '准备一个工作台待办' });
  suggestPreference(app.ctx, owner, { kind: 'preference', key: '阅读时段', value: '周末', evidence: [] });
  const effect = requestEffect(app.ctx, findAssignment(app.ctx, owner, task)!, {
    kind: 'action',
    tool: 'create_task',
    args: { title: '后台预览' },
    reason: '请确认',
  });
  const suggestion = (await app.get('/v1/assistant/suggestions')).body.items[0];
  const chat = (await app.send('POST', '/v1/ai/assistant/turn', { message: '新建一个叫即时预览的待办' })).body
    .proposals[0];
  expect(Date.parse(chat.expiresAt) - start).toBe(5 * minute);
  app.ctx.clock.pin(start + 10 * minute);
  expect((await commit(chat.id)).body.error.code).toBe('PROPOSAL_EXPIRED');
  expect(countHousebotDecisions(app.ctx, owner)).toBe(2);
  expect((await detail(task)).actions).toContainEqual(expect.objectContaining({ id: effect.id, status: 'pending' }));
  expect((await app.get('/v1/assistant/suggestions')).body.items[0]).toMatchObject({
    id: suggestion.id,
    status: 'pending',
  });
  app.ctx.clock.pin(start + week - 1);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(2);
  app.ctx.clock.pin(start + week);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(0);
  expect((await commit(suggestion.id)).body.error.code).toBe('PROPOSAL_EXPIRED');
  expect((await detail(task)).actions[0].status).toBe('expired');

  const renewed = (await app.send('POST', '/v1/assistant/suggestions/' + suggestion.id + '/preview')).body;
  expect(Date.parse(renewed.expiresAt) - app.ctx.clock.now()).toBe(week);
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + task + '/effects/' + effect.id, { action: 'refresh' })).status,
  ).toBe(200);
  app.ctx.clock.pin(start + week + 10 * minute);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(2);
  expect((await commit(renewed.id)).status).toBe(200);
  const refreshed = (await detail(task)).actions[0];
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + task + '/effects/' + refreshed.id, { action: 'confirm' })).status,
  ).toBe(200);
  expect(countHousebotDecisions(app.ctx, owner)).toBe(0);
});

it('upgrades legacy background proposals without extending chat or reviving closed decisions', () => {
  const db = new Db(':memory:');
  try {
    db.exec(`CREATE TABLE ai_proposals (id TEXT PRIMARY KEY, created_at INTEGER, expires_at INTEGER, status TEXT);
      CREATE TABLE personal_agent_suggestions (proposal_id TEXT);
      CREATE TABLE personal_agent_effects (proposal_id TEXT);
      CREATE TABLE personal_agent_candidates (owner_id TEXT, task_version INTEGER, review_retry_at INTEGER, status TEXT);
      INSERT INTO personal_agent_candidates VALUES ('owner',3,0,'ready');
      INSERT INTO personal_agent_suggestions VALUES ('suggestion'),('cancelled');
      INSERT INTO personal_agent_effects VALUES ('effect'),('committed'),(NULL);`);
    for (const [id, status] of [
      ['chat', 'pending'],
      ['suggestion', 'pending'],
      ['effect', 'pending'],
      ['cancelled', 'cancelled'],
      ['committed', 'committed'],
    ]) {
      db.run('INSERT INTO ai_proposals VALUES (?,0,?,?)', [id, 5 * minute, status]);
    }
    expect(migrate(db, [housebotAsyncMigration])).toEqual([housebotAsyncMigration.id]);
    expect(migrate(db, [housebotAsyncMigration])).toEqual([]);
    expect(db.all('SELECT id,origin,expires_at,status FROM ai_proposals ORDER BY id')).toEqual([
      { id: 'cancelled', origin: 'background', expires_at: 5 * minute, status: 'cancelled' },
      { id: 'chat', origin: 'chat', expires_at: 5 * minute, status: 'pending' },
      { id: 'committed', origin: 'background', expires_at: 5 * minute, status: 'committed' },
      { id: 'effect', origin: 'background', expires_at: week, status: 'pending' },
      { id: 'suggestion', origin: 'background', expires_at: week, status: 'pending' },
    ]);
    expect(db.get('SELECT prepared_task_version,outcome_handled FROM personal_agent_candidates')).toEqual({
      prepared_task_version: 3,
      outcome_handled: 0,
    });
  } finally {
    db.close();
  }
});

it('recovers a staged result after an Outbox failure without leaving a half-delivered task', async () => {
  await setup();
  const task = runTask('整理合成资料');
  const assignment = findAssignment(app.ctx, owner, task.id)!;
  const version = (await app.get('/v1/tasks/' + task.id)).body.version;
  app.ctx.db.tx(() => {
    stageCandidate(
      app.ctx,
      assignment,
      { kind: 'deliver', body: '已落盘的合成成果。', citations: [], runIds: [] },
      version,
    );
    app.ctx.db.run("UPDATE personal_agent_tasks SET state='waiting',next_at=NULL WHERE task_id=?", [task.id]);
  });
  app.ctx.db.exec(`CREATE TEMP TRIGGER interrupt_delivery BEFORE INSERT ON personal_agent_outbox
    BEGIN SELECT RAISE(ABORT, 'simulated Outbox failure'); END;`);
  await expect(task.tick()).rejects.toThrow('simulated Outbox failure');
  expect((await detail(task.id)).revisions).toEqual([]);
  expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(false);
  expect(notices(task.id)).toEqual([]);
  app.ctx.db.exec('DROP TRIGGER interrupt_delivery');
  await task.tick();
  await task.tick();
  expect((await detail(task.id)).revisions).toMatchObject([{ body: '已落盘的合成成果。' }]);
  expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(true);
  expect(notices(task.id)).toEqual([{ message: '助手已把成果放回你的待办。' }]);
});

it.each([0, week])(
  'holds a ready original delivery until a related write aged %i ms has an owner decision',
  async (age) => {
    await setup();
    const task = runTask('简要整理');
    const additional = '合成的另一个待办';
    const effect = requestEffect(app.ctx, findAssignment(app.ctx, owner, task.id)!, {
      kind: 'action',
      tool: 'create_task',
      args: { title: additional },
      reason: '请确认另一个待办',
    });
    app.ctx.clock.pin(app.ctx.clock.now() + age);
    await task.tick();
    await task.tick();
    const draft = (await detail(task.id)).candidate;
    expect(draft).toMatchObject({ status: 'needs_repair', issues: ['这条委托还有工作台修改待确认。'] });
    expect(notices(task.id)).toEqual([{ message: '待办里有一项操作等你确认。' }]);
    const candidatePath = '/v1/assistant/tasks/' + task.id + '/candidates/' + draft.id;
    const approval = { action: 'confirm', version: draft.version };
    expect((await app.send('POST', candidatePath, approval)).body.error.code).toBe('PENDING_WORKSPACE_CHANGE');
    expect((await detail(task.id)).revisions).toEqual([]);
    const saved = () => app.ctx.db.all('SELECT id FROM tasks WHERE owner_id=? AND title=?', [owner, additional]);
    expect(saved()).toHaveLength(0);
    const effectPath = '/v1/assistant/tasks/' + task.id + '/effects/';
    if (age === week) {
      expect((await app.send('POST', effectPath + effect.id, { action: 'confirm' })).status).toBe(409);
      expect((await app.send('POST', effectPath + effect.id, { action: 'refresh' })).status).toBe(200);
    }
    const current = (await detail(task.id)).actions[0];
    expect((await app.send('POST', effectPath + current.id, { action: 'confirm' })).status).toBe(200);
    expect(saved()).toHaveLength(1);
    expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(false);
    expect((await app.send('POST', candidatePath, approval)).status).toBe(200);
    expect((await detail(task.id)).revisions).toHaveLength(1);
    expect(notices(task.id)).toHaveLength(2);
  },
);

it.each(['simple', 'reviewed'] as const)(
  'publishes a %s self-delivery to the original task, folder and Outbox exactly once',
  async (kind) => {
    const model = new ScriptedModelClient().on('housebot_critic', () => ({ issues: [] }));
    await setup(model);
    const task = runTask(kind === 'simple' ? '简要整理' : '请独立复核这份摘要');
    await task.tick();
    await task.tick();
    const outcome = await detail(task.id);
    expect(notices(task.id)).toEqual([{ message: '助手已把成果放回你的待办。' }]);
    expect(outcome).toMatchObject({ state: 'done', candidate: null, revisions: [{ body: '整理好的合成摘要。' }] });
    expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(true);
    expect((await app.get('/v1/assistant/housebot')).body.deliveries).toMatchObject([
      { taskId: task.id, revisionId: outcome.revisions[0].id },
    ]);
    expect(model.calls.map((call) => call.task)).toEqual(kind === 'simple' ? [] : ['housebot_critic']);
  },
);

it.each(['needs_repair', 'unreviewed'] as const)(
  'sends exactly one neutral decision notice for %s and waits for the owner',
  async (state) => {
    const model =
      state === 'needs_repair'
        ? new ScriptedModelClient()
            .on('housebot_critic', () => ({ issues: ['合成金额缺少来源。'] }))
            .on('housebot_repair', () => ({ body: '金额仍待核实。', unresolved: ['合成金额缺少来源。'] }))
        : undefined;
    await setup(model);
    const task = runTask('请独立复核这份摘要');
    await task.tick();
    await task.tick();
    const outcome = await detail(task.id);
    expect(outcome.candidate.status).toBe(state);
    expect(notices(task.id)).toEqual([{ message: '待办里有一项操作等你确认。' }]);
    expect(outcome.revisions).toEqual([]);
    expect((await app.get('/v1/assistant/housebot')).body.deliveries).toEqual([]);
    expect((await app.get('/v1/tasks/' + task.id)).body.completed).toBe(false);
    const input = { action: 'confirm', version: outcome.candidate.version };
    const path = '/v1/assistant/tasks/' + task.id + '/candidates/' + outcome.candidate.id;
    expect((await app.send('POST', path, input)).status).toBe(200);
    expect((await app.send('POST', path, input)).status).toBe(200);
    expect((await detail(task.id)).revisions).toHaveLength(1);
    expect(notices(task.id)).toHaveLength(2);
  },
);
