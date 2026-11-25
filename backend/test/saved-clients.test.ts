import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SecretBox } from '../src/platform/crypto.js';
import { importSavedClient, loadSavedSources, writeSeparateGoogleMailClient } from '../src/platform/saved-clients.js';
import { GOOGLE_CALLBACK } from '../src/connectors/mail/types.js';

const box = new SecretBox(randomBytes(32));
const youtubeCallback = 'http://localhost:5175/v1/collections/saved-accounts/youtube/callback';
const xCallback = 'http://127.0.0.1:5175/v1/collections/saved-accounts/x/callback';
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'saved-clients-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

it('loads only separately configured saved sources with the registered private callback for each provider', () => {
  writeFileSync(join(directory, 'google-client.enc'), box.seal(JSON.stringify({ clientId: '101-mail.apps.googleusercontent.com', clientSecret: 'synthetic-gmail-secret' })));
  expect(loadSavedSources(directory, box, 'cloud')).toEqual({});
  const client = { client_id: 'reader.apps.googleusercontent.com', client_secret: 'synthetic-secret', redirect_uris: [youtubeCallback] };
  importSavedClient(directory, box, 'cloud', 'youtube', JSON.stringify({ web: client }));
  importSavedClient(directory, box, 'cloud', 'x', '{"clientId":"public-demo"}');
  const sources = loadSavedSources(directory, box, 'cloud');
  expect(sources.youtube?.app).toEqual({ clientId: client.client_id, clientSecret: client.client_secret, redirectUri: youtubeCallback });
  expect(sources.x?.app).toEqual({ clientId: 'public-demo', redirectUri: xCallback });
  for (const name of ['saved-youtube-client.enc', 'saved-x-client.enc']) {
    expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(directory, name), 'utf8')).toMatch(/^v1\./);
    expect(readFileSync(join(directory, name), 'utf8')).not.toMatch(/synthetic-secret|public-demo/);
  }
});

it('rejects shared Google projects during import in either order and when loading a previous configuration', () => {
  const paths = { directory, database: join(directory, 'demo.db'), google: join(directory, 'google-client.enc') };
  const downloaded = (id: string, project: string, redirect: string) => ({
    web: { client_id: id + '.apps.googleusercontent.com', client_secret: 'synthetic', project_id: project, redirect_uris: [redirect] },
  });
  const gmail = downloaded('101-first', 'project-one', GOOGLE_CALLBACK);
  writeSeparateGoogleMailClient(paths, box, gmail);
  for (const [id, project] of [['101-first', 'other'], ['101-second', 'other'], ['different', 'project-one']]) {
    expect(() => importSavedClient(directory, box, 'cloud', 'youtube', JSON.stringify(downloaded(id!, project!, youtubeCallback)))).toThrow('独立');
  }
  importSavedClient(directory, box, 'cloud', 'youtube', JSON.stringify(downloaded('202-video', 'project-two', youtubeCallback)));
  expect(() => writeSeparateGoogleMailClient(paths, box, downloaded('202-mail', 'project-two', GOOGLE_CALLBACK))).toThrow('独立');
  // A legacy Gmail file contains only the client ID and secret.
  writeFileSync(paths.google, box.seal(JSON.stringify({ clientId:'202-mail.apps.googleusercontent.com', clientSecret:'demo' })));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(loadSavedSources(directory, box, 'cloud')).toEqual({});
});

it('rejects a cloud callback on Mac, tokens and malformed secrets without altering the previous client', () => {
  importSavedClient(directory, box, 'mac', 'x', '{"clientId":"mac-app","clientSecret":"private-x"}');
  for (const invalid of [JSON.stringify({ clientId:'bad', redirectUri:xCallback }), '{"accessToken":"secret-marker"}', 'secret-marker invalid json']) {
    expect(() => importSavedClient(directory, box, 'mac', 'x', invalid)).toThrow('配置无效');
  }
  expect(loadSavedSources(directory, box, 'mac').x?.app).toEqual({
    clientId:'mac-app', clientSecret:'private-x', redirectUri:'http://127.0.0.1:5174/v1/collections/saved-accounts/x/callback',
  });
  expect(readdirSync(directory)).toEqual(['saved-x-client.enc']);
});

it('stores the Zhihu personal access secret separately with no OAuth client or redirect', () => {
  importSavedClient(directory, box, 'mac', 'zhihu', '{"accessSecret":"synthetic-personal-key"}');
  const sources = loadSavedSources(directory, box, 'mac');
  expect(Object.keys(sources)).toEqual(['zhihu']);
  expect(sources.zhihu?.app).toEqual({ clientId: '', clientSecret: 'synthetic-personal-key', redirectUri: '' });
  expect(readFileSync(join(directory, 'saved-zhihu-client.enc'), 'utf8')).not.toContain('synthetic-personal-key');
  expect(() => importSavedClient(directory, box, 'mac', 'zhihu', '{"clientId":"id","clientSecret":"oauth"}')).toThrow('配置无效');
});

it('reads the CLI secret from bounded standard input and keeps values out of output and error messages', () => {
  const script = `
    import { importSavedClientFromStdin } from './src/platform/saved-clients.ts';
    import { SecretBox } from './src/platform/crypto.ts';
    try {
      await importSavedClientFromStdin(process.argv[1], new SecretBox(Buffer.alloc(32, 1)), 'mac', process.argv.slice(2));
    } catch (err) { console.error(err.message); process.exitCode = 1; }
  `;
  const invoke = (input: string, ...args: string[]) => spawnSync(process.execPath, [
    '--import', 'tsx', '--input-type=module', '-e', script, directory, ...args,
  ], { encoding: 'utf8', input });
  const ok = invoke('{"accessSecret":"synthetic-marker"}', 'zhihu');
  expect(ok.status).toBe(0);
  expect(ok.stdout + ok.stderr).not.toContain('synthetic-marker');
  for (const invalid of [invoke('synthetic-marker', 'zhihu'), invoke('{}', 'x', 'synthetic-marker'), invoke('synthetic-marker'.repeat(1000), 'zhihu')]) {
    expect(invalid.status).toBe(1);
    expect(invalid.stdout + invalid.stderr).not.toContain('synthetic-marker');
  }
});

it('isolates unreadable, over-permissive and cross-provider files and does not log their contents', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  importSavedClient(directory, box, 'mac', 'x', '{"clientId":"public-demo"}');
  const original = readFileSync(join(directory, 'saved-x-client.enc'));
  for (const value of ['secret-marker', original]) {
    writeFileSync(join(directory, 'saved-youtube-client.enc'), value, { mode: 0o600 });
    const sources = loadSavedSources(directory, box, 'mac');
    expect(Object.keys(sources)).toEqual(['x']);
  }
  chmodSync(join(directory, 'saved-x-client.enc'), 0o644);
  expect(loadSavedSources(directory, box, 'mac')).toEqual({});
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker');
});
