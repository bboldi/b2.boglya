import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORM_ICONS, type Color } from '@boglya/app-spec';
import { testDb } from './helpers.ts';
import { create as createApp, update } from './fixtures.ts';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { setMember } from '../src/domain/apps.ts';
import { trashApp } from '../src/domain/appTrash.ts';
import type { Actor } from '../src/domain/policy.ts';
import { buildHttp } from '../src/http/app.ts';
import { appIconSvg, PINE_DARK_SURFACE, RENDERER_VERSION, TILE_COLORS, tileLetter } from '../src/http/appIcon.ts';
import { appPages, appShellHtml, shortName } from '../src/http/routes/appPwa.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const spec = (name: string, extra: Record<string, unknown> = {}) => ({ dslVersion: '2', name, ...extra, entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text', required: true }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }] });
/** The web shell as written; the build keeps these links (scripts/check-build.mjs asserts it for dist). */
const shell = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const cleanups: (() => void)[] = [];
afterEach(() => { for (const f of cleanups.splice(0).reverse()) f(); });

async function world() {
  const db = await testDb(), auth = createAuth(db, cfg), cookies: Record<string, string> = {}, actors: Record<string, Actor> = {};
  for (const personId of ['owner', 'viewer', 'outsider']) {
    const now = new Date().toISOString(), token = `session-${personId}`;
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder,locale) VALUES (?,?,?,1,?,?,0,1,?)').run(personId, personId, `${personId}@x.io`, now, now, 'en');
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(personId, token, personId, new Date(Date.now() + 3600000).toISOString(), now, now);
    cookies[personId] = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', cfg.authSecret).update(token).digest('base64')}`)}`;
    actors[personId] = { via: 'web', personId, isOperator: false, isBuilder: true };
  }
  const app = createApp(db, actors.owner!, spec('Weekly shopping list', { icon: 'shopping-cart', accentColor: 'blue' }));
  setMember(db, actors.owner!, app.appId, 'viewer', 'viewer');
  const http = buildHttp({ db, auth, cfg });
  appPages(http, { db, auth, cfg }, shell);
  cleanups.push(() => { http.dispose(); db.close(); });
  const req = (path: string, person?: string, headers: Record<string, string> = {}) => http.request(`${cfg.publicUrl.origin}${path}`, { headers: { host: cfg.publicUrl.host, ...(person ? { cookie: cookies[person]! } : {}), ...headers } });
  return { db, actors, app, req };
}
function png(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { signature: [...bytes.subarray(0, 8)], chunk: new TextDecoder().decode(bytes.subarray(12, 16)), width: view.getUint32(16), height: view.getUint32(20) };
}

