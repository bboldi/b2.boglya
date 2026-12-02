import type { Context, Hono } from 'hono';
import { HOME, MOVED_SCREENS } from '../../paths.ts';
import type { HttpEnv } from '../security.ts';

/**
 * Old paths of Boglya's screens (before they moved under HOME, `src/paths.ts`): old bookmarks, emailed invitation and
 * recovery links, and installed shortcuts keep working with a 302 to the new path and the same query. A browser keeps
 * the fragment across a redirect whose Location has none (RFC 9110 §10.2.2). `/home` without the slash is outside the
 * scope, so it goes to HOME too.
 */
export function homeRedirects(h: Hono<HttpEnv>) {
  const toHome = (c: Context<HttpEnv>) => c.redirect(HOME + new URL(c.req.url).search, 302);
  const moved = (c: Context<HttpEnv>) => { const url = new URL(c.req.url); return c.redirect('/home' + url.pathname + url.search, 302); };
  h.get('/', toHome);
  h.get('/home', toHome);
  for (const first of MOVED_SCREENS) { h.get(`/${first}`, moved); h.get(`/${first}/*`, moved); }
}
