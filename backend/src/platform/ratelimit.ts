/** Small in-memory sliding-window limiter (single-process deployment). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Returns seconds to wait, or 0 if allowed (and records the hit). */
  check(key: string, now = Date.now()): number {
    const arr = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return Math.ceil((arr[0]! + this.windowMs - now) / 1000);
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 10_000) this.hits.clear();
    return 0;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}