describe('per-App manifest', () => {
  it('describes the App as its own path-scoped PWA, for members only', async () => {
    const w = await world();
    for (const person of ['owner', 'viewer']) {
      const r = await w.req(`/a/${w.app.slug}/manifest.webmanifest`, person);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
      expect(r.headers.get('cache-control')).toBe('private, no-cache');
      const m = await r.json();
      expect(m).toMatchObject({
        id: `/a/${w.app.slug}/?app=${w.app.appId}`, start_url: `/a/${w.app.slug}/?pwa=app`, scope: `/a/${w.app.slug}/`,
        name: 'Weekly shopping list', short_name: 'Weekly', display: 'standalone', background_color: PINE_DARK_SURFACE,
      });
      expect(m).not.toHaveProperty('theme_color');
      expect(m.icons.map((i: { sizes: string; purpose: string; type: string }) => [i.sizes, i.purpose, i.type])).toEqual([['192x192', 'any', 'image/png'], ['512x512', 'any', 'image/png'], ['192x192', 'maskable', 'image/png'], ['512x512', 'maskable', 'image/png']]);
      for (const icon of m.icons) expect(icon.src).toMatch(new RegExp(`^/a/${w.app.slug}/icon-(maskable-)?(192|512)\\.png\\?v=[\\w-]{8}$`));
    }
  });
  it('is 404 for a non-member, a signed-out request, an unknown slug and a trashed App', async () => {
    const w = await world();
    expect((await w.req(`/a/${w.app.slug}/manifest.webmanifest`, 'outsider')).status).toBe(404);
    expect((await w.req(`/a/${w.app.slug}/manifest.webmanifest`)).status).toBe(404);
    expect((await w.req('/a/no-such-app/manifest.webmanifest', 'owner')).status).toBe(404);
    trashApp(w.db, w.actors.owner!, w.app.appId, 'Weekly shopping list');
    expect((await w.req(`/a/${w.app.slug}/manifest.webmanifest`, 'owner')).status).toBe(404);
  });
  it('keeps id, scope and neutral chrome when the App is renamed or recoloured, and updates its icons', async () => {
    const w = await world();
    const before = await (await w.req(`/a/${w.app.slug}/manifest.webmanifest`, 'owner')).json();
    update(w.db, w.actors.owner!, w.app.appId, 1, spec('Groceries', { icon: 'leaf', accentColor: 'green' }));
    const m = await (await w.req(`/a/${w.app.slug}/manifest.webmanifest`, 'owner')).json();
    expect(m).toMatchObject({ id: `/a/${w.app.slug}/?app=${w.app.appId}`, scope: `/a/${w.app.slug}/`, name: 'Groceries', short_name: 'Groceries', background_color: PINE_DARK_SURFACE });
    expect(m).not.toHaveProperty('theme_color');
    expect(m.icons).not.toEqual(before.icons);
  });
  it('shortens long names at a word when it can', () => {
    expect(shortName('Chores')).toBe('Chores');
    expect(shortName('Házimunka beosztás')).toBe('Házimunka');
    expect(shortName('Extraordinarilylongname')).toBe('Extraordinar');
  });
});

