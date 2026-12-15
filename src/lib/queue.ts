// Offline scan queue. Framework-free: storage, clock and the network sender are
// injected so this can be unit-tested (see __tests__/queue.test.ts).
//
// A scan that couldn't reach the server (network error, 5xx, 429) is kept here
// with the client_id it was first sent with and the time it was scanned. sync()
// sends the queue oldest first and stops at the first retryable failure, so
// scans reach the server in the order they happened. Scans the server rejects
// for good are dropped from the queue and listed under "problems" for the guard.

export type QueuedScan = {
  client_id: string;
  code: string;
  /** When the card was actually scanned (ISO-8601 with offset). */
  scanned_at: string;
  /** How many times sending has been tried, including the first live attempt. */
  attempts: number;
  last_error?: string;
};

export type ScanProblem = {
  client_id: string;
  code: string;
  scanned_at: string;
  /** Server status: invalid, inactive, replaced, too_old, unknown, ... */
  status: string;
  message: string;
  /** When the server rejected it. */
  rejected_at: string;
};

/** What happened when one queued scan was sent. */
export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'rejected'; status: string; message: string }
  | { kind: 'retry'; message: string }
  | { kind: 'unauthorized' };

export type Sender = (scan: QueuedScan) => Promise<SendOutcome>;

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type QueueState = {
  loaded: boolean;
  items: readonly QueuedScan[];
  problems: readonly ScanProblem[];
  syncing: boolean;
  /** Set when the last sync stopped on a retryable failure; cleared by a successful send. */
  lastFailure: { at: number; message: string } | null;
};

export type SyncReport = {
  sent: number;
  rejected: number;
  remaining: number;
  stoppedBy: 'done' | 'retry' | 'unauthorized';
};

export type QueueOptions = {
  store: KeyValueStore;
  now?: () => Date;
  itemsKey?: string;
  problemsKey?: string;
  maxProblems?: number;
};

export type ScanQueue = ReturnType<typeof createScanQueue>;

