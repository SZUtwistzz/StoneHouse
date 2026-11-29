import { createECDH, createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import webpush from 'web-push';
import { Monitor, readStatus } from './monitor.mjs';
import { createPorts } from './transport.mjs';
import { AssistantRelay } from './assistant-relay.mjs';
import { formatBeijingTime, parseDrillArgs, runDrill } from './drill.mjs';

process.umask(0o077);
const directory = process.env.MONITOR_DATA || '/data';
const identityFile = join(directory,'identity.json');
const database = join(directory,'monitor.db');

function identity(init = false) {
  if (init && !existsSync(identityFile)) {
    if (existsSync(database)) throw Error('existing state requires original identity');
    const fresh = { ...webpush.generateVAPIDKeys(),token:randomBytes(32).toString('base64url') };
    const temporary = identityFile+'.'+randomBytes(12).toString('hex');
    const fd = openSync(temporary,'wx',0o600);
    try {
      writeFileSync(fd,JSON.stringify(fresh));
      fsyncSync(fd);
      try { linkSync(temporary,identityFile); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const parent = openSync(directory,'r');
      try { fsyncSync(parent); } finally { closeSync(parent); }
    } finally { closeSync(fd); unlinkSync(temporary); }
  }
  const value = JSON.parse(readFileSync(identityFile,'utf8'));
  const privateKey = Buffer.from(value.privateKey,'base64url');
  const curve = createECDH('prime256v1');
  curve.setPrivateKey(privateKey);
  if (curve.getPublicKey().toString('base64url') !== value.publicKey || !/^[A-Za-z0-9_-]{43}$/.test(value.token)) throw Error('identity invalid');
  return value;
}

async function run() {
  const command = process.argv[2] || 'run';
  if (command === 'init') { identity(true); return; }
  if (command === 'export-public') {
    const keys = identity();
    process.stdout.write(JSON.stringify({ publicKey:keys.publicKey,tokenHash:createHash('sha256').update(keys.token).digest('base64url') }));
    return;
  }
  if (command === 'status' || command === 'verify') {
    const db = new DatabaseSync(database,{ readOnly:true });
    try {
      const status = readStatus(db);
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='assistant_push_receipts'").get()) {
        status.assistant = db.prepare(`SELECT COUNT(*) AS appleAccepted, MAX(received_at) AS lastAppleAcceptedAt
          FROM assistant_push_receipts WHERE status BETWEEN 200 AND 299`).get();
      }
      if (command === 'verify') {
        const since = Number(process.argv[3]);
        if (!Number.isSafeInteger(since) || status.last_check < since ||
            !status.probeFresh || status.sync !== 'fresh' || status.failures !== 0) {
          process.exitCode = 1;
          return;
        }
      }
      console.log(JSON.stringify(status));
    } finally { db.close(); }
    return;
  }
  if (command === 'drill') {
    let options;
    try {
      options = parseDrillArgs(process.argv.slice(3));
    } catch (err) {
      console.error(err.message);
      process.exitCode = 2;
      return;
    }
    let keys = null;
    if (options.offline) {
      keys = existsSync(identityFile)
        ? identity()
        : { ...webpush.generateVAPIDKeys(), token: randomBytes(32).toString('base64url') };
    } else {
      keys = identity();
    }
    const ports = options.offline ? null : createPorts(keys);
    const report = await runDrill({
      ...options,
      databasePath: database,
      identity: keys,
      ports,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.mode !== 'list-devices' && !report.checks.allDeliveriesAccepted) {
      process.exitCode = 1;
    }
    return;
  }
  if (command !== 'run') throw Error('unknown command');
  const ports = {
    ...createPorts(identity()),
    onEvent(event) {
      if (event.event === 'outage_opened' || event.event === 'incident_recovered') {
        console.log(JSON.stringify({
          event: event.event,
          trigger: 'natural',
          incident: event.incident,
          failures: event.failures,
          probeAt: new Date(event.probeAt).toISOString(),
          probeAtBeijing: formatBeijingTime(event.probeAt),
        }));
      } else if (event.event === 'delivery') {
        console.log(JSON.stringify({
          event: 'delivery',
          trigger: 'natural',
          deviceId: event.deviceId,
          type: event.type,
          incident: event.incident,
          topic: event.topic,
          attempt: event.attempt,
          appleHttpStatus: event.status,
          outcome: event.outcome,
          appleSentAt: new Date(event.sentAt).toISOString(),
          appleSentAtBeijing: formatBeijingTime(event.sentAt),
          appleReceivedAt: new Date(event.receivedAt).toISOString(),
          appleReceivedAtBeijing: formatBeijingTime(event.receivedAt),
          appleDateHeader: event.serverDate,
          apnsId: event.apnsId,
        }));
      }
    },
  };
  const monitor = new Monitor(database, ports);
  const relay = new AssistantRelay(monitor.db, ports);
  const stop = new AbortController();
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => stop.abort());
  const pause = ms => sleep(ms,undefined,{ signal:stop.signal }).catch(e => { if (e.name !== 'AbortError') throw e; });
  // Relay short batches independently. A busy assistant or unavailable SG tunnel cannot delay outage probes.
  const deliver = async () => {
    let failures = 0;
    while (!stop.signal.aborted) {
      let delay = 3000;
      try {
        const count = await relay.tick();
        failures = 0;
        if (count === 8) delay = 1;
      } catch {
        failures++;
        delay = Math.min(60_000, 3000 * 2 ** Math.min(failures,5));
      }
      await pause(delay);
    }
  };
  const delivery = deliver();
  try {
    while (!stop.signal.aborted) {
      const start = Date.now();
      const previous = monitor.status();
      await monitor.tick(start);
      const current = monitor.status();
      if (previous.outage !== current.outage) console.log(current.outage ? 'public health unavailable' : 'public health recovered');
      const delay = Math.max(1,Math.min(60000,current.last_check+60000-Date.now()));
      await pause(delay);
    }
  } finally { stop.abort(); await delivery; monitor.close(); }
}

run().catch(() => { console.error('Outage monitor could not complete the operation. Check private state and service configuration.'); process.exitCode=1; });