describe('per-App icon', () => {
  it('renders full-bleed PNGs at the declared sizes and answers a matching ETag with 304', async () => {
    const w = await world();
    for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512], ['icon-180.png', 180]] as const) {
      const r = await w.req(`/a/${w.app.slug}/${file}`, 'viewer');
      expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/png');
      const info = png(new Uint8Array(await r.arrayBuffer()));
      expect(info).toEqual({ signature: [137, 80, 78, 71, 13, 10, 26, 10], chunk: 'IHDR', width: size, height: size });
      const etag = r.headers.get('etag')!;
      expect(etag).toMatch(/^"[\w-]+"$/);
      const again = await w.req(`/a/${w.app.slug}/${file}`, 'viewer', { 'if-none-match': etag });
      expect(again.status).toBe(304); expect(await again.text()).toBe('');
    }
    expect((await w.req(`/a/${w.app.slug}/icon-64.png`, 'owner')).status).toBe(404);
  });
  it('is public: the same PNG without a session and for a non-member, cached for good only at its versioned URL', async () => {
    const w = await world();
    const member = await w.req(`/a/${w.app.slug}/icon-180.png`, 'owner'), bytes = new Uint8Array(await member.arrayBuffer());
    for (const person of [undefined, 'outsider']) {
      const r = await w.req(`/a/${w.app.slug}/icon-180.png`, person);
      expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/png');
      expect(r.headers.get('etag')).toBe(member.headers.get('etag'));
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
    }
    const html = await (await w.req(`/a/${w.app.slug}/`, 'owner')).text();
    const touchIcon = /<link rel="apple-touch-icon" href="([^"]+)"/.exec(html)![1]!;
    const manifest = await (await w.req(`/a/${w.app.slug}/manifest.webmanifest`, 'owner')).json();
    for (const url of [touchIcon, ...manifest.icons.map((i: { src: string }) => i.src)]) {
      const r = await w.req(url);
      expect(r.status, url).toBe(200); expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    }
    expect(member.headers.get('cache-control')).toBe('public, no-cache');
    expect((await w.req(`/a/${w.app.slug}/icon-180.png?v=stale000`)).headers.get('cache-control')).toBe('public, no-cache');
    expect((await w.req(`/a/${w.app.slug}/icon-180.png`, undefined, { 'if-none-match': member.headers.get('etag')! })).status).toBe(304);
  });
  it('is 404 for an unknown slug, an invalid slug and a trashed App, with or without a session', async () => {
    const w = await world();
    for (const person of [undefined, 'owner']) {
      expect((await w.req('/a/no-such-app/icon-192.png', person)).status).toBe(404);
      expect((await w.req('/a/BAD_slug/icon-192.png', person)).status).toBe(404);
    }
    trashApp(w.db, w.actors.owner!, w.app.appId, 'Weekly shopping list');
    for (const person of [undefined, 'owner']) expect((await w.req(`/a/${w.app.slug}/icon-192.png`, person)).status).toBe(404);
  });
  it('draws the first letter of the name on the accent tile when there is no platform icon', async () => {
    const w = await world();
    let seq = 1;
    const icon = async (name: string, file = 'icon-512.png') => {
      update(w.db, w.actors.owner!, w.app.appId, seq++, spec(name, { accentColor: 'blue' }));
      const r = await w.req(`/a/${w.app.slug}/${file}`);
      expect(r.status).toBe(200);
      const bytes = new Uint8Array(await r.arrayBuffer());
      expect(png(bytes)).toMatchObject({ chunk: 'IHDR', width: Number(/\d+/.exec(file)![0]) });
      return Buffer.from(bytes).toString('base64');
    };
    const b = await icon('Budget'), b2 = await icon('boat club'), o = await icon('őszi teendők'), a = await icon('Árvíztűrő');
    expect(b2).toBe(b); // The same letter, upper-cased: the same picture.
    expect(new Set([b, o, a]).size).toBe(3);
    for (const name of ['Ő', 'Ű', 'É']) expect(await icon(name, 'icon-maskable-192.png')).toBeTruthy();
  });
  it('matches the web tile letter, and falls back to the glyph for a letter the font lacks', () => {
    expect(tileLetter('  őszi ')).toBe('Ő');
    expect(tileLetter('ßeta')).toBe('SS');
    expect(tileLetter('')).toBe('?');
    const svg = (name: string, icon: string | null = null) => appIconSvg({ icon, accentColor: 'teal', name, size: 512, maskable: false });
    expect(svg('őszi')).toContain('font-family="Noto Sans" font-weight="700"');
    expect(svg('őszi')).toMatch(/<text [^>]*fill="#035350">Ő<\/text>/);
    expect(svg('<&>')).toContain('>&#60;</text>');
    expect(svg('Budget', 'shopping-cart')).not.toContain('<text');
    expect(svg('Budget', 'no-such-icon')).toContain('>B</text>');
    for (const name of ['Дом', '家計簿', '🛒 Cart']) expect(svg(name)).toBe(svg('', 'folder'));
  });
  it('changes the ETag with the icon, the colour and the renderer version', async () => {
    const w = await world();
    const etag = async () => (await w.req(`/a/${w.app.slug}/icon-192.png`, 'owner')).headers.get('etag');
    const before = await etag();
    update(w.db, w.actors.owner!, w.app.appId, 1, spec('Weekly shopping list', { icon: 'shopping-cart', accentColor: 'pink' }));
    const recoloured = await etag();
    update(w.db, w.actors.owner!, w.app.appId, 2, spec('Weekly shopping list', { icon: 'gift', accentColor: 'pink' }));
    expect(new Set([before, recoloured, await etag()]).size).toBe(3);
    expect(RENDERER_VERSION).toBe(`resvg-wasm@${JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['@resvg/resvg-wasm']}`);
  });
  it('draws every platform icon on the accent tile, and the letter tile for an unknown one', () => {
    for (const icon of PLATFORM_ICONS) expect(appIconSvg({ icon, accentColor: 'teal', size: 192, maskable: true })).toContain(`fill="${TILE_COLORS.teal.bg}"`);
    expect(appIconSvg({ icon: 'no-such-icon', accentColor: null, name: 'Kert', size: 192, maskable: false })).toBe(appIconSvg({ icon: null, accentColor: 'green', name: 'kert', size: 192, maskable: false }));
  });
  it('uses the tile colours and the dark Pine surface that web themes.css ships', () => {
    const css = readFileSync(new URL('../../web/src/themes.css', import.meta.url), 'utf8');
    for (const color of Object.keys(TILE_COLORS) as Color[]) {
      const rule = new RegExp(`\\.app-tile-${color}\\s*\\{\\s*--tile-bg: light-dark\\((#[0-9a-f]{6}),[^)]*\\);\\s*--tile-fg: light-dark\\((#[0-9a-f]{6}),`).exec(css);
      expect(rule?.slice(1), color).toEqual([TILE_COLORS[color].bg, TILE_COLORS[color].fg]);
    }
    expect(/\[data-palette="pine"\]\s*\{\s*--surface: light-dark\(#[0-9a-f]{6},\s*(#[0-9a-f]{6})/.exec(css)?.[1]).toBe(PINE_DARK_SURFACE);
  });
});

describe('App page HTML', () => {
  it("links the App's manifest and touch icon for members, and the default shell everywhere else, under the same CSP", async () => {
    const w = await world();
    for (const path of [`/a/${w.app.slug}`, `/a/${w.app.slug}/`, `/a/${w.app.slug}/v/all`, `/a/${w.app.slug}/r/r_x?from=all`]) {
      const r = await w.req(path, 'viewer');
      expect(r.status).toBe(200); expect(r.headers.get('content-security-policy')).toBe(CSP); expect(r.headers.get('cache-control')).toBe('no-store');
      const html = await r.text();
      expect(html).toContain(`<link rel="manifest" href="/a/${w.app.slug}/manifest.webmanifest" crossorigin="use-credentials" />`);
      expect(html).toMatch(new RegExp(`<link rel="apple-touch-icon" href="/a/${w.app.slug}/icon-180\\.png\\?v=[\\w-]{8}" />`));
      expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Weekly shopping list" />');
      expect(html).not.toContain('href="/manifest.webmanifest"');
      expect(html).not.toContain('href="/apple-touch-icon.png"');
      expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/icon.svg" />');
      expect(html.replace(/<link rel="manifest"[^>]*>|<link rel="apple-touch-icon"[^>]*>(<meta [^>]*>)*/g, '')).toBe(shell.replace(/<link rel="manifest"[^>]*>|<link rel="apple-touch-icon"[^>]*>/g, ''));
    }
    for (const [path, person] of [[`/a/${w.app.slug}`, 'outsider'], [`/a/${w.app.slug}/v/all`, undefined], ['/a/unknown-app', 'owner'], ['/a/BAD_slug', 'owner']] as const) {
      const r = await w.req(path, person);
      expect(r.status).toBe(200); expect(r.headers.get('content-security-policy')).toBe(CSP);
      expect(await r.text()).toBe(shell);
    }
  });
  it('escapes the App name and leaves a shell without the default links unchanged', () => {
    const app = { appId: 'a_1', slug: 'x', name: '<b>"Tom & Jerry\'s"</b>', icon: null, accentColor: null };
    expect(appShellHtml(shell, app)).toContain('content="&#60;b&#62;&#34;Tom &#38; Jerry&#39;s&#34;&#60;/b&#62;"');
    expect(appShellHtml('<!doctype html><title>x</title>', app)).toBeNull();
    expect(appShellHtml(shell.replace('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />', ''), app)).toBeNull();
  });
});