/** ISO-8601 in local time with a numeric offset, e.g. 2026-12-15T07:31:02+08:00. */
export function toIsoWithOffset(date: Date): string {
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

function isQueuedScan(value: unknown): value is QueuedScan {
  const v = value as QueuedScan;
  return !!v && typeof v.client_id === 'string' && typeof v.code === 'string' && typeof v.scanned_at === 'string';
}

function isProblem(value: unknown): value is ScanProblem {
  const v = value as ScanProblem;
  return !!v && typeof v.client_id === 'string' && typeof v.message === 'string';
}

export function createScanQueue(options: QueueOptions) {
  const store = options.store;
  const now = options.now ?? (() => new Date());
  const itemsKey = options.itemsKey ?? 'smnhs.queue';
  const problemsKey = options.problemsKey ?? 'smnhs.queue.problems';
  const maxProblems = options.maxProblems ?? 50;

  let state: QueueState = { loaded: false, items: [], problems: [], syncing: false, lastFailure: null };
  const listeners = new Set<() => void>();
  let loading: Promise<void> | null = null;
  let inFlight: Promise<SyncReport> | null = null;
  // Writes are chained so an older snapshot can never overwrite a newer one.
  let writes: Promise<void> = Promise.resolve();

  function setState(changes: Partial<QueueState>) {
    state = { ...state, ...changes };
    listeners.forEach((listener) => listener());
  }

  async function readArray<T>(key: string, guard: (v: unknown) => v is T): Promise<T[]> {
    try {
      const raw = await store.get(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
      return list.filter(guard);
    } catch {
      return [];
    }
  }

  function load(): Promise<void> {
    loading ??= (async () => {
      const [items, problems] = await Promise.all([readArray(itemsKey, isQueuedScan), readArray(problemsKey, isProblem)]);
      setState({
        loaded: true,
        // Anything queued before load finished (unlikely) stays after the stored items.
        items: [...items, ...state.items.filter((i) => !items.some((s) => s.client_id === i.client_id))],
        problems: [...state.problems, ...problems].slice(0, maxProblems),
      });
    })();
    return loading;
  }

  function persist(): Promise<void> {
    const items = state.items;
    const problems = state.problems;
    writes = writes
      .then(async () => {
        await store.set(itemsKey, JSON.stringify({ v: 1, items }));
        await store.set(problemsKey, JSON.stringify({ v: 1, items: problems }));
      })
      .catch((e) => {
        // The queue is still in memory and will be written again on the next change.
        console.warn('Could not save the offline scan queue', e);
      });
    return writes;
  }

  async function enqueue(scan: { client_id: string; code: string; scanned_at?: string; attempts?: number; last_error?: string }) {
    await load();
    // Same client_id = same scan (e.g. retried twice): keep the original.
    if (state.items.some((i) => i.client_id === scan.client_id)) return;
    const item: QueuedScan = {
      client_id: scan.client_id,
      code: scan.code,
      scanned_at: scan.scanned_at ?? toIsoWithOffset(now()),
      attempts: scan.attempts ?? 1,
      ...(scan.last_error ? { last_error: scan.last_error } : {}),
    };
    setState({ items: [...state.items, item] });
    await persist();
  }

  async function runSync(send: Sender): Promise<SyncReport> {
    await load();
    let sent = 0;
    let rejected = 0;
    let stoppedBy: SyncReport['stoppedBy'] = 'done';

    // Snapshot of ids: scans queued while syncing wait for the next round.
    const ids = state.items.map((i) => i.client_id);
    for (const id of ids) {
      const item = state.items.find((i) => i.client_id === id);
      if (!item) continue;

      let outcome: SendOutcome;
      try {
        outcome = await send(item);
      } catch (e) {
        outcome = { kind: 'retry', message: e instanceof Error ? e.message : 'Could not send.' };
      }

      if (outcome.kind === 'sent') {
        sent++;
        setState({ items: state.items.filter((i) => i.client_id !== id), lastFailure: null });
        await persist();
      } else if (outcome.kind === 'rejected') {
        rejected++;
        const problem: ScanProblem = {
          client_id: item.client_id,
          code: item.code,
          scanned_at: item.scanned_at,
          status: outcome.status,
          message: outcome.message,
          rejected_at: toIsoWithOffset(now()),
        };
        setState({
          items: state.items.filter((i) => i.client_id !== id),
          problems: [problem, ...state.problems].slice(0, maxProblems),
          lastFailure: null,
        });
        await persist();
      } else if (outcome.kind === 'retry') {
        setState({
          items: state.items.map((i) => (i.client_id === id ? { ...i, attempts: i.attempts + 1, last_error: outcome.message } : i)),
          lastFailure: { at: now().getTime(), message: outcome.message },
        });
        await persist();
        stoppedBy = 'retry';
        break;
      } else {
        stoppedBy = 'unauthorized';
        break;
      }
    }

    return { sent, rejected, remaining: state.items.length, stoppedBy };
  }

  return {
    load,
    enqueue,

    /** Sends queued scans oldest first. Concurrent calls share one run. */
    sync(send: Sender): Promise<SyncReport> {
      if (inFlight) return inFlight;
      setState({ syncing: true });
      inFlight = runSync(send).finally(() => {
        inFlight = null;
        setState({ syncing: false });
      });
      return inFlight;
    },

    /** True if a sync failed less than `withinMs` ago, i.e. the server is probably unreachable. */
    recentlyFailed(withinMs: number): boolean {
      return !!state.lastFailure && now().getTime() - state.lastFailure.at < withinMs;
    },

    async clearProblems() {
      await load();
      setState({ problems: [] });
      await persist();
    },

    /** Forget every queued scan and problem (used when the device moves to another server). */
    async clearAll() {
      await load();
      setState({ items: [], problems: [], lastFailure: null });
      await persist();
    },

    getState: (): QueueState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
