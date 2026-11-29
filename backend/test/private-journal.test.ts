import { chmodSync, closeSync, existsSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';

const fixtures = mkdtempSync(join(tmpdir(), 'sh-journal-test-'));
const binary = join(fixtures, 'stonehousejournal.so');
const worker = fileURLToPath(new URL('./fixtures/private-journal.mjs', import.meta.url));
const marker = Buffer.from('synthetic-private-journal-47e21a');
beforeAll(() => {
  const source = fileURLToPath(new URL('../src/platform/db/native/stonehousejournal.c', import.meta.url));
  const compiled = spawnSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O2', '-fPIC', '-fvisibility=hidden',
    process.platform === 'darwin' ? '-dynamiclib' : '-shared', '-pthread', '-DSTONEHOUSE_JOURNAL_TEST', source, '-o', binary], { encoding: 'utf8' });
  expect(compiled.status, compiled.stderr || compiled.error?.message).toBe(0);
});
afterAll(() => rmSync(fixtures, { recursive: true, force: true }));

function run(mode: string, directory: string, extension = binary) {
  return spawnSync(process.execPath, ['--import', 'tsx', worker, mode, directory, extension], { encoding: 'utf8' });
}

function result(mode: string, directory: string) {
  const child = run(mode, directory);
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout);
}

it('overwrites the complete private rollback journal inode before unlink while committing both databases', () => {
  const folder = mkdtempSync(join(fixtures, 'commit-'));
  expect(result('commit', folder)).toEqual({ before: true, wiped: true, unlinked: true, mainJournalUntouched: true, main: 1, chat: 1, synchronous: [3, 3] });
});

it.each([
  ['before-super-delete', 0, 0], ['after-header-sync', 1, 1],
  ['single-before-header', 0, 0], ['single-after-header-sync', 0, 1],
])('recovers both databases and the private journal after a crash at %s', (point, main, chat) => {
  const folder = mkdtempSync(join(fixtures, 'crash-'));
  const child = run(String(point), folder);
  expect(child.signal, child.stderr).toBe('SIGKILL');
  const journal = join(folder, 'chat.db-journal');
  const fd = openSync(journal, 'r');
  const read = () => { const buffer = Buffer.alloc(fstatSync(fd).size); readSync(fd, buffer, 0, buffer.length, 0); return buffer; };
  try {
    expect(read().includes(marker)).toBe(true);
    const cold = String(point).endsWith('after-header-sync');
    expect([...read().subarray(0, 2)]).toEqual([cold ? 0 : 0xd9, 0xd5]);
    expect(result('recover', folder)).toEqual({ main, chat });
    expect(read().every(value => value === 0)).toBe(true);
    expect(existsSync(journal)).toBe(false);
  } finally { closeSync(fd); }
});

it.each([true, false])('keeps both files at their pre-commit version when a main-only worker recovers first (chat visible: %s)', (chatVisible) => {
  const folder = mkdtempSync(join(fixtures, 'worker-first-'));
  const crashed = run('before-super-delete', folder);
  expect(crashed.signal, crashed.stderr).toBe('SIGKILL');
  const journals = () => readdirSync(folder).filter(name => name.startsWith('system.db-mj'));
  expect(journals()).toHaveLength(1);
  // The assistant either sees read-only participants or has no /chat bind at all.
  const privateFiles = ['chat.db', 'chat.db-journal'];
  for (const name of privateFiles) {
    if (chatVisible) chmodSync(join(folder, name), 0o400);
    else renameSync(join(folder, name), join(folder, name + '.offline'));
  }
  const primary = result(chatVisible ? 'worker-visible' : 'worker-offline', folder);
  expect(primary).toEqual({ main: 0, chatAttached: false, stillWritable: true });
  expect(journals()).toHaveLength(1);
  for (const name of privateFiles) {
    if (chatVisible) chmodSync(join(folder, name), 0o600);
    else renameSync(join(folder, name + '.offline'), join(folder, name));
  }
  expect(result('recover', folder)).toEqual({ main: 0, chat: 0 });
  expect(journals()).toHaveLength(0);
});

it('surfaces a failed scrub after the super-journal commit and recovers the residual journal on restart', () => {
  const folder = mkdtempSync(join(fixtures, 'io-'));
  expect(result('scrub-io-error', folder)).toEqual({ reportedFailure: true, closedForWork: true, announced: false, transactionOpen: false });
  expect(existsSync(join(folder, 'chat.db-journal'))).toBe(true);
  expect(result('recover', folder)).toEqual({ main: 1, chat: 1 });
  expect(existsSync(join(folder, 'chat.db-journal'))).toBe(false);
});

it('finishes both syncs before passing a zero-length truncation to SQLite’s Unix VFS', () => {
  const folder = mkdtempSync(join(fixtures, 'truncate-'));
  const child = run('truncate-after-wipe', folder);
  expect(child.signal, child.stderr).toBe('SIGKILL');
  const fd = openSync(join(folder, 'chat.db-journal'), 'r');
  try {
    const remaining = Buffer.alloc(fstatSync(fd).size);
    expect(remaining.length).toBeGreaterThan(4096);
    readSync(fd, remaining, 0, remaining.length, 0);
    expect(remaining.every(value => value === 0)).toBe(true);
    expect(result('recover', folder)).toEqual({ main: 0, chat: 1 });
  } finally { closeSync(fd); }
});

it('refuses a protected mount before creating the private file if its native guard cannot load', () => {
  const folder = mkdtempSync(join(fixtures, 'missing-'));
  expect(run('check-missing', folder, join(folder, 'missing.so')).status).not.toBe(0);
  expect(existsSync(join(folder, 'chat.db'))).toBe(false);
});
