import { afterEach, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { deepSeekReply, type DeepSeekWire, type ToolCall } from './deepseek-stream-fixture.js';
import { executeMaterialScript } from '../src/modules/personal-agent/materials-runs.js';
import { generationFor, type SourceRef } from '../src/modules/ai/source-access.js';
import { findAssignment } from '../src/modules/personal-agent/store.js';
import { requestEffect } from '../src/modules/personal-agent/effects.js';

const owner = 'own_demo';
const path = '/v1/assistant/skills';
const script = 'return String(params.value * 2);';
const fields = {
  slug: 'double-number',
  name: '数值翻倍',
  description: '把输入的数值乘以二',
  paramsSchema: {
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  },
};
let app: TestApp;
afterEach(async () => {
  await app?.close();
});

async function material(refs: SourceRef[] = []) {
  const task = await app.send('POST', '/v1/assistant/tasks', {
    title: '数据整理',
    instruction: '核对合成数值',
  });
  const taskId = task.body.taskId as string;
  const run = await executeMaterialScript(
    app.ctx,
    owner,
    taskId,
    { name: '两倍.txt', script, params: { value: 21 }, inputIds: [] },
    undefined,
    refs,
  );
  expect(run.status).toBe('succeeded');
  return { taskId, run, input: { ...fields, sourceRunId: run.id } };
}
const commit = (id: string) => app.send('POST', '/v1/ai/assistant/proposals/' + id + '/commit');

it('exposes only the verified current task and binds its full review, expiry and version to owner confirmation', async () => {
  app = await makeApp();
  const { taskId, run, input } = await material();
  const route = '/v1/assistant/tasks/' + taskId + '/skills/preview';
  const propose = () => app.send('POST', route, input);
  expect((await app.get(path)).body).toEqual({ items: [] });
  const preview = await propose();
  expect(preview.status).toBe(200);
  expect(preview.body.tier).toBe('L2');
  expect(Date.parse(preview.body.expiresAt) - Date.parse(preview.body.createdAt)).toBe(300_000);
  const values = preview.body.diff.map((d: { after: string }) => d.after);
  expect(values).toEqual(expect.arrayContaining([fields.name, fields.description, script, run.artifact!.sha256]));
  expect((await app.get(path)).body.items).toHaveLength(0);
  const otherTask = (
    await app.send('POST', '/v1/assistant/tasks', {
      title: '另一个待办',
      instruction: '保持独立',
    })
  ).body.taskId;
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + otherTask + '/skills/preview', input)).status,
  ).toBeGreaterThanOrEqual(400);
  const race = await Promise.all([propose(), propose()]);
  expect((await commit(preview.body.id)).status).toBe(200);
  expect((await commit(race[0]!.body.id)).status).toBe(412);
  const first = (await app.get(path)).body.items[0];
  expect(first).toMatchObject({
    script,
    version: 1,
    usageCount: 0,
    disabled: false,
  });
  const upgrade = await propose();
  const off = await app.send('PATCH', path + '/' + fields.slug, {
    version: first.version,
    disabled: true,
  });
  expect(off.status).toBe(200);
  expect((await commit(upgrade.body.id)).body.error.code).toBe('PROPOSAL_CANCELLED');
  expect(
    (
      await app.send('DELETE', path + '/' + fields.slug, undefined, {
        'if-match': '"1"',
      })
    ).status,
  ).toBe(412);
  expect(
    (
      await app.send('DELETE', path + '/' + fields.slug, undefined, {
        'if-match': String(off.body.version),
      })
    ).body,
  ).toEqual({ deleted: true });
  expect((await app.get(path)).body.items).toHaveLength(0);
});

it('keeps background promotion on the original work item with a seven-day owner decision', async () => {
  app = await makeApp();
  const { taskId, input } = await material();
  const assignment = findAssignment(app.ctx, owner, taskId)!;
  const effect = requestEffect(app.ctx, assignment, {
    kind: 'action',
    tool: 'promote_to_skill',
    args: input,
    reason: '保存以后会再用的计算',
  });
  expect(effect.pending).toBe(true);
  const receipt = app.ctx.db.get<{ ttl: number; tier: string }>(
    `SELECT p.expires_at-p.created_at ttl,p.tier FROM ai_proposals p
    JOIN personal_agent_effects e ON e.proposal_id=p.id WHERE e.id=? AND e.task_id=?`,
    [effect.id, taskId],
  );
  expect(receipt).toEqual({ ttl: 7 * 86_400_000, tier: 'L2' });
  const visible = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment.actions[0];
  expect(visible.diff.some((field: { after: string }) => field.after === script)).toBe(true);
  expect(app.ctx.db.get('SELECT diff FROM personal_agent_effects WHERE id=?', [effect.id])).toEqual({ diff: '[]' });
  expect((await app.get(path)).body.items).toEqual([]);
  const res = await app.send('POST', '/v1/assistant/tasks/' + taskId + '/effects/' + effect.id, { action: 'confirm' });
  expect(res.status).toBe(200);
  expect((await app.get(path)).body.items[0]?.script).toBe(script);
});

