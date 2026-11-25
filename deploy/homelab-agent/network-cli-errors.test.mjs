import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const marker = 'PRIVATE-FIXTURE';

function runCli(cli, args, input) {
  const script = fileURLToPath(new URL(cli, import.meta.url));
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', input, timeout: 5_000, env: { PATH: process.env.PATH },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  const receipt = JSON.parse(result.stderr);
  assert.match(receipt.event, /\.fatal$/);
  assert.ok(receipt.code);
  assert.ok(receipt.message);
  assert.equal(result.stderr.includes('PRIVATE'), false);
}

for (const cli of ['./network-paths.mjs', './tailscale-derp.mjs']) {
  test(`${cli} omits raw input from malformed JSON diagnostics`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stone-cli-input-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = path.join(dir, 'config.json');
    fs.writeFileSync(config, '{}');
    runCli(cli, ['--config', config, '--input', '-', '--dry-run'], marker);
  });
}

test('failed synthetic tailscale command keeps child stderr local', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stone-cli-status-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'fixture-status');
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(bin, `#!/bin/sh\necho '${marker}' >&2\nexit 1\n`, { mode: 0o700 });
  fs.writeFileSync(config, JSON.stringify({ tailscaleBin: bin }));
  runCli('./tailscale-derp.mjs', ['--config', config, '--dry-run']);
});
