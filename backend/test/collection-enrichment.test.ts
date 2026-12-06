import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { savedClientFingerprint, type SavedAdapter } from '../src/connectors/saved/types.js';
import { suggestCategoriesByRules, sweepUnseenCollectionItems } from '../src/modules/collections/enrichment.js';
import { maintainSavedCollections } from '../src/modules/collections/saved-sync.js';
import { DEFAULT_CATEGORIES } from '../src/modules/collections/service.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
afterEach(async () => {
  await t?.close();
});

describe('收藏库自动归类、一句话描述与 11+1 分类体系', () => {
  it('initializes all 11 starter categories plus 未分类 (12 slots matching StarMap)', async () => {
    t = await makeApp();
    const res = await t.get('/v1/collections/categories');
    expect(res.status).toBe(200);
    const names = res.body.items.map((c: { name: string }) => c.name);
    expect(names).toEqual(DEFAULT_CATEGORIES);
    expect(names).toHaveLength(12);
    expect(names.at(-1)).toBe('未分类');
  });

  it('uses DeepSeek/model single structured call to generate aiDescription and categories while rejecting invented categories', async () => {
    const model = new ScriptedModelClient().on('collection_enrich', () => ({
      description: '拆解中国新能源车供应链优势与行业内卷背后的隐忧。',
      categories: ['商业', '理财', '不存在的野分类'],
    }));
    t = await makeApp({ credentialsKey: Buffer.alloc(32, 3) }, { model });

    const created = await t.send('POST', '/v1/collections', {
      url: 'https://www.youtube.com/watch?v=car12345678',
      title: "The Dark Side of China's Perfect Cars",
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = (await t.get('/v1/collections/' + created.body.id)).body;
    expect(detail.categories).toEqual(['理财', '商业']);
    expect(detail.aiDescription).toBe('拆解中国新能源车供应链优势与行业内卷背后的隐忧。');
    expect(detail.displayDescription).toBe('拆解中国新能源车供应链优势与行业内卷背后的隐忧。');
    expect(detail.description).toBe('');
    expect(model.calls.filter((c) => c.task === 'collection_enrich')).toHaveLength(1);

    // Owner manual description takes priority over aiDescription; clearing it restores aiDescription
    const patched = await t.send(
      'PATCH',
      '/v1/collections/' + created.body.id,
      { description: '我自己写的简短笔记' },
      { 'if-match': `"${detail.version}"` },
    );
    expect(patched.status).toBe(200);
    expect(patched.body.displayDescription).toBe('我自己写的简短笔记');
    expect(patched.body.aiDescription).toBe('拆解中国新能源车供应链优势与行业内卷背后的隐忧。');

    const cleared = await t.send(
      'PATCH',
      '/v1/collections/' + created.body.id,
      { description: '' },
      { 'if-match': `"${patched.body.version}"` },
    );
    expect(cleared.status).toBe(200);
    expect(cleared.body.displayDescription).toBe('拆解中国新能源车供应链优势与行业内卷背后的隐忧。');
  });

  it('gracefully falls back to 11-category local rule engine when AI is unconfigured or over monthly budget', async () => {
    t = await makeApp();
    expect(suggestCategoriesByRules('原始积累的5条建议——给年轻时候的自己')).toEqual(expect.arrayContaining(['理财', '成长']));
    expect(suggestCategoriesByRules("The Dark Side of China's Perfect Cars")).toEqual(expect.arrayContaining(['商业']));

    const created = await t.send('POST', '/v1/collections', {
      url: 'https://www.youtube.com/watch?v=grow1234567',
      title: '原始积累的5条建议——给年轻时候的自己',
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = (await t.get('/v1/collections/' + created.body.id)).body;
    expect(detail.categories).toEqual(expect.arrayContaining(['理财', '成长']));
    expect(detail.aiDescription).toBe('');
  });

  it('never overwrites owner-chosen categories or owner-written description during enrichment or auto-organize', async () => {
    const model = new ScriptedModelClient().on('collection_enrich', () => ({
      description: 'AI 生成的简介不应覆盖手写描述',
      categories: ['商业'],
    }));
    t = await makeApp({}, { model });

    const created = await t.send('POST', '/v1/collections', {
      url: 'https://example.org/custom-note',
      title: '我的手工归类条目',
      categories: ['设计'],
      description: '本人亲手写的描述',
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();

    const after = (await t.get('/v1/collections/' + created.body.id)).body;
    expect(after.categories).toEqual(['设计']);
    expect(after.description).toBe('本人亲手写的描述');
    expect(after.displayDescription).toBe('本人亲手写的描述');
    expect(model.calls).toHaveLength(0);
  });

  it('auto-organize backfills uncategorized items and skips bare opaque X placeholders', async () => {
    const model = new ScriptedModelClient().on('collection_enrich', ({ user }) => ({
      description: user.includes('原始积累') ? '面向年轻人的五条职场与财务原始积累建议。' : '技术产品思考总结。',
      categories: user.includes('原始积累') ? ['成长', '理财'] : ['产品'],
    }));
    t = await makeApp({}, { model });

    // Seed two uncategorized items directly (simulating pre-existing production backlog)
    const now = Date.now();
    const uncatId = t.ctx.db.get<{ id: string }>("SELECT id FROM collection_categories WHERE owner_id='own_demo' AND is_system=1")!.id;
    t.ctx.db.run(
      `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,title_from_owner,format_from_owner,source_name,platform,format,extraction_status,saved_at,updated_at)
       VALUES ('col_old_yt','own_demo','https://www.youtube.com/watch?v=oldyt123456','https://www.youtube.com/watch?v=oldyt123456','原始积累的5条建议——给年轻时候的自己',0,0,'YouTube','youtube','video','not_applicable',?,?),
              ('col_old_x_opaque','own_demo','https://x.com/i/status/2117693929449529680','https://x.com/i/status/2117693929449529680','X 帖文 2117693929449529680',0,0,'X','x','link','restricted',?,?)`,
      [now, now, now, now],
    );
    t.ctx.db.run('INSERT INTO collection_item_categories(item_id,category_id) VALUES (?,?), (?,?)', ['col_old_yt', uncatId, 'col_old_x_opaque', uncatId]);

    const org = await t.send('POST', '/v1/collections/auto-organize');
    expect(org.status).toBe(200);
    expect(org.body.skippedProtected).toBe(1);
    expect(org.body.queued).toBeGreaterThanOrEqual(1);

    await t.ctx.jobs.drain();

    const yt = (await t.get('/v1/collections/col_old_yt')).body;
    expect(yt.categories).toEqual(['理财', '成长']);
    expect(yt.aiDescription).toBe('面向年轻人的五条职场与财务原始积累建议。');

    const opaqueX = (await t.get('/v1/collections/col_old_x_opaque')).body;
    expect(opaqueX.categories).toEqual(['未分类']);
    expect(opaqueX.aiDescription).toBe('');
  });

  it('upgrades existing X placeholder bookmarks in-place on sync and cleans platform metadata on disconnect', async () => {
    const model = new ScriptedModelClient().on('collection_enrich', () => ({
      description: '探讨如何构建高可靠 AI Agent 工具链的工程经验。',
      categories: ['AI', '技术'],
    }));
    t = await makeApp({ credentialsKey: Buffer.alloc(32, 9) }, { model });

    const owner = 'own_demo';
    const xUrl = 'https://x.com/i/status/2117693929449529680';
    const now = Date.now();
    const uncatId = t.ctx.db.get<{ id: string }>("SELECT id FROM collection_categories WHERE owner_id=? AND is_system=1", [owner])!.id;
    t.ctx.db.run(
      `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,title_from_owner,format_from_owner,source_name,platform,format,extraction_status,saved_at,updated_at)
       VALUES ('col_x_legacy',?,?,?,?,0,0,'X','x','link','restricted',?,?)`,
      [owner, xUrl, xUrl, 'X 帖文 2117693929449529680', now, now],
    );
    t.ctx.db.run('INSERT INTO saved_managed_items(item_id,keep_local) VALUES (?, 1)', ['col_x_legacy']);
    t.ctx.db.run('INSERT INTO collection_item_categories(item_id,category_id) VALUES (?,?)', ['col_x_legacy', uncatId]);

    const unused = () => {
      throw new Error('unexpected');
    };
    const adapter: SavedAdapter = {
      authorize: unused,
      exchange: unused,
      refresh: unused,
      identity: async () => ({ id: '42', name: 'Owner' }),
      targets: async () => [{ id: '42', name: '我的书签' }],
      page: async () => ({
        items: [
          {
            id: '2117693929449529680',
            url: xUrl,
            title: 'Simon Willison：Building reliable agent tool loops in production',
            author: 'Simon Willison (@simonw)',
            summary: 'Building reliable agent tool loops in production with strict schemas and evals.',
          },
        ],
        next: null,
      }),
    };
    t.ctx.savedSources.x = { app: { clientId: 'fixture', redirectUri: 'http://127.0.0.1:5174/v1/collections/saved-accounts/x/callback' }, adapter };
    const token = t.ctx.secrets.seal(
      JSON.stringify({
        accessToken: 'fixture',
        expiresAt: Date.now() + 3_600_000,
        clientFingerprint: savedClientFingerprint('x', t.ctx.savedSources.x.app),
      }),
    );
    t.ctx.db.run(
      `INSERT INTO saved_accounts(owner_id,provider,external_id,account_name,credentials_enc,targets_json,next_sync_at)
       VALUES (?, 'x', '42', 'Owner', ?, ?, 0)`,
      [owner, token, JSON.stringify([{ id: '42', name: '我的书签' }])],
    );

    maintainSavedCollections(t.ctx);
    await t.ctx.jobs.drain();

    const upgraded = (await t.get('/v1/collections/col_x_legacy')).body;
    expect(upgraded.title).toBe('Simon Willison：Building reliable agent tool loops in production');
    expect(upgraded.author).toBe('Simon Willison (@simonw)');
    expect(upgraded.summary).toContain('Building reliable agent tool loops');
    expect(upgraded.aiDescription).toBe('探讨如何构建高可靠 AI Agent 工具链的工程经验。');
    expect(upgraded.categories).toEqual(['技术', 'AI']);

    // Add owner personal note & manual description, then prune/disconnect and verify platform data is cleared while owner data remains
    await t.send(
      'PATCH',
      '/v1/collections/col_x_legacy',
      { description: '我的手写简介', personalNote: '重点参考' },
      { 'if-match': `"${upgraded.version}"` },
    );
    const { pruneSavedMembership } = await import('../src/modules/collections/saved-sync.js');
    pruneSavedMembership(t.ctx, owner, 'x', []);

    const afterDisconnect = (await t.get('/v1/collections/col_x_legacy')).body;
    expect(afterDisconnect.title).toBe('X');
    expect(afterDisconnect.author).toBeNull();
    expect(afterDisconnect.summary).toBe('');
    expect(afterDisconnect.aiDescription).toBe('');
    expect(afterDisconnect.description).toBe('我的手写简介');
    expect(afterDisconnect.personalNote).toBe('重点参考');
    expect(afterDisconnect.categories).toEqual(['技术', 'AI']);
  });

  it('gives items that only met the keyword rules a model pass later, at most twice, and skips name-only X posts', async () => {
    let healthy = false;
    const model = new ScriptedModelClient().on('collection_enrich', () =>
      healthy ? { description: '整理 Agent 评测的资料合集。', categories: ['AI'] } : { broken: true },
    );
    t = await makeApp({}, { model });
    const now = Date.now();
    const uncatId = t.ctx.db.get<{ id: string }>("SELECT id FROM collection_categories WHERE owner_id='own_demo' AND is_system=1")!.id;
    const seed = (id: string, title: string, summary = '') => {
      t.ctx.db.run(
        `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,title_from_owner,format_from_owner,source_name,platform,format,extraction_status,author,site_summary,saved_at,updated_at)
         VALUES (?, 'own_demo', ?, ?, ?, 0, 0, 'X', 'x', 'link', 'restricted', 'Someone (@someone)', ?, ?, ?)`,
        [id, `https://x.com/i/status/${id.length}${now}`, `https://x.com/i/status/${id.length}${now}`, title, summary, now, now],
      );
      t.ctx.db.run('INSERT INTO collection_item_categories(item_id,category_id) VALUES (?,?)', [id, uncatId]);
    };
    seed('col_evals', 'Someone：Full package on evals, bookmark it:', 'Full package on evals, bookmark it: Evals (general)');
    seed('col_name_only', 'Someone 的 X 帖文');

    // The first model call fails and the keyword rules find nothing: the item stays 未分类.
    expect(sweepUnseenCollectionItems(t.ctx)).toBe(1);
    await t.ctx.jobs.drain();
    expect((await t.get('/v1/collections/col_evals')).body.categories).toEqual(['未分类']);

    // The next sweep retries it once more; this time the model answers.
    healthy = true;
    expect(sweepUnseenCollectionItems(t.ctx)).toBe(1);
    await t.ctx.jobs.drain();
    expect((await t.get('/v1/collections/col_evals')).body.categories).toEqual(['AI']);

    // Nothing left: the categorised item is done and the name-only post has nothing to read.
    expect(sweepUnseenCollectionItems(t.ctx)).toBe(0);
    expect(model.calls.filter((c) => c.task === 'collection_enrich')).toHaveLength(2);
    expect((await t.get('/v1/collections/col_name_only')).body.categories).toEqual(['未分类']);
  });

  it('stops retrying an item after two failed model passes', async () => {
    const model = new ScriptedModelClient().on('collection_enrich', () => ({ broken: true }));
    t = await makeApp({}, { model });
    const now = Date.now();
    const uncatId = t.ctx.db.get<{ id: string }>("SELECT id FROM collection_categories WHERE owner_id='own_demo' AND is_system=1")!.id;
    t.ctx.db.run(
      `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,title_from_owner,format_from_owner,source_name,platform,format,extraction_status,saved_at,updated_at)
       VALUES ('col_stuck','own_demo','https://example.com/a','https://example.com/a','Some notes',0,0,'Web','web','link','restricted',?,?)`,
      [now, now],
    );
    t.ctx.db.run('INSERT INTO collection_item_categories(item_id,category_id) VALUES (?,?)', ['col_stuck', uncatId]);
    for (let i = 0; i < 2; i++) {
      expect(sweepUnseenCollectionItems(t.ctx)).toBe(1);
      await t.ctx.jobs.drain();
    }
    expect(sweepUnseenCollectionItems(t.ctx)).toBe(0);
  });
});
