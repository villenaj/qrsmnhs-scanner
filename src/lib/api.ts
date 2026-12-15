// Client for the Laravel scanner API (routes/api.php in the qrsmnhs repo).

export type Employee = {
  id: number;
  name: string;
  position: string;
  photo_url: string | null;
};

export type ScanStatus = 'recorded' | 'duplicate' | 'complete' | 'invalid' | 'unknown';

export type ScanResult = {
  status: ScanStatus;
  message: string;
  slot?: string | null;
  slot_label?: string | null;
  time?: string;
  employee?: Employee;
};

export type TodayEntry = {
  slot: string;
  slot_label: string;
  time: string;
  employee: Employee;
};

export type LoginResult = {
  token: string;
  user: { username: string; email: string };
  school: string;
};

/** Thrown for any non-2xx response that isn't a normal scan outcome. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Thrown when the server can't be reached at all. */
export class NetworkError extends Error {}

export function normalizeServerUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  return url;
}

async function request<T>(
  serverUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown; okStatuses?: number[] } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  let response: Response;
  try {
    response = await fetch(`${serverUrl}/api/scanner${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new NetworkError('Cannot reach the server. Check the Wi-Fi connection.');
  } finally {
    clearTimeout(timer);
  }

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: wrong server URL, or an HTML error page.
  }

  if (response.ok || options.okStatuses?.includes(response.status)) {
    if (data === null) throw new ApiError('Unexpected response from the server. Check the server address.', response.status);
    return data as T;
  }

  const message =
    response.status === 404
      ? 'Server address is wrong, or the scanner API is not installed on the server.'
      : data?.message ?? `Server error (${response.status}).`;
  throw new ApiError(message, response.status);
}

export const api = {
  login: (serverUrl: string, email: string, password: string, deviceName: string) =>
    request<LoginResult>(serverUrl, '/login', {
      method: 'POST',
      body: { email, password, device_name: deviceName },
    }),

  logout: (serverUrl: string, token: string) =>
    request<{ message: string }>(serverUrl, '/logout', { method: 'POST', token }),

  // 422 (bad QR) and 404 (unknown employee) are normal scan outcomes with a JSON body.
  scan: (serverUrl: string, token: string, code: string) =>
    request<ScanResult>(serverUrl, '/scan', { method: 'POST', token, body: { code }, okStatuses: [404, 422] }),

  today: (serverUrl: string, token: string) =>
    request<{ date: string; entries: TodayEntry[] }>(serverUrl, '/today', { token }),
};
