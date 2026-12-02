import { actionSubject } from './action-subject';

export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); this.name = 'ApiError'; }
}
function csrf(): string | undefined {
  const value = document.cookie.split('; ').find(cookie => cookie.startsWith('bg_csrf='))?.slice(8);
  return value === undefined ? undefined : decodeURIComponent(value);
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/') || new URL(path, location.origin).origin !== location.origin) throw new ApiError('FORBIDDEN', 'Same-origin API path required');
  try {
    if (!['GET', 'HEAD', 'OPTIONS'].includes((init.method ?? 'GET').toUpperCase()) && !csrf()) {
      const bootstrap = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      if (!bootstrap.ok && bootstrap.status !== 401) throw new ApiError('INTERNAL_ERROR', 'Could not initialize session');
      if (!csrf()) throw new ApiError('FORBIDDEN', 'Missing CSRF cookie');
    }
    const headers = new Headers(init.headers);
    const token = csrf();
    if (token) headers.set('x-csrf-token', token);
    if (typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');
    const response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    if (response.status === 204) return undefined as T;
    const body = await response.json().catch(() => {
      if (response.ok && headers.has('Idempotency-Key')) throw new ApiError('NETWORK_ERROR', 'The server response was interrupted');
      return null;
    });
    if (!response.ok) throw new ApiError(body?.error?.code ?? 'INTERNAL_ERROR', body?.error?.message ?? 'Request failed', body?.error?.details);
    actionSubject(path, body);
    return body as T;
  } catch (error) {
    if (error instanceof ApiError || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    throw new ApiError('NETWORK_ERROR', 'Unable to reach the server');
  }
}
