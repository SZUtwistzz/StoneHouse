import { describe, expect, it, vi } from 'vitest';

const agentModule: string = new URL('../../deploy/edge/agent.mjs', import.meta.url).href;
const { createAgent } = await import(agentModule);
const self = '99999';
const peer = '10001';
const group = '20002';
const source = 'https://multimedia.nt.qq.com.cn/download?synthetic_ticket=local';
const avatar = 'https://q1.qlogo.cn/g?b=qq&nk=10001&s=100';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kx1sAAAAASUVORK5CYII=', 'base64');
const segments = (url = source) => [
  { type: 'text', data: { text: '前' } },
  { type: 'image', data: { url, file: '/private/test.png' } },
  { type: 'text', data: { text: '后' } },
];
const event = (id: string, url = source) => ({
  self_id: self, user_id: peer, sender: { user_id: peer, nickname: '合成' }, post_type: 'message',
  message_id: id, time: 1800000000, message_type: 'group', group_id: group, message: segments(url),
});
const ref = (id: string) => ({ chatType: 'group', conversationExternalId: group, messageExternalId: id });
const ok = (data: unknown) => ({ status: 'ok', data });
type Body = Record<string, any>;
function setup(opts: {
  main?: boolean;
  napcat?: (action: string, params: Body) => unknown;
  cdn?: (url: string) => Response | Promise<Response>;
  receipt?: (items: Body[]) => Body;
  jobs?: Body[];
  visible?: Body[];
} = {}) {
  const inbound: Body[][] = [], uploads: Body[] = [], unavailable: Body[] = [], downloads: string[] = [], replayOnly: boolean[] = [];
  const calls: { action: string; params: Body }[] = [];
  const onebot = {
    connected: true, async call(action: string, params: Body = {}) {
      calls.push({ action, params });
      return opts.napcat?.(action, params) ?? (action === 'get_login_info' ? ok({ user_id: self })
        : action === 'get_status' ? ok({ online: true }) : { status: 'failed' });
    },
  };
  const agent = createAgent({ server: 'http://localhost:5175', token: 'synthetic', accountId: self, onebot,
    ...(opts.main ? { mainReadOnly: true, fullGroupIds: group } : { secondaryFullGroupIds: group }),
    fetchImpl: async (url: string, opt: RequestInit) => {
      if (!url.startsWith('http://localhost:5175/')) {
        downloads.push(url);
        expect(new Headers(opt.headers).has('authorization')).toBe(false);
        expect(opt.redirect).toBe('manual');
        return opts.cdn?.(url) ?? new Response(png, { headers: { 'content-type': 'image/png' } });
      }
      expect(new Headers(opt.headers).get('authorization')).toBe('Bearer synthetic');
      const b = JSON.parse(String(opt.body));
      if (new URL(url).pathname.endsWith('/media/jobs')) return Response.json({
        jobs: opts.jobs ?? [], visible: opts.visible ?? [],
      });
      if (url.endsWith('/media/unavailable')) { unavailable.push(b); return Response.json({}); }
      if (url.endsWith('/media')) { uploads.push(b); return Response.json({}); }
      if (url.endsWith('/inbound')) {
        inbound.push(b.items); replayOnly.push(b.mediaReplayOnly === true);
        return Response.json(opts.receipt?.(b.items) ?? { accepted: b.items.length, duplicates: 0, matchedSends: 0, rejected: [] });
      }
      if (url.endsWith('/recovery')) return Response.json({ scopes: [], truncated: false, qqAccountRole: 'main_read_only' });
      return Response.json({});
    },
  });
  return { agent, inbound, uploads, unavailable, downloads, calls, replayOnly };
}

