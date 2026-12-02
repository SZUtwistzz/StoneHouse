import { randomBytes } from 'node:crypto';
import { validSubscription } from './monitor.mjs';

export const deliveryIdPattern = /^[a-f0-9]{32}$/;
const taskIdPattern = /^[A-Za-z0-9_-]{1,96}$/;
export function validAssistantTarget(job) {
  if (job.target === 'housebot') return job.taskId === undefined;
  return job.target === undefined && typeof job.taskId === 'string' && taskIdPattern.test(job.taskId);
}

// The Singapore queue owns retries and device consent. Keeping the Apple acknowledgement on
// disk here closes the "Apple accepted, tunnel disconnected" window across process restarts.
export class AssistantRelay {
  constructor(db, ports) {
    this.db = db;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS assistant_push_receipts (
      id TEXT PRIMARY KEY, status INTEGER NOT NULL, received_at INTEGER NOT NULL
    )`);
  }

  async tick() {
    const challenge = randomBytes(24).toString('base64url');
    const batch = await this.ports.assistantClaim(challenge);
    if (batch?.challenge !== challenge || !Array.isArray(batch.deliveries) || batch.deliveries.length > 8) return;
    await Promise.allSettled(batch.deliveries.map(job => this.deliver(job)));
    return batch.deliveries.length;
  }

  async deliver(job) {
    if (!job || !deliveryIdPattern.test(job.id) || !validAssistantTarget(job) ||
        typeof job.lease !== 'string' || !/^[a-f0-9-]{36}$/.test(job.lease) || !validSubscription(job.subscription)) return;
    let receipt = this.db.prepare('SELECT status,received_at FROM assistant_push_receipts WHERE id=?').get(job.id);
    let retryMs;
    if (!receipt) {
      let result;
      try {
        result = await this.ports.assistantPush(job);
      } catch {
        result = { status: 0 };
      }
      receipt = { status: result.status, received_at: result.receivedAt ?? Date.now() };
      retryMs = result.retryMs;
      if ((result.status >= 200 && result.status < 300) || result.status === 404 || result.status === 410) {
        this.db.prepare('INSERT OR IGNORE INTO assistant_push_receipts VALUES(?,?,?)')
          .run(job.id, receipt.status, receipt.received_at);
      }
    }
    await this.ports.assistantReceipt({ id: job.id, lease: job.lease, status: receipt.status, retryMs,
      acceptedAt: receipt.status >= 200 && receipt.status < 300 ? receipt.received_at : undefined });
  }
}
