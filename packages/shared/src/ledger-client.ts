type Item = { path: string; body: unknown };

/** Posts to the ledger in order. Undelivered items stay queued and are retried on the next post/flush. */
export class LedgerClient {
  private queue: Item[] = [];
  private chain: Promise<void> = Promise.resolve();
  private readonly base: string;
  private readonly token: string | undefined;
  private readonly onError: (message: string) => void;

  constructor(base: string, token?: string, onError: (message: string) => void = (m) => console.error(m)) {
    this.base = base;
    this.token = token;
    this.onError = onError;
  }

  post(path: string, body: unknown): Promise<void> {
    this.queue.push({ path, body });
    return this.flush();
  }

  get pending(): number {
    return this.queue.length;
  }

  flush(): Promise<void> {
    this.chain = this.chain.then(() => this.drain());
    return this.chain;
  }

  /** Fire-and-forget without queueing: a late heartbeat would be a false observation. */
  async heartbeat(agent: string, simulated: boolean): Promise<void> {
    try {
      await this.send({ path: '/ingest/heartbeat', body: { agent, ts: new Date().toISOString(), simulated } });
    } catch { /* the gap is the signal */ }
  }

  /** A direct call whose answer matters (relay); nothing is queued. */
  async request<T>(path: string, body: unknown): Promise<T> {
    const res = await this.send({ path, body }, 90_000);
    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(`Ledger ${path}: HTTP ${res.status} ${json.error ?? ''}`);
    return json;
  }
  async get<T>(path: string): Promise<T> {
    const res = await fetch(new URL(path, this.base), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Ledger ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  private send(item: Item, timeoutMs = 5000): Promise<Response> {
    return fetch(new URL(item.path, this.base), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
      body: JSON.stringify(item.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  private async drain(): Promise<void> {
    while (this.queue.length) {
      const item = this.queue[0]!;
      try {
        const res = await this.send(item);
        if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) this.onError(`Ledger rejected ${item.path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
        this.queue.shift();
      } catch (e) {
        this.onError(`Ledger unreachable (${item.path}, ${this.queue.length} queued): ${e instanceof Error ? e.message : e}`);
        return;
      }
    }
  }
}