describe('广州 QQ 小号图片与头像', () => {
  it('confirms ordered text first, then uploads only private bytes and reuses the verified sender avatar', async () => {
    let finish!: (value: Response) => void;
    const held = new Promise<Response>(resolve => { finish = resolve; });
    const h = setup({ cdn: url => url === source ? held : new Response(png, { headers: { 'content-type': 'image/png' } }) });
    await h.agent.checkLogin();
    h.agent.onEvent(event('1'));
    await h.agent.flushOnce();
    expect(h.inbound[0]![0]!).toMatchObject({ text: '前[图片]后', senderId: peer,
      parts: [{ type: 'text', text: '前' }, { type: 'image', index: 0 }, { type: 'text', text: '后' }] });
    expect(JSON.stringify(h.inbound)).not.toMatch(/synthetic_ticket|private\/test/);
    finish(new Response(png, { headers: { 'content-type': 'image/png' } }));
    await vi.waitFor(() => expect(h.uploads).toHaveLength(2));
    expect(h.uploads).toEqual(expect.arrayContaining(['image','avatar'].map(kind =>
      ({ ...ref('1'), accountId: self, kind, index: 0, data: png.toString('base64') }))));
    h.agent.onEvent({ ...event('2'), message: '合成纯文本' });
    await h.agent.flushOnce();
    expect(h.inbound[1]![0]!.senderId).toBe(peer);
    expect(h.downloads.sort()).toEqual([avatar, source].sort());
  });

  it('refreshes the avatar after one day of messages from the same sender', async () => {
    const h = setup();
    const started = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(started);
    try {
      await h.agent.checkLogin();
      h.agent.onEvent({ ...event('1'), message: '第一天' });
      await h.agent.flushOnce();
      await vi.waitFor(() => expect(h.uploads).toHaveLength(1));
      clock.mockReturnValue(started + 24 * 60 * 60_000);
      h.agent.onEvent({ ...event('2'), message: '第二天' });
      await h.agent.flushOnce();
      await vi.waitFor(() => expect(h.uploads).toHaveLength(2));
      expect(h.downloads).toEqual([avatar, avatar]);
    } finally { clock.mockRestore(); }
  });

  it('keeps rejected items and main-account messages out of media fetches', async () => {
    for (const main of [false, true]) {
      const h = setup({ main, receipt: () => main ? { accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] }
        : { accepted: 0, duplicates: 0, matchedSends: 0, rejected: [{ index: 0, code: 'CHANNEL_DISABLED' }] } });
      await h.agent.checkLogin();
      h.agent.onEvent(event('3'));
      h.agent.onEvent({ ...event('9'), group_id: '30003' });
      await h.agent.flushOnce();
      await h.agent.pollMediaOnce();
      expect(h.inbound.flat()).toHaveLength(1);
      if (main) expect(h.inbound[0]![0]!).not.toHaveProperty('senderId');
      expect(h.downloads).toEqual([]);
    }
  });

  it('checks the original conversation, account, sender, scope and recall before downloading any historical media', async () => {
    const ids = ['1','2','3','4','5','6','7'];
    const jobs = ids.map(id => ({ ...ref(id), ...(id === '5' ? { conversationExternalId: '30003' } : {}) }));
    const history = [event('1'), { ...event('2'), group_id: '40001' }, { ...event('3'), self_id: '77777' },
      { ...event('4'), sender: { user_id: '22222' } }, { ...event('5'), group_id: '30003' },
      { ...event('6'), is_recalled: true }, { ...event('7'), message: [{ type: 'image', data: { url: source, type: 'flash' } }] }];
    const h = setup({ jobs, napcat: (action, p) => action === 'get_msg' ? ok(history[Number(p.message_id) - 1]) : undefined,
      receipt: () => ({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] }) });
    await h.agent.checkLogin();
    await h.agent.pollMediaOnce();
    expect(h.inbound.flat().map(x => x.externalId)).toEqual(['1']);
    expect(h.replayOnly).toEqual([true]);
    expect(h.uploads.map(x => x.messageExternalId)).toEqual(['1', '1']);
    expect(h.downloads.sort()).toEqual([avatar, source].sort());
  });

  it('uses bounded conversation history for opaque IDs and reports genuine expiry while preserving temporary failures', async () => {
    const jobs = ['old-id','missing-id','retry-id'].map(ref);
    const h = setup({ jobs, napcat: (action) => action === 'get_group_msg_history'
      ? ok({ messages: [event('old-id'), event('retry-id', source + '&retry=1')] }) : undefined,
      cdn: url => url === avatar ? new Response(png, { headers: { 'content-type': 'image/png' } })
        : new Response(null, { status: url.includes('retry=') ? 503 : 410 }),
      receipt: () => ({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] }) });
    await h.agent.checkLogin();
    await h.agent.pollMediaOnce();
    expect(h.calls.filter(c => c.action === 'get_group_msg_history').every(c => c.params.count <= 50 && c.params.group_id === 20002)).toBe(true);
    expect(h.unavailable.map(x => x.messageExternalId).sort()).toEqual(['missing-id', 'old-id']);
    expect(h.uploads.every(x => x.kind === 'avatar')).toBe(true);
  });

  it('declines attachments on private events naming a different target or peer', async () => {
    const h = setup();
    await h.agent.checkLogin();
    h.agent.onEvent({ ...event('1'), message_type: 'private', target_id: '77777' });
    h.agent.onEvent({ ...event('2'), message_type: 'private', target_id: self, peer_id: '77777' });
    await h.agent.flushOnce();
    expect(h.inbound[0]?.map(x => x.senderId)).toEqual([undefined, undefined]);
    expect(h.downloads).toEqual([]);
  });

  it('drops an in-flight image if a recall arrives before storage', async () => {
    let finish!: (value: Response) => void;
    const held = new Promise<Response>(resolve => { finish = resolve; });
    const h = setup({ jobs: [ref('1')], napcat: action => action === 'get_msg' ? ok(event('1')) : undefined,
      cdn: () => held, receipt: () => ({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] }) });
    await h.agent.checkLogin();
    const pending = h.agent.pollMediaOnce();
    await vi.waitFor(() => expect(h.downloads).toEqual([source]));
    h.agent.onEvent({ post_type: 'notice', notice_type: 'group_recall', self_id: self, group_id: group, message_id: '1' });
    finish(new Response(png, { headers: { 'content-type': 'image/png' } }));
    await pending;
    expect(h.uploads).toEqual([]);
    await h.agent.pollMediaOnce();
    expect(h.unavailable).toEqual([{ accountId: self, ...ref('1') }]);
  });

  it('downloads only requested image slots and honors avatar-only and legacy jobs', async () => {
    const jobs = [{ ...ref('1'), imageIndexes:[1] }, { ...ref('2'), imageIndexes:[] }, ref('3')];
    const h = setup({ jobs, napcat: (action, p) => {
      if (action !== 'get_msg') return;
      const id = String(p.message_id);
      return ok({ ...event(id), message: [0,1].map(i => ({ type:'image', data:{ url:source + '&slot=' + id + i } })) });
    }, receipt: () => ({ accepted:0, duplicates:1, matchedSends:0, rejected:[] }) });
    await h.agent.checkLogin();
    await h.agent.pollMediaOnce();
    expect(h.downloads.filter(url => url.startsWith(source)).sort()).toEqual(
      ['11','30','31'].map(slot => source + '&slot=' + slot));
    expect(h.uploads.filter(u => u.kind === 'avatar')).toHaveLength(1);
    expect(h.uploads.every(u => !Object.hasOwn(u, 'imageIndexes'))).toBe(true);
  });

  it('uses the declared image size before requesting bytes, preserves the next image index and keeps only two downloads in flight', async () => {
    const pair = [ { type: 'image', data: { url: source + '&large', file_size: '9000000' } },
      { type: 'image', data: { url: source } }];
    let active = 0, maximum = 0;
    const h = setup({ cdn: async () => {
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } });
    await h.agent.checkLogin();
    for (let i = 1; i <= 6; i++) h.agent.onEvent({ ...event(String(i)), message: pair });
    await h.agent.flushOnce();
    await vi.waitFor(() => expect(h.uploads.filter(v => v.index === 1)).toHaveLength(6));
    expect(h.downloads).not.toContain(source + '&large');
    expect(h.inbound[0]?.[0]?.parts).toEqual([{ type:'image', index:0 }, { type:'image', index:1 }]);
    expect(maximum).toBeLessThanOrEqual(2);
  });

  it('moves a leased viewport image and live arrivals ahead of background work while giving history a turn', async () => {
    const jobs = Array.from({ length: 8 }, (_, i) => ({ ...ref(String(i + 1)), imageIndexes: [0] }));
    const visible: Body[] = [];
    const waiting: (() => void)[] = [], started: number[] = [];
    let draining = false;
    const bytes = () => new Response(png, { headers: { 'content-type': 'image/png' } });
    const h = setup({ jobs, visible, napcat: (action, p) => action === 'get_msg'
      ? ok(event(String(p.message_id), source + '&i=' + p.message_id)) : undefined,
      receipt: items => ({ accepted: 0, duplicates: items.length, matchedSends: 0, rejected: [] }),
      cdn: async url => {
        if (url === avatar) return bytes();
        started.push(Number(new URL(url).searchParams.get('i')));
        if (!draining) await new Promise<void>(resolve => waiting.push(resolve));
        return bytes();
      },
    });
    await h.agent.checkLogin();
    const history = h.agent.pollMediaOnce();
    await vi.waitFor(() => expect(started).toEqual([1, 2]));
    visible.push(ref('8'));
    await h.agent.pollMediaOnce(true, false);
    for (let i = 10; i < 19; i++) h.agent.onEvent(event(String(i), source + '&i=' + i));
    // Duplicate delivery and repeated interest reuse the original message's worker.
    h.agent.onEvent(event('8', source + '&i=8'));
    await h.agent.flushOnce();
    draining = true;
    waiting.forEach(release => release());
    await history;
    await vi.waitFor(() => expect(started).toHaveLength(17));
    expect(new Set(started.slice(2, 4))).toEqual(new Set([8, 10]));
    expect(started.indexOf(3)).toBeLessThanOrEqual(6);
    expect(new Set(started).size).toBe(17);
  });

  it('blocks local paths, credentials, redirect targets, oversized and non-raster image responses', async () => {
    const urls = ['file:///tmp/private', 'http://127.0.0.1/image', 'https://user@multimedia.nt.qq.com.cn/x',
      'https://multimedia.nt.qq.com.cn.invalid/x', source + '&oversize', source + '&html', source + '&redirect'];
    const h = setup({ jobs: urls.map((_, i) => ref(String(i + 1))),
      napcat: (action, p) => action === 'get_msg' ? ok(event(String(p.message_id), urls[p.message_id - 1])) : undefined,
      cdn: url => url === avatar ? new Response(png, { headers: { 'content-type': 'image/png' } })
        : url.endsWith('oversize') ? new Response(png, { headers: { 'content-type': 'image/png', 'content-length': String(9 * 1024 ** 2) } })
        : url.endsWith('html') ? new Response('<html>', { headers: { 'content-type': 'text/html' } })
        : new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }),
      receipt: () => ({ accepted: 0, duplicates: 1, matchedSends: 0, rejected: [] }) });
    await h.agent.checkLogin();
    await h.agent.pollMediaOnce();
    expect(h.downloads.every(url => url === avatar || urls.slice(4).includes(url))).toBe(true);
    expect(h.uploads.map(x => x.kind)).toEqual(['avatar']);
  });

  it('supports qpic hosts, allowlisted redirects, magic-byte MIME tolerance, get_image fallback, and group avatar jobs', async () => {
    const qpicUrl = 'http://gchat.qpic.cn/gchatpic_new/demo/sample';
    const redirectedUrl = 'https://c2cpicdw.qpic.cn/offpic_new/demo/final';
    const refreshedUrl = 'https://multimedia.nt.qq.com.cn/download?refreshed=1';
    const avatarUploads: Body[] = [];
    const h = setup({
      napcat: (action, p) => {
        if (action === 'get_image' && p.file === 'expired_token.png') return ok({ url: refreshedUrl });
        return undefined;
      },
      cdn: url => {
        if (url === qpicUrl) return new Response(null, { status: 302, headers: { location: redirectedUrl } });
        if (url === redirectedUrl) return new Response(png, { headers: { 'content-type': 'application/octet-stream' } });
        if (url === source) return new Response(null, { status: 403 });
        if (url === refreshedUrl) return new Response(png, { headers: { 'content-type': 'image/jpeg' } });
        return new Response(png, { headers: { 'content-type': 'image/png' } });
      },
    });
    // Also test direct avatar jobs returned by /media/jobs
    const directAgent = createAgent({
      server: 'http://localhost:5175',
      token: 'synthetic',
      accountId: self,
      secondaryFullGroupIds: group,
      onebot: {
        connected: true,
        async call(action: string) {
          return action === 'get_login_info' ? ok({ user_id: self }) : ok({ online: true });
        },
      },
      fetchImpl: async (url: string, opt: RequestInit) => {
        if (!url.startsWith('http://localhost:5175/')) {
          return new Response(png, { headers: { 'content-type': 'application/octet-stream' } });
        }
        const b = JSON.parse(String(opt.body));
        if (new URL(url).pathname.endsWith('/media/jobs')) {
          return Response.json({
            jobs: [],
            visible: [],
            avatars: [{ kind: 'group', targetId: group }, { kind: 'self', targetId: self }],
          });
        }
        if (url.endsWith('/bridge/qq/avatars')) {
          avatarUploads.push(b);
          return Response.json({ ok: true });
        }
        return Response.json({});
      },
    });

    await h.agent.checkLogin();
    h.agent.onEvent({
      ...event('51', qpicUrl),
      message: [
        { type: 'image', data: { url: qpicUrl, file: 'ok.png' } },
        { type: 'image', data: { url: source, file: 'expired_token.png' } },
      ],
    });
    await h.agent.flushOnce();
    await vi.waitFor(() => expect(h.uploads.filter(u => u.kind === 'image')).toHaveLength(2));
    expect(h.downloads).toContain(redirectedUrl);
    expect(h.downloads).toContain(refreshedUrl);

    await directAgent.checkLogin();
    await directAgent.pollMediaOnce();
    expect(avatarUploads.map(u => `${u.kind}:${u.targetId}`).sort()).toEqual([`group:${group}`, `self:${self}`]);
  });
});
