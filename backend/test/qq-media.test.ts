import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createSession } from '../src/modules/auth/routes.js';
import { setupEdgeChatStore } from '../src/modules/bridge/store.js';
import { setupFeishuChatStore } from '../src/modules/feishu/sync.js';
import { setupFeishuAccountStore } from '../src/modules/feishu/accounts.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
let auth: Record<string, string>;
let owner: Record<string, string>;
let connection: string;
const accountId = '100001';
const peer = '200002';
const ref = { accountId, chatType: 'direct', conversationExternalId: peer, messageExternalId: '311' };
const parts = [
  { type: 'text', text: '一' },
  { type: 'image', index: 0 },
  { type: 'text', text: '二' },
  { type: 'image', index: 1 },
];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQt3+PFTEMLQkAU6hTQYhU49cAAAAASUVORK5CYII=';
const inbound = (extra: Record<string, unknown> = {}) =>
  t.send(
    'POST',
    '/v1/bridge/inbound',
    {
      qqAccountId: accountId,
      items: [
        {
          channel: 'qq',
          conversation: { externalId: peer, title: '测试联系人', chatType: 'direct' },
          externalId: '311',
          direction: 'in',
          senderId: peer,
          authorName: '测试',
          text: '一[图片]二[图片]',
          parts,
          sentAt: new Date(Date.now() + 1000).toISOString(),
          ...extra,
        },
      ],
    },
    auth,
  );
const post = (path: string, body: object) => t.send('POST', '/v1/bridge/qq/media' + path, body, auth);
const upload = (kind = 'image', index = 0, data = png) => post('', { ...ref, kind, index, data });
const jobs = () => post('/jobs', { accountId });
const thread = async () => {
  const { id } = t.ctx.db.get<{ id: string }>('SELECT id FROM conversations WHERE connection_id=?', [connection])!;
  return (await t.get('/v1/conversations/' + id, owner)).body;
};

beforeEach(async () => {
  t = await makeApp();
  t.ctx.db.attachChatStorage(':memory:');
  setupFeishuChatStore(t.ctx.db);
  setupFeishuAccountStore(t.ctx.db);
  setupEdgeChatStore(t.ctx.db);
  const edge = (await t.send('POST', '/v1/bridge/edges', { channels: ['qq'] })).body;
  connection = edge.connections[0].id;
  const { id } = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!;
  owner = { cookie: 'sh_session=' + createSession(t.ctx, id, 'cookie', '测试').token };
  auth = {
    authorization: 'Bearer ' + (await t.send('POST', '/v1/bridge/edges/' + edge.id + '/token')).body.token,
  };
  expect((await t.send('POST', '/v1/bridge/qq/recovery', { accountId, gap: 'restart' }, auth)).status).toBe(200);
});
afterEach(async () => {
  await t.close();
});

