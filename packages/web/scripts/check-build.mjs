import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const dist = new URL('../dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
assert(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'App shell must not contain inline scripts');
const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1].split(';').map(directive => directive.trim()) ?? [];
assert(policy.includes("script-src 'self'"), "App shell must keep script-src exactly 'self'");
assert(policy.includes("style-src 'self' 'unsafe-inline'"), 'App shell allows inline styles and nothing more for styles (ADR 0006)');
for (const directive of ["default-src 'self'", "img-src 'self'", "font-src 'self'", "object-src 'none'"]) assert(policy.includes(directive), `App shell must keep ${directive}`);
// The server swaps exactly these two links for an App's own on App pages (server http/routes/appPwa.ts).
assert(/<link rel="manifest" href="\/manifest\.webmanifest"\s*\/?>/.test(html), 'App shell must link the default manifest in the form the server replaces on App pages');
assert(/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"\s*\/?>/.test(html), 'App shell must link the default touch icon in the form the server replaces on App pages');
assert(/<link rel="icon" type="image\/svg\+xml" href="\/icon\.svg"\s*\/?>/.test(html), 'App shell must link the squircle SVG favicon');
assert(/<link rel="icon" type="image\/png" sizes="32x32" href="\/favicon-32\.png"\s*\/?>/.test(html), 'App shell must link the PNG favicon fallback');
// Boglya's scope must not contain an App's `/a/<slug>/` (docs/install.md); the id stays "/" so installed copies update in place.
const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', dist), 'utf8'));
assert.deepEqual([manifest.id, manifest.start_url, manifest.scope], ['/', '/home/', '/home/'], 'Boglya manifest must keep id "/" and use scope and start_url "/home/"');
assert.equal(manifest.background_color, '#0c0f0d', 'Boglya splash must stay dark');
assert.deepEqual(manifest.icons.map(icon => [icon.sizes, icon.purpose]), [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable'], ['512x512', 'monochrome']], 'Boglya icons must have separate purposes');
for (const icon of manifest.icons) {
  assert.equal(icon.type, 'image/png');
  const png = readFileSync(new URL('.' + icon.src, dist));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${icon.src} must be a PNG`);
  assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, `${icon.src} must have its declared dimensions`);
}
const forbiddenUrls =css => (css.match(/url\(\s*['"]?[^)'"]*/gi) ?? []).filter(url => /^url\(\s*['"]?\s*(data:|[a-z][a-z0-9+.-]*:|\/\/)/i.test(url));
for (const sample of ['URL(https://x.invalid/a.svg)', 'url( "data:image/svg+xml,a")', "url('//cdn.invalid/f.woff2')", 'Url(DATA:x)']) assert.equal(forbiddenUrls(`a{b:${sample}}`).length, 1, `URL audit must catch ${sample}`);
assert.equal(forbiddenUrls('a{b:url(./local.png)}').length, 0, 'URL audit must allow same-origin relative URLs');
for (const css of readdirSync(new URL('assets/', dist)).filter(path => path.endsWith('.css'))) {
  assert.deepEqual(forbiddenUrls(readFileSync(new URL('assets/' + css, dist), 'utf8')), [], `CSS ${css} must not reference data: or remote URLs (CSP img-src/font-src 'self')`);
}
const handlers = new Map();
let requests, activated = false;
runInNewContext(readFileSync(new URL('sw.js', dist), 'utf8'), {
  self: { addEventListener: (name, handler) => handlers.set(name, handler), skipWaiting: async () => { assert(requests, 'Cache the shell before activation'); activated = true; } },
  Request: class extends Request { constructor(path, init) { super(new URL(path, 'https://boglya.example'), init); } },
  caches: { open: async name => { assert(name.startsWith('boglya-shell-')); return { addAll: async items => { requests = items; } }; } },
});
let installed;
handlers.get('install')({ waitUntil: promise => { installed = promise; } });
await installed;
assert(activated, 'New workers must activate while existing tabs remain open');
const expected = ['/index.html', '/manifest.webmanifest', '/icon.svg', '/favicon-32.png', '/apple-touch-icon.png', ...manifest.icons.map(icon => icon.src), ...readdirSync(new URL('assets/', dist)).filter(path => /\.(js|css)$/.test(path)).map(path => '/assets/' + path)].sort();
assert.deepEqual(Array.from(requests, request => new URL(request.url).pathname).sort(), expected, 'Precache must contain every built shell asset and nothing else');
for (const path of expected) assert(readFileSync(new URL('.' + path, dist)).length, `${path} must exist in the build`);
assert(requests.every(request => request.credentials === 'omit'), 'Shell precache must omit session cookies');
console.log('Production shell/CSP/precache checks passed');
