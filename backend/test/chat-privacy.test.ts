import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { setupEdgeChatStore } from '../src/modules/bridge/store.js';
import { setupFeishuAccountStore } from '../src/modules/feishu/accounts.js';
import { setupFeishuChatStore } from '../src/modules/feishu/sync.js';
import { makeApp } from './helpers.js';
import { resolveSource } from '../src/modules/tasks/sources.js';
import { suggestReply, suggestTask } from '../src/modules/ai/service.js';

it('requires a platform send grant and keeps a real message out of AI and system-disk task excerpts', async () => {
  const t = await makeApp();
  try {
    const conn = 'conn_feishu';
    const row = t.ctx.db.get<{owner_id:string; id:string}>('SELECT owner_id, id FROM messages WHERE connection_id=? AND direction=\'in\' LIMIT 1',[conn])!;
    t.ctx.db.run("UPDATE connections SET is_demo=0,adapter='feishu-user',can_send_as_self=0,config=? WHERE id=?", [JSON.stringify({sendAsSelf:false,sendEnabled:false}),conn]);
    const p = await t.send('PUT','/v1/connections/'+conn+'/permissions',{canSendAsSelf:true});
    expect(p.status).toBe(403);
    const src = resolveSource(t.ctx,row.owner_id,{type:'message',id:row.id});
    expect(src.defaultTitle).toBe('处理飞书消息');
    expect(src.ref.label).toBe('飞书原消息');
    const rep = await suggestReply(t.ctx,row.owner_id,src.ref.conversationId!);
    expect(rep.errorCode).toBe('CHAT_PRIVATE');
    expect((await suggestTask(t.ctx,row.owner_id,{type:'message',id:row.id})).errorCode).toBe('CHAT_PRIVATE');
  } finally { await t.close(); }
});

