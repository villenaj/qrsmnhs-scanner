import { describe, expect, it, jest } from '@jest/globals';
import { ApiError, classifyScanError, NetworkError } from '../api';
import { createScanQueue, toIsoWithOffset, type KeyValueStore, type QueuedScan, type SendOutcome } from '../queue';

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const store: KeyValueStore & { data: Map<string, string> } = {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      data.set(key, value);
    },
    remove: async (key) => {
      data.delete(key);
    },
  };
  return store;
}

const fixedNow = () => new Date('2026-12-15T07:30:00+08:00');

function scan(n: number) {
  return { client_id: `id-${n}`, code: `SMNHS2:${n}:1:0123456789abcdef`, scanned_at: `2026-12-15T07:0${n}:00+08:00` };
}

/** A sender that answers from a script and records what it was sent. */
function scriptedSender(outcomes: SendOutcome[]) {
  const calls: QueuedScan[] = [];
  const send = jest.fn(async (item: QueuedScan) => {
    calls.push({ ...item });
    return outcomes.shift() ?? { kind: 'sent' as const };
  });
  return { send, calls };
}

describe('scan queue', () => {
  it('enqueues scans with attempts and keeps them in order', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue({ ...scan(1), attempts: 1 });
    await queue.enqueue(scan(2));

    const items = queue.getState().items;
    expect(items.map((i) => i.client_id)).toEqual(['id-1', 'id-2']);
    expect(items[0]).toMatchObject({ code: scan(1).code, scanned_at: scan(1).scanned_at, attempts: 1 });
  });

  it('defaults scanned_at to the injected clock', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue({ client_id: 'x', code: 'SMNHS1:5:0123456789abcdef' });
    expect(Date.parse(queue.getState().items[0].scanned_at)).toBe(fixedNow().getTime());
  });

  it('ignores a second enqueue with the same client_id', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    await queue.enqueue({ ...scan(1), code: 'SMNHS1:9:ffffffffffffffff' });
    expect(queue.getState().items).toHaveLength(1);
    expect(queue.getState().items[0].code).toBe(scan(1).code);
  });

  it('sends oldest first and empties the queue', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    await queue.enqueue(scan(2));
    await queue.enqueue(scan(3));
    const { send, calls } = scriptedSender([]);

    const report = await queue.sync(send);

    expect(calls.map((c) => c.client_id)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(calls[0].scanned_at).toBe(scan(1).scanned_at);
    expect(report).toEqual({ sent: 3, rejected: 0, remaining: 0, stoppedBy: 'done' });
    expect(queue.getState().items).toHaveLength(0);
  });

  it('stops the batch at the first retryable failure and counts the attempt', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue({ ...scan(1), attempts: 1 });
    await queue.enqueue(scan(2));
    await queue.enqueue(scan(3));
    const { send, calls } = scriptedSender([{ kind: 'sent' }, { kind: 'retry', message: 'Server error (503).' }]);

    const report = await queue.sync(send);

    expect(calls.map((c) => c.client_id)).toEqual(['id-1', 'id-2']);
    expect(report).toEqual({ sent: 1, rejected: 0, remaining: 2, stoppedBy: 'retry' });
    const items = queue.getState().items;
    expect(items.map((i) => i.client_id)).toEqual(['id-2', 'id-3']);
    expect(items[0]).toMatchObject({ attempts: 2, last_error: 'Server error (503).' });
    expect(queue.getState().lastFailure?.message).toBe('Server error (503).');
    expect(queue.recentlyFailed(15000)).toBe(true);
  });

  it('treats a sender that throws as retryable', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    const report = await queue.sync(async () => {
      throw new Error('boom');
    });
    expect(report.stoppedBy).toBe('retry');
    expect(queue.getState().items).toHaveLength(1);
  });

  it('drops final rejections into problems and carries on', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    await queue.enqueue(scan(2));
    const { send } = scriptedSender([{ kind: 'rejected', status: 'replaced', message: 'This card was replaced.' }]);

    const report = await queue.sync(send);

    expect(report).toEqual({ sent: 1, rejected: 1, remaining: 0, stoppedBy: 'done' });
    expect(queue.getState().problems).toEqual([
      expect.objectContaining({ client_id: 'id-1', code: scan(1).code, status: 'replaced', message: 'This card was replaced.' }),
    ]);

    await queue.clearProblems();
    expect(queue.getState().problems).toEqual([]);
  });

  it('stops on unauthorized without dropping anything', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    const report = await queue.sync(async () => ({ kind: 'unauthorized' }));
    expect(report.stoppedBy).toBe('unauthorized');
    expect(queue.getState().items).toHaveLength(1);
    expect(queue.getState().problems).toHaveLength(0);
  });

  it('reuses the same client_id and scanned_at on every retry', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    const { send, calls } = scriptedSender([
      { kind: 'retry', message: 'offline' },
      { kind: 'retry', message: 'offline' },
      { kind: 'sent' },
    ]);

    await queue.sync(send);
    await queue.sync(send);
    await queue.sync(send);

    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.client_id))).toEqual(new Set(['id-1']));
    expect(new Set(calls.map((c) => c.scanned_at))).toEqual(new Set([scan(1).scanned_at]));
    expect(calls.map((c) => c.attempts)).toEqual([1, 2, 3]);
    expect(queue.getState().items).toHaveLength(0);
  });

  it('shares one run between concurrent sync calls', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    await queue.enqueue(scan(1));
    const { send } = scriptedSender([]);
    const [a, b] = await Promise.all([queue.sync(send), queue.sync(send)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('persists the queue and problems across restarts', async () => {
    const store = memoryStore();
    const first = createScanQueue({ store, now: fixedNow });
    await first.enqueue(scan(1));
    await first.enqueue(scan(2));
    await first.enqueue(scan(3));
    await first.sync(
      scriptedSender([
        { kind: 'rejected', status: 'inactive', message: 'Employee is inactive.' },
        { kind: 'retry', message: 'offline' },
      ]).send,
    );

    const second = createScanQueue({ store, now: fixedNow });
    await second.load();
    expect(second.getState().loaded).toBe(true);
    expect(second.getState().items.map((i) => [i.client_id, i.attempts])).toEqual([
      ['id-2', 2],
      ['id-3', 1],
    ]);
    expect(second.getState().problems.map((p) => p.status)).toEqual(['inactive']);
  });

  it('ignores corrupt or foreign stored data', async () => {
    const store = memoryStore({
      'smnhs.queue': JSON.stringify({ v: 1, items: [{ nope: true }, { ...scan(4), attempts: 1 }] }),
      'smnhs.queue.problems': 'not json',
    });
    const queue = createScanQueue({ store, now: fixedNow });
    await queue.load();
    expect(queue.getState().items.map((i) => i.client_id)).toEqual(['id-4']);
    expect(queue.getState().problems).toEqual([]);
  });

  it('clearAll forgets everything', async () => {
    const store = memoryStore();
    const queue = createScanQueue({ store, now: fixedNow });
    await queue.enqueue(scan(1));
    await queue.clearAll();
    const reloaded = createScanQueue({ store, now: fixedNow });
    await reloaded.load();
    expect(reloaded.getState().items).toEqual([]);
  });

  it('notifies subscribers on change', async () => {
    const queue = createScanQueue({ store: memoryStore(), now: fixedNow });
    const listener = jest.fn();
    const unsubscribe = queue.subscribe(listener);
    await queue.enqueue(scan(1));
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });
});

describe('toIsoWithOffset', () => {
  it('formats local time with a numeric offset that parses back to the same instant', () => {
    const date = new Date('2026-12-15T23:59:58.000Z');
    const text = toIsoWithOffset(date);
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    expect(Date.parse(text)).toBe(date.getTime());
  });
});

describe('classifyScanError', () => {
  it('retries network errors, 5xx and 429', () => {
    expect(classifyScanError(new NetworkError('offline')).kind).toBe('retry');
    expect(classifyScanError(new ApiError('Server error (500).', 500)).kind).toBe('retry');
    expect(classifyScanError(new ApiError('Too many', 429)).kind).toBe('retry');
  });

  it('gives up on 422 and on 404 with a scan status', () => {
    expect(classifyScanError(new ApiError('Card replaced', 422, { status: 'replaced', message: 'Card replaced' }))).toEqual({
      kind: 'rejected',
      status: 'replaced',
      message: 'Card replaced',
    });
    expect(classifyScanError(new ApiError('Unknown', 404, { status: 'unknown', message: 'Unknown' })).kind).toBe('rejected');
  });

  it('retries a 404 without a scan status (wrong address / old server)', () => {
    expect(classifyScanError(new ApiError('Server address is wrong', 404)).kind).toBe('retry');
  });

  it('reports 401 as unauthorized', () => {
    expect(classifyScanError(new ApiError('Unauthenticated.', 401)).kind).toBe('unauthorized');
  });
});
