import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';

describe('Apple 健康按日上报回执', () => {
  let t: TestApp;
  let headers: Record<string, string>;

  beforeEach(async () => {
    t = await makeApp();
    const token = await t.send('POST', '/v1/ingest-tokens', { name: '隔离健康上报', scopes: ['health'] });
    expect(token.status).toBe(201);
    headers = { authorization: `Bearer ${token.body.token}` };
  });
  afterEach(async () => t.close());

  const upload = (days: Array<{ date: string; steps?: number; activeMinutes?: number }>) =>
    t.send('POST', '/v1/ingest/health', { days }, headers);
  const updates = () => t.ctx.db.all<{ entity_id: string }>(
    "SELECT entity_id FROM domain_events WHERE type = 'health.updated' ORDER BY seq",
  );
  const appleDays = () => t.ctx.db.all<{ day: string; steps: number | null; active_minutes: number | null }>(
    "SELECT day, steps, active_minutes FROM health_daily WHERE source = 'apple_health' ORDER BY day",
  );

  it('returns zero and leaves the live stream unchanged when neither metric is available', async () => {
    const before = updates();
    const receipt = await upload([{ date: '2026-11-19' }]);
    expect(receipt.status).toBe(200);
    expect.soft(receipt.body).toEqual({ ok: true, accepted: 0 });
    expect.soft(updates()).toEqual(before);
    expect(appleDays()).toEqual([]);
  });

  it('counts a measured zero, skips the unavailable day, and replays into one daily record', async () => {
    const batch = [{ date: '2026-11-19', steps: 0 }, { date: '2026-11-20' }];
    for (let attempt = 0; attempt < 2; attempt++) {
      const receipt = await upload(batch);
      expect(receipt.status).toBe(200);
      expect.soft(receipt.body).toEqual({ ok: true, accepted: 1 });
    }
    expect(appleDays()).toEqual([{ day: '2026-11-19', steps: 0, active_minutes: null }]);
    expect(updates().at(-1)?.entity_id).toBe('2026-11-19');
  });

  it('rejects the full batch when a day does not exist in the calendar', async () => {
    const before = updates();
    const receipt = await upload([{ date: '2028-02-29', steps: 1 }, { date: '2028-02-30', steps: 2 }]);
    expect.soft(receipt.status).toBe(400);
    expect.soft(appleDays()).toEqual([]);
    expect(updates()).toEqual(before);
  });
});
