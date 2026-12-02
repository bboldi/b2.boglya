import type { Context, Hono } from 'hono';
import { appearanceBySlug, iconAppearanceBySlug } from '../../domain/apps.ts';
import { notFound } from '../../errors.ts';
import { appIconEtag, ICON_SIZES, PINE_DARK_SURFACE, renderAppIcon, type IconSize } from '../appIcon.ts';
import { resolveActor, type HttpDeps, type HttpEnv } from '../security.ts';

/**
 * An App installed as its own PWA (docs/install.md). Path-scoped: the App's pages live under `/a/<slug>/`, so the
 * manifest scope is that prefix. A slug never changes after creation (a rename keeps it), and the manifest `id` also
 * carries the App id, so a slug reused after a purge can never be mistaken for the App installed before.
 */
type Appearance = NonNullable<ReturnType<typeof appearanceBySlug>>;
const SLUG = /^[a-z0-9-]{1,40}$/;
/** Marks a launch from the installed App's icon; the web reads it once to enter App mode (web `appMode.ts`). */
export const APP_MODE_MARKER = 'pwa=app';
/** Chrome shows at most about 12 characters under an icon; cut at a word when one fits. */
export function shortName(name: string): string {
  const chars = [...name.trim()];
  if (chars.length <= 12) return chars.join('');
  const first = name.trim().split(/\s+/)[0]!;
  return [...first].length <= 12 ? first : chars.slice(0, 12).join('').trim();
}
const scopeOf = (slug: string) => `/a/${slug}/`;
/** A short content version on icon URLs, so a changed icon, letter or colour is a new URL and installed copies can notice it. */
const iconVersion = (etag: string) => etag.slice(1, 9);
const iconUrl = (app: Appearance, size: IconSize, maskable: boolean) =>
  `${scopeOf(app.slug)}icon-${maskable ? 'maskable-' : ''}${size}.png?v=${iconVersion(appIconEtag({ icon: app.icon, accentColor: app.accentColor, name: app.name, size, maskable }))}`;

export function appManifest(app: Appearance) {
  const scope = scopeOf(app.slug);
  return {
    id: `${scope}?app=${app.appId}`,
    name: app.name,
    short_name: shortName(app.name),
    start_url: `${scope}?${APP_MODE_MARKER}`,
    scope,
    display: 'standalone',
    // No theme_color: out-of-scope chrome must follow the browser's scheme, not a fixed light tile.
    background_color: PINE_DARK_SURFACE,
    icons: [
      { src: iconUrl(app, 192, false), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: iconUrl(app, 512, false), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: iconUrl(app, 192, true), sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: iconUrl(app, 512, true), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

/** The signed-in member's view of the App behind a slug, or null: anyone else learns nothing, not even that it exists. */
async function lookup(c: Context<HttpEnv>, deps: HttpDeps, slug: string | undefined): Promise<Appearance | null> {
  if (!slug || !SLUG.test(slug)) return null;
  const actor = await resolveActor(c, deps);
  return actor ? appearanceBySlug(deps.db, actor, slug) : null;
}

/**
 * The manifest needs the person's session and App membership, the same as the App itself. The icon PNGs are public
 * (the owner's decision, docs/install.md): platforms such as iOS fetch the touch icon without cookies. So anyone who
 * knows a slug can learn that the App exists, and its icon, accent colour and, for a letter tile, its first letter.
 */
export function appPwa(h: Hono<HttpEnv>, deps: HttpDeps) {
  h.get('/a/:slug/manifest.webmanifest', async (c) => {
    const app = await lookup(c, deps, c.req.param('slug'));
    if (!app) throw notFound();
    c.header('Cache-Control', 'private, no-cache');
    return c.body(JSON.stringify(appManifest(app)), 200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
  });
  h.get('/a/:slug/:file{icon-[a-z0-9-]+\\.png}', async (c) => {
    const match = /^icon-(maskable-)?([0-9]+)\.png$/.exec(c.req.param('file'));
    const size = Number(match?.[2]) as IconSize, maskable = !!match?.[1];
    if (!ICON_SIZES.includes(size)) throw notFound();
    const slug = c.req.param('slug');
    const app = SLUG.test(slug) ? iconAppearanceBySlug(deps.db, slug) : null;
    if (!app) throw notFound();
    const request = { icon: app.icon, accentColor: app.accentColor, name: app.name, size, maskable };
    const etag = appIconEtag(request);
    // A URL whose ?v= names this content never changes (a new icon is a new URL); any other URL revalidates.
    c.header('Cache-Control', c.req.query('v') === iconVersion(etag) ? 'public, max-age=31536000, immutable' : 'public, no-cache'); c.header('ETag', etag);
    if ((c.req.header('if-none-match') ?? '').split(',').some((tag) => tag.trim() === etag)) return c.body(null, 304);
    const { png } = await renderAppIcon(request);
    return c.body(png as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'image/png' });
  });
}

const escape = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const MANIFEST_LINK = /<link rel="manifest" href="\/manifest\.webmanifest"\s*\/?>/;
const TOUCH_ICON_LINK = /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"\s*\/?>/;
/**
 * The shell for one App's pages: its manifest and touch icon instead of Boglya's. This must be in the HTML, as iOS
 * ignores a manifest swapped by script. Returns null when the shell no longer has the default links (then the default
 * shell is served unchanged, and a test fails).
 */
export function appShellHtml(shell: string, app: Appearance): string | null {
  if (!MANIFEST_LINK.test(shell) || !TOUCH_ICON_LINK.test(shell)) return null;
  const name = escape(app.name), scope = scopeOf(app.slug);
  // The manifest needs the session cookie: without use-credentials a browser fetches it without cookies (MDN, link rel=manifest).
  return shell
    .replace(MANIFEST_LINK, () => `<link rel="manifest" href="${scope}manifest.webmanifest" crossorigin="use-credentials" />`)
    .replace(TOUCH_ICON_LINK, () => `<link rel="apple-touch-icon" href="${escape(iconUrl(app, 180, false))}" />`
      + `<meta name="apple-mobile-web-app-title" content="${name}" /><meta name="application-name" content="${name}" />`
      + '<meta name="apple-mobile-web-app-capable" content="yes" /><meta name="mobile-web-app-capable" content="yes" />');
}

/** HTML for App paths (`/a/<slug>` and below): the App's own shell for its members; everyone else gets the default shell. */
export function appPages(h: Hono<HttpEnv>, deps: HttpDeps, shell: string) {
  const page = async (c: Context<HttpEnv>) => {
    const app = await lookup(c, deps, c.req.param('slug'));
    return c.html((app && appShellHtml(shell, app)) ?? shell);
  };
  h.get('/a/:slug', page);
  h.get('/a/:slug/*', page);
}
