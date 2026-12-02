import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateMetered } from '../src/modules/ai/model-budget.js';
import type { ModelClient } from '../src/connectors/ai/model.js';
import { z } from 'zod';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
const owner = 'own_demo';
const end = Date.parse('2026-11-20T07:30:00+08:00');
const minute = 60_000;
beforeEach(async () => {
  t = await makeApp();
  t.ctx.clock.pin(end);
});
afterEach(() => t.close());

it('saves Beijing schedules with a device version and rejects invalid or ambiguous intervals', async () => {
  const url = '/v1/assistant/day-settings';
  const defaults = await t.get(url);
  expect(defaults.status).toBe(200);
  expect(defaults.body).toEqual({
    dreamingEnabled: true,
    dreamAt: '04:00',
    quietEnabled: true,
    quietStart: '23:00',
    quietEnd: '07:30',
    version: 1,
  });
  const version = { 'if-match': '"1"' };
  expect((await t.send('PATCH', url, { quietEnd: '24:59' }, version)).status).toBe(400);
  expect((await t.send('PATCH', url, { quietEnd: '23:00' }, version)).status).toBe(400);
  expect((await t.send('PATCH', url, { quietEnd: '08:15' }, version)).body).toMatchObject({
    quietEnd: '08:15',
    version: 2,
  });
  expect((await t.send('PATCH', url, { dreamAt: '05:00' }, version)).status).toBe(412);
  expect((await t.get(url)).body).toMatchObject({ quietEnd: '08:15', dreamAt: '04:00' });
});

it('clips overlapping model activity to the night, counts zero-token time and rounds the total charge only once', async () => {
  const start = end - 510 * minute;
  const run = (id: string, mode: string, at: number, length: number, tokens: number | null) =>
    t.ctx.db.run(
      `INSERT INTO personal_agent_runs(id,owner_id,mode,trigger_reason,status,created_at,started_at,finished_at,latency_ms,rounds,input_tokens,output_tokens)
      VALUES(?,?,?,'schedule','succeeded',?,100,?,?,1,?,?)`,
      [id, owner, mode, at, 100 + length, length, tokens, tokens],
    );
  run('r_before', 'execute', start - minute, 3 * minute, 1);
  run('r_dream', 'dreaming', start + minute, 4 * minute, 2);
  run('r_zero', 'execute', start + 10 * minute, minute, 0);
  run('r_pending_usage', 'review', end - minute, 2 * minute, null);
  for (const [i, amount] of [490000, 490000, null].entries())
    t.ctx.db.run(
      `INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,charged_microcents,created_at)
      VALUES(?,?,'pi.review','model',1000000,?,?)`,
      ['c' + i, owner, amount, start],
    );
  const report = await t.get('/v1/assistant/morning-report');
  expect(report.status).toBe(200);
  expect(report.body).toMatchObject({
    startAt: start,
    endAt: end,
    windowMs: 510 * minute,
    sleepingMs: 504 * minute,
    activeMs: 5 * minute,
    unknownMs: minute,
    sleepingBps: 9882,
    dreamingCount: 1,
    deliveredCount: 0,
    quietCount: 0,
    costCents: 1,
    pendingCharges: 1,
  });
  expect((await t.get('/v1/assistant/morning-report?window=24h')).body.windowMs).toBe(24 * 60 * minute);
});

it('holds the budget after a provider loses usage but stops counting unknown activity when the call ends', async () => {
  const at = end - 4 * 60 * minute;
  t.ctx.clock.pin(at);
  const real = Date.now();
  let wall = real;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => wall);
  try {
    const provider: ModelClient = {
      name: 'deepseek',
      available: true,
      async generate() {
        wall += 15_000;
        throw new Error('simulated transport loss');
      },
    };
    await expect(
      generateMetered(
        t.ctx,
        owner,
        provider,
        'deepseek-flash',
        { task: 'housebot_lost', system: 's', user: 'q', schema: z.string() },
        30_000,
      ),
    ).rejects.toThrow();
    wall += 4 * 60 * minute;
    t.ctx.clock.pin(end);
    const r = await t.get('/v1/assistant/morning-report');
    expect(r.body).toMatchObject({ unknownMs: 15_000, activeMs: 0, pendingCharges: 1, costCents: 0 });
  } finally {
    clock.mockRestore();
  }
});

it('opens a partly elapsed night, then retains its final window throughout the following day', async () => {
  const get = async () => (await t.get('/v1/assistant/morning-report')).body;
  t.ctx.clock.pin(end - 90 * minute);
  expect(await get()).toMatchObject({ endAt: end - 90 * minute, windowMs: 420 * minute });
  t.ctx.clock.pin(end + 8 * 60 * minute);
  expect(await get()).toMatchObject({ endAt: end, windowMs: 510 * minute });
  expect((await t.get('/v1/assistant/memory')).body.items).toEqual([]);
});
