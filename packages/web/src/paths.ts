/**
 * Where Boglya's own screens live (docs/install.md, "Boglya and installed Apps").
 *
 * Every screen that is not an App page lives under HOME, and Boglya's manifest scope is HOME. App pages stay at
 * `/a/<slug>/`, outside it, so an installed Boglya never claims an App's pages and each App can be installed on its own.
 * The server redirects the old paths with a 302 (server `http/routes/homePaths.ts`); `legacyPath` does the same in the
 * client for a shell that was already loaded (an offline start, an old link inside the page).
 */
export const HOME = '/home/';
/** A path under HOME: `homePath('account')` is `/home/account`. */
export const homePath = (path = '') => HOME + path;
/** The first path segments of the screens that lived at the root before they moved under HOME. */
export const MOVED_SCREENS = ['login', 'setup', 'consent', 'account', 'connections', 'admin', 'app-trash', 'invites', 'recover'] as const;
/** The new path of an old one (`/` and `/home` give HOME), or null when the path did not move. */
export function legacyPath(pathname: string): string | null {
  if (pathname === '/' || pathname === '/home') return HOME;
  const first = pathname.split('/')[1] ?? '';
  return (MOVED_SCREENS as readonly string[]).includes(first) ? '/home' + pathname : null;
}
