import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
afterEach(() => { vi.unstubAllGlobals(); document.cookie = 'bg_csrf=; Max-Age=0; path=/'; });
it('bootstraps CSRF before the first mutation, including an anonymous 401', async () => {
  const fetch = vi.fn().mockImplementationOnce(async () => { document.cookie = 'bg_csrf=first-token; path=/'; return new Response('', { status: 401 }); }).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  expect(await api('/api/setup', { method: 'POST', body: '{}' })).toBeUndefined();
  expect(fetch.mock.calls[0]![0]).toBe('/api/me');
  const options = fetch.mock.calls[1]![1];
  expect(new Headers(options.headers).get('x-csrf-token')).toBe('first-token');
  expect(options.credentials).toBe('same-origin');
  expect(options.cache).toBe('no-store');
});
it('adds the current cookie and preserves structured API errors', async () => {
  document.cookie = 'bg_csrf=abc%3Ddef; path=/';
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Invalid', details: { field: 'name' } } }), { status: 400 }));
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/me', { method: 'PATCH' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: 'Invalid', details: { field: 'name' } });
  expect(new Headers(fetch.mock.calls[0]![1].headers).get('x-csrf-token')).toBe('abc=def');
});
it('rejects external URLs before sending any credentials or CSRF', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(api('https://evil.example/api')).rejects.toBeInstanceOf(ApiError);
  await expect(api('//evil.example/api')).rejects.toBeInstanceOf(ApiError);
  expect(fetch).not.toHaveBeenCalled();
});
it('normalizes network and non-JSON errors without leaking a response into the UI', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 502 })));
  await expect(api('/api/me')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  await expect(api('/api/me')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
});

it('publishes the refreshed Action subject only for successful Action responses', async () => {
  const { onActionSubject } = await import('./action-subject');
  const subject = { id: 'r1', entity: 'habit', values: { total: 2 } };
  const listener = vi.fn(), stop = onActionSubject(listener);
  document.cookie = 'bg_csrf=test; path=/';
  try {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({ subject, created: [], updated: [] }))));
    await api('/api/apps/app/actions/run', { method: 'POST' });
    expect(listener).toHaveBeenCalledExactlyOnceWith('app', subject);
    await api('/api/apps/app/records/r1');
    expect(listener).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ subject: null }))));
    await api('/api/apps/app/actions/run', { method: 'POST' });
    expect(listener).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ subject }), { status: 403 })));
    await expect(api('/api/apps/app/actions/run', { method: 'POST' })).rejects.toBeInstanceOf(ApiError);
    expect(listener).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});

it('treats an interrupted successful write response as uncertain so its key can be retried', async () => {
  document.cookie = 'bg_csrf=token; path=/';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"id":', { status: 201 })));
  await expect(api('/api/apps/a/records', { method: 'POST', headers: { 'Idempotency-Key': 'intent' }, body: '{}' })).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
});
