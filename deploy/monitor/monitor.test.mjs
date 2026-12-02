import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function syntheticDevice() {
  return { id: randomUUID(), subscription: { endpoint:'https://web.push.apple.com/'+randomUUID(),keys:{
    p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url'),
  } } };
}
test('offline restart, stale snapshot, one ordered outage/recovery, retries and permanent bounce', async () => {
  const { Monitor } = await import('./monitor.mjs');
  const folder = mkdtempSync(join(tmpdir(),'stonehouse-outage-'));
  const file = join(folder,'state.db');
  const phone = syntheticDevice(), gone = syntheticDevice(), removed = syntheticDevice();
  let snapshot = { revision:1, devices:[phone,gone,removed] };
  let healthy = true, attempts = 0, now = Date.now(), acked = [];
  const sent = [];
  const ports = {
    probe: async () => healthy,
    snapshot: async challenge => { if (!snapshot) throw Error(); return { challenge,...snapshot }; },
    expired: async id => { if (!snapshot) throw Error(); acked.push(id); },
    push: async (sub,type,topic) => {
      assert.notEqual(sub.endpoint,removed.subscription.endpoint);
      if (sub.endpoint === gone.subscription.endpoint) return { status:410 };
      if (++attempts === 1) return { status:503 };
      sent.push({ type,topic });
      return { status:201 };
    },
  };
  let app = new Monitor(file,ports);
  const tick = async () => { await app.tick(now); now += 60000; };
  try {
    await tick();
    snapshot = { revision:2, devices:[phone,gone] };
    await tick();
    snapshot = null;
    healthy = false;
    await tick(); await tick();
    assert.equal(attempts,0);
    app.close(); app = new Monitor(file,ports);
    await app.tick(now-60000); // service restart in same observation interval
    assert.equal(attempts,0);
    await tick();
    assert.equal(attempts,1);
    await tick(); await tick();
    assert.deepEqual(sent.map(x=>x.type),['outage']);
    snapshot = { revision:1, devices:[phone,gone,removed],challenge:'stale' }; // replay an obsolete in-flight response
    healthy = true;
    await tick(); await tick();
    assert.deepEqual(sent.map(x=>x.type),['outage','recovery']);
    assert.equal(new Set(sent.map(x=>x.topic)).size,2);
    assert.deepEqual(acked,[gone.id]);
    snapshot = { revision:3, devices:[gone] }; // acknowledged 410 must never be reintroduced
    await tick();
    healthy = false;
    await tick(); await tick(); await tick();
    assert.deepEqual(sent.map(x=>x.type),['outage','recovery']);
    assert.equal(acked.at(-1),gone.id);
  } finally { app.close(); rmSync(folder,{ recursive:true }); }
});

test('probe requires an unredirected bounded JSON success from the public workbench', async () => {
  const { createPorts } = await import('./transport.mjs');
  let actual;
  let response;
  const request = async (url,options) => { actual = { url,options }; return response; };
  const port = createPorts({},request);
  const encode = (status,body,type='application/json') => ({ status, body:Buffer.from(body), headers:{ 'content-type':type } });
  response = encode(200,'{"ok":true}');
  assert.equal(await port.probe(),true);
  assert.equal(actual.url,'https://stonehousedesk.cn/v1/health');
  assert.ok(actual.options.maxBytes <= 4096);
  for (const bad of [encode(302,'{"ok":true}'),encode(200,'{"ok":true}','text/html'),encode(200,'{"ok":false}'),encode(200,'<!doctype html>')]) {
    response = bad;
    assert.equal(await port.probe(),false);
  }
});