it('uses confirmed skills in ordinary chat and exposes only Chinese steps and a safe result through SSE', async () => {
  let calls: ToolCall[] = [];
  const names = new Set<string>();
  const results: string[] = [];
  app = await makeApp(
    {
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'fixture-only',
        effort: 'low',
        timeoutMs: 6000,
      },
    },
    {
      deepseekFetch: async (_url, init) => {
        const wire = JSON.parse(String(init?.body)) as DeepSeekWire;
        for (const tool of wire.tools ?? []) names.add(tool.function.name);
        for (const msg of wire.messages.filter((m) => m.role === 'tool')) results.push(JSON.stringify(msg.content));
        const call = calls.shift();
        return deepSeekReply(call ? [call] : [], '算出的结果是 84。');
      },
    },
  );
  const { taskId, input } = await material();
  const clause = '把这次计算保存为个人技能';
  calls = [{ name: 'promote_to_skill', args: { ...input, clause } }];
  const preview = await app.send('POST', '/v1/ai/assistant/turn', {
    message: clause,
    focusTaskId: taskId,
  });
  expect([...names]).toEqual(expect.arrayContaining(['list_skills', 'run_skill', 'promote_to_skill']));
  expect(preview.body.proposals).toHaveLength(1);
  expect((await commit(preview.body.proposals[0].id)).status).toBe(200);
  calls = [
    { name: 'list_skills', args: {} },
    {
      name: 'run_skill',
      args: { slug: fields.slug, params: { value: 42 }, inputIds: [] },
    },
  ];
  const stream = await app.send<string>('POST', '/v1/ai/assistant/turn/stream', {
    message: '用保存的翻倍方法算一下 42。',
  });
  expect(stream.status).toBe(200);
  expect(stream.body).toContain('查阅个人技能');
  expect(stream.body).toContain('运行个人技能');
  expect(stream.body).not.toMatch(/list_skills|run_skill|return String/);
  expect(results.join(' ')).toContain('84');
  expect(results.join(' ')).not.toContain(script);
  expect((await app.get(path)).body.items[0]?.usageCount).toBe(1);
});

it('keeps skill source code out of reusable HTTP receipts, including a confirmed proposal replayed after withdrawal', async () => {
  app = await makeApp();
  const now = app.ctx.clock.now();
  const journal = 'skill-retention-evidence';
  app.ctx.db.run(
    "INSERT INTO journal_entries(id,owner_id,entry_date,status,created_at,updated_at) VALUES(?,?,?,'draft',?,?)",
    [journal, owner, '2026-11-20', now, now],
  );
  const source = { ownerId: owner, kind: 'journal' as const, id: journal };
  const { taskId, input } = await material([{ ...source, generation: generationFor(app.ctx, source, String(now)) }]);
  const route = '/v1/assistant/tasks/' + taskId + '/skills/preview';
  const previewKey = { 'idempotency-key': 'skill-private-preview' };
  const commitKey = { 'idempotency-key': 'skill-private-commit' };
  const preview = await app.send('POST', route, input, previewKey);
  expect(preview.status).toBe(200);
  const confirmPath = '/v1/ai/assistant/proposals/' + preview.body.id + '/commit';
  expect((await app.send('POST', confirmPath, undefined, commitKey)).status).toBe(200);
  const receipts = app.ctx.db.all('SELECT response_body FROM idempotency_keys WHERE key IN (?,?)', [
    previewKey['idempotency-key'],
    commitKey['idempotency-key'],
  ]);
  expect(JSON.stringify(receipts)).not.toContain(script);
  app.ctx.db.run('DELETE FROM journal_entries WHERE owner_id=? AND id=?', [owner, journal]);
  app.ctx.events.record(owner, 'journal.updated', 'journal', journal);
  for (const replay of [
    await app.send('POST', route, input, previewKey),
    await app.send('POST', confirmPath, undefined, commitKey),
  ]) {
    expect(JSON.stringify(replay.body)).not.toContain(script);
  }
  expect((await app.get(path)).body.items).toEqual([]);
});

