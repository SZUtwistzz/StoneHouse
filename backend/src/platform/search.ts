import type { Db } from './db/db.js';

export type SearchEntityType = 'assignment' | 'course' | 'email' | 'message' | 'task' | 'collection' | 'portfolio' | 'journal' | 'transaction';

/** Notified inside the same synchronous write as the FTS change (e.g. the vector index). */
export interface SearchObserver {
  upserted(ownerId: string, entityType: SearchEntityType, entityId: string, title: string, body: string): void;
  removed(ownerId: string, entityType: SearchEntityType, entityId: string): void;
}

/**
 * Full-text index (SQLite FTS5, trigram tokenizer so Chinese substrings like「数据库」match).
 * Cached mail is indexed in full; results are always re-read from the owning table
 * so a hit can never show a stale deadline or status.
 */
export class SearchIndex {
  private readonly observers: SearchObserver[] = [];
  /** FTS tables whose rowid map was reconciled by this process. */
  private readonly reconciled = new Set<string>();

  constructor(private readonly db: Db) {}

  observe(o: SearchObserver): void {
    this.observers.push(o);
  }

  upsert(ownerId: string, entityType: SearchEntityType, entityId: string, title: string, body = ''): void {
    const text = entityType === 'email' ? body : body.slice(0, 4000);
    this.db.tx(() => {
      const { fts, map } = this.tablesFor(entityType);
      this.deleteRow(fts, map, ownerId, entityType, entityId);
      const { lastInsertRowid } = this.db.run(`INSERT INTO ${fts} (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)`, [
        ownerId, entityType, entityId, title, text,
      ]);
      this.db.run(`INSERT OR REPLACE INTO ${map} (fts_rowid, owner_id, entity_type, entity_id) VALUES (?, ?, ?, ?)`, [
        lastInsertRowid, ownerId, entityType, entityId,
      ]);
      for (const o of this.observers) o.upserted(ownerId, entityType, entityId, title, text);
    });
  }

  private indexFor(type: SearchEntityType): string {
    return type === 'message' ? this.db.chatTable('search_index') : 'main.search_index';
  }

  remove(ownerId: string, entityType: SearchEntityType, entityId: string): void {
    this.db.tx(() => {
      const { fts, map } = this.tablesFor(entityType);
      this.deleteRow(fts, map, ownerId, entityType, entityId);
      for (const o of this.observers) o.removed(ownerId, entityType, entityId);
    });
  }

  /** The FTS table plus its rowid map in the same database, reconciled once per process. */
  private tablesFor(type: SearchEntityType): { fts: string; map: string } {
    const fts = this.indexFor(type);
    const map = fts.replace(/search_index$/, 'search_rowid_map');
    if (!this.reconciled.has(fts)) {
      this.reconcile(fts, map);
      this.reconciled.add(fts);
      this.db.afterRollback(() => this.reconciled.delete(fts));
    }
    return { fts, map };
  }

  /**
   * An older release writes the FTS table without touching the map, so map entries may point at
   * deleted or reused rowids and new rows may be missing. Drop every entry that no longer matches
   * its FTS row exactly, then add the rows that have none. Read-only when nothing drifted.
   */
  private reconcile(fts: string, map: string): void {
    this.db.run(
      `DELETE FROM ${map} WHERE NOT EXISTS (
         SELECT 1 FROM ${fts} f WHERE f.rowid = ${map}.fts_rowid
            AND f.owner_id = ${map}.owner_id AND f.entity_type = ${map}.entity_type AND f.entity_id = ${map}.entity_id)`,
    );
    this.db.run(
      `INSERT INTO ${map} (fts_rowid, owner_id, entity_type, entity_id)
         SELECT f.rowid, f.owner_id, f.entity_type, f.entity_id FROM ${fts} f
          WHERE NOT EXISTS (SELECT 1 FROM ${map} m WHERE m.fts_rowid = f.rowid)`,
    );
  }

  private deleteRow(fts: string, map: string, ownerId: string, entityType: SearchEntityType, entityId: string): void {
    const key = [ownerId, entityType, entityId];
    for (const { fts_rowid } of this.db.all<{ fts_rowid: number }>(
      `SELECT fts_rowid FROM ${map} WHERE owner_id = ? AND entity_type = ? AND entity_id = ?`, key,
    )) {
      // The key check guards against a rowid that was reused behind the map's back.
      this.db.run(`DELETE FROM ${fts} WHERE rowid = ? AND owner_id = ? AND entity_type = ? AND entity_id = ?`, [fts_rowid, ...key]);
    }
    this.db.run(`DELETE FROM ${map} WHERE owner_id = ? AND entity_type = ? AND entity_id = ?`, key);
  }

  query(ownerId: string, q: string, types: SearchEntityType[] | null, limit: number): Array<{ entityType: SearchEntityType; entityId: string; rank: number }> {
    if (!this.db.chatStorageReady) return this.queryIndex('main.search_index', ownerId, q, types, limit);
    const includeChat = !types?.length || types.includes('message');
    const systemTypes = (types?.length ? types : ['assignment','course','email','task','collection','portfolio','journal','transaction'] as SearchEntityType[])
      .filter(t => t !== 'message');
    const system = systemTypes.length ? this.queryIndex('main.search_index', ownerId, q, systemTypes, limit) : [];
    const chat = includeChat ? this.queryIndex(this.indexFor('message'), ownerId, q, ['message'], limit) : [];
    return [...system, ...chat].sort((a,b) => a.rank - b.rank).slice(0,limit);
  }

  queryMainPage(ownerId: string, q: string, types: SearchEntityType[], limit:number, offset:number) {
    return this.queryIndex('main.search_index',ownerId,q,types,limit,offset);
  }

  private queryIndex(table: string, ownerId: string, q: string, types: SearchEntityType[] | null, limit: number,offset = 0): Array<{ entityType: SearchEntityType; entityId: string; rank: number }> {
    const term = q.trim();
    if (!term) return [];
    const typeFilter = types && types.length ? `AND entity_type IN (${types.map(() => '?').join(',')})` : '';
    const typeParams = types && types.length ? types : [];
    // Trigram MATCH needs ≥ 3 characters; shorter queries (e.g.「网络」) fall back to LIKE.
    if ([...term].length >= 3) {
      const phrase = `"${term.replace(/"/g, '""')}"`;
      return this.db
        .all<{ entity_type: SearchEntityType; entity_id: string; rank: number }>(
          `SELECT entity_type, entity_id, bm25(search_index, 0, 0, 0, 5.0, 1.0) AS rank
             FROM ${table} WHERE search_index MATCH ? AND owner_id = ? ${typeFilter}
             ORDER BY rank,entity_type,entity_id LIMIT ? OFFSET ?`,
          [phrase, ownerId, ...typeParams, limit,offset],
        )
        .map((r) => ({ entityType: r.entity_type, entityId: r.entity_id, rank: r.rank }));
    }
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db
      .all<{ entity_type: SearchEntityType; entity_id: string; in_title: number }>(
        `SELECT entity_type, entity_id, (title LIKE ? ESCAPE '\\') AS in_title
           FROM ${table} WHERE owner_id = ? AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') ${typeFilter}
           ORDER BY in_title DESC,entity_type,entity_id LIMIT ? OFFSET ?`,
        [like, ownerId, like, like, ...typeParams, limit,offset],
      )
      .map((r) => ({ entityType: r.entity_type, entityId: r.entity_id, rank: r.in_title ? -1 : 0 }));
  }
}
