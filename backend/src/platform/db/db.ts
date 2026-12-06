import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { mountChatDatabase, openJournalGuard, retainUnseenSuperJournals, type JournalGuard } from './chat-volume.js';

export type Params = Record<string, SQLInputValue | boolean | undefined> | Array<SQLInputValue | boolean | undefined>;

export class ChatStorageUnavailableError extends Error {
  readonly code = 'CHAT_STORAGE_UNAVAILABLE';
  constructor(cause: unknown) { super('独立聊天存储未就绪', { cause }); }
}

/**
 * Thin, synchronous SQLite wrapper on top of the built-in `node:sqlite` driver.
 *
 * - One writer at a time across processes: every write path runs inside `tx()` with BEGIN IMMEDIATE,
 *   so check-then-insert sequences are atomic even when HTTP handlers interleave.
 * - Statements are cached by SQL text.
 * - Booleans and `undefined` are normalised (SQLite has neither).
 * - `afterCommit` callbacks run only once the outermost transaction commits, which is
 *   how domain events reach SSE subscribers without ever announcing rolled-back data.
 */
export class Db {
  readonly raw: DatabaseSync;
  private readonly cache = new Map<string, StatementSync>();
  private depth = 0;
  private pendingAfterCommit: Array<() => void> = [];
  private pendingAfterRollback: Array<() => void> = [];

  private chatAttached = false;
  private journalGuard?: JournalGuard;

  get chatStorageReady(): boolean { return this.chatAttached; }

  /** Identifiers are supplied by the repository, never by a request. */
  chatTable(name: string): string {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('无效的数据库表名');
    return (this.chatAttached ? 'chat_data.' : 'main.') + name;
  }

  attachChatStorage(path: string, options?: { testExtension: string }): void {
    if (this.chatAttached || (path !== ':memory:' && resolve(path) === resolve(this.path))) {
      throw new Error('聊天库必须使用独立存储');
    }
    try {
      this.journalGuard = openJournalGuard(path, options?.testExtension);
      mountChatDatabase(this, path, this.journalGuard);
    } catch (error) {
      // Only the safely detached case is eligible for a mail-only fallback.
      // Cleanup still needs raw SQLite if the native guard latched an I/O error.
      try {
        if (this.raw.isTransaction) this.raw.exec('ROLLBACK');
        if (this.raw.prepare('PRAGMA database_list').all().some(row => row.name === 'chat_data')) {
          this.raw.exec('DETACH DATABASE chat_data');
        }
      } finally {
        this.journalGuard?.close();
        this.journalGuard = undefined;
        this.cache.clear();
      }
      throw new ChatStorageUnavailableError(error);
    }
    this.cache.clear();
    this.chatAttached = true;
  }

  constructor(private readonly path: string, options: {
    preserveJournal?: boolean;
    unseenChatRecovery?: { testExtension?: string };
  } = {}) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
      if (options.unseenChatRecovery) retainUnseenSuperJournals(path, options.unseenChatRecovery.testExtension);
    }
    this.raw = new DatabaseSync(path);
    this.raw.exec(`
      ${options.preserveJournal || options.unseenChatRecovery ? 'PRAGMA synchronous = EXTRA;' : 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;'}
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `);
  }

  private stmt(sql: string): StatementSync {
    this.journalGuard?.check();
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  private norm(params?: Params): SQLInputValue[] | [Record<string, SQLInputValue>] {
    if (!params) return [];
    const fix = (v: unknown): SQLInputValue =>
      v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v as SQLInputValue);
    if (Array.isArray(params)) return params.map(fix);
    const out: Record<string, SQLInputValue> = {};
    for (const [k, v] of Object.entries(params)) out[k] = fix(v);
    return [out];
  }

  get<T>(sql: string, params?: Params): T | undefined {
    const row = this.stmt(sql).get(...(this.norm(params) as SQLInputValue[]));
    this.journalGuard?.check();
    return row as T | undefined;
  }

  all<T>(sql: string, params?: Params): T[] {
    const rows = this.stmt(sql).all(...(this.norm(params) as SQLInputValue[]));
    this.journalGuard?.check();
    return rows as T[];
  }

  run(sql: string, params?: Params): { changes: number; lastInsertRowid: number } {
    const r = this.stmt(sql).run(...(this.norm(params) as SQLInputValue[]));
    this.journalGuard?.check();
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  exec(sql: string): void {
    this.journalGuard?.check();
    this.raw.exec(sql);
    this.journalGuard?.check();
  }

  get inTransaction(): boolean {
    return this.depth > 0;
  }

  /** Runs `fn` atomically. Nested calls use savepoints. `fn` must be synchronous. */
  tx<T>(fn: () => T): T {
    this.journalGuard?.check();
    const outer = this.depth === 0;
    const sp = `sp_${this.depth}`;
    const pendingCommit = this.pendingAfterCommit.length;
    const pendingRollback = this.pendingAfterRollback.length;
    this.raw.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.depth++;
    let result: T;
    try {
      result = fn();
      if (result instanceof Promise) throw new Error('Db.tx callback must be synchronous');
      this.raw.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
      // Following a durable super-journal commit SQLite deliberately ignores
      // cleanup I/O errors. Do not acknowledge or continue using a failed guard.
      this.journalGuard?.check();
    } catch (err) {
      this.pendingAfterCommit.length = pendingCommit;
      const rollbacks = this.pendingAfterRollback.splice(pendingRollback);
      if (this.raw.isTransaction !== false) this.raw.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      for (let i = rollbacks.length - 1; i >= 0; i--) {
        try {
          rollbacks[i]!();
        } catch {
          // rollback hooks clean up in-memory caches; preserve the original transaction error
        }
      }
      throw err;
    } finally {
      this.depth--;
    }
    if (outer) {
      this.pendingAfterRollback.length = 0;
      this.flushAfterCommit();
    }
    return result;
  }

  /** Schedules work for after the outermost commit (or immediately if no transaction is open). */
  afterCommit(fn: () => void): void {
    if (this.depth === 0) fn();
    else this.pendingAfterCommit.push(fn);
  }

  /** Schedules in-memory cleanup if the current transaction or savepoint rolls back. */
  afterRollback(fn: () => void): void {
    if (this.depth > 0) this.pendingAfterRollback.push(fn);
  }

  private flushAfterCommit(): void {
    const fns = this.pendingAfterCommit;
    this.pendingAfterCommit = [];
    for (const fn of fns) {
      try {
        fn();
      } catch {
        // after-commit hooks are best-effort notifications; data is already durable
      }
    }
  }

  close(): void {
    this.cache.clear();
    try { this.raw.close(); } finally { this.journalGuard?.close(); }
  }
}

export interface Migration {
  id: string;
  sql: string;
}

export function migrate(db: Db, migrations: Migration[]): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set(db.all<{ id: string }>('SELECT id FROM schema_migrations').map((r) => r.id));
  const ran: string[] = [];
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    const changed = db.tx(() => {
      // Another process may have migrated this version while we waited for the writer.
      if (db.get('SELECT id FROM schema_migrations WHERE id=?', [m.id])) return false;
      db.exec(m.sql);
      db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [m.id, Date.now()]);
      return true;
    });
    if (changed) ran.push(m.id);
  }
  return ran;
}

export const bool = (v: number | null | undefined): boolean => v === 1;
