import { afterEach, expect, it } from 'vitest';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { buildHttp } from '../src/http/app.ts';
import { appManifest } from '../src/http/routes/appPwa.ts';
import { HOME, homePath, MOVED_SCREENS } from '../src/paths.ts';
import { testDb } from './helpers.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const cleanups: (() => void)[] = [];
afterEach(() => { for (const f of cleanups.splice(0).reverse()) f(); });
async function world() {
  const db = await testDb(), auth = createAuth(db, cfg), http = buildHttp({ db, auth, cfg });
  cleanups.push(() => { http.dispose(); db.close(); });
  return (path: string, init: RequestInit = {}) => http.request(`${cfg.publicUrl.origin}${path}`, { ...init, headers: { host: cfg.publicUrl.host, accept: 'text/html', ...init.headers } });
}

it('redirects every old path of a moved screen to its place under /home/ with a 302, keeping the query', async () => {
  const req = await world();
  const cases: [string, string][] = [
    ['/', '/home/'], ['/?from=mail', '/home/?from=mail'], ['/home', '/home/'], ['/home?x=1', '/home/?x=1'],
    ['/login', '/home/login'], ['/login?next=%2Fa%2Fchores%2Fr%2Fr_1', '/home/login?next=%2Fa%2Fchores%2Fr%2Fr_1'],
    ['/consent?client_id=c&sig=a%2Bb', '/home/consent?client_id=c&sig=a%2Bb'], ['/setup?token=t', '/home/setup?token=t'],
    ['/invites/t0k', '/home/invites/t0k'], ['/recover/t0k', '/home/recover/t0k'], ['/account', '/home/account'], ['/account/', '/home/account/'],
    ['/connections', '/home/connections'], ['/admin', '/home/admin'], ['/app-trash', '/home/app-trash'],
  ];
  for (const [from, to] of cases) {
    const r = await req(from);
    expect([r.status, r.headers.get('location')], from).toEqual([302, to]);
    expect((await req(from, { method: 'HEAD' })).status, `HEAD ${from}`).toBe(302);
  }
  expect(MOVED_SCREENS.map((first) => homePath(first))).toEqual(MOVED_SCREENS.map((first) => `/home/${first}`));
});

it('leaves App pages, the API, MCP and OAuth discovery where they are', async () => {
  const req = await world();
  for (const path of ['/a/chores', '/a/chores/', '/a/chores/manifest.webmanifest', '/home/', '/home/account', '/api/me', '/mcp', '/accounts', '/homework', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    expect((await req(path)).status, path).not.toBe(302);
  }
  expect((await req('/.well-known/oauth-authorization-server', { headers: { accept: 'application/json' } })).status).toBe(200);
  expect((await req('/login', { method: 'POST' })).status).toBe(404);
});

it("keeps every App's scope and Boglya's scope apart", () => {
  const manifest = appManifest({ appId: 'a_1', slug: 'home', name: 'Home', icon: null, accentColor: null });
  // Even an App whose slug is "home" lives at /a/home/, outside Boglya's /home/, and Boglya's scope is outside the App's.
  expect(manifest.scope).toBe('/a/home/');
  expect(manifest.scope.startsWith(HOME)).toBe(false);
  expect(HOME.startsWith(manifest.scope)).toBe(false);
});
