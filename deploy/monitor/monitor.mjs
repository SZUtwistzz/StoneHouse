import { DatabaseSync } from 'node:sqlite';
import { ECDH, randomBytes } from 'node:crypto';

export function validSubscription(subscription) {
  try {
    const { endpoint, keys } = subscription;
    const url = new URL(endpoint);
    const key = Buffer.from(keys.p256dh, 'base64url');
    return url.href === endpoint && endpoint.length <= 2048 && url.protocol === 'https:' &&
      /^(?:[a-z0-9-]+\.)+push\.apple\.com$/.test(url.hostname) && url.pathname.length > 1 &&
      !url.port && !url.username && !url.password && !endpoint.includes('#') &&
      key.length === 65 && key[0] === 4 && key.toString('base64url') === keys.p256dh &&
      ECDH.convertKey(key,'prime256v1').length === 65 && /^[A-Za-z0-9_-]{22}$/.test(keys.auth) &&
      Buffer.from(keys.auth,'base64url').toString('base64url') === keys.auth;
  } catch { return false; }
}

function validDevice(device) {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(device?.id) && validSubscription(device.subscription);
}

export function readStatus(db,now=Date.now()) {
  const state = db.prepare(`SELECT last_check,last_sync,failures,incident IS NOT NULL AS outage,revision,
    (SELECT count(*) FROM devices) AS devices,(SELECT count(*) FROM deliveries) AS pending,
    (SELECT count(*) FROM expired WHERE acknowledged=0) AS awaitingExpiry FROM monitor`).get();
  const fresh = state.last_check > 0 && now >= state.last_check && now-state.last_check < 125000;
  const sync = state.last_sync === 0 ? 'never' : fresh && state.last_sync === state.last_check ? 'fresh' : 'stale';
  return { ...state,probeFresh:fresh,sync,registered:state.devices>0 };
}

