import { expect, it } from 'vitest';
import { dryRunWriteTool, runReadTool } from '../src/modules/ai/tools.js';
import { makeApp } from './helpers.js';

it('applies the same upgrade rules and snooze clock to the inbox, badge counts and assistant', async () => {
  const t = await makeApp();
  try {
    const owner = 'own_demo';
    const now = t.ctx.clock.now();
    // Simulate rows written with the old schema, including a record intentionally deferred.
    const ref = (await t.get('/v1/inbox')).body.items.find((i: { source: { type: string } }) => i.source.type === 'message').source;
    t.ctx.db.run('DELETE FROM inbox_items');
    const old = (id: string, title: string, status = 'pending', until: number | null = null) => {
      t.ctx.db.run(`INSERT INTO inbox_items (id, owner_id, source_key, source, title, subtitle, body_preview, received_at, status, snoozed_until)
        VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?)`, [id, owner, id, JSON.stringify(ref), title, now, status, until]);
    };
    for (let i = 0; i < 100; i++) old('chat' + i, 'QQ群聊新消息');
    old('ambiguous', '微信群聊 · @我 新消息');
    old('returned', 'QQ群聊新消息', 'snoozed', now);
    old('later', '微信私聊新消息', 'snoozed', now + 60_000);
    old('handled', 'QQ群聊新消息', 'done');

    const inbox = (await t.get('/v1/inbox')).body;
    expect(inbox.counts).toEqual({ pending: 2, snoozed: 1, done: 1 });
    expect(inbox.items.map((i: { id: string }) => i.id).sort()).toEqual(['ambiguous', 'returned']);
    expect(runReadTool(t.ctx, owner, 'get_today_overview', {}).data).toMatchObject({ pendingInboxCount: 2 });
    expect(runReadTool(t.ctx, owner, 'list_inbox', {}).data).toMatchObject({ total: 2 });
    expect(dryRunWriteTool(t.ctx, owner, 'batch_triage_inbox', {}).itemCount).toBe(2);
    expect((await t.send('POST', '/v1/inbox/chat0/done')).status).toBe(404);
    expect((await t.send('POST', '/v1/inbox/returned/done')).status).toBe(200);
    expect((await t.get('/v1/inbox?status=done')).body.counts.done).toBe(2);
  } finally {
    await t.close();
  }
});
