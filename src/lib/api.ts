// Client for the Laravel scanner API (routes/api.php in the qrsmnhs repo).
import { toIsoWithOffset, type SendOutcome } from './queue';

/** The person on the card: an employee, or a learner (id "L12", position = class). */
export type Employee = {
  id: number | string;
  name: string;
  position: string;
  photo_url: string | null;
  kind?: 'employee' | 'learner';
};

/** Accepted scans (HTTP 200). */
export type ScanOkStatus = 'recorded' | 'duplicate' | 'complete';

export type ScanResult = {
  status: ScanOkStatus;
  message: string;
  slot: string | null;
  slot_label: string | null;
  time: string;
  employee: Employee;
  scan_id: number | null;
  can_undo: boolean;
  offline: boolean;
  replayed?: boolean;
};

export type TodayEntry = {
  slot: string;
  slot_label: string;
  time: string;
  employee: Employee;
};

export type Device = { id: number; name: string };

export type EnrollResult = {
  token: string;
  device: Device;
  school: string;
};

/** Thrown for any non-2xx response. `data` is the parsed JSON body, if any. */
export class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status: number, data: any = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Thrown when the server can't be reached at all (or took too long). */
export class NetworkError extends Error {}

export function normalizeServerUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  return url;
}

const WRONG_SERVER = 'Server address is wrong, or the scanner API is not installed on the server.';

async function request<T>(
  serverUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown; notFoundMessage?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  let response: Response;
  let data: any = null;
  try {
    response = await fetch(`${serverUrl}/api/scanner${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    try {
      data = await response.json();
    } catch (e) {
      // The body stopped arriving: treat like a dropped connection.
      if (controller.signal.aborted) throw e;
      // Otherwise not JSON: wrong server URL, or an HTML error page.
    }
  } catch {
    throw new NetworkError('Cannot reach the server. Check the Wi-Fi connection.');
  } finally {
    clearTimeout(timer);
  }

  if (response.ok) {
    if (data === null) throw new ApiError('Unexpected response from the server. Check the server address.', response.status);
    return data as T;
  }

  let message: string;
  if (response.status === 404 && !data?.status) {
    message = options.notFoundMessage ?? WRONG_SERVER;
  } else if (response.status === 429) {
    message = 'Too many tries. Wait a minute and try again.';
  } else {
    message = data?.message ?? `Server error (${response.status}).`;
  }
  throw new ApiError(message, response.status, data);
}

/**
 * Turns a failed POST /scan into what the offline queue should do with it:
 * 401 → signed out; 422, or 404 with a scan status → rejected for good;
 * anything else (network error, 5xx, 429, misconfigured server) → retry later.
 */
export function classifyScanError(error: unknown): Exclude<SendOutcome, { kind: 'sent' }> {
  if (error instanceof ApiError) {
    if (error.status === 401) return { kind: 'unauthorized' };
    const status = typeof error.data?.status === 'string' ? (error.data.status as string) : null;
    if (error.status === 422 || (error.status === 404 && status)) {
      return { kind: 'rejected', status: status ?? 'invalid', message: error.message };
    }
    return { kind: 'retry', message: error.message };
  }
  return { kind: 'retry', message: error instanceof Error ? error.message : 'Could not send.' };
}

export const api = {
  enroll: (serverUrl: string, code: string, deviceName: string) =>
    request<EnrollResult>(serverUrl, '/enroll', {
      method: 'POST',
      body: { code, device_name: deviceName },
    }),

  me: (serverUrl: string, token: string) =>
    request<{ device: Device; server_time: string }>(serverUrl, '/me', { token }),

  logout: (serverUrl: string, token: string) =>
    request<{ message: string }>(serverUrl, '/logout', { method: 'POST', token }),

  /**
   * Send scanned_at only for scans that were queued offline; live scans use the server clock.
   * Saved scans also carry sent_at, the phone's clock right now, so the server can tell
   * whether the phone's clock is wrong and correct the scan time.
   */
  scan: (serverUrl: string, token: string, scan: { code: string; client_id: string; scanned_at?: string }) =>
    request<ScanResult>(serverUrl, '/scan', {
      method: 'POST',
      token,
      body: scan.scanned_at ? { ...scan, sent_at: toIsoWithOffset(new Date()) } : scan,
    }),

  undo: (serverUrl: string, token: string, scanId: number) =>
    request<{ message: string; slot: string }>(serverUrl, `/scans/${scanId}/undo`, {
      method: 'POST',
      token,
      notFoundMessage: 'This scan can’t be undone from this device.',
    }),

  today: (serverUrl: string, token: string) =>
    request<{ date: string; entries: TodayEntry[] }>(serverUrl, '/today', { token }),
};
