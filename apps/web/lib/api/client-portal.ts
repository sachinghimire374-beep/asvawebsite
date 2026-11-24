'use client';

/**
 * Browser API client for the client portal. Deliberately separate from `lib/api/client.ts`: it
 * reads the portal's own CSRF cookie, sends the portal's own CSRF header, refreshes the portal
 * session (never the admin one), and signals its own unauthenticated event. Mixing the two would
 * let an admin session silently satisfy a portal request, or the reverse.
 */
import { ApiError, buildQuery, type RequestOptions } from './client';

export { ApiError } from './client';

const CSRF_COOKIE = 'asva_client_csrf';
const CSRF_HEADER = 'x-client-csrf-token';
const BASE = '/api/v1/client';

/** Fired when the portal session is gone, so the portal shell can redirect to its own login. */
export const CLIENT_UNAUTHENTICATED_EVENT = 'asva:client-unauthenticated';

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  return document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${name}=`))
    ?.split('=')[1];
}

async function ensureCsrf(): Promise<string | undefined> {
  const existing = readCookie(CSRF_COOKIE);
  if (existing) return decodeURIComponent(existing);
  await fetch(`${BASE}/auth/csrf`, { credentials: 'same-origin' });
  const issued = readCookie(CSRF_COOKIE);
  return issued ? decodeURIComponent(issued) : undefined;
}

let refreshing: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const csrf = await ensureCsrf();
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin', headers: csrf ? { [CSRF_HEADER]: csrf } : {} });
      if (res.ok) return true;
      const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      // A concurrent tab already rotated the token; retrying the original request succeeds.
      return body?.error?.code === 'REFRESH_RACE';
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (method !== 'GET') {
    const csrf = await ensureCsrf();
    if (csrf) headers[CSRF_HEADER] = csrf;
  }
  return fetch(`${BASE}${path}${buildQuery(options.query)}`, { method, headers, body, credentials: 'same-origin' });
}

export async function clientApi<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let res = await send(path, options);
  if (res.status === 401 && !options.noRefresh && (await refreshSession())) res = await send(path, options);
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as
      | { error?: { code: string; message: string; details?: { path: string; message: string }[] } }
      | null;
    const error = new ApiError(
      res.status,
      payload?.error?.code ?? 'ERROR',
      payload?.error?.message ?? 'Something went wrong. Please try again.',
      payload?.error?.details,
    );
    if (res.status === 401 && !options.noRefresh && typeof window !== 'undefined' && window.location.pathname.startsWith('/client')) {
      window.dispatchEvent(new CustomEvent(CLIENT_UNAUTHENTICATED_EVENT));
    }
    throw error;
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json()) as { data: T };
  return json.data;
}
