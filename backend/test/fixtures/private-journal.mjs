import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const [mode, directory, nativeExtension] = process.argv.slice(2);
const { Db, migrate } = nativeExtension ? await import('../../src/platform/db/db.ts') : await import('../../dist/platform/db/db.js');
const { migrations } = nativeExtension ? await import('../../src/platform/db/migrations/index.ts') : await import('../../dist/platform/db/migrations/index.js');
const chatFile = join(directory, 'chat.db');
const marker = 'synthetic-private-journal-47e21a';
const primaryOnly = mode === 'worker-visible' || mode === 'worker-offline';
const db = new Db(join(directory, 'system.db'), {
  preserveJournal: primaryOnly,
  unseenChatRecovery: mode === 'worker-offline' ? { testExtension: nativeExtension } : undefined,
});
function runCase() {
  if (primaryOnly) {
    const main = db.get('SELECT version FROM main.fixture').version;
    const stillWritable = db.tx(() => db.run("UPDATE main.fixture SET note='worker heartbeat'").changes === 1);
    console.log(JSON.stringify({ main, chatAttached: db.chatStorageReady, stillWritable }));
    return;
  }
  migrate(db, migrations);
  db.attachChatStorage(chatFile, nativeExtension ? { testExtension: nativeExtension } : undefined);
  const versions = () => ({ main: db.get('SELECT version FROM main.fixture').version, chat: db.get('SELECT version FROM chat_data.fixture').version });
  if (mode === 'recover') {
    console.log(JSON.stringify(versions()));
  } else if (mode !== 'check-missing') {
    const mainMarker = Buffer.from('synthetic-system-journal-c422');
    db.exec('CREATE TABLE main.fixture(version,note); CREATE TABLE chat_data.fixture(version,note)');
    db.run('INSERT INTO main.fixture VALUES(0,?)', [mainMarker.toString()]);
    db.run('INSERT INTO chat_data.fixture VALUES(0,?)', [marker.repeat(4096)]);
    let fd, mainFd;
    let before;
    let announced = false;
    const read = (handle) => { const buffer = Buffer.alloc(fstatSync(handle).size); readSync(handle, buffer, 0, buffer.length, 0); return buffer; };
    if (mode.startsWith('single-') || mode === 'truncate-after-wipe') {
      if (mode === 'truncate-after-wipe') db.exec('PRAGMA chat_data.journal_mode=TRUNCATE');
      process.env.STONEHOUSE_JOURNAL_TEST_FAULT = mode.replace(/^single-/, '');
      db.exec("UPDATE chat_data.fixture SET version=1,note='after'");
      throw new Error('Expected a crash during the single-file commit');
    }
    let reportedFailure = false;
    try {
      db.tx(() => {
        db.exec("UPDATE main.fixture SET version=1; UPDATE chat_data.fixture SET version=1,note='after'");
        fd = openSync(chatFile + '-journal', 'r');
        mainFd = openSync(join(directory, 'system.db-journal'), 'r');
        const beforeImage = read(fd);
        before = beforeImage.length > 128 * 1024 && beforeImage.includes(Buffer.from(marker));
        db.afterCommit(() => { announced = true; });
        if (mode !== 'commit' && mode !== 'docker-smoke') process.env.STONEHOUSE_JOURNAL_TEST_FAULT = mode;
      });
    } catch (error) {
      if (mode !== 'scrub-io-error') throw error;
      reportedFailure = true;
    }
    const oldContents = read(fd);
    const mainJournalUntouched = read(mainFd).includes(mainMarker);
    const unlinked = fstatSync(fd).nlink === 0;
    closeSync(fd);
    closeSync(mainFd);
    if (mode === 'scrub-io-error') {
      let closedForWork = false;
      try { db.get('SELECT 1'); } catch { closedForWork = true; }
      console.log(JSON.stringify({ reportedFailure, closedForWork, announced, transactionOpen: db.inTransaction }));
    } else {
      const synchronous = ['main','chat_data'].map(name => db.get(`PRAGMA ${name}.synchronous`).synchronous);
      const actual = { before, wiped: oldContents.length > 0 && oldContents.every(value => value === 0), unlinked, mainJournalUntouched, ...versions(), synchronous };
      if (mode === 'docker-smoke') assert.deepEqual(actual, { before: true, wiped: true, unlinked: true, mainJournalUntouched: true, main: 1, chat: 1, synchronous: [3,3] });
      console.log(JSON.stringify(actual));
    }
  }
}
try { runCase(); } finally { db.close(); }
