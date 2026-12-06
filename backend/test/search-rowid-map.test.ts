import { describe, expect, it } from 'vitest';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { SearchIndex, type SearchEntityType } from '../src/platform/search.js';

const O = 'own_map';

function freshDb(): Db {
  const db = new Db(':memory:');
  migrate(db, migrations);
  return db;
}

type Row = { rowid: number; owner_id: string; entity_type: string; entity_id: string; title: string };
const ftsRows = (db: Db, table = 'main.search_index') =>
  db.all<Row>(`SELECT rowid, owner_id, entity_type, entity_id, title FROM ${table} ORDER BY rowid`);
const mapRows = (db: Db, table = 'main.search_rowid_map') =>
  db.all<{ fts_rowid: number; owner_id: string; entity_type: string; entity_id: string }>(
    `SELECT fts_rowid, owner_id, entity_type, entity_id FROM ${table} ORDER BY fts_rowid`,
  );
/** The map must be exactly the FTS table's key projection. */
const expectMapInSync = (db: Db, fts = 'main.search_index', map = 'main.search_rowid_map') =>
  expect(mapRows(db, map)).toEqual(
    ftsRows(db, fts).map((r) => ({ fts_rowid: r.rowid, owner_id: r.owner_id, entity_type: r.entity_type, entity_id: r.entity_id })),
  );
const rowsFor = (db: Db, type: string, id: string, table = 'main.search_index') =>
  ftsRows(db, table).filter((r) => r.entity_type === type && r.entity_id === id);

/** What a release without the rowid map does: delete by the UNINDEXED columns, then insert. */
const oldRelease = {
  upsert(db: Db, type: SearchEntityType, id: string, title: string, body = '') {
    oldRelease.remove(db, type, id);
    db.run('INSERT INTO search_index (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)', [O, type, id, title, body]);
  },
  remove(db: Db, type: SearchEntityType, id: string) {
    db.run('DELETE FROM search_index WHERE owner_id = ? AND entity_type = ? AND entity_id = ?', [O, type, id]);
  },
};

