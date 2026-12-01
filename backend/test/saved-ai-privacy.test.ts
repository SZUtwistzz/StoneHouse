import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { maintainSavedCollections } from '../src/modules/collections/saved-sync.js';
import { savedClientFingerprint, type SavedAdapter } from '../src/connectors/saved/types.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
afterEach(async () => { await t?.close(); });

const owner = 'own_demo';
const privateItem = 'col_bpe';
const title = 'PRIVATE_SAVED_TITLE_CANARY';
const listName = 'PRIVATE_LIST_NAME_CANARY';
const listId = 'PL_PRIVATE_LIST_ID_CANARY';
const cachedPoint = 'OLD_SUMMARY_CANARY';
const summary = '/v1/ai/article-summaries';
const assistant = '/v1/ai/assistant/turn';
const receipt = { 'idempotency-key': 'private-summary-test-key' };

async function start(model: ScriptedModelClient) {
  t = await makeApp({ credentialsKey: Buffer.alloc(32, 8) }, { model });
  t.ctx.db.run(`INSERT INTO saved_accounts(owner_id,provider,external_id,account_name,credentials_enc,targets_json)
    VALUES (?, 'youtube', 'synthetic-account', 'local fixture', '', ?)`, [owner, JSON.stringify([{ id: listId, name: listName }])]);
  t.ctx.db.run('UPDATE collection_items SET title=? WHERE id=?', [title, privateItem]);
  t.ctx.search.upsert(owner, 'collection', privateItem, title, 'synthetic reference');
}

function claim(itemId: string, via: 'managed' | 'member') {
  if (via === 'managed') t.ctx.db.run('INSERT INTO saved_managed_items(item_id) VALUES (?)', [itemId]);
  else t.ctx.db.run('INSERT INTO saved_members(owner_id,provider,target_id,entry_id,item_id) VALUES (?, ?, ?, ?, ?)',
    [owner, 'youtube', listId, 'synthetic-entry', itemId]);
}

