import type { FastifyBaseLogger } from 'fastify';
import type { Db } from './db/db.js';
import { newId } from './ids.js';

export interface JobContext<P> {
  id: string;
  ownerId: string | null;
  kind: string;
  payload: P;
  attempt: number;
  maxAttempts: number;
}

/** Throw to stop retrying immediately (bad input, permission revoked, etc.). */
export class PermanentJobError extends Error {
  constructor(message: string, readonly code = 'PERMANENT') {
    super(message);
  }
}

/** Return from a handler to re-run later without counting as a failure (e.g. polling a receipt). */
export interface Reschedule {
  rescheduleAt: number;
}

type Handler = (ctx: JobContext<any>) => Promise<void | Reschedule>;

interface JobRow {
  id: string;
  owner_id: string | null;
  kind: string;
  payload: string;
  attempts: number;
  max_attempts: number;
}

const LEASE_MS = 60_000;

/**
 * Durable job queue on SQLite. Jobs survive restarts: a job whose worker died stays
 * `running` until its lease expires and is then reclaimed. Handlers must therefore be
 * idempotent — every handler in this codebase re-reads state and checks it before
 * performing external side effects.
 */
export class JobQueue {
  private readonly handlers = new Map<string, Handler>();
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly parallel = new Map<string, number>();
  private stopping = false;

  constructor(
    private readonly db: Db,
    private readonly log: FastifyBaseLogger,
    private readonly pollMs = 250,
    private readonly now: () => number = () => Date.now(),
  ) {}

  register<P>(kind: string, handler: (ctx: JobContext<P>) => Promise<void | Reschedule>, opts?: { concurrency: number }): void {
    this.handlers.set(kind, handler as Handler);
    if (opts) this.parallel.set(kind, opts.concurrency);
  }

  enqueue(
    kind: string,
    payload: unknown,
    opts: { ownerId?: string | null; runAt?: number; dedupeKey?: string; serialKey?: string; maxAttempts?: number } = {},
  ): string | null {
    const now = this.now();
    const id = newId('job', now);
    const r = this.db.run(
      `INSERT INTO jobs (id, owner_id, kind, payload, status, run_at, max_attempts, dedupe_key, serial_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO NOTHING`,
      [id, opts.ownerId ?? null, kind, JSON.stringify(payload), opts.runAt ?? now, opts.maxAttempts ?? 5, opts.dedupeKey ?? null, opts.serialKey ?? null, now, now],
    );
    if (r.changes === 0) return null;
    this.db.afterCommit(() => this.kick());
    return id;
  }

  /** Reserve capacity in SQLite so two workers agree on the serial resource and per-kind limits. */
  private claim(asOf?: number): JobRow | undefined {
    const now = this.now();
    const local = [...this.inFlight.keys()];
    const kinds = [...this.parallel.keys()];
    const placeholders = (values: string[]) => values.map(() => '?').join(', ');
    const alive = `status = 'running' AND (lease_until >= ?${local.length ? ' OR id IN (' + placeholders(local) + ')' : ''})`;
    const held = [now, ...local];
    return this.db.tx(() => {
      for (const kind of [null, ...kinds]) {
        // All existing job kinds share the original single worker. A registered parallel kind
        // receives its own bounded slots, so its network waits never occupy that worker.
        const match = kind ? 'kind = ?' : kinds.length ? 'kind NOT IN (' + placeholders(kinds) + ')' : '1';
        const params = kind ? [kind] : kinds;
        const limit = kind ? this.parallel.get(kind)! : 1;
        const active = this.db.get<{ n: number }>(
          'SELECT COUNT(*) AS n FROM jobs WHERE ' + match + ' AND ' + alive, [...params, ...held])!.n;
        if (active >= limit) continue;
        const row = this.db.get<JobRow>(`UPDATE jobs SET status = 'running', attempts = attempts + 1, lease_until = ?, updated_at = ?
          WHERE id = (
            SELECT j.id FROM jobs j WHERE ${match}
              AND ((j.status = 'queued' AND j.run_at <= ?) OR (j.status = 'running' AND NOT (${alive})))
              AND (j.serial_key IS NULL OR NOT EXISTS (
                SELECT 1 FROM jobs busy WHERE busy.serial_key = j.serial_key AND busy.id <> j.id AND ${alive}
              ))
            ORDER BY j.run_at, j.rowid LIMIT 1)
          RETURNING id, owner_id, kind, payload, attempts, max_attempts`,
          [now + LEASE_MS, now, ...params, asOf ?? now, ...held, ...held]);
        if (row) return row;
      }
    });
  }

