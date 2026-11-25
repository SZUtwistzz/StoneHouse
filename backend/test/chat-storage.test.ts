import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { SearchIndex } from '../src/platform/search.js';
import { installIdempotency } from '../src/platform/http.js';
import { makeApp } from './helpers.js';
import { buildApp } from '../src/app.js';

describe('private chat volume', () => {
  it('reports usable attached chat storage only to the local release check', async () => {
    const mailOnly = await makeApp({}, { seed: false });
    const service = await buildApp(mailOnly.ctx.config, { chatDatabasePath: ':memory:' });
    const path = '/v1/ops/ready/chat';
    try {
      expect((await mailOnly.get(path, { host: 'localhost:5175' })).status).toBe(503);
      expect((await service.app.inject({ url: path, headers: { host: 'localhost:5175' } })).json()).toEqual({ ok: true });
      expect((await service.app.inject({ url: path, headers: { host: 'stonehousedesk.cn' } })).statusCode).toBe(404);
      const wan = await service.app.inject({ url: path, remoteAddress: '192.0.2.1', headers: { host: 'localhost:5175' } });
      expect(wan.statusCode).toBe(404);
    } finally { await service.close(); await mailOnly.close(); }
  });

  it('restores a system snapshot without message text, drafts, search terms or HTTP receipts', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'sh-storage-'));
    const system = join(folder, 'system.db');
    const chat = join(folder, 'chat.db');
    const snapshot = join(folder, 'restore.db');
    const marker = 'synthetic-private-snapshot-5137';
    const db = new Db(system);
    const app = Fastify();
    try {
      migrate(db, migrations);
      expect(db.chatStorageReady).toBe(false);
      db.attachChatStorage(chat);
      const search = new SearchIndex(db);
      db.run(`INSERT INTO ${db.chatTable('conversations')}(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at) VALUES ('c','o','cn','oc-1','测试','direct','测','#aaa',1,1)`);
      db.run(`INSERT INTO ${db.chatTable('messages')}(id,owner_id,conversation_id,connection_id,direction,author_name,text,sent_at,created_at,updated_at) VALUES('m','o','c','cn','in','测试',?,1,1,1)`, [marker]);
      db.run(`INSERT INTO ${db.chatTable('drafts')}(conversation_id,owner_id,text,version,updated_at) VALUES('c','o',?,1,1)`, [marker]);
      search.upsert('o', 'message', 'm', '测试', marker);
      search.upsert('o', 'task', 't', '我的独立待办', 'workbench');
      expect(search.query('o', marker, null, 10).map(x => x.entityId)).toEqual(['m']);
      expect(search.query('o', 'te', ['message'], 10)).toHaveLength(1);
      app.addHook('onRequest', async req => { req.ownerId = 'o'; });
      installIdempotency(app, db);
      app.post('/v1/conversations/:id/messages', async () => ({id: 'm', text: marker}));
      const send = () => app.inject({method: 'POST', url:'/v1/conversations/c/messages',headers:{'idempotency-key':'storage-message-01'}});
      expect((await send()).json().text).toBe(marker);
      expect((await send()).headers['idempotent-replayed']).toBe('true');
      expect(db.get('SELECT text FROM messages WHERE id=?', ['m'])).toEqual({text:marker});
      copyFileSync(system, snapshot);
      const restored = new Db(snapshot);
      try {
        expect(new SearchIndex(restored).query('o', 'workbench', null, 10)).toHaveLength(1);
        expect(restored.all('SELECT * FROM messages')).toEqual([]);
        expect(readFileSync(snapshot).includes(Buffer.from(marker))).toBe(false);
      } finally { restored.close(); }
      expect(readFileSync(system).includes(Buffer.from(marker))).toBe(false);
      expect(readFileSync(chat).includes(Buffer.from(marker))).toBe(true);
      search.remove('o','message','m');
      db.run(`DELETE FROM ${db.chatTable('messages')} WHERE id='m'`);
      db.run(`DELETE FROM ${db.chatTable('drafts')}`);
      expect((await send()).statusCode).toBe(410);
      expect(readFileSync(chat).includes(Buffer.from(marker))).toBe(false);
    } finally { await app.close(); db.close(); rmSync(folder,{recursive:true,force:true}); }
  });
});
