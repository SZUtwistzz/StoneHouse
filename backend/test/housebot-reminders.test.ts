import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { fireDueTaskReminders } from '../src/modules/personal-agent/reminders.js';
import { reminderNotice } from '../src/modules/personal-agent/quiet.js';

const owner = 'own_demo';
let app: TestApp | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const at = (hhmm: string, day = '2026-12-06') => Date.parse(`${day}T${hhmm}:00+08:00`);
const idle = { review: async (_o: string, input: { now: number }) => ({ nextReviewAt: input.now + 3_600_000, actions: [] }),
  execute: async () => ({ kind: 'deliver' as const, body: '', citations: [], runIds: [] }) };

async function reminderTurns(t: TestApp) {
  const stream = await t.get('/v1/ai/assistant/stream?limit=50');
  return (stream.body.turns as any[]).filter(turn => turn.origin === 'reminder');
}

describe('HouseBot one-shot todo reminders', () => {
  it('reminds once in the stream, on the todo and on the phone, and again only after the due time moves', async () => {
    app = await makeApp();
    app.ctx.clock.pin(at('18:53'));
    const created = await app.send('POST', '/v1/tasks', { title: '喝水', dueAt: '2026-12-06T18:58:00+08:00', reminderOffsetMinutes: 0 });
    expect(created.status).toBe(201);
    expect(created.body.remindedAt).toBeNull();
    const id = created.body.id as string;

    app.ctx.clock.pin(at('18:57'));
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);

    // The assistant may be paused: the owner's own reminder still arrives, without any model call.
    app.ctx.db.run('UPDATE personal_agent_owners SET enabled=0 WHERE owner_id=?', [owner]);
    app.ctx.clock.pin(at('18:58'));
    const runtime = new PersonalAgentRuntime(app.ctx, idle);
    await runtime.tick();

    const turns = await reminderTurns(app);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ headline: '喝水' });
    expect(JSON.stringify(turns[0])).toContain('该「喝水」了。');
    expect((await app.get(`/v1/tasks/${id}`)).body.remindedAt).toBe('2026-12-06T18:58:00+08:00');
    const notices = app.ctx.db.all<{ message: string; task_id: string | null }>(
      'SELECT message,task_id FROM personal_agent_outbox WHERE owner_id=?', [owner]);
    expect(notices).toEqual([{ message: reminderNotice, task_id: null }]);

    // Once means once: later ticks stay quiet.
    app.ctx.clock.pin(at('19:05'));
    await runtime.tick();
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);
    expect(await reminderTurns(app)).toHaveLength(1);

    // Moving the due time clears the mark and arms exactly one new reminder.
    const moved = await app.send('PATCH', `/v1/tasks/${id}`, { dueAt: '2026-12-06T19:10:00+08:00' });
    expect(moved.body.remindedAt).toBeNull();
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);
    app.ctx.clock.pin(at('19:10'));
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(1);
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);
    expect(await reminderTurns(app)).toHaveLength(2);
  });

  it('says when the deadline is for an early reminder, and stays quiet for finished, stale or born-late todos', async () => {
    app = await makeApp();
    app.ctx.clock.pin(at('09:00'));
    const early = await app.send('POST', '/v1/tasks', { title: '交实验报告', dueAt: '2026-12-06T14:00:00+08:00', reminderOffsetMinutes: 60 });
    const done = await app.send('POST', '/v1/tasks', { title: '已经做完', dueAt: '2026-12-06T10:00:00+08:00', reminderOffsetMinutes: 0 });
    await app.send('PATCH', `/v1/tasks/${done.body.id}`, { completed: true });
    // Created 10 minutes before the due time with a 30-minute lead: fires at the due time, not at creation.
    const late = await app.send('POST', '/v1/tasks', { title: '临时开会', dueAt: '2026-12-06T09:10:00+08:00', reminderOffsetMinutes: 30 });
    // Created after its own due time: there is nothing left to remind.
    await app.send('POST', '/v1/tasks', { title: '补记昨天', dueAt: '2026-12-06T08:00:00+08:00', reminderOffsetMinutes: 0 });

    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);
    app.ctx.clock.pin(at('09:10'));
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(1);
    expect((await app.get(`/v1/tasks/${late.body.id}`)).body.remindedAt).not.toBeNull();

    app.ctx.clock.pin(at('13:00'));
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(1);
    const turns = await reminderTurns(app);
    expect(JSON.stringify(turns.at(-1))).toContain('「交实验报告」今天 14:00 截止。');

    // A worker that comes back long after a reminder time does not replay it.
    const stale = await app.send('POST', '/v1/tasks', { title: '很久以前', dueAt: '2026-12-06T13:30:00+08:00', reminderOffsetMinutes: 0 });
    app.ctx.clock.pin(at('20:00'));
    expect(fireDueTaskReminders(app.ctx, owner)).toBe(0);
    expect((await app.get(`/v1/tasks/${stale.body.id}`)).body.remindedAt).toBeNull();
    expect((await app.get(`/v1/tasks/${done.body.id}`)).body.remindedAt).toBeNull();
  });

  it('applies an owner-direct reminder at once even after an earlier turn read mail', async () => {
    let mailStep = 0;
    const model = new ScriptedPiModel().chat(({ message }) => {
      if (message.includes('最近一封邮件')) {
        return mailStep++ === 0
          ? { reply: '', toolCalls: [{ name: 'read_workspace', args: { domain: 'email', limit: 1 } }] }
          : { reply: '看过了。' };
      }
      if (message.includes('喝水')) {
        return {
          reply: '好，到点提醒你。',
          toolCalls: [{ name: 'create_task', args: { clause: message, title: '喝水', dueAt: '2026-12-06T18:58:00+08:00', reminderOffsetMinutes: 0 } }],
        };
      }
      return { reply: '好的。' };
    });
    app = await makeApp({}, { model });

    const mailTurn = await app.send('POST', '/v1/ai/assistant/turn', { conversationId: 'primary', message: '看看最近一封邮件说了什么' });
    expect(mailTurn.status).toBe(200);
    const read = app.ctx.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM housebot_source_uses WHERE owner_id=? AND kind='email' AND target='turn'", [owner]);
    expect(read?.n).toBeGreaterThan(0);

    const water = await app.send('POST', '/v1/ai/assistant/turn', { conversationId: 'primary', message: '五分钟后提醒我喝水' });
    expect(water.status).toBe(200);
    expect(water.body.proposals).toEqual([]);
    expect(water.body.executedActions).toHaveLength(1);
    const proposal = app.ctx.db.get<{ tier: string; status: string }>(
      "SELECT tier,status FROM ai_proposals WHERE owner_id=? AND tool_name='create_task' ORDER BY created_at DESC LIMIT 1", [owner]);
    expect(proposal).toEqual({ tier: 'L1', status: 'committed' });
    expect(app.ctx.db.all("SELECT id FROM tasks WHERE owner_id=? AND title='喝水'", [owner])).toHaveLength(1);
  });
});
