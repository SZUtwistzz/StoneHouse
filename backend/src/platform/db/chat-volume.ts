import type { Db } from './db.js';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const chatTables = ['conversations', 'messages', 'drafts', 'send_attempts'] as const;

export interface JournalGuard { path: string; cleanCold(): void; check(): void; close(): void }

const testRuntime = () => process.env.NODE_ENV === 'test' && process.env.STONE_HOUSE_CLOUD !== '1';

function openJournalControl(testExtension?: string): DatabaseSync {
  if (testExtension ? !testRuntime() : process.platform !== 'linux') {
    throw new Error('私有聊天库需要受保护的磁盘日志');
  }
  const extension = testExtension ?? '/usr/local/lib/stonehouse/stonehousejournal.so';
  if (!testExtension) {
    const library = lstatSync(extension, { throwIfNoEntry: false });
    if (!library?.isFile() || library.uid !== 0 || (library.mode & 0o022) !== 0) throw new Error('私有聊天日志保护未就绪');
  }
  // Only this separate control connection permits loading the bundled extension.
  // HTTP, migrations, views and triggers execute on the separate application connection.
  const control = new DatabaseSync(':memory:', { allowExtension: true });
  try {
    try { control.loadExtension(extension); } finally { control.enableLoadExtension(false); }
    return control;
  } catch (error) {
    control.close();
    throw new Error('磁盘日志保护未就绪', { cause: error });
  }
}

/** Install before opening the persistent database. SQLite may recover it during the very first read. */
export function retainUnseenSuperJournals(path: string, testExtension?: string): void {
  const canonical = join(realpathSync(dirname(resolve(path))), basename(path));
  const control = openJournalControl(testExtension);
  try {
    control.prepare('SELECT stonehouse_guard_unseen_chat(?)').get(canonical + '-mj');
  } finally {
    control.close(); // The SQLite extension pins its Unix VFS hook for this process.
  }
}

