/** Cancel network reads for exactly the account whose authorization was removed. */
export class ActiveMailReads {
  private readonly active = new Map<string, Set<AbortController>>();

  async run<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const requests = this.active.get(id) ?? new Set<AbortController>();
    const controller = new AbortController();
    requests.add(controller);
    this.active.set(id, requests);
    try { return await work(controller.signal); }
    finally {
      requests.delete(controller);
      if (!requests.size && this.active.get(id) === requests) this.active.delete(id);
    }
  }

  cancel(id: string) {
    const requests = this.active.get(id);
    this.active.delete(id);
    for (const request of requests ?? []) request.abort();
  }

  close() {
    for (const id of this.active.keys()) this.cancel(id);
  }
}
