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

  constructor(private readonly db: Db) {}

  observe(o: SearchObserver): void {
    this.observers.push(o);
  }

  upsert(ownerId: string, entityType: SearchEntityType, entityId: string, title: string, body = ''): void {
    this.deleteRow(ownerId, entityType, entityId);
    this.db.run(`INSERT INTO ${this.indexFor(entityType)} (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)`, [
      ownerId,
      entityType,
      entityId,
      title,
      entityType === 'email' ? body : body.slice(0, 4000),
    ]);
    for (const o of this.observers) o.upserted(ownerId, entityType, entityId, title, entityType === 'email' ? body : body.slice(0, 4000));
  }

  private indexFor(type: SearchEntityType): string {
    return type === 'message' ? this.db.chatTable('search_index') : 'main.search_index';
  }

  remove(ownerId: string, entityType: SearchEntityType, entityId: string): void {
    this.deleteRow(ownerId, entityType, entityId);
    for (const o of this.observers) o.removed(ownerId, entityType, entityId);
  }

  private deleteRow(ownerId: string, entityType: SearchEntityType, entityId: string): void {
    this.db.run(`DELETE FROM ${this.indexFor(entityType)} WHERE owner_id = ? AND entity_type = ? AND entity_id = ?`, [ownerId, entityType, entityId]);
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
