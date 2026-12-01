import { runReadTool } from '../src/modules/ai/tools.js';
import { readWorkspace } from '../src/modules/personal-agent/pi-workspace.js';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { seedDemo1119 } from '../src/scenarios/demo-1119.js';

function makeCalendsFetch(state: {
  token: string;
  items: unknown[];
  failStatus?: number;
  serverName?: string;
}): typeof fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    if (state.failStatus) {
      return new Response('upstream error', { status: state.failStatus });
    }
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${state.token}`) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string; params?: Record<string, unknown> };
    if (body.method === 'initialize') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id ?? 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: state.serverName ?? 'calends', version: '1.0.0' },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (body.method === 'tools/call' && body.params?.name === 'list_subscriptions') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id ?? 2,
          result: {
            content: [{ type: 'text', text: JSON.stringify(state.items) }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? null, error: { code: -32601, message: 'Method not found' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

async function makeApp(calendsFetch: typeof fetch) {
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_PATH: ':memory:',
    DEV_AUTO_LOGIN: '1',
    DEMO_CLOCK: '2026-11-19T13:40:00+08:00',
    CREDENTIALS_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  const built = await buildApp(cfg, { calendsFetch });
  await seedDemo1119(built.ctx);
  return built;
}

describe('Calends MCP read-only subscription sync', () => {
  it('projects approved field-specific corrections across the workbench and restores the latest upstream value', async () => {
    const source = { id: 'synthetic', name: '合成订阅', kind: 'mine', status: 'active', cycle: 'monthly',
      price: { amount: 30, currency: 'CNY' }, monthly: { amount: 30, currency: 'CNY' }, next_charge: '2026-11-21' };
    const remote = { token: 'synthetic-only', items: [source] };
    const { app, ctx } = await makeApp(makeCalendsFetch(remote));
    let key = 0;
    const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, payload, headers: { 'idempotency-key': 'correction-' + ++key } });
    const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();
    const commit = (id: string) => post('/v1/ai/assistant/proposals/' + id + '/commit');
    const balances = () => ctx.db.get('SELECT COUNT(*) AS count, SUM(amount_cents) AS cents FROM transactions');
    const books = balances();
    try {
      expect((await post('/v1/subscriptions/calends/connect', { url: 'http://127.0.0.1:8787', token: remote.token })).statusCode).toBe(200);
      const id = (await get('/v1/subscriptions')).items.find((s: any) => s.name === source.name).id;
      const preview = async (patch: object) => (await post('/v1/subscriptions/' + id + '/correction-preview', patch)).json();
      const assertEverywhere = async (amount: number, date: string) => {
        const detail = await get('/v1/subscriptions/' + id);
        const list = await get('/v1/subscriptions');
        expect(detail).toMatchObject({ amountCents: amount, monthlyEquivalentCents: amount, nextRenewalDate: date });
        expect(list.items.find((s: any) => s.id === id)).toEqual(detail);
        const projected = (await get('/v1/subscriptions/charges?from=' + date + '&to=' + date)).items.find((s: any) => s.subscriptionId === id);
        expect(projected).toMatchObject({ date, amountCents: amount, estimated: false });
        expect((await get('/v1/today')).renewals.find((s: any) => s.id === id)).toMatchObject({ amountCents: amount, nextRenewalDate: date });
        const chat = runReadTool(ctx, 'own_demo', 'list_subscriptions', {}).data as { items: any[] };
        expect(chat.items.find(s => s.id === id)).toMatchObject({ amountCents: amount, nextRenewalDate: date });
        const pi = readWorkspace(ctx, 'own_demo', { domain: 'subscriptions' }).data as any[];
        expect(pi.find(s => s.id === id)).toMatchObject({ amountCents: amount, monthlyEquivalentCents: amount, nextRenewal: date });
        expect(balances()).toEqual(books);
      };
      const refused = await preview({ amountCents: 3800 });
      expect((await post('/v1/ai/assistant/proposals/' + refused.id + '/cancel')).statusCode).toBe(200);
      expect((await commit(refused.id)).statusCode).toBe(409);
      const change = await preview({ amountCents: 3800 });
      expect(change.diff).toEqual([{ label: '续费金额', before: '¥30.00', after: '¥38.00' }]);
      await assertEverywhere(3000, '2026-11-21');
      const saved = await commit(change.id);
      expect(saved.statusCode).toBe(200);
      expect((await commit(change.id)).json().action.id).toBe(saved.json().action.id);
      await assertEverywhere(3800, '2026-11-21');
      const old = await preview({ amountCents: null });
      source.price.amount = 42;
      source.monthly.amount = 42;
      source.next_charge = '2026-11-22';
      expect((await post('/v1/subscriptions/calends/sync')).statusCode).toBe(200);
      expect((await commit(old.id)).statusCode).toBe(412);
      await assertEverywhere(3800, '2026-11-22');
      const restore = await preview({ amountCents: null });
      expect(restore.diff[0].after).toContain('42.00');
      expect((await commit(restore.id)).statusCode).toBe(200);
      await assertEverywhere(4200, '2026-11-22');
    } finally { await app.close(); }
  });
  it('connects, syncs multi-currency/custom-cycle personal subscriptions, preserves reminders & manual items, and feeds /today', async () => {
    const remote: { token: string; items: unknown[]; failStatus?: number } = {
      token: 'sub_test_readonly_secret_123456',
      items: [
        {
          id: 'cal_chatgpt',
          name: 'ChatGPT Plus',
          category: 'AI',
          status: 'active',
          kind: 'mine',
          price: { amount: 20, currency: 'USD', converted: 144.8, convertedCurrency: 'CNY' },
          cycle: 'monthly',
          monthly: { amount: 20, currency: 'USD', converted: 144.8, convertedCurrency: 'CNY' },
          my_share_factor: 1,
          next_charge: '2026-11-22',
          method: 'Visa',
          region: 'US',
        },
        {
          id: 'cal_bili_q',
          name: 'B站大会员（季付）',
          category: '影音',
          status: 'active',
          kind: 'mine',
          price: { amount: 68, currency: 'CNY', converted: 68, convertedCurrency: 'CNY' },
          cycle: '每季',
          monthly: { amount: 22.67, currency: 'CNY', converted: 22.67, convertedCurrency: 'CNY' },
          my_share_factor: 1,
          next_charge: '2026-12-20',
        },
        {
          id: 'cal_trial',
          name: 'Apple One 试用',
          category: '影音',
          status: 'trial',
          kind: 'mine',
          price: { amount: 0, currency: 'CNY', converted: 0, convertedCurrency: 'CNY' },
          cycle: 'monthly',
          monthly: { amount: 0, currency: 'CNY', converted: 0, convertedCurrency: 'CNY' },
          cancel_by: '2026-11-21',
        },
        {
          id: 'cal_pending_fx',
          name: '外币订阅',
          status: 'active',
          kind: 'mine',
          price: { amount: 4, currency: 'USD' },
          cycle: 'monthly',
          next_charge: '2026-11-23',
        },
        {
          id: 'cal_proxy_ignored',
          name: '帮朋友代付 Netflix',
          category: '影音',
          status: 'active',
          kind: 'proxy',
          price: { amount: 100, currency: 'CNY', converted: 100, convertedCurrency: 'CNY' },
          cycle: 'monthly',
          monthly: { amount: 100, currency: 'CNY', converted: 100, convertedCurrency: 'CNY' },
          next_charge: '2026-11-25',
        },
      ],
    };

    const built = await makeApp(makeCalendsFetch(remote));
    try {
      const { app, ctx } = built;

      // Initial status: not connected
      const st0 = await app.inject({ method: 'GET', url: '/v1/subscriptions/calends' });
      expect(st0.statusCode).toBe(200);
      expect(st0.json().connected).toBe(false);

      // Connect to Singapore loopback Calends
      const connRes = await app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/connect',
        headers: { 'idempotency-key': 'cal-conn-1' },
        payload: { url: 'http://127.0.0.1:8787', token: remote.token },
      });
      expect(connRes.statusCode).toBe(200);
      const status = connRes.json();
      expect(status.connected).toBe(true);
      expect(status.status).toBe('ok');
      expect(status.activeCount).toBe(4);
      expect(JSON.stringify(status)).not.toContain(remote.token);

      // Token stored encrypted in DB, never plaintext
      const dbConn = ctx.db.get<{ credentials_enc: string }>(`SELECT credentials_enc FROM connections WHERE provider = 'calends'`);
      expect(dbConn?.credentials_enc).toBeTruthy();
      expect(dbConn?.credentials_enc).not.toContain(remote.token);

      // List subscriptions: proxy excluded, manual preserved, Calends synced
      const listRes = await app.inject({ method: 'GET', url: '/v1/subscriptions' });
      expect(listRes.statusCode).toBe(200);
      const list = listRes.json();
      const chatgpt = list.items.find((x: { name: string }) => x.name === 'ChatGPT Plus');
      const bili = list.items.find((x: { name: string }) => x.name === 'B站大会员（季付）');
      const trial = list.items.find((x: { name: string }) => x.name === 'Apple One 试用');
      expect(chatgpt).toBeTruthy();
      expect(chatgpt.source).toBe('calends');
      expect(chatgpt.editable).toBe(false);
      expect(chatgpt.amountCents).toBe(14480);
      expect(chatgpt.monthlyEquivalentCents).toBe(14480);
      expect(chatgpt.originalPriceLabel).toContain('USD 20.00');
      expect(bili.monthlyEquivalentCents).toBe(2267);
      expect(bili.cycleLabel).toBe('每季');
      expect(trial.monthlyEquivalentCents).toBe(0);
      const chargesOn = async (date: string) =>
        (await app.inject({ method: 'GET', url: `/v1/subscriptions/charges?from=${date}&to=${date}` })).json();
      const freeDay = await chargesOn('2026-11-21');
      expect(freeDay.items).toMatchObject([{ amountCents: 0, amountLabel: '¥0.00' }]);
      expect(freeDay.total).toEqual({ cents: 0, label: '¥0.00', count: 1 });
      expect(trial.amountCents).toBe(0);
      const paidDay = await chargesOn('2026-11-22');
      expect(paidDay.previousPeriod.total).toEqual(freeDay.total);
      expect(paidDay.previousPeriod.delta).toEqual({ cents: 14480, label: '+¥144.80' });
      const pendingFxDay = await chargesOn('2026-11-23');
      expect(pendingFxDay.items).toMatchObject([{ amountCents: 0, amountLabel: 'USD 4.00 / 每月（待汇率折算）' }]);
      expect(pendingFxDay.total).toEqual({ cents: 0, label: '¥0.00', count: 1 });
      expect(pendingFxDay.note).toContain('待汇率折算');
      const followingDay = await chargesOn('2026-11-24');
      expect(followingDay.previousPeriod.total).toEqual(pendingFxDay.total);
      expect(followingDay.note).toContain('待汇率折算');
      expect(list.items.some((x: { name: string }) => x.name.includes('代付'))).toBe(false);
      // Manual subscriptions from seed still intact
      expect(list.items.some((x: { source: string }) => x.source === 'manual')).toBe(true);

      // Guardrails: cannot edit or delete Calends-managed subscription directly
      const editBlocked = await app.inject({
        method: 'PUT',
        url: `/v1/subscriptions/${chatgpt.id}`,
        headers: { 'idempotency-key': 'cal-edit-1' },
        payload: { name: 'Hacked', amountCents: 100, cycle: 'monthly', nextRenewalDate: '2026-11-22', category: '', note: '', active: true },
      });
      expect(editBlocked.statusCode).toBe(409);
      expect(editBlocked.json().error.code).toBe('SUBSCRIPTION_MANAGED_BY_CALENDS');

      const delBlocked = await app.inject({
        method: 'DELETE',
        url: `/v1/subscriptions/${chatgpt.id}`,
        headers: { 'idempotency-key': 'cal-del-1' },
      });
      expect(delBlocked.statusCode).toBe(409);

      // Personal reminder IS editable and feeds /today renewals
      const remRes = await app.inject({
        method: 'PUT',
        url: `/v1/subscriptions/${chatgpt.id}/reminder`,
        headers: { 'idempotency-key': 'cal-rem-1', 'if-match': String(chatgpt.reminder.version) },
        payload: { offsetDays: 5 },
      });
      expect(remRes.statusCode).toBe(200);
      expect(remRes.json().reminder.offsetDays).toBe(5);
      expect(remRes.json().reminder.dueToday).toBe(true);

      const todayRes = await app.inject({ method: 'GET', url: '/v1/today' });
      expect(todayRes.statusCode).toBe(200);
      expect(todayRes.json().renewals.some((r: { id: string }) => r.id === chatgpt.id)).toBe(true);

      // Re-sync after upstream price change + removal: personal reminder survives, removed item deactivated
      remote.items = [
        {
          id: 'cal_chatgpt',
          name: 'ChatGPT Plus',
          category: 'AI',
          status: 'active',
          kind: 'mine',
          price: { amount: 22, currency: 'USD', converted: 159.5, convertedCurrency: 'CNY' },
          cycle: 'monthly',
          monthly: { amount: 22, currency: 'USD', converted: 159.5, convertedCurrency: 'CNY' },
          next_charge: '2026-11-22',
        },
      ];
      const syncRes = await app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/sync',
        headers: { 'idempotency-key': 'cal-sync-2' },
      });
      expect(syncRes.statusCode).toBe(200);
      expect(syncRes.json().activeCount).toBe(1);

      const chatgptAfter = (await app.inject({ method: 'GET', url: `/v1/subscriptions/${chatgpt.id}` })).json();
      expect(chatgptAfter.amountCents).toBe(15950);
      expect(chatgptAfter.reminder.offsetDays).toBe(5); // Personal reminder preserved!

      const biliAfter = (await app.inject({ method: 'GET', url: `/v1/subscriptions/${bili.id}` })).json();
      expect(biliAfter.active).toBe(false);
      expect(biliAfter.monthlyEquivalentCents).toBe(0);

      // Transient outage preserves lastSuccessAt and cached subscriptions
      remote.failStatus = 503;
      const failRes = await app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/sync',
        headers: { 'idempotency-key': 'cal-sync-503' },
      });
      expect(failRes.statusCode).toBe(502);
      const stErr = (await app.inject({ method: 'GET', url: '/v1/subscriptions/calends' })).json();
      expect(stErr.status).toBe('error');
      expect(stErr.lastSuccessAt).toBeTruthy();

      // Token revoked -> needs_reauth
      remote.failStatus = 401;
      const authRes = await app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/sync',
        headers: { 'idempotency-key': 'cal-sync-401' },
      });
      expect(authRes.statusCode).toBe(401);
      const stAuth = (await app.inject({ method: 'GET', url: '/v1/subscriptions/calends' })).json();
      expect(stAuth.status).toBe('needs_reauth');

      // Disconnect removes synced Calends rows & clears credentials, keeps manual rows
      const discRes = await app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/disconnect',
        headers: { 'idempotency-key': 'cal-disc-1' },
        payload: { keepCached: false },
      });
      expect(discRes.statusCode).toBe(200);
      expect(discRes.json().connected).toBe(false);
      const afterDisc = (await app.inject({ method: 'GET', url: '/v1/subscriptions' })).json();
      expect(afterDisc.items.some((x: { source: string }) => x.source === 'calends')).toBe(false);
      expect(afterDisc.items.some((x: { source: string }) => x.source === 'manual')).toBe(true);
    } finally {
      await built.close();
    }
  });

  it('blocks SSRF targets such as cloud metadata or Stone House self port while allowing Singapore loopback 8787', async () => {
    const built = await makeApp(makeCalendsFetch({ token: 'sub_ok', items: [] }));
    try {
      const metaRes = await built.app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/connect',
        headers: { 'idempotency-key': 'cal-ssrf-meta-1' },
        payload: { url: 'https://169.254.169.254/latest/meta-data', token: 'sub_ok' },
      });
      expect(metaRes.statusCode).toBe(400);
      expect(metaRes.json().error.code).toBe('CALENDS_BLOCKED_ADDRESS');

      const selfRes = await built.app.inject({
        method: 'POST',
        url: '/v1/subscriptions/calends/connect',
        headers: { 'idempotency-key': 'cal-ssrf-self-2' },
        payload: { url: 'http://127.0.0.1:5175', token: 'sub_ok' },
      });
      expect(selfRes.statusCode).toBe(400);
      expect(selfRes.json().error.code).toBe('CALENDS_INVALID_URL');
    } finally {
      await built.close();
    }
  });
});
