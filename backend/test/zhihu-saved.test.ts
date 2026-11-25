import { describe, expect, it, vi } from 'vitest';
import { personalToken, ZhihuSavedAdapter } from '../src/connectors/saved/zhihu.js';

const access = 'fixture-only-access';
const app = { clientId: '', redirectUri: '', clientSecret: access };
const ok = (data: unknown) => Response.json({ Code: 0, Message: 'success', Data: data });
const item = (ContentType: string, Url: string) => ({ ContentType, Url, Title: '标题' });
const paging = (Items: unknown[], IsEnd: boolean, NextOffset?: string) => ({ Items, Paging: { IsEnd, NextOffset } });

describe('知乎本人公开收藏夹', () => {
  it('validates credentials via the free quota endpoint before binding a fingerprint', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => ok([]));
    const adapter = new ZhihuSavedAdapter(request);
    expect(personalToken(app)).toMatchObject({ accessToken: access });
    expect(() => personalToken({ ...app, clientSecret: '' })).toThrow('auth');
    expect(() => personalToken({ ...app, clientSecret: 'line\nbreak' })).toThrow('auth');
    const a = await adapter.identity(access);
    expect(a.name).toContain('凭据');
    expect(a.id).not.toContain(access);
    expect(await adapter.identity(access)).toEqual(a);
    expect(await adapter.identity('second-fixture')).not.toEqual(a);
    expect(() => adapter.authorize()).toThrow('auth');
    await expect(adapter.exchange()).rejects.toThrow('auth');
    await expect(adapter.refresh()).rejects.toThrow('auth');
    expect(request).toHaveBeenCalledTimes(3);
    for (const [url,init] of request.mock.calls) {
      expect(String(url)).toBe('https://developer.zhihu.com/api/v1/quota?APIIDs=user_data');
      expect(new Headers(init?.headers).has('X-Request-Timestamp')).toBe(true);
    }
  });

  it('uses only official headers and lists only explicit public folders with exact int64 IDs', async () => {
    const body = '{"Code":0,"Data":{"Items":[{"UrlToken":9223372036854775806,"Title":"公开夹","IsPublic":true},{"UrlToken":2,"Title":"私有夹","IsPublic":false}]}}';
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const targets = await new ZhihuSavedAdapter(request).targets(access);
    expect(targets).toEqual([{ id: '9223372036854775806', name: '公开夹' }]);
    const [input, init] = request.mock.calls[0]!;
    expect(String(input)).toBe('https://developer.zhihu.com/api/v1/user/favlists?Limit=20');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer ' + access);
    expect(Number(headers.get('X-Request-Timestamp'))).toBeCloseTo(Date.now() / 1000, -1);
    expect(headers.has('X-OAuth-Token')).toBe(false);
  });

  it('reads the selected folder and explicitly follows the provider offset; titles and IDs survive URL tracking', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok(paging([item('answer', 'https://www.zhihu.com/question/1/answer/2?x=3#test'),
        item('article', 'https://zhuanlan.zhihu.com/p/5'), item('pin', 'https://www.zhihu.com/pin/6')], false, '23')))
      .mockResolvedValueOnce(ok(paging([item('zvideo', 'https://www.zhihu.com/zvideo/7'), item('question', 'https://www.zhihu.com/question/8')], true)));
    const adapter = new ZhihuSavedAdapter(request);
    const first = await adapter.page(access, '11', null);
    expect(first.items.map(x => x.id)).toEqual(['answer:2', 'article:5', 'pin:6']);
    expect(first.items[0]?.url).toBe('https://www.zhihu.com/question/1/answer/2');
    expect(first.next).toBe('23');
    const second = await adapter.page(access, '11', first.next);
    expect(second.items.map(x => x.id)).toEqual(['zvideo:7', 'question:8']);
    expect(second.next).toBeNull();
    for (const [index, [url]] of request.mock.calls.entries()) {
      const actual = new URL(String(url));
      expect(actual.origin + actual.pathname).toBe('https://developer.zhihu.com/api/v1/user/favlist_contents');
      expect(Object.fromEntries(actual.searchParams)).toEqual({ FavlistUrlToken: '11', Offset: index ? '23' : '0', Limit: '20' });
    }
  });

  it('rejects malformed inputs and incomplete upstream pages without advancing', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok(paging([], false, '1')))
      .mockResolvedValueOnce(ok(paging([], false)))
      .mockResolvedValueOnce(ok(paging([item('answer','https://bad.example/answer/3')], true)))
      .mockResolvedValueOnce(ok({ Items: [{ Title: 'unknown visibility', UrlToken: 4 }] }));
    const adapter = new ZhihuSavedAdapter(request);
    await expect(adapter.page(access,'https://bad.example','2')).rejects.toThrow('target');
    await expect(adapter.page(access,'2','-1')).rejects.toThrow('target');
    expect(request).not.toHaveBeenCalled();
    await expect(adapter.page(access,'2','1')).rejects.toThrow('target');
    await expect(adapter.page(access,'2',null)).rejects.toThrow('temporary');
    await expect(adapter.page(access,'2',null)).rejects.toThrow('temporary');
    await expect(adapter.targets(access)).rejects.toThrow('temporary');
  });

  it.each([[200, 20001, 'auth'], [200, 10001, 'target'], [200, 30001, 'quota'], [200, 30002, 'quota'],
    [200, 90001, 'temporary'], [429, null, 'quota'], [401, null, 'auth'], [302, null, 'temporary'], [503, null, 'temporary']] as const)
  ('maps HTTP %s / provider %s to a redacted %s', async (status, code, kind) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ Code: code, Message: access }), {
      status, headers: { 'Retry-After': '60' },
    }));
    await expect(new ZhihuSavedAdapter(request).targets(access)).rejects.toMatchObject({
      message: kind, kind, ...(kind === 'quota' ? { retryAfterMs: 60_000 } : {}),
    });
  });
});