describe('official saved collections are private to the owner workspace', () => {
  it.each(['member', 'managed'] as const)('retires saved summaries and their idempotency receipts when a %s claim arrives', async (via) => {
    const model = new ScriptedModelClient().on('summary', () => ({ points: [cachedPoint] }));
    await start(model);
    expect((await t.send('POST', summary, { itemId: privateItem }, receipt)).body.result.points).toContain(cachedPoint);
    claim(privateItem, via);
    const replay = await t.send('POST', summary, { itemId: privateItem }, receipt);
    expect(replay.body).toMatchObject({ status: 'unavailable', errorCode: 'COLLECTION_PRIVATE', result: null });
    expect((await t.send('POST', summary, { itemId: privateItem })).body).toEqual(replay.body);
    expect(model.calls).toHaveLength(1);
    expect(t.ctx.db.get('SELECT 1 FROM ai_runs WHERE result LIKE ?', ['%' + cachedPoint + '%'])).toBeUndefined();
    expect(t.ctx.db.get('SELECT 1 FROM idempotency_keys WHERE response_body LIKE ?', ['%' + cachedPoint + '%'])).toBeUndefined();
    const native = await t.get('/v1/search?types=collection&q=' + title);
    expect(native.body.groups[0].items[0]).toMatchObject({ id: privateItem, title });
    expect((await t.get('/v1/collections/' + privateItem)).body.title).toBe(title);
    const preview = await t.get('/v1/portfolio?view=preview');
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body)).not.toContain(title);
  });

  it('drops a summary still being generated when source membership is committed', async () => {
    const model = new ScriptedModelClient().on('summary', () => {
      claim(privateItem, 'member');
      return { points: [cachedPoint] };
    });
    await start(model);
    const response = await t.send('POST', summary, { itemId: privateItem }, receipt);
    expect(response.body).toMatchObject({ status: 'unavailable', errorCode: 'COLLECTION_PRIVATE', result: null });
    expect((await t.send('POST', summary, { itemId: privateItem }, receipt)).body).toEqual(response.body);
    expect(t.ctx.db.get('SELECT 1 FROM ai_runs WHERE result LIKE ?', ['%' + cachedPoint + '%'])).toBeUndefined();
  });

  it('reads authorized saved items and excludes orphaned managed items and private account metadata', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', ({ user }) => user.includes('[工具') ?
      { mode: 'answer', reply: '完成查询', toolCalls: [] } :
      { mode: 'read_tools', reply: '', toolCalls: [{ name: 'search_collections', args: {} }] });
    await start(model);
    claim(privateItem, 'member');
    claim('col_db_index', 'managed');
    const result = await t.send('POST', assistant, { message: '查看我的收藏', route: '/collection/article/' + privateItem,
      history: [{ role: 'assistant', text: '上次看过' + title + '，它在' + listName + '中。' }] });
    expect(result.status).toBe(200);
    expect(model.calls).toHaveLength(2);
    const wire = JSON.stringify(model.calls) + JSON.stringify(result.body.citations);
    expect(wire).toContain('指数基金投资入门');
    expect(wire.includes(title)).toBe(true);
    for (const marker of [listId, 'col_db_index', '数据库索引笔记']) expect(wire.includes(marker)).toBe(false);
    expect(result.body.citations.some((c:{href:string})=>c.href.includes(privateItem))).toBe(true);
  });

  it('accepts owner-supplied playlist names without scanning private account metadata', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', () => ({ mode: 'answer', reply: 'hello', toolCalls: [] }));
    await start(model);
    t.ctx.db.run('UPDATE saved_accounts SET targets_json=?', [JSON.stringify([{ id: 'LL', name: '喜欢的视频' }])]);
    expect((await t.send('POST', assistant, { message: 'hello' })).body.blocked).toBeNull();
    expect((await t.send('POST', assistant, { message: '查看 LL 的内容' })).body.blocked).toBeNull();
    expect(model.calls).toHaveLength(2);
  });

  it('makes a synthetic selected playlist readable in HouseBot and native search while keeping P6 and portfolio private', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', ({ user }) => user.includes('[工具') ?
      { mode: 'answer', reply: '已查询', toolCalls: [] } :
      { mode: 'read_tools', reply: '', toolCalls: [{ name: 'search_collections', args: {} }] });
    await start(model);
    const work = await t.send('POST', '/v1/portfolio', { name: 'Owner-published fixture' });
    expect(work.status).toBe(201);
    const importedTitle = 'OFFICIAL_WORKER_TITLE_CANARY';
    const url = 'https://www.youtube.com/watch?v=synthetic01';
    const unused = () => { throw Error('unexpected platform call'); };
    const adapter: SavedAdapter = {
      page: async (_token, target) => {
        expect(target).toBe(listId);
        return { items: [{ id: 'worker-entry', url, title: importedTitle }], next: null };
      },
      authorize: unused, exchange: unused, refresh: unused,
      identity: async () => ({ id: 'synthetic-account', name: 'local fixture' }),
      targets: async () => [{ id: listId, name: listName }],
    };
    t.ctx.savedSources.youtube = { app: { clientId: 'fixture', redirectUri: 'https://example.test/callback' }, adapter };
    const token = t.ctx.secrets.seal(JSON.stringify({ accessToken: 'fixture', expiresAt: Date.now() + 3600000,
      clientFingerprint: savedClientFingerprint('youtube', t.ctx.savedSources.youtube.app) }));
    t.ctx.db.run('UPDATE saved_accounts SET credentials_enc=? WHERE owner_id=?', [token, owner]);
    maintainSavedCollections(t.ctx);
    await t.ctx.jobs.drain();
    const hit = (await t.get('/v1/search?types=collection&q=' + importedTitle)).body.groups[0].items[0];
    expect(hit.title).toBe(importedTitle);
    expect((await t.send('POST', summary, { itemId: hit.id })).body.errorCode).toBe('COLLECTION_PRIVATE');
    const turn = await t.send('POST', assistant, { message: '查询收藏列表', route: hit.href });
    const preview = await t.get('/v1/portfolio?view=preview');
    expect(turn.body.citations.length).toBeGreaterThan(0);
    expect(preview.body.items.map((item: { name: string }) => item.name)).toEqual(['Owner-published fixture']);
    const nonEnrichCalls = model.calls.filter((call) => call.task !== 'collection_enrich');
    expect(JSON.stringify(nonEnrichCalls).includes(importedTitle)).toBe(true);
    for (const marker of [importedTitle,hit.id,listName,listId,url]) expect(JSON.stringify(preview.body).includes(marker)).toBe(false);
    for(const marker of [listName,listId]) expect(JSON.stringify(nonEnrichCalls).includes(marker)).toBe(false);
  });

  it('rechecks a completed assistant receipt before replay after a membership change', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', ({ user }) => user.includes('[工具') ?
      { mode: 'answer', reply: title, toolCalls: [] } :
      { mode: 'read_tools', reply: '', toolCalls: [{ name: 'search_collections', args: {} }] });
    await start(model);
    const body = { message: '查询收藏列表' };
    const headers = { 'idempotency-key': 'private-query-replay' };
    expect((await t.send('POST', assistant, body, headers)).body.reply).toBe(title);
    claim(privateItem, 'member');
    const replay = await t.send('POST', assistant, body, headers);
    expect(replay.status).toBe(200);
    expect(replay.body.citations??[]).toHaveLength(0);
    expect(JSON.stringify(replay.body)).not.toContain(title);
    expect(model.calls).toHaveLength(2);
    expect((await t.send('POST', assistant, { message: '改变请求' }, headers)).status).toBe(409);
  });

  it('discards a previously visible collection result when a model reply races an import', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', ({ user }) => {
      if (!user.includes('[工具')) return { mode: 'read_tools', reply: '', toolCalls: [{ name: 'search_collections', args: {} }] };
      claim(privateItem, 'managed');
      return { mode: 'answer', reply: title, toolCalls: [] };
    });
    await start(model);
    const turn = await t.send('POST', assistant, { message: '查询收藏列表' });
    expect(turn.status).toBe(409);
    expect(turn.body.error?.code).toBe('ASSISTANT_SOURCE_CHANGED');
    expect(JSON.stringify(turn.body)).not.toContain(title);
    expect(t.ctx.db.get('SELECT 1 FROM idempotency_keys WHERE response_body LIKE ?', ['%' + title + '%'])).toBeUndefined();
  });

  it('keeps undo of an already-confirmed action local when the item is later imported', async () => {
    const model = new ScriptedModelClient().on('assistant_turn', () => ({ mode: 'propose_writes', reply: '',
      toolCalls: [{ name: 'update_collection_meta', args: { itemId: privateItem, personalNote: 'fixture edit' } }] }));
    await start(model);
    const original = (await t.get('/v1/collections/' + privateItem)).body;
    const before = await t.send('POST', assistant, { message: '更新收藏备注' });
    const commit = await t.send('POST', '/v1/ai/assistant/proposals/' + before.body.proposals[0].id + '/commit');
    expect(commit.status).toBe(200);
    claim(privateItem, 'member');
    const undo = await t.send('POST', '/v1/ai/assistant/actions/' + commit.body.action.id + '/undo');
    expect(undo.status).toBe(200);
    expect((await t.get('/v1/collections/' + privateItem)).body.personalNote).toBe('fixture edit');
    expect((await t.send('POST', '/v1/ai/assistant/proposals/' + undo.body.id + '/commit')).status).toBe(200);
    expect((await t.get('/v1/collections/' + privateItem)).body.personalNote).toBe(original.personalNote);
    expect(model.calls).toHaveLength(1);
  });

  it('guards direct item and title lookup, stale proposal commits and manual owner edits', async () => {
    let args: Record<string, string> = { itemId: privateItem };
    const model = new ScriptedModelClient().on('assistant_turn', () => ({ mode: 'propose_writes', reply: '',
      toolCalls: [{ name: 'update_collection_meta', args: { ...args, personalNote: 'assistant edit' } }] }));
    await start(model);
    const before = await t.send('POST', assistant, { message: '更新我的收藏备注' });
    const proposal = before.body.proposals[0];
    expect(proposal).toBeDefined();
    claim(privateItem, 'member');
    const stale = await t.send('POST', '/v1/ai/assistant/proposals/' + proposal.id + '/commit');
    expect(stale.status).toBe(404);
    for (args of [{ itemId: privateItem }, { titleQuery: title }]) {
      const response = await t.send('POST', assistant, { message: '更新我的收藏备注' });
      expect(response.body.proposals).toEqual([]);
      expect(JSON.stringify(response.body)).not.toContain(title);
    }
    const detail = await t.get('/v1/collections/' + privateItem);
    const manual = await t.send('PATCH', '/v1/collections/' + privateItem, { personalNote: 'owner edit' }, { 'if-match': '"' + detail.body.version + '"' });
    expect(manual.body.personalNote).toBe('owner edit');
  });
});
