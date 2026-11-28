import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GOOGLE_CALLBACK } from '../src/connectors/mail/types.js';
import { SecretBox } from '../src/platform/crypto.js';
import { parseGoogleWebClient, readGoogleClient, writeGoogleClient, mailPaths, loadMasterKey } from '../src/platform/mail-local.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sh-mail-config-')); });
afterEach(() => { rmSync(dir,{recursive:true,force:true}); });
it('accepts the web client for this exact callback and keeps its secret encrypted outside the workspace', () => {
  const paths = mailPaths(dir);
  mkdirSync(paths.directory,{recursive:true,mode:0o700});
  const web = { client_id: '123-example.apps.googleusercontent.com', client_secret: 'synthetic-client-secret', redirect_uris: [GOOGLE_CALLBACK] };
  const google = parseGoogleWebClient({ web });
  const box = new SecretBox(Buffer.alloc(32,8));
  expect(readGoogleClient(paths,box)).toBeNull();
  writeGoogleClient(paths,box,google);
  expect(readFileSync(paths.google,'utf8')).not.toContain(web.client_secret);
  expect(statSync(paths.google).mode & 0o777).toBe(0o600);
  expect(readGoogleClient(paths,box)).toEqual(google);
  expect(() => parseGoogleWebClient({ installed:web })).toThrow();
  expect(() => parseGoogleWebClient({web:{...web,redirect_uris:['http://localhost:5173/']}})).toThrow();
});
it('accepts the public domain callback URI when cloud domain access is enabled', () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_DOMAIN_ACCESS', '1');
  try {
    const web = {
      client_id: '123-example.apps.googleusercontent.com',
      client_secret: 'synthetic-client-secret',
      redirect_uris: ['https://stonehousedesk.cn/v1/mail/oauth/google/callback'],
    };
    expect(parseGoogleWebClient({ web })).toEqual({
      clientId: web.client_id,
      clientSecret: web.client_secret,
    });
    expect(() => parseGoogleWebClient({ web: { ...web, redirect_uris: ['https://evil.example/callback'] } })).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});
it('only generates a new Keychain master on a fresh installation', () => {
  const paths = mailPaths(dir);
  mkdirSync(paths.directory,{recursive:true});
  let entry:string|null = null;
  const store = { read:() => entry, add:(s:string) => {entry ??= s;} };
  const first=loadMasterKey(paths,store);
  expect(first.length).toBe(32);
  expect(loadMasterKey(paths,store)).toEqual(first);
  writeFileSync(paths.database,'existing private data');
  entry=null;
  expect(() => loadMasterKey(paths,store)).toThrow(/钥匙串/);
  expect(entry).toBeNull();
});
