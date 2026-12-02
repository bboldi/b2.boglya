export const SHELL_FILES: readonly string[] = [
  '/index.html', '/manifest.webmanifest', '/icon.svg', '/favicon-32.png', '/apple-touch-icon.png',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png', '/icon-monochrome-512.png',
];
export function isShellRequest(request: Pick<Request, 'method' | 'url'>, origin: string): boolean {
  const url = new URL(request.url);
  return request.method === 'GET' && url.origin === origin && !url.search && (
    SHELL_FILES.includes(url.pathname) || /^\/assets\/[\w-]+\.(js|css)$/.test(url.pathname)
  );
}
/**
 * The only navigations answered from the cached default shell when offline: Boglya's Home and its sign-in page
 * (`paths.ts`; written out here so the service worker stays one file that shares no chunk with the page, and
 * `paths.test.ts` keeps them equal). `/` and `/login` are their old paths: a Boglya installed before the move starts at
 * `/` until the browser picks up the new manifest, and the shell's router sends both on. App pages are never among them.
 */
export const OFFLINE_NAVIGATIONS: readonly string[] = ['/home/', '/home/login', '/', '/login'];
