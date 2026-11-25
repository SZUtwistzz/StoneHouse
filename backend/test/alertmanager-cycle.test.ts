import { expect, it } from 'vitest';
import { makeApp } from './helpers.js';

it('matches resolved notifications to their Alertmanager cycle before applying the end time', async () => {
  const t = await makeApp();
  try {
    const at = (minute: string) => `2026-11-19T12:${minute}:00+08:00`;
    t.ctx.clock.pin(Date.parse(at('50')));
    const token = await t.send('POST', '/v1/ingest-tokens', { name: 'monitor', scopes: ['homelab'] });
    const push = async (status: 'firing' | 'resolved', startsAt: string, endsAt?: string) => {
      const result = await t.app.inject({
        method: 'POST', url: '/v1/ingest/homelab/alertmanager',
        headers: { authorization: `Bearer ${token.body.token}` },
        payload: { alerts: [{ fingerprint: 'cycle-test', labels: { alertname: 'CycleTest' }, status, startsAt, endsAt }] },
      });
      expect(result.statusCode).toBe(200);
      return result.json().accepted;
    };
    const before = (await t.get('/v1/homelab/events')).body.counts;
    expect(await push('firing', at('10'))).toBe(1);
    expect(await push('resolved', at('10'), at('15'))).toBe(1);
    expect(await push('firing', at('40'))).toBe(1);
    const sentinel = '0001-01-01T00:00:00Z';
    for (const oldEnd of [sentinel, undefined, at('46')]) {
      expect(await push('resolved', at('10'), oldEnd)).toBe(0);
    }
    const { counts, items } = (await t.get('/v1/homelab/events')).body;
    expect(counts).toMatchObject({ pending: before.pending + 1, recovered: before.recovered + 1 });
    const active = items.find((event: { title: string; status: string }) => event.title === 'CycleTest' && event.status === 'pending');
    const detail = async () => (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect((await detail()).timeline.map((entry: { kind: string }) => entry.kind)).toEqual(['triggered']);
    expect(await push('resolved', at('40'), sentinel)).toBe(1);
    expect(await detail()).toMatchObject({ status: 'recovered', recoveredAt: at('50') });
  } finally {
    await t.close();
  }
});