it('imports two official-shaped pages through private settings and a scheduled scan in isolated SQLite', async () => {
  const { makeApp } = await import('./helpers.js');
  const { createSession } = await import('../src/modules/auth/routes.js');
  const { SESSION_COOKIE } = await import('../src/platform/http.js');
  const { DEMO_IDS } = await import('../src/scenarios/ids.js');
  const { maintainSavedCollections } = await import('../src/modules/collections/saved-sync.js');
  const t = await makeApp({ credentialsKey: Buffer.alloc(32, 19) });
  try {
    const offsets: string[] = [];
    const request = vi.fn<typeof fetch>(async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/quota')) return ok([]);
      if (url.pathname.endsWith('/favlists')) return ok({ Items: [{ IsPublic: true, UrlToken: 42, Title: '测试公开夹' }] });
      const offset = url.searchParams.get('Offset')!;
      offsets.push(offset);
      if (offset === '0') return ok(paging([item('question', 'https://www.zhihu.com/question/1181')], false, '1'));
      return ok(paging([item('article', 'https://zhuanlan.zhihu.com/p/1182')], true));
    });
    t.ctx.savedSources.zhihu = { app, adapter: new ZhihuSavedAdapter(request) };
    const cookie = SESSION_COOKIE + '=' + createSession(t.ctx, DEMO_IDS.owner, 'cookie', '隔离测试设备').token;
    const headers = { host: 'localhost:5175', cookie };
    const base = '/v1/collections/saved-accounts/zhihu';
    expect((await t.send('POST', base + '/authorize', {}, headers)).status).toBe(400);
    expect((await t.send('POST', base + '/authorize', { acceptCharges: true }, headers)).status).toBe(200);
    expect(request).toHaveBeenCalledTimes(1);
    const targets = await t.get(base + '/targets', headers);
    expect(targets.body.discoveryLimit).toBe(20);
    expect(targets.body.items).toEqual([{ id: '42', name: '测试公开夹' }]);
    expect((await t.send('PUT', base + '/targets', { targetIds: ['42'] }, {
      ...headers, 'if-match': '"' + targets.body.revision + '"',
    })).status).toBe(200);
    maintainSavedCollections(t.ctx);
    await t.ctx.jobs.drain();
    expect(offsets).toEqual(['0', '1']);
    const library = await t.get('/v1/collections?platform=zhihu', headers);
    expect(library.status).toBe(200);
    const source = await t.get('/v1/collections/saved-accounts', headers);
    const linked = source.body.items.find((row: { provider: string }) => row.provider === 'zhihu').account;
    expect(linked.lastSuccessAt).toEqual(expect.any(String));
    expect(library.body.items.filter((row: { title: string }) => row.title === '标题')).toHaveLength(2);
  } finally {
    await t.close();
  }
});

it('checks authorization without binding a rejected credential and honors HTTP-date retry hints', async () => {
  const after = new Date(Date.now()+3600_000).toUTCString();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({Code:20001},{status:401}))
    .mockResolvedValueOnce(Response.json({Code:30001},{status:429,headers:{'retry-after':after}}))
    .mockResolvedValueOnce(new Response('temporary',{status:503,headers:{'retry-after':'1800'}}));
  const adapter = new ZhihuSavedAdapter(request);
  await expect(adapter.identity(access)).rejects.toMatchObject({kind:'auth'});
  const failure = await adapter.targets(access).catch(e => e);
  expect(failure.retryAfterMs).toBeGreaterThan(3500_000);
  expect(failure.retryAfterMs).toBeLessThanOrEqual(3600_000);
  await expect(adapter.targets(access)).rejects.toMatchObject({kind:'temporary',retryAfterMs:1800_000});
});
