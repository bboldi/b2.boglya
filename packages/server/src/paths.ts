/**
 * Boglya's own screens live under HOME, which is also its manifest scope, so an installed Boglya never claims an App's
 * pages at `/a/<slug>/` (docs/install.md). The web app has the same values (web `src/paths.ts`). Protocol URLs that
 * external clients know (`/mcp`, `/.well-known/*`, `/api/auth/*`) did not move.
 */
export const HOME = '/home/';
/** A screen under HOME: `homePath('login')` is `/home/login`. */
export const homePath = (path = '') => HOME + path;
/** The first path segments of the screens that lived at the root before they moved under HOME. */
export const MOVED_SCREENS = ['login', 'setup', 'consent', 'account', 'connections', 'admin', 'app-trash', 'invites', 'recover'] as const;
