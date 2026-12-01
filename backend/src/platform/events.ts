import { EventEmitter } from 'node:events';
import type { Db } from './db/db.js';

export interface DomainEvent {
  seq: number;
  ownerId: string;
  type: string;
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

/**
 * Durable, ordered domain events. Rows are written in the caller's transaction and fanned
 * out to live subscribers (SSE) only after commit. Clients reconnect with Last-Event-ID
 * and replay from the table, so a phone that was asleep catches up on receipts and
 * deadline changes without a full refetch.
 */
export class EventLog {
  private readonly bus = new EventEmitter();

  constructor(private readonly db: Db) {
    this.bus.setMaxListeners(0);
  }

  record(ownerId: string, type: string, entityType: string, entityId: string, payload: Record<string, unknown> = {}): void {
    const createdAt = Date.now();
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO domain_events (owner_id, type, entity_type, entity_id, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [ownerId, type, entityType, entityId, JSON.stringify(payload), createdAt],
    );
    const evt: DomainEvent = { seq: lastInsertRowid, ownerId, type, entityType, entityId, payload, createdAt };
    this.db.afterCommit(() => this.bus.emit('event', evt));
  }

  onCommitted(fn:(event:DomainEvent)=>void): () => void {
    this.bus.on('event',fn);
    return () => this.bus.off('event',fn);
  }

  since(ownerId: string, afterSeq: number, limit = 500): DomainEvent[] {
    return this.db
      .all<{ seq: number; owner_id: string; type: string; entity_type: string; entity_id: string; payload: string; created_at: number }>(
        `SELECT * FROM domain_events WHERE owner_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
        [ownerId, afterSeq, limit],
      )
      .map((r) => ({
        seq: r.seq,
        ownerId: r.owner_id,
        type: r.type,
        entityType: r.entity_type,
        entityId: r.entity_id,
        payload: JSON.parse(r.payload) as Record<string, unknown>,
        createdAt: r.created_at,
      }));
  }

  latestSeq(ownerId: string): number {
    return this.db.get<{ s: number | null }>('SELECT MAX(seq) AS s FROM domain_events WHERE owner_id = ?', [ownerId])?.s ?? 0;
  }

  subscribe(ownerId: string, fn: (e: DomainEvent) => void): () => void {
    const handler = (e: DomainEvent) => {
      if (e.ownerId === ownerId) fn(e);
    };
    this.bus.on('event', handler);
    return () => this.bus.off('event', handler);
  }
}
