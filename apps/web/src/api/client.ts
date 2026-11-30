export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = 'error') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export type Query = Record<string, string | number | null | undefined>;

/** `?a=1&b=2` without empty values, or '' when nothing is set. */
export function toQuery(params: Query = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export async function get<T>(path: string, query?: Query): Promise<T> {
  return request<T>(`/api${path}${toQuery(query)}`, { headers: { Accept: 'application/json' } });
}

/**
 * A request that changes something. Bodies go as JSON: the server takes
 * nothing else for writes, so other sites cannot submit them as forms.
 */
export function send<T>(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  return request<T>(`/api${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error?.message ?? `Request failed (${res.status})`,
      data?.error?.code,
    );
  }
  return data as T;
}

/** Repository names are plain directory names but encode them anyway. */
export const repoPath = (repo: string) => `/repos/${encodeURIComponent(repo)}`;