  private startJob(row: JobRow): Promise<void> {
    // Keep leases on real time, independent of the optional simulated due time in drain().
    const heartbeat = setInterval(() => {
      try {
        this.db.run("UPDATE jobs SET lease_until = ? WHERE id = ? AND status = 'running' AND attempts = ?",
          [this.now() + LEASE_MS, row.id, row.attempts]);
      } catch (err) {
        this.log.error({ err, jobId: row.id }, 'job lease renewal failed');
      }
    }, LEASE_MS / 3);
    heartbeat.unref();
    const promise = Promise.resolve().then(() => this.execute(row)).finally(() => {
      clearInterval(heartbeat);
      this.inFlight.delete(row.id);
      this.kick();
    });
    this.inFlight.set(row.id, promise);
    return promise;
  }

  /** Runs at most one due job. Returns false when nothing was due. */
  async runOnce(asOf?: number): Promise<boolean> {
    if (this.stopping) return false;
    const row = this.claim(asOf);
    if (!row) return false;
    await this.startJob(row);
    return true;
  }

  private async execute(row: JobRow): Promise<void> {
    const handler = this.handlers.get(row.kind);
    const started = Date.now();
    const log = this.log.child({ jobId: row.id, jobKind: row.kind, attempt: row.attempts });
    if (!handler) {
      this.finish(row, 'dead', `no handler for ${row.kind}`);
      log.error('job has no handler');
      return;
    }
    try {
      const result = await handler({
        id: row.id,
        ownerId: row.owner_id,
        kind: row.kind,
        payload: JSON.parse(row.payload),
        attempt: row.attempts,
        maxAttempts: row.max_attempts,
      });
      if (result && 'rescheduleAt' in result) {
        this.db.run(
          `UPDATE jobs SET status = 'queued', run_at = ?, lease_until = NULL, attempts = attempts - 1, updated_at = ? WHERE id = ? AND status = 'running' AND attempts = ?`,
          [result.rescheduleAt, this.now(), row.id, row.attempts],
        );
        log.debug({ durationMs: Date.now() - started, rescheduleAt: result.rescheduleAt }, 'job rescheduled');
      } else {
        this.finish(row, 'done', null);
        log.info({ durationMs: Date.now() - started }, 'job done');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const permanent = err instanceof PermanentJobError;
      if (permanent || row.attempts >= row.max_attempts) {
        this.finish(row, 'dead', message);
        log.warn({ durationMs: Date.now() - started, err: message, permanent }, 'job dead');
      } else {
        const backoff = Math.min(2 ** row.attempts * 1000, 5 * 60_000) * (0.8 + Math.random() * 0.4);
        this.db.run(
          `UPDATE jobs SET status = 'queued', run_at = ?, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ? AND status = 'running' AND attempts = ?`,
          [this.now() + Math.round(backoff), message, this.now(), row.id, row.attempts],
        );
        log.warn({ durationMs: Date.now() - started, err: message }, 'job failed, will retry');
      }
    }
  }

  private finish(row: JobRow, status: 'done' | 'dead', error: string | null): void {
    // Release the dedupe key so the same logical job can be enqueued again later.
    this.db.run(
      `UPDATE jobs SET status = ?, last_error = COALESCE(?, last_error), lease_until = NULL, dedupe_key = NULL, updated_at = ? WHERE id = ? AND status = 'running' AND attempts = ?`,
      [status, error, this.now(), row.id, row.attempts],
    );
  }

  /**
   * Runs every job due at `asOf` (default: now), including ones enqueued while draining.
   * Tests pass a future `asOf` to fire delayed jobs (e.g. a receipt check scheduled in 2 s).
   */
  async drain(opts: { asOf?: number; maxJobs?: number } = {}): Promise<number> {
    const max = opts.maxJobs ?? 1000;
    let n = 0;
    const pending = new Set<Promise<void>>();
    for (;;) {
      let row: JobRow | undefined;
      while (!this.stopping && n < max && (row = this.claim(opts.asOf))) {
        const completion = this.startJob(row).finally(() => pending.delete(completion));
        pending.add(completion);
        n++;
      }
      if (!pending.size) break;
      await Promise.race(pending);
    }
    return n;
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => this.kick(), this.pollMs);
    this.timer.unref();
    this.kick();
  }

  private kick(): void {
    if (!this.timer || this.stopping) return;
    try {
      let row: JobRow | undefined;
      while ((row = this.claim())) {
        void this.startJob(row).catch(err => this.log.error({ err }, 'job loop crashed'));
      }
    } catch (err) {
      this.log.error({ err }, 'job claim failed');
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.inFlight.values()]);
  }
}
