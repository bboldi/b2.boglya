import { expect, it } from 'vitest';
import manifestText from '../public/manifest.webmanifest?raw';
import { HOME, homePath, legacyPath } from './paths';
import { OFFLINE_NAVIGATIONS } from './shell-cache';

const manifest = JSON.parse(manifestText) as Record<string, unknown>;
/** Prefix match, as the Web App Manifest spec defines scope. */
const inScope = (path: string, scope: string) => new URL(path, 'https://boglya.example').href.startsWith(new URL(scope, 'https://boglya.example').href);

it("Boglya's manifest is scoped to Home, keeps its id, and never contains an App's pages", () => {
  expect(manifest).toMatchObject({ id: '/', start_url: HOME, scope: HOME });
  expect(inScope(String(manifest.start_url), String(manifest.scope))).toBe(true);
  for (const path of ['/a/chores/', '/a/chores/v/all', '/a/home/', '/a/chores/?pwa=app']) expect(inScope(path, HOME), path).toBe(false);
  for (const path of ['/home/', '/home/login', '/home/account', '/home/connections', '/home/admin', '/home/app-trash', '/home/consent']) expect(inScope(path, HOME), path).toBe(true);
  expect(inScope(HOME, '/a/chores/')).toBe(false);
});
it('maps every old path of a moved screen to its new one, and leaves App and protocol paths alone', () => {
  expect(homePath('account')).toBe('/home/account');
  expect(Object.fromEntries(['/', '/home', '/login', '/setup', '/consent', '/account', '/account/', '/connections', '/admin', '/app-trash', '/invites/t0k', '/recover/t0k'].map(path => [path, legacyPath(path)]))).toEqual({
    '/': '/home/', '/home': '/home/', '/login': '/home/login', '/setup': '/home/setup', '/consent': '/home/consent', '/account': '/home/account', '/account/': '/home/account/',
    '/connections': '/home/connections', '/admin': '/home/admin', '/app-trash': '/home/app-trash', '/invites/t0k': '/home/invites/t0k', '/recover/t0k': '/home/recover/t0k',
  });
  for (const path of ['/home/', '/home/account', '/a/chores', '/a/chores/settings', '/mcp', '/.well-known/oauth-authorization-server', '/api/me', '/accounts', '/nope']) expect(legacyPath(path), path).toBeNull();
});
it('answers only Home and sign-in (new and old paths) from the offline shell', () => {
  expect([...OFFLINE_NAVIGATIONS].sort()).toEqual(['/', '/home/', '/home/login', '/login']);
  expect(OFFLINE_NAVIGATIONS.slice(0, 2)).toEqual([HOME, homePath('login')]);
  expect(OFFLINE_NAVIGATIONS.slice(2).map(legacyPath)).toEqual([HOME, homePath('login')]);
});
