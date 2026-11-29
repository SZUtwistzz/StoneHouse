import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, realpath, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { launchAgent } from './startup.mjs';
import { selectFolder, scanFolder, deliverCycle, validateOrigin } from './watch.mjs';

const sum = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'assistant-course-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, '实验');
  await mkdir(project);
  const folder = await selectFolder(project);
  return {
    root,
    project,
    config: { folder, grantId: 'fg_test', salt: 'a'.repeat(64), origin: 'http://localhost:5175' },
  };
}

test('只登记指定目录内普通材料，拒绝软硬链接、私有存储与改名的凭据', async (t) => {
  const { root, project, config } = await fixture(t);
  await writeFile(join(project, 'paper.md'), '课程材料');
  await writeFile(join(root, 'outside.txt'), 'outside');
  await symlink(join(root, 'outside.txt'), join(project, 'link.txt'));
  await link(join(root, 'outside.txt'), join(project, 'hard.txt'));
  await mkdir(join(project, '.git'));
  await writeFile(join(project, '.git', 'hidden.txt'), 'hidden');
  await mkdir(join(project, '聊天记录'));
  await writeFile(join(project, '聊天记录', '摘录.txt'), 'hidden');
  await writeFile(join(project, 'assignment.txt'), '-----BEGIN PRIVATE KEY-----');
  await writeFile(join(project, 'renamed.txt'), 'Message-ID: synthetic-id');
  const manifest = await scanFolder(config);
  assert.deepEqual(
    manifest.map((x) => x.name),
    ['paper.md'],
  );
  assert.equal(manifest[0].sha256, sum('课程材料'));
  assert.equal(JSON.stringify(manifest).includes(root), false);
  await assert.rejects(selectFolder(homedir()));
  await assert.rejects(selectFolder(join(project, '.git')));
  assert.throws(() => validateOrigin('https://elsewhere.example.com'));
  assert.throws(() => validateOrigin('http://localhost:5175@remote.example'));
});

test('设备离线后重新获取请求和最新目录，版本不符的原件不会上传', async (t) => {
  const { project, config } = await fixture(t);
  const file = join(project, 'notes.md');
  await writeFile(file, 'v1');
  const sent = [];
  let offline = true;
  let revision = 0;
  let pending = [];
  const rpc = async (route, body) => {
    if (offline) throw new Error('offline');
    if (route === 'pending') return { grantId: config.grantId, revision, requests: pending };
    if (route === 'inventory') {
      sent.push({ route, ...body });
      revision++;
      return { revision };
    }
    if (route === 'snapshot') {
      sent.push({ route, ...body });
      pending = [];
      return { snapshotId: 's1' };
    }
    throw new Error(route);
  };
  await assert.rejects(deliverCycle(config, rpc));
  offline = false;
  await deliverCycle(config, rpc);
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent).includes('v1'), false);
  const key = sent[0].files[0].key;
  pending = [{ id: 'first', key, sha256: sum('v1') }];
  await writeFile(file, 'v2');
  await deliverCycle(config, rpc);
  assert.equal(sent.filter((x) => x.route === 'snapshot').length, 0);
  pending = [{ id: 'next', key, sha256: sum('v2') }];
  await deliverCycle(config, rpc);
  assert.equal(sent.at(-1).route, 'snapshot');
  assert.equal(Buffer.from(sent.at(-1).data, 'base64').toString(), 'v2');
});

test('选定目录被替换时停止交接，不能自动跟随同路径的新目录', async (t) => {
  const { root, project, config } = await fixture(t);
  await rename(project, join(root, 'old'));
  await mkdir(project);
  await writeFile(join(project, 'paper.md'), 'different');
  await assert.rejects(scanFolder(config));
});

test('登录启动命令只包含本机 Node、脚本与授权标识并正确转义路径', () => {
  const { xml } = launchAgent(
    'fg_' + 'a'.repeat(26),
    '/Applications/Node & Tools/node',
    '/Users/example/课程 & 项目/watch.mjs',
  );
  assert.ok(xml.includes('课程 &amp; 项目/watch.mjs'));
  assert.ok(xml.includes('<string>watch</string>'));
  assert.ok(!xml.includes('shi_'));
});