export function openJournalGuard(path: string, testExtension?: string): JournalGuard | undefined {
  if (testRuntime() && !testExtension) return undefined;
  if (path === ':memory:') throw new Error('私有聊天库需要受保护的磁盘日志');
  const absolute = resolve(path);
  const canonical = join(realpathSync(dirname(absolute)), basename(absolute));
  const existing = lstatSync(canonical, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error('私有聊天库文件无效');
  const journal = lstatSync(canonical + '-journal', { throwIfNoEntry: false });
  if (journal && (!journal.isFile() || journal.nlink !== 1)) throw new Error('私有聊天日志文件无效');
  if (['-wal', '-shm'].some(suffix => lstatSync(canonical + suffix, { throwIfNoEntry: false }))) {
    throw new Error('私有聊天卷包含未处理的 WAL 文件');
  }
  const control = openJournalControl(testExtension);
  try {
    control.prepare('SELECT stonehouse_guard_configure(?)').get(canonical + '-journal');
    const clean = control.prepare('SELECT stonehouse_guard_clean_cold()');
    const health = control.prepare('SELECT stonehouse_guard_check()');
    return { path: canonical, cleanCold() { clean.get(); }, check() { health.get(); }, close() { control.close(); } };
  } catch (error) {
    control.close();
    throw new Error('私有聊天日志保护未就绪', { cause: error });
  }
}

/** Existing routes can read the same logical tables in either mode. Writers explicitly
 * choose the private schema; the read views cannot accidentally accept a system-disk write. */
export function mountChatDatabase(db: Db, path: string, guard?: JournalGuard): void {
  db.run('ATTACH DATABASE ? AS chat_data', [guard?.path ?? path]);
  // SQLite uses its super-journal to commit a chat receipt, a job and a system event atomically.
  // Its cross-file crash guarantee requires rollback journals on both disk databases.
  db.exec(`PRAGMA main.locking_mode=NORMAL; PRAGMA main.journal_mode=DELETE; PRAGMA main.synchronous=EXTRA;
    PRAGMA chat_data.locking_mode=NORMAL; PRAGMA chat_data.journal_mode=DELETE; PRAGMA chat_data.synchronous=EXTRA;
    PRAGMA chat_data.secure_delete=ON; PRAGMA temp_store=MEMORY;`);
  if (guard) {
    if (db.get<{temp_store:number}>('PRAGMA temp_store')?.temp_store !== 2 ||
        db.get<{secure_delete:number}>('PRAGMA chat_data.secure_delete')?.secure_delete !== 1 ||
        db.get<{forced:number}>("SELECT sqlite_compileoption_used('TEMP_STORE=0') AS forced")?.forced !== 0) {
      throw new Error('私有聊天库需要安全删除及内存临时日志');
    }
    for (const schema of ['main', 'chat_data']) {
      if (db.get<{journal_mode:string}>(`PRAGMA ${schema}.journal_mode`)?.journal_mode !== 'delete' ||
          db.get<{locking_mode:string}>(`PRAGMA ${schema}.locking_mode`)?.locking_mode !== 'normal' ||
          db.get<{synchronous:number}>(`PRAGMA ${schema}.synchronous`)?.synchronous !== 3) {
        throw new Error('私有聊天库需要双文件持久事务');
      }
    }
  }
  db.tx(() => {
    // BEGIN IMMEDIATE holds the private DB writer lock. Let SQLite recover
    // its hot journal before clearing an interrupted, durably cold one.
    if (guard) { db.get('SELECT count(*) FROM chat_data.sqlite_schema'); guard.cleanCold(); }
    db.exec('CREATE TABLE IF NOT EXISTS chat_data.store_version (version INTEGER PRIMARY KEY)');
    if (!db.get('SELECT 1 FROM chat_data.store_version WHERE version=1')) {
      // Reuse the installed workbench schema, excluding foreign keys across database files,
      // which SQLite cannot enforce. Connection and owner are checked at each API boundary.
      for (const table of [...chatTables, 'idempotency_keys', 'search_index']) {
        const source = db.get<{sql:string}>('SELECT sql FROM main.sqlite_schema WHERE name=? AND type=\'table\'', [table]);
        if (!source) throw new Error('聊天存储需要已迁移的工作台数据库');
        const ddl = source.sql.replace(/^(CREATE (?:VIRTUAL )?TABLE )\w+/, '$1chat_data.' + table)
          .replace(/ REFERENCES (?:owners|connections)\(id\)(?: ON DELETE CASCADE)?/g, '');
        db.exec(ddl);
      }
      db.exec(`CREATE INDEX chat_data.conversations_owner ON conversations(owner_id,last_message_at);
        CREATE INDEX chat_data.messages_conv ON messages(conversation_id,sent_at);
        CREATE INDEX chat_data.send_attempts_msg ON send_attempts(message_id,started_at);
        INSERT INTO chat_data.search_index(search_index,rank) VALUES('secure-delete',1);`);
      // An existing demonstration remains readable after enabling an isolated installation.
      for (const table of chatTables) db.exec(`INSERT INTO chat_data.${table} SELECT * FROM main.${table}`);
      db.exec(`INSERT INTO chat_data.search_index(owner_id,entity_type,entity_id,title,body)
        SELECT owner_id,entity_type,entity_id,title,body FROM main.search_index WHERE entity_type='message';
        INSERT INTO chat_data.store_version VALUES(1)`);
    }
    if (!db.get('SELECT 1 FROM chat_data.store_version WHERE version=2')) {
      db.exec(`ALTER TABLE chat_data.idempotency_keys ADD COLUMN resource_id TEXT;
        CREATE INDEX chat_data.idempotency_resource ON idempotency_keys(owner_id,resource_id);
        INSERT INTO chat_data.store_version VALUES(2)`);
    }
    if (!db.get('SELECT 1 FROM chat_data.store_version WHERE version=3')) {
      // FTS rowid lookup for this volume's search_index (see migration search_rowid_map).
      db.exec(`CREATE TABLE chat_data.search_rowid_map (fts_rowid INTEGER PRIMARY KEY,
          owner_id TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL);
        CREATE INDEX chat_data.search_rowid_map_entity ON search_rowid_map(owner_id,entity_type,entity_id);
        INSERT INTO chat_data.search_rowid_map(fts_rowid,owner_id,entity_type,entity_id)
          SELECT rowid,owner_id,entity_type,entity_id FROM chat_data.search_index;
        INSERT INTO chat_data.store_version VALUES(3)`);
    }
    // A replay after the source was edited, recalled or expired must never return the old
    // text, nor submit the operation a second time. Keep the key as a body-free tombstone.
    const retired = JSON.stringify({ error: { code: 'CHAT_RECEIPT_EXPIRED', message: '原记录已变更，请重新打开会话',
      retryable: false, nextAction: { kind: 'none' }, requestId: 'expired-receipt' } });
    const retire = `UPDATE idempotency_keys SET status_code=410,response_body='${retired}' WHERE owner_id=OLD.owner_id AND`;
    for (const event of ['DELETE', 'UPDATE OF text']) {
      const op = event === 'DELETE' ? 'delete' : 'edit';
      const changed = event === 'DELETE' ? '' : 'WHEN OLD.text <> NEW.text';
      db.exec(`CREATE TRIGGER IF NOT EXISTS chat_data.message_receipt_${op} AFTER ${event} ON messages ${changed}
        BEGIN ${retire} (resource_id=OLD.id OR json_extract(response_body,'$.id')=OLD.id); END`);
    }
    for (const event of ['DELETE','UPDATE OF text']) {
      const op = event === 'DELETE' ? 'delete' : 'clear';
      const cleared = event === 'DELETE' ? '' : "WHEN OLD.text<>'' AND NEW.text=''";
      db.exec(`CREATE TRIGGER IF NOT EXISTS chat_data.draft_receipt_${op} AFTER ${event} ON drafts ${cleared}
        BEGIN ${retire} resource_id=OLD.conversation_id AND route='/v1/conversations/:id/draft'; END`);
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS chat_data.connection_coverage_receipts AFTER UPDATE OF title ON conversations
      WHEN OLD.title<>NEW.title BEGIN ${retire} resource_id=OLD.connection_id; END`);
    for (const table of chatTables) db.exec(`CREATE TEMP VIEW ${table} AS SELECT * FROM chat_data.${table}`);
  });
}