it('isolates WeChat edge text, drafts, search index and task excerpts onto the private chat volume and blocks AI', async () => {
  const unmounted = await makeApp();
  try {
    const refused = await unmounted.send('POST', '/v1/bridge/edges', { name: '广州节点', channels: ['wechat'] });
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('CHAT_STORAGE_UNAVAILABLE');
  } finally {
    await unmounted.close();
  }

  const folder = mkdtempSync(join(tmpdir(), 'sh-wx-privacy-'));
  const systemPath = join(folder, 'system.db');
  const chatPath = join(folder, 'chat.db');
  const t = await makeApp({}, { dbPath: systemPath });
  try {
    t.ctx.db.attachChatStorage(chatPath);
    setupFeishuChatStore(t.ctx.db);
    setupFeishuAccountStore(t.ctx.db);
    setupEdgeChatStore(t.ctx.db);

    const created = await t.send('POST', '/v1/bridge/edges', { name: '广州节点', channels: ['wechat'], observationDays: 7 });
    expect(created.status).toBe(201);
    const edgeId = created.body.id as string;
    const wxConnId = (created.body.connections as { channel: string; id: string }[]).find((c) => c.channel === 'wechat')!.id;
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };
    await t.get('/v1/bridge/commands?waitMs=0', auth);
    await t.send('POST', '/v1/bridge/status', { channels: [{ channel: 'wechat', state: 'online', accountLabel: '脱敏测试微信' }] }, auth);

    // Sending stays locked during observation period.
    const perm = await t.send('PUT', `/v1/connections/${wxConnId}/permissions`, { canSendAsSelf: true });
    expect(perm.status).toBe(409);
    expect(perm.body.error.code).toBe('EDGE_OBSERVATION_PERIOD');

    const msgMarker = 'synthetic-wechat-body-9412';
    const draftMarker = 'synthetic-wechat-draft-9413';
    const inbound = await t.send(
      'POST',
      '/v1/bridge/inbound',
      {
        items: [
          {
            channel: 'wechat',
            conversation: { externalId: 'wxid_synth_privacy', title: '脱敏隐私联系人', chatType: 'direct' },
            externalId: 'wx-priv-1',
            direction: 'in',
            authorName: '脱敏隐私联系人',
            text: `微信私聊正文 ${msgMarker}`,
            sentAt: new Date().toISOString(),
          },
        ],
      },
      auth,
    );
    expect(inbound.status).toBe(200);
    expect(inbound.body).toEqual({ accepted: 1, duplicates: 0, matchedSends: 0, rejected: [] });

    const msgRow = t.ctx.db.get<{ owner_id: string; id: string; conversation_id: string }>(
      'SELECT owner_id, id, conversation_id FROM messages WHERE connection_id = ? LIMIT 1',
      [wxConnId],
    )!;
    const draftRes = await t.send('PUT', `/v1/conversations/${msgRow.conversation_id}/draft`, { text: draftMarker, baseVersion: 0 }, { 'if-match': '0' });
    expect(draftRes.status).toBe(200);

    // Search hits the private chat FTS index.
    const searchRes = await t.get(`/v1/search?q=${encodeURIComponent(msgMarker)}&types=message`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.total).toBe(1);
    expect(searchRes.body.groups[0].items[0]).toMatchObject({ type: 'message', id: msgRow.id });

    // Task conversion strips private WeChat text on the system disk.
    const src = resolveSource(t.ctx, msgRow.owner_id, { type: 'message', id: msgRow.id });
    expect(src.defaultTitle).toBe('处理微信消息');
    expect(src.ref.label).toBe('微信原消息');
    const taskRes = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgRow.id } });
    expect(taskRes.status).toBe(201);
    expect(taskRes.body.task.title).toBe('处理微信消息');
    expect(JSON.stringify(taskRes.body)).not.toContain(msgMarker);

    // External AI refuses real WeChat conversations & messages.
    expect((await suggestReply(t.ctx, msgRow.owner_id, msgRow.conversation_id)).errorCode).toBe('CHAT_PRIVATE');
    expect((await suggestTask(t.ctx, msgRow.owner_id, { type: 'message', id: msgRow.id })).errorCode).toBe('CHAT_PRIVATE');

    // Checkpoint WAL and assert zero leakage of WeChat body/draft/index onto system.db, while chat.db holds them.
    t.ctx.db.raw.exec('PRAGMA main.wal_checkpoint(TRUNCATE)');
    t.ctx.db.raw.exec('PRAGMA chat_data.wal_checkpoint(TRUNCATE)');
    for (const file of ['system.db', 'system.db-wal']) {
      const path = join(folder, file);
      if (existsSync(path)) {
        const bytes = readFileSync(path);
        expect(bytes.includes(Buffer.from(msgMarker))).toBe(false);
        expect(bytes.includes(Buffer.from(draftMarker))).toBe(false);
      }
    }
    const chatBytes = readFileSync(chatPath);
    expect(chatBytes.includes(Buffer.from(msgMarker))).toBe(true);
    expect(chatBytes.includes(Buffer.from(draftMarker))).toBe(true);
  } finally {
    await t.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('keeps WeChat outbound self-send text, commands, and drafts strictly on chat.db with zero system.db residue', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sh-wx-send-privacy-'));
  const systemPath = join(folder, 'system.db');
  const chatPath = join(folder, 'chat.db');
  const t = await makeApp({}, { dbPath: systemPath });
  try {
    t.ctx.db.attachChatStorage(chatPath);
    setupFeishuChatStore(t.ctx.db);
    setupFeishuAccountStore(t.ctx.db);
    setupEdgeChatStore(t.ctx.db);

    const created = await t.send('POST', '/v1/bridge/edges', { name: '广州节点', channels: ['wechat'], observationDays: 0 });
    expect(created.status).toBe(201);
    const edgeId = created.body.id as string;
    const wxConnId = (created.body.connections as { channel: string; id: string }[]).find((c) => c.channel === 'wechat')!.id;
    const issued = await t.send('POST', `/v1/bridge/edges/${edgeId}/token`);
    const auth = { authorization: `Bearer ${issued.body.token}` };
    await t.get('/v1/bridge/commands?waitMs=0', auth);
    await t.send('POST', '/v1/bridge/status', { channels: [{ channel: 'wechat', state: 'online', accountLabel: '脱敏微信测试号' }] }, auth);

    const perm = await t.send('PUT', `/v1/connections/${wxConnId}/permissions`, { canSendAsSelf: true, allowedSendKinds: ['direct'] });
    expect(perm.status).toBe(200);

    await t.send(
      'POST',
      '/v1/bridge/inbound',
      {
        items: [
          {
            channel: 'wechat',
            conversation: { externalId: 'wxid_out_priv', title: '脱敏单聊对象', chatType: 'direct' },
            externalId: 'wx-out-priv-in-1',
            direction: 'in',
            authorName: '脱敏单聊对象',
            text: '微信入站种子消息',
            sentAt: new Date().toISOString(),
          },
        ],
      },
      auth,
    );

    const conv = t.ctx.db.get<{ id: string }>('SELECT id FROM conversations WHERE connection_id = ? LIMIT 1', [wxConnId])!;
    const outMarker = 'synthetic-wechat-outbound-9421';
    const nextDraftMarker = 'synthetic-wechat-next-draft-9422';

    await t.send('PUT', `/v1/conversations/${conv.id}/draft`, { text: `微信本人发送 ${outMarker}`, baseVersion: 0 }, { 'if-match': '0' });
    const sent = await t.send('POST', `/v1/conversations/${conv.id}/messages`, {
      clientMessageId: 'cmid-wx-priv-9421',
      text: `微信本人发送 ${outMarker}`,
      draftVersion: 1,
    });
    expect(sent.status).toBe(201);

    const draining = t.ctx.jobs.drain();
    let cmdId: string | null = null;
    for (let i = 0; i < 40; i++) {
      const poll = await t.get('/v1/bridge/commands?waitMs=25', auth);
      const found = (poll.body.commands as { id: string; kind: string }[]).find((c) => c.kind === 'send');
      if (found) {
        cmdId = found.id;
        break;
      }
    }
    expect(cmdId).not.toBeNull();
    await t.send(
      'POST',
      `/v1/bridge/commands/${cmdId}/result`,
      { outcome: 'accepted', externalMessageId: 'wx_srv_priv_9421', at: new Date().toISOString() },
      auth,
    );
    await draining;

    expect((await t.get(`/v1/messages/${sent.body.id}`)).body.status).toBe('sent');
    await t.send('PUT', `/v1/conversations/${conv.id}/draft`, { text: nextDraftMarker, baseVersion: 2 }, { 'if-match': '2' });

    t.ctx.db.raw.exec('PRAGMA main.wal_checkpoint(TRUNCATE)');
    t.ctx.db.raw.exec('PRAGMA chat_data.wal_checkpoint(TRUNCATE)');
    for (const file of ['system.db', 'system.db-wal']) {
      const path = join(folder, file);
      if (existsSync(path)) {
        const bytes = readFileSync(path);
        expect(bytes.includes(Buffer.from(outMarker))).toBe(false);
        expect(bytes.includes(Buffer.from(nextDraftMarker))).toBe(false);
      }
    }
    const chatBytes = readFileSync(chatPath);
    expect(chatBytes.includes(Buffer.from(outMarker))).toBe(true);
    expect(chatBytes.includes(Buffer.from(nextDraftMarker))).toBe(true);
  } finally {
    await t.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