describe('search rowid map', () => {
  it('keeps upsert/remove behaviour and the map in step with the FTS table', () => {
    const db = freshDb();
    const s = new SearchIndex(db);
    s.upsert(O, 'task', 't1', '数据库实验三', '提交报告');
    s.upsert(O, 'task', 't2', '计算机网络', 'N203');
    s.upsert('own_other', 'task', 't1', '别人的数据库实验三');
    s.upsert(O, 'task', 't1', '数据库实验三（改期）', '13:50 截止');
    expect(rowsFor(db, 'task', 't1').map((r) => r.title).sort()).toEqual(['别人的数据库实验三', '数据库实验三（改期）']);
    expect(s.query(O, '数据库实验', null, 10)).toEqual([{ entityType: 'task', entityId: 't1', rank: expect.any(Number) }]);
    expectMapInSync(db);

    s.remove(O, 'task', 't1');
    expect(s.query(O, '数据库实验', null, 10)).toEqual([]);
    expect(s.query('own_other', '数据库实验', null, 10)).toHaveLength(1);
    s.remove(O, 'task', 'never-indexed');
    expectMapInSync(db);
    db.close();
  });

  it('back-fills the map from rows indexed before the migration', () => {
    const db = new Db(':memory:');
    migrate(db, migrations.filter((m) => m.id !== 'search_rowid_map'));
    oldRelease.upsert(db, 'task', 'a', '旧版本写入 A');
    oldRelease.upsert(db, 'email', 'b', '旧版本写入 B');
    migrate(db, migrations);
    expectMapInSync(db);
    db.close();
  });

  it('heals the map after an older release wrote the FTS table (old → new → old → new)', () => {
    const db = freshDb();
    const first = new SearchIndex(db);
    for (const id of ['a', 'b', 'c']) first.upsert(O, 'task', id, `条目 ${id}`, 'body');

    // Rolled back to an older release: it re-indexes a, removes c (the highest rowid, so the
    // next insert reuses it), adds d into that reused rowid, and adds e. The map is now stale.
    const cRowid = rowsFor(db, 'task', 'c')[0]!.rowid;
    oldRelease.upsert(db, 'task', 'a', '条目 a 旧版本改写');
    oldRelease.remove(db, 'task', 'c');
    oldRelease.remove(db, 'task', 'a');
    oldRelease.upsert(db, 'task', 'd', '条目 d 旧版本新增');
    oldRelease.upsert(db, 'task', 'a', '条目 a 再次改写');
    oldRelease.upsert(db, 'task', 'e', '条目 e 旧版本新增');
    expect(rowsFor(db, 'task', 'd')[0]!.rowid).toBe(cRowid);
    // Without reconciling, a stale entry could make "remove c" hit d's reused rowid. Even
    // then the key check on the rowid delete keeps d in place.
    first.remove(O, 'task', 'c');
    expect(rowsFor(db, 'task', 'd')).toHaveLength(1);

    // The new release starts again (a new process): every write path stays exact.
    const s = new SearchIndex(db);
    s.remove(O, 'task', 'c');
    expect(rowsFor(db, 'task', 'd')).toHaveLength(1);
    s.upsert(O, 'task', 'a', '条目 a 新版本');
    s.upsert(O, 'task', 'e', '条目 e 新版本');
    expect(rowsFor(db, 'task', 'a').map((r) => r.title)).toEqual(['条目 a 新版本']);
    expect(rowsFor(db, 'task', 'e').map((r) => r.title)).toEqual(['条目 e 新版本']);
    s.remove(O, 'task', 'd');
    expect(rowsFor(db, 'task', 'd')).toEqual([]);
    expect(ftsRows(db).map((r) => r.entity_id).sort()).toEqual(['a', 'b', 'e']);
    expectMapInSync(db);

    // And the older release still works on top of what the new one wrote.
    oldRelease.upsert(db, 'task', 'b', '条目 b 旧版本');
    oldRelease.remove(db, 'task', 'e');
    expect(ftsRows(db).map((r) => `${r.entity_id}:${r.title}`).sort()).toEqual(['a:条目 a 新版本', 'b:条目 b 旧版本']);
    const again = new SearchIndex(db);
    again.upsert(O, 'task', 'b', '条目 b 回到新版本');
    expect(rowsFor(db, 'task', 'b').map((r) => r.title)).toEqual(['条目 b 回到新版本']);
    expectMapInSync(db);
    db.close();
  });

  it('keeps chat rows and their map on the chat volume, including rows moved at mount', () => {
    const db = freshDb();
    const before = new SearchIndex(db);
    before.upsert(O, 'message', 'm1', '会话 · 我', '挂载前的消息');
    db.attachChatStorage(':memory:');
    expectMapInSync(db, 'chat_data.search_index', 'chat_data.search_rowid_map');
    expect(mapRows(db, 'chat_data.search_rowid_map').map((r) => r.entity_id)).toEqual(['m1']);

    const s = new SearchIndex(db);
    s.upsert(O, 'message', 'm1', '会话 · 我', '挂载后改写');
    s.upsert(O, 'message', 'm2', '会话 · 我', '新消息');
    s.upsert(O, 'task', 't', '待办');
    expect(rowsFor(db, 'message', 'm1', 'chat_data.search_index')).toHaveLength(1);
    expect(s.query(O, '挂载后改写', ['message'], 10).map((r) => r.entityId)).toEqual(['m1']);
    s.remove(O, 'message', 'm2');
    expect(rowsFor(db, 'message', 'm2', 'chat_data.search_index')).toEqual([]);
    expect(mapRows(db).some((r) => r.entity_type === 'message' && r.entity_id === 'm2')).toBe(false);
    expectMapInSync(db, 'chat_data.search_index', 'chat_data.search_rowid_map');
    expectMapInSync(db);
    db.close();
  });

  it('keeps bulk upsert linear: a large index costs about the same per write as a small one', () => {
    const N = 2_000;
    const BIG = 20_000;
    const timeUpserts = (db: Db) => {
      const s = new SearchIndex(db);
      s.upsert(O, 'task', 'warm-up', 'warm-up'); // the one-off map reconcile is not per write
      const t0 = performance.now();
      db.tx(() => {
        for (let i = 0; i < N; i++) s.upsert(O, 'task', `t${i}`, `批量导入第 ${i} 条`, `正文 ${i}`);
      });
      return performance.now() - t0;
    };
    const small = freshDb();
    const big = freshDb();
    big.tx(() => {
      for (let i = 0; i < BIG; i++) {
        big.run('INSERT INTO search_index (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)', [
          O, 'transaction', `x${i}`, `账单 ${i}`, `备注 ${i}`,
        ]);
      }
    });
    const smallMs = timeUpserts(small);
    const bigMs = timeUpserts(big);
    // Deleting by UNINDEXED columns scanned every row: ~11× slower here and O(N²) overall.
    expect(bigMs).toBeLessThan(Math.max(smallMs * 3, smallMs + 500));
    expect(ftsRows(big)).toHaveLength(BIG + N + 1);
    expectMapInSync(big);
    small.close();
    big.close();
  });

  it('re-reconciles on the next write if the first transaction that reconciled rolls back', () => {
    const db = freshDb();
    // Simulate a row written by an older release without populating search_rowid_map.
    db.run('INSERT INTO search_index (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)', [
      O, 'task', 'legacy', '旧版任务', '正文',
    ]);
    const s = new SearchIndex(db);
    expect(() =>
      db.tx(() => {
        s.upsert(O, 'task', 'rolled-back', '回滚任务', '正文');
        throw new Error('force rollback');
      }),
    ).toThrow('force rollback');
    expect(mapRows(db)).toHaveLength(0);

    // Next committed write must reconcile again so the legacy row is tracked and replaced cleanly.
    s.upsert(O, 'task', 'legacy', '新版任务', '已更新');
    expect(rowsFor(db, 'task', 'legacy')).toHaveLength(1);
    expect(s.query(O, '新版任务', ['task'], 10).map((r) => r.entityId)).toEqual(['legacy']);
    expect(s.query(O, '旧版任务', ['task'], 10)).toEqual([]);
    expectMapInSync(db);
    db.close();
  });
});
