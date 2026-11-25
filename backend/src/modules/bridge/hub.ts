/**
 * In-process wake-ups for the single-process deployment. Durable state lives in SQLite
 * (`edge_commands`); this only shortens waits so a long-polling edge sees a new command
 * within milliseconds and the sending job sees the edge's result immediately.
 */
export class EdgeHub {
  private readonly pollers = new Map<string, Set<() => void>>();
  private readonly results = new Map<string, (result: unknown) => void>();

  /** Resolves when `notifyEdge(edgeId)` is called or after `ms`. */
  waitForCommands(edgeId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const set = this.pollers.get(edgeId) ?? new Set();
      this.pollers.set(edgeId, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size) this.pollers.delete(edgeId);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
      set.add(done);
    });
  }

  notifyEdge(edgeId: string): void {
    for (const wake of [...(this.pollers.get(edgeId) ?? [])]) wake();
  }

  /** Resolves with the result posted for `commandId`, or `undefined` after `ms`. */
  waitForResult<T>(commandId: string, ms: number): Promise<T | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.results.delete(commandId);
        resolve(undefined);
      }, ms);
      this.results.set(commandId, (r) => {
        clearTimeout(timer);
        this.results.delete(commandId);
        resolve(r as T);
      });
    });
  }

  /** Returns false when nobody is waiting any more (the sender already timed out). */
  deliverResult(commandId: string, result: unknown): boolean {
    const resolve = this.results.get(commandId);
    if (!resolve) return false;
    resolve(result);
    return true;
  }
}