test('transport addresses only the private tunnel and Apple; encrypts the two fixed payloads and reuses the VAPID JWT', async () => {
  const { createPorts } = await import('./transport.mjs');
  const webpush = (await import('web-push')).default;
  const identity = { ...webpush.generateVAPIDKeys(),token:randomBytes(32).toString('base64url') };
  const device = syntheticDevice();
  const challenge = randomBytes(24).toString('base64url');
  let response = { status:200,body:Buffer.from(JSON.stringify({ challenge,revision:1,devices:[] })), headers:{ 'content-type':'application/json' } };
  const requests = [];
  const ports = createPorts(identity,async (url,options) => { requests.push({ url,options }); return response; });
  assert.deepEqual(await ports.snapshot(challenge),{ challenge,revision:1,devices:[] });
  assert.equal(requests[0].options.headers['x-monitor-challenge'],challenge);
  assert.equal(requests[0].url,'http://127.0.0.1:5175/v1/ops/push/devices');
  assert.equal(requests[0].options.headers.host,'localhost:5175');
  assert.equal(requests[0].options.headers.authorization,'Bearer '+identity.token);
  response = { status:429,body:Buffer.alloc(0),headers:{ 'retry-after':'120' } };
  const denied = await ports.push(device.subscription,'outage','same-outage');
  assert.equal(denied.retryMs,120000);
  await ports.push(device.subscription,'recovery','same-recovery');
  const [alarm,restored] = requests.slice(1);
  assert.equal(alarm.url,device.subscription.endpoint);
  assert.equal(alarm.options.headers.Authorization,restored.options.headers.Authorization);
  assert.equal(alarm.options.headers['Content-Encoding'],'aes128gcm');
  assert.equal(alarm.options.body.includes(Buffer.from('outage')),false);
  await assert.rejects(ports.push({ ...device.subscription,endpoint:'http://127.0.0.1/a' },'outage','id'));
  assert.equal(requests.length,3);
});

test('a newer revision from a restored SG cannot revive a registration previously removed by its owner', async () => {
  const { Monitor } = await import('./monitor.mjs');
  const phone = syntheticDevice();
  let revision = 1, devices = [phone], healthy = true, sent = 0;
  const port = { probe:async () => healthy,snapshot:async challenge => ({ challenge,revision,devices }),
    expired:async () => {},push:async () => { sent++; return { status:201 }; } };
  const monitor = new Monitor(':memory:',port);
  const t = Date.now();
  try {
    await monitor.tick(t);
    revision++; devices = [];
    await monitor.tick(t+60000);
    revision++; devices = [phone]; healthy = false;
    for (let m=2; m<5; m++) await monitor.tick(t+m*60000);
    assert.equal(sent,0);
    devices = [{ ...phone,id:randomUUID() }]; revision++;
    healthy = true; await monitor.tick(t+300000);
    healthy = false;
    for (let m=6; m<9; m++) await monitor.tick(t+m*60000);
    assert.equal(sent,1);
  } finally { monitor.close(); }
});

