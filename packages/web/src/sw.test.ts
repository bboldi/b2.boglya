import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
it('does not intercept private URLs and never puts navigation responses into the cache', async () => {
  const handlers = new Map<string, (event: any) => void>();
  const put = vi.fn();
  const match = vi.fn().mockResolvedValue(new Response('shell'));
  vi.stubGlobal('self', { location: { origin: 'https://boglya.example' }, addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler) });
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue({ put, match }) });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  await import('./sw');
  expect(handlers.has('fetch')).toBe(true);
  for (const path of ['/api/me', '/api/auth/get-session', '/mcp', '/events', '/setup?token=secret', '/invites/secret', '/recover/secret', '/login?sig=secret']) {
    const respondWith = vi.fn(); handlers.get('fetch')!({ request: { method: 'GET', url: 'https://boglya.example' + path, mode: 'navigate' }, respondWith }); expect(respondWith).not.toHaveBeenCalled();
  }
  // An App's page links that App's manifest (server-rendered per person), so it is never answered from, or put into, the shell cache.
  for (const [path, mode] of [['/a/chores', 'navigate'], ['/a/chores/', 'navigate'], ['/a/chores/?pwa=app', 'navigate'], ['/a/chores/settings?install=1', 'navigate'], ['/a/chores/manifest.webmanifest', 'cors'], ['/a/chores/icon-192.png?v=abc', 'no-cors'], ['/a/chores/icon-maskable-512.png', 'no-cors']]) {
    const respondWith = vi.fn(); handlers.get('fetch')!({ request: { method: 'GET', url: 'https://boglya.example' + path, mode }, respondWith }); expect(respondWith, path).not.toHaveBeenCalled();
  }
  // Boglya's other screens under /home/ go to the network too; only Home and sign-in have an offline shell.
  for (const path of ['/home/account', '/home/connections', '/home/admin', '/home/app-trash', '/home/consent', '/home/setup?token=secret', '/home/invites/secret', '/home/recover/secret', '/home/login?sig=secret', '/home']) {
    const respondWith = vi.fn(); handlers.get('fetch')!({ request: { method: 'GET', url: 'https://boglya.example' + path, mode: 'navigate' }, respondWith }); expect(respondWith, path).not.toHaveBeenCalled();
  }
  // Home and sign-in, and their old paths (a Boglya installed before the move starts at `/` until its manifest updates).
  for (const path of ['/home/', '/home/login', '/', '/login']) {
    match.mockClear();
    const respondWith = vi.fn(); handlers.get('fetch')!({ request: { method: 'GET', url: 'https://boglya.example' + path, mode: 'navigate' }, respondWith });
    expect(await respondWith.mock.calls[0]![0], path).toBeInstanceOf(Response);
    expect(match).toHaveBeenCalledWith('/index.html');
  }
  for (const path of ['/icon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png', '/icon-monochrome-512.png']) {
    match.mockClear();
    const request = { method: 'GET', url: 'https://boglya.example' + path, mode: 'no-cors' };
    const respondWith = vi.fn(); handlers.get('fetch')!({ request, respondWith });
    expect(await respondWith.mock.calls[0]![0], path).toBeInstanceOf(Response);
    expect(match).toHaveBeenCalledWith(request);
  }
  expect(put).not.toHaveBeenCalled();
});

it('shows reminders with the squircle Boglya PNG', async () => {
  const { showReminder } = await import('./push-payload');
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const payload = { id: 'a'.repeat(64), title: 'Tasks', body: 'secret title', url: '/a/tasks/r/r_123' };
  await showReminder({ registration: { showNotification } } as unknown as ServiceWorkerGlobalScope, payload);
  expect(showNotification).toHaveBeenCalledWith('Tasks', { body: payload.body, tag: payload.id, icon: '/icon-192.png', data: { url: payload.url } });
});
