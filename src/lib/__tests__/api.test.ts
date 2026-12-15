import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { api } from '../api';

const ok = { status: 'recorded', message: 'AM in recorded.', slot: 'amin', slot_label: 'AM in', time: '', employee: {}, scan_id: 1, can_undo: false };

function mockFetch() {
  const fetchMock = jest.fn(async (_url: string, _init: any) => ({ ok: true, status: 200, json: async () => ok }));
  (globalThis as any).fetch = fetchMock;
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof mockFetch>) {
  return JSON.parse(fetchMock.mock.calls[0][1].body);
}

describe('api.scan', () => {
  afterEach(() => {
    delete (globalThis as any).fetch;
  });

  it('sends live scans without any phone times', async () => {
    const fetchMock = mockFetch();
    await api.scan('http://school.test', 'token', { code: 'SMNHS2:1:1:abc', client_id: 'id-1' });
    expect(sentBody(fetchMock)).toEqual({ code: 'SMNHS2:1:1:abc', client_id: 'id-1' });
  });

  it('sends saved scans with the phone clock at sending time, so the server can check it', async () => {
    const fetchMock = mockFetch();
    await api.scan('http://school.test', 'token', { code: 'SMNHS2:1:1:abc', client_id: 'id-2', scanned_at: '2026-12-15T07:30:00+08:00' });
    const body = sentBody(fetchMock);
    expect(body.scanned_at).toBe('2026-12-15T07:30:00+08:00');
    expect(typeof body.sent_at).toBe('string');
    expect(Math.abs(new Date(body.sent_at).getTime() - Date.now())).toBeLessThan(5000);
  });
});