it('reuses the successful skill receipt when a chat disconnects before its answer and retries the same request', async () => {
  const abort = new AbortController();
  let failAfterCalculation = true;
  app = await makeApp(
    {
      ai: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        deepseekApiKey: 'fixture-only',
        effort: 'low',
        timeoutMs: 6000,
      },
    },
    {
      deepseekFetch: async (_url, init) => {
        const wire = JSON.parse(String(init?.body)) as DeepSeekWire;
        if (!wire.messages.some((m) => m.role === 'tool')) {
          return deepSeekReply(
            [
              {
                name: 'run_skill',
                args: {
                  slug: fields.slug,
                  params: { value: 42 },
                  inputIds: [],
                },
              },
            ],
            '',
          );
        }
        if (failAfterCalculation) {
          failAfterCalculation = false;
          abort.abort();
        }
        return deepSeekReply([], '结果是 84。');
      },
    },
  );
  const { taskId, input } = await material();
  const preview = await app.send('POST', '/v1/assistant/tasks/' + taskId + '/skills/preview', input);
  expect((await commit(preview.body.id)).status).toBe(200);
  const { retainedAssistantTurn } = await import('../src/modules/ai/conversations.js');
  const key = 'disconnected-reuse-fixture';
  const body = { message: '用保存的方法把 42 翻倍。', history: [] };
  await expect(retainedAssistantTurn(app.ctx, owner, body, key, { signal: abort.signal })).rejects.toThrow();
  expect((await app.get(path)).body.items[0]?.usageCount).toBe(1);
  const retry = await app.send('POST', '/v1/ai/assistant/turn', body, {
    'idempotency-key': key,
  });
  expect(retry.body.reply).toContain('84');
  expect((await app.get(path)).body.items[0]?.usageCount).toBe(1);
  expect(app.ctx.db.get('SELECT COUNT(*) n FROM agent_material_runs WHERE skill_id IS NOT NULL')).toEqual({ n: 1 });
});

it.each(['disable', 'delete', 'withdraw'] as const)(
  'notifies an open conversation to drop the reviewed script after %s in another session',
  async (action) => {
    const clause = '将这个计算更新为个人技能';
    let next: ToolCall | undefined;
    app = await makeApp(
      {
        ai: {
          provider: 'deepseek',
          model: 'deepseek-flash',
          deepseekApiKey: 'fixture-only',
          effort: 'low',
          timeoutMs: 6000,
        },
      },
      {
        deepseekFetch: async () => {
          const call = next;
          next = undefined;
          return deepSeekReply(call ? [call] : [], '请核对这个预览。');
        },
      },
    );
    const now = app.ctx.clock.now();
    const journal = 'review-source';
    app.ctx.db.run(
      "INSERT INTO journal_entries(id,owner_id,entry_date,status,created_at,updated_at) VALUES(?,?,?,'draft',?,?)",
      [journal, owner, '2026-11-20', now, now],
    );
    const source = { ownerId: owner, kind: 'journal' as const, id: journal };
    const { taskId, input } = await material([{ ...source, generation: generationFor(app.ctx, source, String(now)) }]);
    const first = await app.send('POST', '/v1/assistant/tasks/' + taskId + '/skills/preview', input);
    expect((await commit(first.body.id)).status).toBe(200);
    next = { name: 'promote_to_skill', args: { ...input, clause } };
    const chat = await app.send('POST', '/v1/ai/assistant/turn', {
      message: clause,
      focusTaskId: taskId,
    });
    expect(JSON.stringify(chat.body.proposals)).toContain(script);
    const conversation = chat.body.conversationId;
    const cursor = app.ctx.events.latestSeq(owner);
    if (action === 'withdraw') {
      app.ctx.db.run('DELETE FROM journal_entries WHERE owner_id=? AND id=?', [owner, journal]);
      app.ctx.events.record(owner, 'journal.updated', 'journal', journal);
    } else if (action === 'disable') {
      expect(
        (
          await app.send('PATCH', path + '/' + fields.slug, {
            version: 1,
            disabled: true,
          })
        ).status,
      ).toBe(200);
    } else {
      expect(
        (
          await app.send('DELETE', path + '/' + fields.slug, undefined, {
            'if-match': '1',
          })
        ).status,
      ).toBe(200);
    }
    const changes = app.ctx.events
      .since(owner, cursor)
      .filter((event) => event.type === 'assistant.conversation.updated');
    expect(changes.map((event) => event.entityId)).toContain(conversation);
    const detail = await app.get('/v1/ai/assistant/conversations/' + conversation);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain(script);
  },
);
