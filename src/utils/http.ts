/** Thin fetch wrapper: timeouts, no retries, and an injectable implementation for tests. */

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
}

export interface RequestOptions {
  method?: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

export async function request(
  fetchImpl: typeof fetch,
  url: string,
  options: RequestOptions = {},
): Promise<HttpResponse> {
  const { method = 'GET', headers = {}, body, timeoutMs = 15_000 } = options;
  const response = await fetchImpl(url, {
    method,
    headers,
    body,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = method === 'HEAD' ? '' : await response.text();
  return { status: response.status, ok: response.ok, headers: response.headers, text };
}

/** Request that throws on non-2xx and parses JSON. Used for API calls where failure must be loud. */
export async function requestJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const response = await request(fetchImpl, url, options);
  if (!response.ok) {
    throw new HttpError(
      `Request failed with ${response.status}: ${response.text.slice(0, 300)}`,
      response.status,
      url,
    );
  }
  if (response.text.trim() === '') return undefined as T;
  try {
    return JSON.parse(response.text) as T;
  } catch {
    throw new HttpError(`Invalid JSON from ${url}`, response.status, url);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'request timed out';
    return error.message;
  }
  return String(error);
}
