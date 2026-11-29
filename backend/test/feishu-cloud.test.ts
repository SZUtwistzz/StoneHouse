import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SecretBox } from '../src/platform/crypto.js';
import { cloudChatDatabase, importFeishuClient, loadFeishuClient } from '../src/platform/feishu-cloud.js';

let temp: string;
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'sh-chat-cloud-')));
});
afterEach(() => rmSync(temp, { force: true, recursive: true }));
const callbackUrl = 'https://example.test/v1/chat/oauth/feishu/callback';
const secrets = new SecretBox(Buffer.alloc(32, 4));
it('imports only bounded scopes and the installed callback, and atomically replaces encrypted config', () => {
  const path = join(temp, 'feishu-client.enc');
  const incoming = {
    appId: 'cli_fixture',
    appSecret: 'fixture-only-secret',
    scopes: ['offline_access', 'im:message:readonly'],
  };
  importFeishuClient(path, secrets, JSON.stringify(incoming), callbackUrl);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, 'utf8')).not.toContain(incoming.appSecret);
  expect(loadFeishuClient(path, secrets, callbackUrl)).toEqual({ ...incoming, callbackUrl });
  const newOrigin = 'http://localhost:5175/v1/chat/oauth/feishu/callback';
  expect(loadFeishuClient(path, secrets, newOrigin)).toEqual({ ...incoming, callbackUrl: newOrigin });
  // Older installations sealed the original callback alongside the client credentials.
  writeFileSync(path, secrets.seal(JSON.stringify({ ...incoming, callbackUrl })));
  expect(loadFeishuClient(path, secrets, newOrigin)).toEqual({ ...incoming, callbackUrl: newOrigin });
  for (const bad of [{ callbackUrl: 'https://foreign.test/' }, { scopes: ['im:message:send_as_bot'] }]) {
    expect(() => importFeishuClient(path, secrets, JSON.stringify({ ...incoming, ...bad }), callbackUrl)).toThrow();
    expect(loadFeishuClient(path, secrets, callbackUrl)?.scopes).toEqual(incoming.scopes);
  }
});
function fixture() {
  const sys = join(temp, 'sys');
  const chat = join(temp, 'chat');
  mkdirSync(chat);
  const mountInfo = join(temp, 'mountinfo');
  writeFileSync(
    mountInfo,
    '1 0 0:1 / / ro - overlay overlay ro\n4 1 0:27 / /sys ro - sysfs sysfs ro\n2 1 253:0 /data /data rw - ext4 /dev/mapper/mail rw\n3 1 253:1 /data /chat rw - ext4 /dev/mapper/stone-house-chat rw\n',
  );
  const bootId = '7cb77f78-6f4c-43b1-9106-eab19082eb71';
  const boot = join(temp, 'boot');
  writeFileSync(boot, bootId);
  const uuid = 'CRYPT-LUKS2-0123456789abcdef0123456789abcdef-stone-house-chat';
  const disk = join(sys, 'devices/pci/virtio/block/vdb'),
    mapper = join(sys, 'devices/virtual/block/dm-1');
  mkdirSync(join(sys, 'dev/block'), { recursive: true });
  mkdirSync(join(disk, 'slaves'), { recursive: true });
  mkdirSync(join(disk, 'device'));
  writeFileSync(join(disk, 'dev'), '252:16');
  writeFileSync(join(disk, 'uevent'), 'DEVTYPE=disk\n');
  mkdirSync(join(mapper, 'slaves'), { recursive: true });
  symlinkSync(disk, join(mapper, 'slaves/vdb'));
  mkdirSync(join(mapper, 'dm'));
  writeFileSync(join(mapper, 'dm/name'), 'stone-house-chat');
  writeFileSync(join(mapper, 'dm/uuid'), uuid);
  writeFileSync(join(mapper, 'dm/suspended'), '0');
  writeFileSync(join(mapper, 'ro'), '0');
  symlinkSync(mapper, join(sys, 'dev/block/253:1'));
  const proof = {
    bootId,
    chatDevice: '253:1',
    mailDevice: '253:0',
    chatUuid: uuid,
    chatDisk: '252:16',
    excludedDisks: ['252:0'],
  };
  const paths = { sys, mountInfo, boot, chat };
  return { paths, proof, mapper, disk };
}
it('permits a live independent LUKS2 data bind and rejects same-disk, suspended or stale evidence', () => {
  const { paths, proof, mapper } = fixture();
  const check = (overrides = {}) => cloudChatDatabase(JSON.stringify({ ...proof, ...overrides }), paths);
  expect(check()).toBe(join(paths.chat, 'chat.db'));
  for (const overrides of [
    { excludedDisks: ['252:16'] },
    { bootId: 'previous-boot' },
    { mailDevice: '253:3' },
    { chatDisk: '7:0' },
  ])
    expect(check(overrides)).toBeUndefined();
  writeFileSync(join(mapper, 'dm/suspended'), '1');
  expect(check()).toBeUndefined();
  writeFileSync(join(mapper, 'dm/suspended'), '0');
  writeFileSync(join(mapper, 'dm/uuid'), 'CRYPT-LUKS1-wrong');
  expect(check()).toBeUndefined();
});
it('fails closed for missing mounts, proof, or a database symlink before any file is created', () => {
  const { paths, proof } = fixture();
  expect(cloudChatDatabase(undefined, paths)).toBeUndefined();
  symlinkSync(join(temp, 'mail.db'), join(paths.chat, 'chat.db'));
  expect(cloudChatDatabase(JSON.stringify(proof), paths)).toBeUndefined();
  rmSync(join(paths.chat, 'chat.db'));
  writeFileSync(paths.mountInfo, '1 0 0:1 / / rw - overlay overlay rw\n');
  expect(cloudChatDatabase(JSON.stringify(proof), paths)).toBeUndefined();
});
it('resolves partitions to their hardware disk and refuses a loopback or a multi-device mapper', () => {
  const { paths, proof, mapper, disk } = fixture();
  const entry = join(mapper, 'slaves/vdb');
  rmSync(entry);
  const partition = join(disk, 'vdb1');
  mkdirSync(partition);
  writeFileSync(join(partition, 'partition'), '1');
  symlinkSync(partition, join(mapper, 'slaves/vdb1'));
  const probe = () => cloudChatDatabase(JSON.stringify(proof), paths);
  expect(probe()).toBe(join(paths.chat, 'chat.db'));
  const loop = join(paths.sys, 'devices/virtual/block/loop0');
  mkdirSync(loop, { recursive: true });
  symlinkSync(loop, join(mapper, 'slaves/loop0'));
  expect(probe()).toBeUndefined();
  rmSync(join(mapper, 'slaves/vdb1'));
  expect(probe()).toBeUndefined();
});
it('refuses a masked sysfs or a read-only chat bind', () => {
  const { paths, proof } = fixture();
  const original = readFileSync(paths.mountInfo, 'utf8');
  const probe = () => cloudChatDatabase(JSON.stringify(proof), paths);
  writeFileSync(paths.mountInfo, original.replace(' - sysfs sysfs ro', ' - tmpfs tmpfs ro'));
  expect(probe()).toBeUndefined();
  writeFileSync(paths.mountInfo, original.replace('/data /chat rw', '/data /chat ro'));
  expect(probe()).toBeUndefined();
});

it('lets a primary-only worker verify the same independent read-only journal mount', () => {
  const { paths, proof } = fixture();
  const original = readFileSync(paths.mountInfo, 'utf8');
  const probe = () => cloudChatDatabase(JSON.stringify(proof), paths, 'read-only');
  writeFileSync(paths.mountInfo, original.replace('/data /chat rw', '/data /chat ro'));
  expect(probe()).toBe(join(paths.chat, 'chat.db'));
  expect(cloudChatDatabase(JSON.stringify(proof), paths)).toBeUndefined();
  writeFileSync(paths.mountInfo, original.replace('253:1 /data /chat rw', '253:0 /data /chat ro'));
  expect(probe()).toBeUndefined();
});