export class Monitor {
  constructor(path,ports) {
    this.ports = ports;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS monitor (
        singleton INTEGER PRIMARY KEY, last_check INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0, incident TEXT, revision INTEGER NOT NULL DEFAULT -1,
        last_sync INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO monitor(singleton) VALUES(1);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, subscription TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS expired (id TEXT PRIMARY KEY, acknowledged INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS deliveries (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE, type TEXT NOT NULL,
        incident TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0,
        UNIQUE(id,type,incident)
      );
      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY REFERENCES devices ON DELETE CASCADE
      );
    `);
  }
  close() { this.db.close(); }
  status(now) { return readStatus(this.db,now); }
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try { action(); this.db.exec('COMMIT'); }
    catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  applySnapshot(snapshot,now,challenge) {
    if (!snapshot || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
        snapshot.challenge !== challenge || !Array.isArray(snapshot.devices) || snapshot.devices.length > 32 ||
        !snapshot.devices.every(validDevice) || new Set(snapshot.devices.map(d => d.id)).size !== snapshot.devices.length) return;
    const ids = new Set(snapshot.devices.map(d => d.id));
    for (const { id } of this.db.prepare('SELECT id FROM devices').all()) {
      if (!ids.has(id)) {
        // Retain only the revoked registration's opaque ID across a future SG snapshot restore.
        this.db.prepare('INSERT OR IGNORE INTO expired(id,acknowledged) VALUES(?,1)').run(id);
        this.db.prepare('DELETE FROM devices WHERE id=?').run(id);
      }
    }
    for (const { id, subscription } of snapshot.devices) {
      // SG can restore an old database that still contains a previously revoked registration.
      this.db.prepare('UPDATE expired SET acknowledged=0 WHERE id=?').run(id);
      this.db.prepare(`INSERT OR IGNORE INTO devices SELECT ?,? WHERE NOT EXISTS
        (SELECT 1 FROM expired WHERE id=?)`).run(id,JSON.stringify(subscription),id);
    }
    this.db.prepare('UPDATE monitor SET revision=?,last_sync=?').run(snapshot.revision,now);
  }
  async tick(now = Date.now()) {
    const state = this.db.prepare('SELECT * FROM monitor').get();
    if (now >= state.last_check && now - state.last_check < 60000) return;
    const challenge = randomBytes(24).toString('base64url');
    const [health,sync] = await Promise.allSettled([this.ports.probe(),this.ports.snapshot(challenge)]);
    const healthy = health.status === 'fulfilled' && health.value === true;
    const failures = healthy ? 0 : Math.min(3,state.failures+1);
    let incident = state.incident;
    let transition = null;
    this.transaction(() => {
      this.applySnapshot(sync.status === 'fulfilled' ? sync.value : null,now,challenge);
      if (failures === 3 && !incident) {
        incident = randomBytes(12).toString('base64url');
        this.db.exec('INSERT INTO participants SELECT id FROM devices');
        this.db.prepare("INSERT INTO deliveries(id,type,incident) SELECT id,'outage',? FROM participants").run(incident);
        transition = { event:'outage_opened', incident, failures, probeAt:now };
      } else if (healthy && incident) {
        const recoveredIncident = incident;
        this.db.prepare("INSERT INTO deliveries(id,type,incident) SELECT id,'recovery',? FROM participants").run(recoveredIncident);
        this.db.exec('DELETE FROM participants');
        incident = null;
        transition = { event:'incident_recovered', incident:recoveredIncident, failures:0, probeAt:now };
      }
      this.db.prepare('UPDATE monitor SET last_check=?,failures=?,incident=?').run(now,failures,incident);
    });
    if (transition) this.ports.onEvent?.(transition);
    // Per device, finish the earlier delivery before its recovery. Different devices progress independently.
    const work = this.db.prepare(`SELECT d.*, devices.subscription FROM deliveries d JOIN devices USING(id)
      WHERE d.due<=? AND d.seq=(SELECT MIN(x.seq) FROM deliveries x WHERE x.id=d.id)`).all(now);
    await Promise.all(work.map(job => this.deliver(job,now)));
    const expired = this.db.prepare('SELECT id FROM expired WHERE acknowledged=0 LIMIT 32').all();
    await Promise.all(expired.map(async ({ id }) => {
      try { await this.ports.expired(id); } catch { return; }
      this.db.prepare('UPDATE expired SET acknowledged=1 WHERE id=?').run(id);
    }));
  }
  async deliver(job,now) {
    let result;
    const topic = job.type+'-'+job.incident;
    const sentAt = Date.now();
    try { result = await this.ports.push(JSON.parse(job.subscription),job.type,topic); }
    catch { result = { status:0 }; }
    const receivedAt = result.receivedAt ?? Date.now();
    let outcome;
    if (result.status >= 200 && result.status < 300) {
      outcome = 'accepted';
      this.db.prepare('DELETE FROM deliveries WHERE seq=?').run(job.seq);
    } else if (result.status === 404 || result.status === 410) {
      outcome = 'expired';
      this.transaction(() => {
        this.db.prepare('INSERT OR IGNORE INTO expired(id) VALUES(?)').run(job.id);
        this.db.prepare('DELETE FROM devices WHERE id=?').run(job.id);
      });
    } else {
      outcome = 'retry';
      const backoff = Math.min(3600000, 60000 * 2 ** Math.min(6,job.attempts));
      const delay = Math.max(backoff, result.retryMs || 0);
      this.db.prepare('UPDATE deliveries SET attempts=attempts+1,due=? WHERE seq=?').run(now+delay,job.seq);
    }
    this.ports.onEvent?.({
      event:'delivery',
      deviceId:job.id,
      type:job.type,
      incident:job.incident,
      topic,
      attempt:job.attempts+1,
      status:result.status,
      outcome,
      sentAt:result.sentAt ?? sentAt,
      receivedAt,
      serverDate:result.serverDate ?? null,
      apnsId:result.apnsId ?? null,
    });
  }
}
