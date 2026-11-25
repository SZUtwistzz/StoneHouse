/**
 * Business clock. Domain logic ("what is today", "is this overdue") reads time from here so
 * demo/QA environments can pin 2026-11-19 13:40 Beijing time. Infrastructure (sessions, job
 * leases, idempotency expiry) always uses real time via `Date.now()`.
 */
export interface Clock {
  now(): number;
  readonly fixed: boolean;
}

export class SystemClock implements Clock {
  readonly fixed = false;
  now(): number {
    return Date.now();
  }
}

export class FixedClock implements Clock {
  readonly fixed = true;
  constructor(private ms: number) {}
  now(): number {
    return this.ms;
  }
  set(ms: number): void {
    this.ms = ms;
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

/** Mutable wrapper so dev endpoints can pin/unpin time without rebuilding the app. */
export class SwitchableClock implements Clock {
  private inner: Clock;
  constructor(initial: Clock) {
    this.inner = initial;
  }
  get fixed(): boolean {
    return this.inner.fixed;
  }
  now(): number {
    return this.inner.now();
  }
  pin(ms: number): void {
    this.inner = new FixedClock(ms);
  }
  unpin(): void {
    this.inner = new SystemClock();
  }
}