test('fresh startup has no spurious restoration and reads a private stable identity after process restart', async () => {
  const { spawnSync } = await import('node:child_process');
  const { readFileSync,statSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const folder = mkdtempSync(join(tmpdir(),'stonehouse-monitor-startup-'));
  const cli = (...args) => spawnSync(process.execPath,[fileURLToPath(new URL('./main.mjs', import.meta.url)),...args],{
    env:{ ...process.env,MONITOR_DATA:folder },encoding:'utf8',
  });
  try {
    assert.equal(cli('init').status,0);
    const raw = readFileSync(join(folder,'identity.json'),'utf8');
    assert.equal(statSync(join(folder,'identity.json')).mode & 0o777,0o600);
    assert.equal(cli('init').stdout,'');
    assert.equal(readFileSync(join(folder,'identity.json'),'utf8'),raw);
    const config = JSON.parse(cli('export-public').stdout);
    assert.deepEqual(Object.keys(config).sort(),['publicKey','tokenHash']);
    const { Monitor } = await import('./monitor.mjs');
    const ports = { probe:async () => true,snapshot:async () => { throw Error('offline'); } };
    const monitor = new Monitor(join(folder,'monitor.db'),ports);
    await monitor.tick(Date.now());
    monitor.close();
    const status = JSON.parse(cli('status').stdout);
    assert.equal(status.outage,0);
    assert.equal(status.pending,0);
    assert.equal(status.last_sync,0);
  } finally { rmSync(folder,{ recursive:true }); }
});

test('real HTTP transport stops at redirect, expiry and the streamed byte limit', async t => {
  const { createServer } = await import('node:http');
  const { boundedRequest } = await import('./transport.mjs');
  const hits = [];
  const server = createServer((req,res) => {
    hits.push(req.url);
    if (req.url === '/redirect') { res.writeHead(302,{ location:'/secret' }); res.end(); }
    else { res.write('a'.repeat(160)); res.end('b'.repeat(160)); }
  });
  await new Promise(done => server.listen(0,'127.0.0.1',done));
  const url = 'http://127.0.0.1:'+server.address().port;
  try {
    const response = await boundedRequest(url+'/redirect',{ maxBytes:100 });
    assert.equal(response.status,302);
    await assert.rejects(boundedRequest(url+'/oversized',{ maxBytes:200 }));
    const deadline = Date.now() + 1000;
    const connecting = boundedRequest(url+'/too-late',{ method:'POST',body:'fixture',maxBytes:4096,sendBefore:deadline });
    t.mock.method(Date,'now',() => deadline);
    assert.equal((await connecting).status,0);
    t.mock.restoreAll();
    assert.deepEqual(hits,['/redirect','/oversized']);
  } finally { await new Promise(done => server.close(done)); }
});

test('fresh low or equal revisions reconcile after SG rollback and stale snapshots never update readiness', async () => {
  const { Monitor } = await import('./monitor.mjs');
  const lost = syntheticDevice(), revoked = syntheticDevice(), restored = syntheticDevice(), current = syntheticDevice();
  let revision = 12, devices = [lost,revoked], stale = false;
  const port = { probe:async () => true,snapshot:async challenge => ({ challenge:stale ? 'replay' : challenge, revision,devices }),
    expired:async () => {} };
  const monitor = new Monitor(':memory:',port);
  const t = Date.now();
  try {
    assert.equal(monitor.status(t).sync,'never');
    await monitor.tick(t);
    devices = [lost]; revision++;
    await monitor.tick(t+60000);
    devices = [restored,revoked]; revision = 5;
    await monitor.tick(t+120000);
    assert.equal(monitor.status(t+120000).revision,5);
    const ids = () => monitor.db.prepare('SELECT id FROM devices').all().map(d => d.id);
    assert.deepEqual(ids(),[restored.id]);
    devices = [current]; // identical revision, different authoritative restored snapshot
    await monitor.tick(t+180000);
    assert.deepEqual(ids(),[current.id]);
    devices = []; revision++; stale = true;
    await monitor.tick(t+240000);
    assert.deepEqual(ids(),[current.id]);
    assert.equal(monitor.status(t+240000).sync,'stale');
    stale = false;
    await monitor.tick(t+300000);
    assert.equal(monitor.status(t+300000).sync,'fresh');
    assert.equal(monitor.status(t+300000).registered,false);
  } finally { monitor.close(); }
});

test('retries reuse the same incident topic and recovery waits strictly behind an unacknowledged outage', async () => {
  const { Monitor } = await import('./monitor.mjs');
  const phone = syntheticDevice();
  let healthy = true;
  const events = [];
  const pushLog = [];
  const responses = [
    { status: 503, retryMs: 0 },
    { status: 429, retryMs: 120000 },
    { status: 201, retryMs: 0, serverDate: 'Sat, 21 Nov 2026 16:00:00 GMT', apnsId: 'apns-outage-1' },
    { status: 201, retryMs: 0, serverDate: 'Sat, 21 Nov 2026 16:01:00 GMT', apnsId: 'apns-recovery-1' },
  ];
  const ports = {
    probe: async () => healthy,
    snapshot: async challenge => ({ challenge, revision: 1, devices: [phone] }),
    expired: async () => { throw new Error('unexpected expiry'); },
    push: async (_sub, type, topic) => {
      const next = responses.shift();
      pushLog.push({ type, topic, status: next.status });
      return next;
    },
    onEvent: e => events.push(e),
  };
  const monitor = new Monitor(':memory:', ports);
  let now = Date.UTC(2026, 10, 21, 15, 50, 0);
  const tick = async () => { await monitor.tick(now); now += 60000; };
  try {
    await tick(); // healthy baseline
    healthy = false;
    await tick(); // failure 1
    await tick(); // failure 2
    assert.equal(pushLog.length, 0);
    await tick(); // failure 3 -> opens outage, attempt 1 gets 503 (due +60s)
    assert.equal(pushLog.length, 1);
    assert.equal(pushLog[0].type, 'outage');
    assert.equal(pushLog[0].status, 503);
    const incident = pushLog[0].topic.slice('outage-'.length);
    assert.ok(incident.length > 0);
    await tick(); // failure 4 (sustained outage) -> retries same outage topic, gets 429 Retry-After 120s
    assert.equal(pushLog.length, 2);
    assert.equal(pushLog[1].topic, 'outage-' + incident);
    assert.equal(pushLog[1].status, 429);
    healthy = true;
    await tick(); // recovery happens while outage is still waiting on Retry-After -> MUST NOT send recovery yet
    assert.equal(pushLog.length, 2);
    assert.equal(monitor.status(now - 60000).outage, 0);
    assert.equal(monitor.status(now - 60000).pending, 2);
    await tick(); // due reached -> sends outage attempt 3 -> HTTP 201
    assert.equal(pushLog.length, 3);
    assert.equal(pushLog[2].type, 'outage');
    assert.equal(pushLog[2].topic, 'outage-' + incident);
    assert.equal(pushLog[2].status, 201);
    await tick(); // now outage is cleared -> sends recovery with exact same incident ID -> HTTP 201
    assert.equal(pushLog.length, 4);
    assert.equal(pushLog[3].type, 'recovery');
    assert.equal(pushLog[3].topic, 'recovery-' + incident);
    assert.equal(pushLog[3].status, 201);
    assert.equal(monitor.status(now - 60000).pending, 0);
    const opened = events.filter(e => e.event === 'outage_opened');
    const recovered = events.filter(e => e.event === 'incident_recovered');
    assert.equal(opened.length, 1);
    assert.equal(recovered.length, 1);
    assert.equal(opened[0].incident, incident);
    assert.equal(recovered[0].incident, incident);
    const acceptedDeliveries = events.filter(e => e.event === 'delivery' && e.outcome === 'accepted');
    assert.deepEqual(acceptedDeliveries.map(d => [d.type, d.apnsId]), [
      ['outage', 'apns-outage-1'],
      ['recovery', 'apns-recovery-1'],
    ]);
  } finally { monitor.close(); }
});

test('both 404 and 410 permanent bounces revoke devices, cancel recovery, notify SG, and block reintroduction', async () => {
  const { Monitor } = await import('./monitor.mjs');
  const bounce404 = syntheticDevice(), bounce410 = syntheticDevice(), okPhone = syntheticDevice();
  let healthy = true;
  const acked = [];
  const delivered = [];
  const ports = {
    probe: async () => healthy,
    snapshot: async challenge => ({ challenge, revision: 1, devices: [bounce404, bounce410, okPhone] }),
    expired: async id => { acked.push(id); },
    push: async (sub, type, topic) => {
      if (sub.endpoint === bounce404.subscription.endpoint) return { status: 404 };
      if (sub.endpoint === bounce410.subscription.endpoint) return { status: 410 };
      delivered.push({ type, topic });
      return { status: 201 };
    },
  };
  const monitor = new Monitor(':memory:', ports);
  let now = Date.UTC(2026, 10, 21, 16, 0, 0);
  const tick = async () => { await monitor.tick(now); now += 60000; };
  try {
    await tick();
    healthy = false;
    await tick(); await tick(); await tick();
    assert.deepEqual(new Set(acked), new Set([bounce404.id, bounce410.id]));
    assert.deepEqual(monitor.db.prepare('SELECT id FROM devices').all().map(d => d.id), [okPhone.id]);
    healthy = true;
    await tick(); // recovery should only go to okPhone; SG snapshot still has bounced devices, which stay revoked
    assert.deepEqual(delivered.map(d => d.type), ['outage', 'recovery']);
    assert.equal(
      delivered[0].topic.slice('outage-'.length),
      delivered[1].topic.slice('recovery-'.length),
    );
    assert.deepEqual(monitor.db.prepare('SELECT id FROM devices').all().map(d => d.id), [okPhone.id]);
  } finally { monitor.close(); }
});

test('isolated synthetic drill guards live pushes, preserves production monitor.db, and emits sanitized paired receipts', async () => {
  const { spawnSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const webpush = (await import('web-push')).default;
  const { Monitor } = await import('./monitor.mjs');
  const { parseDrillArgs, runDrill } = await import('./drill.mjs');

  // 1. CLI --dry-run --offline runs completely isolated without identity.json or network
  const mainPath = fileURLToPath(new URL('./main.mjs', import.meta.url));
  const dryRun = spawnSync(process.execPath, [mainPath, 'drill', '--dry-run', '--offline'], { encoding: 'utf8' });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dryReport = JSON.parse(dryRun.stdout);
  assert.equal(dryReport.mode, 'dry-run');
  assert.equal(dryReport.trigger, 'synthetic');
  assert.equal(dryReport.evidenceLevel, 'simulated-delivery');
  assert.equal(dryReport.productionStateUntouched, true);
  assert.deepEqual(dryReport.checks, {
    threeConsecutiveFailuresOpenedOutage: true,
    sustainedFailureDidNotDuplicate: true,
    firstSuccessTriggeredRecovery: true,
    incidentIdConsistent: true,
    outageDeliveredBeforeRecovery: true,
    allDeliveriesAccepted: true,
  });
  assert.equal(dryReport.deliveries.length, 2);
  assert.match(dryReport.deliveries[0].probeAtBeijing, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \+08:00$/);
  assert.equal(dryRun.stdout.includes('https://web.push.apple.com/'), false);
  assert.equal(dryRun.stdout.includes('p256dh'), false);
  assert.equal(dryRun.stdout.includes('privateKey'), false);

  // 2. Live push without explicit authorization phrase is rejected immediately
  const blocked = spawnSync(process.execPath, [mainPath, 'drill', '--live'], { encoding: 'utf8' });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /--confirm-live-push=AUTHORIZED/);
  assert.throws(() => parseDrillArgs(['--live', '--offline']), /cannot be combined/);
  assert.throws(() => parseDrillArgs(['--unknown-flag']), /unknown drill option/);

  // 3. Controlled live drill against mocked tunnel + mocked Apple push leaves production monitor.db byte-identical
  const folder = mkdtempSync(join(tmpdir(), 'stonehouse-drill-'));
  const prodDbPath = join(folder, 'monitor.db');
  const phoneA = syntheticDevice();
  const phoneB = syntheticDevice();
  const identity = { ...webpush.generateVAPIDKeys(), token: randomBytes(32).toString('base64url') };
  try {
    const prodMonitor = new Monitor(prodDbPath, {
      probe: async () => true,
      snapshot: async challenge => ({ challenge, revision: 7, devices: [phoneA, phoneB] }),
      expired: async () => {},
      push: async () => { throw new Error('production push must not fire'); },
    });
    await prodMonitor.tick(Date.now() - 120000);
    prodMonitor.close();
    const beforeBytes = readFileSync(prodDbPath);

    const pushCalls = [];
    const expiredCalls = [];
    const mockedPorts = {
      snapshot: async challenge => ({ challenge, revision: 7, devices: [phoneA, phoneB] }),
      expired: async id => { expiredCalls.push(id); },
      push: async (sub, type, topic) => {
        pushCalls.push({ endpoint: sub.endpoint, type, topic });
        const now = Date.now();
        return {
          status: 201,
          retryMs: 0,
          sentAt: now,
          receivedAt: now,
          serverDate: 'Sat, 21 Nov 2026 16:05:00 GMT',
          apnsId: `apns-${type}-ok`,
        };
      },
    };

    // Read-only inventory
    const inventory = await runDrill({
      listDevices: true,
      databasePath: prodDbPath,
      identity,
      ports: mockedPorts,
    });
    assert.equal(inventory.mode, 'list-devices');
    assert.equal(inventory.snapshot.totalDevices, 2);
    assert.deepEqual(inventory.snapshot.devices.map(d => d.id), [phoneA.id, phoneB.id]);
    assert.equal(pushCalls.length, 0);
    assert.equal(JSON.stringify(inventory).includes(phoneA.subscription.endpoint), false);

    // Ambiguous multi-device live drill without --device-id or --all-devices is rejected
    await assert.rejects(
      runDrill({ mode: 'live', confirmLivePush: 'AUTHORIZED', databasePath: prodDbPath, identity, ports: mockedPorts }),
      /multiple devices registered/,
    );
    assert.equal(pushCalls.length, 0);

    // Targeted live drill for phoneA only
    const waits = [];
    const liveReport = await runDrill({
      mode: 'live',
      confirmLivePush: 'AUTHORIZED',
      deviceId: phoneA.id,
      recoveryDelayMs: 15000,
      databasePath: prodDbPath,
      identity,
      ports: mockedPorts,
      wait: async ms => { waits.push(ms); },
    });
    assert.deepEqual(waits, [15000]);
    assert.equal(liveReport.mode, 'live');
    assert.equal(liveReport.evidenceLevel, 'apple-accepted-awaiting-iphone-check');
    assert.equal(liveReport.baselineStatus.devices, 2);
    assert.deepEqual(liveReport.snapshot.selectedDeviceIds, [phoneA.id]);
    assert.equal(pushCalls.length, 2);
    assert.equal(pushCalls[0].endpoint, phoneA.subscription.endpoint);
    assert.equal(pushCalls[1].endpoint, phoneA.subscription.endpoint);
    assert.deepEqual(liveReport.deliveries.map(d => [d.type, d.appleHttpStatus, d.apnsId, d.simulated]), [
      ['outage', 201, 'apns-outage-ok', false],
      ['recovery', 201, 'apns-recovery-ok', false],
    ]);
    assert.equal(liveReport.deliveries[0].incident, liveReport.incident);
    assert.equal(liveReport.deliveries[1].incident, liveReport.incident);
    assert.equal(liveReport.checks.allDeliveriesAccepted, true);
    assert.equal(liveReport.checks.outageDeliveredBeforeRecovery, true);
    assert.equal(JSON.stringify(liveReport).includes(phoneA.subscription.endpoint), false);
    assert.equal(JSON.stringify(liveReport).includes(identity.privateKey), false);

    // 410 bounce during drill must NOT mutate SG by default
    const bounceReport = await runDrill({
      mode: 'dry-run',
      deviceId: phoneA.id,
      databasePath: prodDbPath,
      identity,
      ports: mockedPorts,
      dryRunPush: async () => ({ status: 410, retryMs: 0, sentAt: Date.now(), receivedAt: Date.now() }),
    });
    assert.equal(bounceReport.checks.allDeliveriesAccepted, false);
    assert.deepEqual(bounceReport.expirySideEffects.skippedExpiredIds, [phoneA.id]);
    assert.deepEqual(expiredCalls, []);

    // Verify production monitor.db remained byte-for-byte untouched
    assert.deepEqual(readFileSync(prodDbPath), beforeBytes);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('assistant delivery survives a lost tunnel receipt and relay restart with one encrypted Apple submission', async () => {
  const { AssistantRelay } = await import('./assistant-relay.mjs');
  const { createPorts } = await import('./transport.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const webpush = (await import('web-push')).default;
  const identity = { ...webpush.generateVAPIDKeys(), token: randomBytes(32).toString('base64url') };
  const phone = syntheticDevice();
  const job = { id: 'ac'.repeat(16), taskId: 'tsk_test', message: '原待办的成果已修订。', subscription: phone.subscription };
  const folder = mkdtempSync(join(tmpdir(), 'assistant-relay-'));
  let db = new DatabaseSync(join(folder,'monitor.db'));
  let lease = randomUUID(), failAck = true;
  const pushes = [], receipts = [];
  const json = body => ({ status:200, body:Buffer.from(JSON.stringify(body)), headers:{ 'content-type':'application/json' } });
  const ports = createPorts(identity, async (url, options) => {
    if (url === phone.subscription.endpoint) {
      pushes.push(options);
      return { status:201, body:Buffer.alloc(0), headers:{} };
    }
    assert.equal(options.headers.host, 'localhost:5175');
    assert.equal(options.headers.authorization, 'Bearer ' + identity.token);
    const body = JSON.parse(options.body);
    if (url === 'http://127.0.0.1:5175/v1/ops/push/assistant-claim') {
      assert.equal(body.protocol,2);
      return json({ challenge:body.challenge, deliveries:[{ ...job,lease }] });
    }
    assert.equal(url, 'http://127.0.0.1:5175/v1/ops/push/assistant-receipt');
    receipts.push(body);
    if (failAck) throw new Error('tunnel down');
    return json({ ok:true });
  });
  try {
    await new AssistantRelay(db,ports).tick();
    db.close();
    db = new DatabaseSync(join(folder,'monitor.db'));
    const firstLease = lease;
    lease = randomUUID();
    failAck = false;
    await new AssistantRelay(db,ports).tick();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].headers.Topic, job.id);
    assert.equal(pushes[0].headers['Content-Encoding'], 'aes128gcm');
    assert.equal(pushes[0].body.includes(Buffer.from(job.taskId)), false);
    assert.equal(pushes[0].body.includes(Buffer.from(job.message)), false);
    assert.deepEqual(receipts.map(r => [r.id, r.lease, r.status]), [[job.id,firstLease,201],[job.id,lease,201]]);
    assert.equal(receipts[1].acceptedAt, receipts[0].acceptedAt);
    await assert.rejects(ports.assistantPush({ ...job, taskId:'../login' }));
    await assert.rejects(ports.assistantPush({ ...job, target:'housebot' }));
    await assert.rejects(ports.assistantPush({ ...job, taskId:undefined }));
    const board = { id:'de'.repeat(16),target:'housebot',message:'夜间的更新已整理好，打开 HouseBot 查看。',subscription:phone.subscription };
    assert.equal((await ports.assistantPush(board)).status,201);
    assert.equal(pushes[1].headers.Topic,board.id);
    assert.equal(pushes[1].headers.TTL,3600);
    const finalMinute = { ...board,sendBefore:Date.now()+15_000 };
    assert.equal((await ports.assistantPush(finalMinute)).status,201);
    assert.ok(pushes[2].headers.TTL <= 15 && pushes[2].headers.TTL >= 0);
    assert.equal((await ports.assistantPush({ ...board,sendBefore:Date.now()-1 })).status,0);
    assert.equal(pushes.length,3);
    assert.equal((await ports.assistantPush({ ...job,immediateOnly:true,sendBefore:Date.now()+60_000 })).status,201);
    assert.equal(pushes[3].headers.TTL,0); // An offline phone never replays an old urgent alert.
    assert.equal((await ports.assistantPush({ ...job,immediateOnly:true,sendBefore:Date.now()-1 })).status,0);
    assert.equal(pushes.length,4);
    await assert.rejects(ports.assistantPush({ ...job,immediateOnly:true }));
    assert.equal(pushes.length,4);
  } finally { db.close(); rmSync(folder, { recursive:true }); }
});