it('retains ordered QQ parts, authenticates binary reads, and retries just missing media without duplicating the message', async () => {
  expect((await inbound()).body.accepted).toBe(1);
  expect((await inbound()).body.duplicates).toBe(1);
  expect((await thread()).messages[0].parts).toEqual([
    parts[0],
    { ...parts[1], status: 'pending' },
    parts[2],
    { ...parts[3], status: 'pending' },
  ]);
  expect((await jobs()).body.jobs).toEqual([
    { chatType: 'direct', conversationExternalId: peer, messageExternalId: '311', imageIndexes: [0, 1] },
  ]);
  expect((await jobs()).body.jobs).toEqual([]);
  expect((await upload()).status).toBe(200);
  expect((await upload('avatar')).status).toBe(200);
  expect((await post('/unavailable', ref)).status).toBe(200);
  const {
    messages: [m],
    conversation: c,
  } = await thread();
  expect(m.parts[1]).toMatchObject({ status: 'ready', width: 8, height: 8 });
  // Thumbnails written by an older server still have their original bytes and URLs.
  t.ctx.db.run('DELETE FROM chat_data.qq_media_dimensions');
  const oldPart = (await thread()).messages[0].parts[1];
  expect(oldPart).toEqual({ type: 'image', index: 0, status: 'ready', url: m.parts[1].url, thumbnailUrl: m.parts[1].thumbnailUrl });
  expect(m.parts[3].status).toBe('unavailable');
  expect(c.avatarUrl).toBe(m.authorAvatarUrl);
  const raw = await t.app.inject({ url: m.parts[1].url, headers: owner });
  expect(raw.statusCode).toBe(200);
  expect(raw.headers['content-type']).toBe('image/webp');
  expect(raw.headers['cache-control']).toContain('no-store');
  expect(raw.rawPayload.toString('ascii', 8, 12)).toBe('WEBP');
  expect((await t.get(m.parts[1].thumbnailUrl, owner)).status).toBe(200);
  expect((await t.get(m.parts[1].url)).status).toBe(401);
  expect((await t.get(m.parts[1].url, { ...owner, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect((await t.send('POST', '/v1/messages/' + m.id + '/media/1/retry', {}, owner)).status).toBe(200);
  expect((await jobs()).body.jobs[0].imageIndexes).toEqual([1]);
  t.ctx.db.run('UPDATE connections SET can_read=0 WHERE id=?', [connection]);
  expect((await t.get(m.parts[1].url, owner)).status).toBe(403);
});

it('requires bound media from the exact QQ message and rejects unsafe bytes or replacement identities', async () => {
  expect((await upload()).status).toBe(404);
  expect((await inbound()).body.accepted).toBe(1);
  expect((await post('', { ...ref, accountId: '100009', kind: 'avatar', index: 0, data: png })).status).toBe(409);
  expect((await upload('image', 3)).status).toBe(404);
  expect((await upload('image', 0, Buffer.from('<svg/>').toString('base64'))).status).toBe(422);
  expect((await upload('image', 0, png + '!')).status).toBe(422);
  expect((await inbound({ senderId: '100009' })).body.rejected).toHaveLength(1);
  expect((await post('/unavailable', { ...ref, chatType: 'group' })).status).toBe(404);
});

it('fills a legacy placeholder only on replay of its existing original, with no new unread or inbox entries', async () => {
  const legacy = { parts: undefined, senderId: undefined };
  expect((await inbound(legacy)).body.accepted).toBe(1);
  expect((await jobs()).body.jobs).toHaveLength(1);
  expect((await upload()).status).toBe(404);
  const payload = {
    mediaReplayOnly: true,
    qqAccountId: accountId,
    items: [
      {
        channel: 'qq',
        conversation: { chatType: 'direct', externalId: peer, title: '测试联系人' },
        externalId: '312',
        sentAt: new Date(Date.now() + 1000).toISOString(),
        senderId: peer,
        direction: 'in',
        authorName: '测试',
        text: '一[图片]二[图片]',
        parts,
      },
    ],
  };
  const replay = () => t.send('POST', '/v1/bridge/inbound', payload, auth);
  expect((await replay()).body.rejected).toHaveLength(1);
  payload.items[0]!.externalId = '311';
  expect((await replay()).body).toMatchObject({ duplicates: 1, accepted: 0, rejected: [] });
  expect((await upload()).status).toBe(200);
  const before = await thread();
  expect(before.messages).toHaveLength(1);
  expect(before.conversation.unreadCount).toBe(1);
  expect((await inbound({ ...legacy, recallOf: '311', text: '撤回', externalId: '313' })).body.accepted).toBe(1);
  expect((await thread()).messages[0].parts).toBeUndefined();
  expect((await t.get(before.messages[0].parts[1].url, owner)).status).toBe(404);
  expect((await replay()).body.rejected).toHaveLength(1);
  expect((await jobs()).body.jobs).toEqual([]);
});

it('reuses sender avatars across direct/group history, never gives the peer the owner avatar, and deduplicates bytes', async () => {
  expect((await inbound({ direction: 'out', senderId: accountId })).body.accepted).toBe(1);
  expect((await upload('avatar')).status).toBe(200);
  expect((await thread()).conversation.avatarUrl).toBeUndefined();
  const group = { chatType: 'group', externalId: '300003', title: '测试群' };
  expect((await inbound({ conversation: group, externalId: '501' })).body.accepted).toBe(1);
  const uploadGroup = (index: number, kind = 'image') =>
    post('', {
      ...ref,
      chatType: 'group',
      conversationExternalId: '300003',
      messageExternalId: '501',
      index,
      kind,
      data: png,
    });
  expect((await uploadGroup(0, 'avatar')).status).toBe(200);
  expect((await uploadGroup(0)).status).toBe(200);
  const count = () => t.ctx.db.get<{ n: number }>('SELECT count(*) n FROM chat_data.qq_media_blobs')!.n;
  const before = count();
  expect((await uploadGroup(1)).status).toBe(200);
  expect(count()).toBe(before);
  const detail = await thread();
  expect(detail.conversation.avatarUrl).toBeDefined();
  expect(detail.conversation.avatarUrl).not.toBe(detail.messages[0].authorAvatarUrl);
  expect(t.ctx.db.get("SELECT 1 FROM main.sqlite_schema WHERE name LIKE 'qq_media_%'")).toBeUndefined();
  t.ctx.db.run('UPDATE connections SET is_demo=1 WHERE id=?', [connection]);
  expect((await t.get(detail.conversation.avatarUrl, owner)).status).toBe(403);
});

it('renews a cached avatar after a day from a new message and keeps its URL stable when unchanged', async () => {
  const text = { text: '你好', parts: [{ type: 'text', text: '你好' }] };
  expect((await inbound(text)).body.accepted).toBe(1);
  expect((await upload('avatar')).status).toBe(200);
  const prior = (await thread()).conversation.avatarUrl;
  expect((await jobs()).body.jobs).toHaveLength(0);
  t.ctx.db.run('UPDATE chat_data.qq_media_avatars SET checked_at=?', [Date.now() - 25 * 3600000]);
  expect((await inbound({ ...text, externalId: '314' })).body.accepted).toBe(1);
  expect((await jobs()).body.jobs).toEqual([
    { chatType: 'direct', conversationExternalId: peer, messageExternalId: '314', imageIndexes: [] },
  ]);
  expect((await post('', { ...ref, messageExternalId: '314', kind: 'avatar', index: 0, data: png })).status).toBe(
    200,
  );
  expect((await thread()).conversation.avatarUrl).toBe(prior);
  expect((await inbound({ ...text, externalId: '315' })).body.accepted).toBe(1);
  expect((await jobs()).body.jobs).toHaveLength(0);
});

it('does not authorize an inferred image slot when a replay only confirms a sender', async () => {
  expect((await inbound({ parts: undefined, senderId: undefined })).body.accepted).toBe(1);
  expect((await jobs()).body.jobs).toHaveLength(1);
  expect((await inbound({ parts: undefined })).body.duplicates).toBe(1);
  expect((await upload('image')).status).toBe(404);
  expect((await upload('avatar')).status).toBe(200);
  expect((await inbound()).body.duplicates).toBe(1);
  expect((await upload('image')).status).toBe(200);
});

it('recovers a bounded sample of incoming legacy text avatars after image jobs and retires inaccessible originals', async () => {
  const timestamp = Date.now() + 2000;
  const group = { chatType: 'group', externalId: '300003', title: '测试群' };
  const legacy = { parts: undefined, senderId: undefined, text: '旧消息' };
  await inbound({ ...legacy, externalId: '01', sentAt: new Date(timestamp).toISOString() });
  await inbound({ ...legacy, externalId: '02', sentAt: new Date(timestamp + 1000).toISOString() });
  for (let i = 0; i < 5; i++)
    await inbound({
      ...legacy,
      conversation: group,
      externalId: String(10 + i),
      sentAt: new Date(timestamp + i * 1000).toISOString(),
    });
  await inbound({
    ...legacy,
    externalId: '03',
    direction: 'out',
    sentAt: new Date(timestamp + 6000).toISOString(),
  });
  await inbound({ ...legacy, externalId: '04', text: '[图片]', sentAt: new Date(timestamp - 1000).toISOString() });
  const selected = (await jobs()).body.jobs;
  expect(selected[0].messageExternalId).toBe('04');
  expect(
    selected.filter((j: typeof ref) => j.chatType === 'direct').map((j: typeof ref) => j.messageExternalId),
  ).toEqual(['04', '02']);
  expect(
    selected.filter((j: typeof ref) => j.chatType === 'group').map((j: typeof ref) => j.messageExternalId),
  ).toEqual(['14', '13', '12']);
  expect(selected[0].imageIndexes).toBeUndefined();
  for (const { imageIndexes, ...job } of selected) {
    if (job.messageExternalId !== '04') expect(imageIndexes).toEqual([]);
    expect((await post('/unavailable', { ...job, accountId })).status).toBe(200);
  }
  expect((await jobs()).body.jobs).toEqual([]);
  expect((await thread()).messages).toHaveLength(4);
});

it('hides machine media routes on the public host even before body validation', async () => {
  for (const suffix of ['', '/jobs', '/unavailable']) {
    const result = await t.send(
      'POST',
      '/v1/bridge/qq/media' + suffix,
      {},
      { ...auth, host: 'stonehousedesk.cn' },
    );
    expect(result.status).toBe(404);
  }
});

it('rolls back a full private byte quota and enforces the media owner even with a valid foreign session', async () => {
  await inbound();
  const db = t.ctx.db;
  // Reserve the entire logical media budget without allocating a gigabyte in the test.
  db.run(
    "INSERT INTO chat_data.qq_media_blobs(hash,bytes,thumb,size) VALUES ('fixture-reservation',X'00',X'00',?)",
    [1024 ** 3],
  );
  expect((await upload()).status).toBe(507);
  expect((await thread()).messages[0].parts[1].status).toBe('pending');
  expect(db.get('SELECT COUNT(*) n FROM chat_data.qq_media_blobs')).toEqual({ n: 1 });
  db.run("DELETE FROM chat_data.qq_media_blobs WHERE hash='fixture-reservation'");
  expect((await upload()).status).toBe(200);
  const url = (await thread()).messages[0].parts[1].url;
  db.run("INSERT INTO owners(id,display_name,created_at) VALUES ('foreign-test-owner','另一个测试账号',?)", [
    Date.now(),
  ]);
  const other = createSession(t.ctx, 'foreign-test-owner', 'cookie', '测试');
  expect((await t.get(url, { cookie: 'sh_session=' + other.token })).status).toBe(404);
});

it('promotes only visible pending pictures in the owner’s conversation and coalesces an existing lease', async () => {
  const group = { chatType: 'group', externalId: '300003', title: '测试群' };
  for (let i = 0; i < 101; i++) {
    await inbound({ externalId: String(i + 1), sentAt: new Date(Date.now() + 1000 + i * 1000).toISOString(), ...(i === 100 ? { conversation: group } : {}) });
  }
  const visible = t.ctx.db.get<{ id: string; conversation_id: string }>(
    'SELECT id,conversation_id FROM chat_data.messages WHERE connection_id=? AND external_id=?', [connection, '1'],
  )!;
  const other = t.ctx.db.get<{ id: string }>(
    'SELECT id FROM chat_data.messages WHERE connection_id=? AND external_id=?', [connection, '101'],
  )!;
  const activity = () => t.send('POST', '/v1/chat/activity', {
    conversationId: visible.conversation_id, visibleMessageIds: [other.id, visible.id, visible.id],
  }, owner);
  const waiting = t.send('POST', '/v1/bridge/qq/media/jobs?visibleOnly=1&waitMs=2500', { accountId }, auth);
  await new Promise(resolve => setTimeout(resolve, 25));
  expect((await activity()).status).toBe(200);
  const focused = () => t.send('POST', '/v1/bridge/qq/media/jobs?visibleOnly=1', { accountId }, auth);
  const first = (await waiting).body;
  expect(first.jobs.map((j: typeof ref) => j.messageExternalId)).toEqual(['1']);
  expect(first.visible.map((j: typeof ref) => j.messageExternalId)).toEqual(['1']);
  await activity();
  expect((await focused()).body.jobs).toEqual([]);
  const background = (await jobs()).body.jobs;
  expect(background).toHaveLength(8);
  expect(background.map((job: typeof ref) => job.messageExternalId)).toContain('2');
  const queries = vi.spyOn(t.ctx.db, 'all');
  try {
    const page = (await t.get('/v1/conversations/' + visible.conversation_id + '?limit=30', owner)).body;
    expect(page.messages).toHaveLength(30);
    expect(page.messages.every((m: { parts: { type: string }[] }) => m.parts[1]?.type === 'image')).toBe(true);
    expect(queries.mock.calls.filter(([sql]) => /FROM chat_data\.qq_media_(messages|images) /.test(sql))).toHaveLength(2);
  } finally { queries.mockRestore(); }
});

it('supports QQ group avatars, direct/self bubble avatar fallbacks, and visible unqueued legacy images', async () => {
  const group = { chatType: 'group', externalId: '300003', title: '测试群' };
  expect((await inbound({ conversation: group, externalId: '901', parts: undefined, senderId: undefined, text: '旧群消息' })).body.accepted).toBe(1);
  expect((await inbound({ externalId: '902', parts: undefined, senderId: undefined, text: '旧私聊消息' })).body.accepted).toBe(1);
  expect((await inbound({ externalId: '903', direction: 'out', parts: undefined, senderId: undefined, text: '我发的旧消息' })).body.accepted).toBe(1);

  // Public host hides the direct avatar upload endpoint.
  expect((await t.send('POST', '/v1/bridge/qq/avatars', {}, { ...auth, host: 'stonehousedesk.cn' })).status).toBe(404);

  const jobReply = (await jobs()).body;
  expect(jobReply.avatars).toEqual(expect.arrayContaining([
    { kind: 'self', targetId: accountId },
    { kind: 'group', targetId: '300003' },
    { kind: 'user', targetId: peer },
  ]));

  expect((await t.send('POST', '/v1/bridge/qq/avatars', { accountId, kind: 'group', targetId: '300003', data: png }, auth)).status).toBe(200);
  expect((await t.send('POST', '/v1/bridge/qq/avatars', { accountId, kind: 'user', targetId: peer, data: png }, auth)).status).toBe(200);
  expect((await t.send('POST', '/v1/bridge/qq/avatars', { accountId, kind: 'self', targetId: accountId, data: png }, auth)).status).toBe(200);

  const listBody = (await t.get('/v1/conversations?filter=all&channel=qq', owner)).body;
  const groupRow = listBody.items.find((c: { chatType: string }) => c.chatType === 'group');
  const directRow = listBody.items.find((c: { chatType: string }) => c.chatType === 'direct');
  expect(groupRow.avatarUrl).toMatch(/^\/v1\/chat\/media\/avatar_.+\?size=thumb$/);
  expect((await t.get(groupRow.avatarUrl, owner)).status).toBe(200);
  expect(directRow.avatarUrl).toMatch(/^\/v1\/chat\/media\/avatar_.+\?size=thumb$/);

  // Direct chat bubbles fall back to peer avatar for incoming and self avatar for outgoing even without sender_id rows.
  const directDetail = (await t.get('/v1/conversations/' + directRow.id, owner)).body;
  const inMsg = directDetail.messages.find((m: { direction: string }) => m.direction === 'in');
  const outMsg = directDetail.messages.find((m: { direction: string }) => m.direction === 'out');
  expect(inMsg.authorAvatarUrl).toBe(directRow.avatarUrl);
  expect(outMsg.authorAvatarUrl).toMatch(/^\/v1\/chat\/media\/avatar_.+\?size=thumb$/);

  // An unqueued legacy [图片] message becomes pending & prioritized as soon as it enters the viewport.
  expect((await inbound({ conversation: group, externalId: '904', parts: undefined, senderId: undefined, text: '[图片]' })).body.accepted).toBe(1);
  const legacyMsg = t.ctx.db.get<{ id: string; conversation_id: string }>(
    'SELECT id, conversation_id FROM chat_data.messages WHERE connection_id=? AND external_id=?',
    [connection, '904'],
  )!;
  expect((await t.send('POST', '/v1/chat/activity', {
    conversationId: legacyMsg.conversation_id,
    visibleMessageIds: [legacyMsg.id],
  }, owner)).status).toBe(200);
  const focused = (await post('/jobs?visibleOnly=1', { accountId })).body;
  expect(focused.jobs.map((j: { messageExternalId: string }) => j.messageExternalId)).toContain('904');
});
