import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { receiver } from './windows-receiver.mjs';

test('only paired hardware snapshots with a confirmed upstream receipt succeed', async t => {
  let paired = false;
  let forwarded;
  let accepted = 1;
  const server = receiver('127.0.0.1', async () => paired, async payload => {
    forwarded = payload; return { status: 200, accepted };
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = async body => (await fetch('http://127.0.0.1:' + server.address().port + '/windows/metrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status;
  assert.equal(await post({ cpuPercent: 10 }), 403);
  paired = true;
  for (const bad of [{}, { device: 'other' }, { at: 'yesterday' }, { memUsedGb: 4 }, { cpuPercent: 101 }]) {
    assert.equal(await post(bad), 400);
  }
  assert.equal(forwarded, undefined);
  assert.equal(await post({ cpuPercent: 0, memTotalGb: 32, memUsedGb: 8 }), 204);
  assert.equal(forwarded.device.key, 'windows-desktop');
  assert.equal(forwarded.cpuPercent, 0);
  accepted = 0;
  assert.equal(await post({ cpuPercent: 1 }), 502);
});
