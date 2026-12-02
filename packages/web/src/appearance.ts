import { useSyncExternalStore } from 'react';
/**
 * The person's appearance on this device: the light/dark choice, the personal theme, and a theme per App that overrides it inside that App.
 * All are device-local (localStorage); nothing is synced to the account.
 */
export type Appearance = 'system' | 'light' | 'dark';
export const THEMES = ['chalk', 'ocean', 'sand', 'plum', 'pine', 'graphite'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'pine';
const appearanceKey = 'boglya-appearance', themeKey = 'boglya-theme', appThemesKey = 'boglya-app-themes';
/** A theme chosen for one App, by App id. The slug is kept so the first paint of an App page, before the App loads, already uses it. */
type AppThemes = Record<string, { theme: Theme; slug: string }>;
/** --surface of each theme in each scheme (themes.css; a unit test keeps them equal). index.html carries the pine values. */
export const THEME_COLOR: Record<Theme, { light: string; dark: string }> = {
  chalk: { light: '#f7f5f3', dark: '#100e0c' }, ocean: { light: '#f3f6fa', dark: '#0b0f12' }, sand: { light: '#faf5ef', dark: '#120d08' },
  plum: { light: '#f8f4f8', dark: '#100d11' }, pine: { light: '#f3f7f4', dark: '#0c0f0d' }, graphite: { light: '#ebedef', dark: '#020203' },
};
const listeners = new Set<() => void>();
const validAppearance = (value: unknown): Appearance => value === 'light' || value === 'dark' ? value : 'system';
export const validTheme = (value: unknown): Theme => THEMES.includes(value as Theme) ? value as Theme : DEFAULT_THEME;
let appearance: Appearance = 'system', theme: Theme = DEFAULT_THEME, appThemes: AppThemes = {}, scope: string | undefined;
function validAppThemes(text: string | null): AppThemes {
  let parsed: unknown;
  try { parsed = JSON.parse(text ?? '{}'); } catch { return {}; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: AppThemes = {};
  for (const [id, entry] of Object.entries(parsed)) if (entry && typeof entry === 'object' && THEMES.includes((entry as { theme?: unknown }).theme as Theme) && typeof (entry as { slug?: unknown }).slug === 'string') out[id] = { theme: (entry as { theme: Theme }).theme, slug: (entry as { slug: string }).slug };
  return out;
}
/** The theme the page shows: the App's own inside an App that has one, else the person's. */
const shown = (): Theme => (scope !== undefined && appThemes[scope]?.theme) || theme;
function apply(next: { appearance?: Appearance; theme?: Theme }) {
  appearance = next.appearance ?? appearance; theme = next.theme ?? theme;
  const root = document.documentElement, palette = shown();
  if (appearance === 'system') delete root.dataset.theme;
  else root.dataset.theme = appearance === 'dark' ? 'boglya-dark' : 'boglya';
  root.dataset.palette = palette;
  // Page-controlled chrome follows the surface. A WebAPK's out-of-scope bar uses its saved manifest instead (docs/install.md).
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = appearance === 'system' ? (meta.getAttribute('media')?.includes('dark') ? 'dark' : 'light') : appearance;
    meta.content = THEME_COLOR[palette][scheme];
  }
  listeners.forEach(notify => notify());
}
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
/** Runs from main.tsx before the first render, so the stored choice applies without a flash and without an inline script (CSP). */
export function initAppearance(path = location.pathname) {
  appThemes = validAppThemes(read(appThemesKey));
  // An App page: until the App loads (enterApp), its id is known only through the slug of its stored theme.
  const slug = /^\/a\/([^/]+)/.exec(path)?.[1];
  scope = slug === undefined ? undefined : Object.keys(appThemes).find(id => appThemes[id]!.slug === slug);
  apply({ appearance: validAppearance(read(appearanceKey)), theme: validTheme(read(themeKey)) });
  window.addEventListener('storage', event => {
    if (event.key === null) { appThemes = validAppThemes(read(appThemesKey)); apply({ appearance: validAppearance(read(appearanceKey)), theme: validTheme(read(themeKey)) }); }
    else if (event.key === appearanceKey) apply({ appearance: validAppearance(event.newValue) });
    else if (event.key === themeKey) apply({ theme: validTheme(event.newValue) });
    else if (event.key === appThemesKey) { appThemes = validAppThemes(event.newValue); apply({}); }
  });
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* A blocked preference store must not prevent changing the current tab. */ }
}
export function setAppearance(value: Appearance) { store(appearanceKey, value); apply({ appearance: value }); }
export function setTheme(value: Theme) { store(themeKey, value); apply({ theme: value }); }
/** The App's own theme on this device, or undefined to follow the person's theme. */
export function setAppTheme(appId: string, slug: string, value: Theme | undefined) {
  appThemes = { ...appThemes };
  if (value) appThemes[appId] = { theme: value, slug }; else delete appThemes[appId];
  store(appThemesKey, JSON.stringify(appThemes)); apply({});
}
/** The page now shows this App (AppShell); its theme applies until leaveApp. A renamed slug is remembered for the next first paint. */
export function enterApp(appId: string, slug: string) {
  scope = appId;
  const entry = appThemes[appId];
  if (entry && entry.slug !== slug) setAppTheme(appId, slug, entry.theme); else apply({});
}
export function leaveApp(appId: string) { if (scope === appId) { scope = undefined; apply({}); } }
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
export const useAppearance = () => useSyncExternalStore(subscribe, () => appearance);
/** The person's own theme (Account), not an App's. */
export const useTheme = () => useSyncExternalStore(subscribe, () => theme);
export const useAppTheme = (appId: string) => useSyncExternalStore(subscribe, () => appThemes[appId]?.theme);
