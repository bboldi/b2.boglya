import { TestRouter } from './test-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRoutes } from './router';
import { setLocale } from './i18n';
import { appModeSlug, documentAppSlug, installState, isIos, recordLaunch, resetAppMode, setInstallPrompt } from './install';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
vi.mock('./live', () => ({ useLive: vi.fn() }));

/** A window as far as App mode reads it. */
function fakeWindow(href: string, standalone: boolean, stored: Record<string, string> = {}) {
  const store = new Map(Object.entries(stored)), replaced: string[] = [];
  const win = {
    location: { href },
    history: { state: { idx: 0 }, replaceState: (_state: unknown, _title: string, url: string) => { replaced.push(url); } },
    matchMedia: (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }),
    navigator: {},
    sessionStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } },
  } as unknown as Window;
  return { win, store, replaced };
}

describe('App mode detection', () => {
  it('enters App mode only when an installed App starts at its own marker, and removes the marker', () => {
    const app = fakeWindow('https://b.example/a/chores/?pwa=app', true);
    recordLaunch(app.win);
    expect(app.replaced).toEqual(['/a/chores/']); expect(appModeSlug(app.win)).toBe('chores');
    // The marker opened in a browser tab: no App mode, and the address is still cleaned.
    const tab = fakeWindow('https://b.example/a/chores/?pwa=app&x=1#top', false);
    recordLaunch(tab.win);
    expect(tab.replaced).toEqual(['/a/chores/?x=1#top']); expect(appModeSlug(tab.win)).toBeNull(); expect(tab.store.size).toBe(0);
    // The main Boglya PWA, even on an App page: standalone, but never launched with the marker.
    const boglya = fakeWindow('https://b.example/a/chores/r/r_1', true);
    recordLaunch(boglya.win);
    expect(boglya.replaced).toEqual([]); expect(appModeSlug(boglya.win)).toBeNull();
    // A marker outside an App path is ignored.
    const home = fakeWindow('https://b.example/?pwa=app', true);
    recordLaunch(home.win); expect(appModeSlug(home.win)).toBeNull();
  });
  it('keeps App mode across in-App navigation and reloads of the same window, and only while standalone', () => {
    expect(appModeSlug(fakeWindow('https://b.example/a/chores/v/week', true, { 'boglya.appMode': 'chores' }).win)).toBe('chores');
    expect(appModeSlug(fakeWindow('https://b.example/a/chores/v/week', false, { 'boglya.appMode': 'chores' }).win)).toBeNull();
  });
  it('reads which manifest the document links', () => {
    const doc = document.implementation.createHTMLDocument('');
    expect(documentAppSlug(doc)).toBeNull();
    doc.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">'; expect(documentAppSlug(doc)).toBeNull();
    doc.head.innerHTML = '<link rel="manifest" href="/a/chores/manifest.webmanifest" crossorigin="use-credentials">'; expect(documentAppSlug(doc)).toBe('chores');
  });
});

describe('install button states', () => {
  it('is hidden in the App itself, loads the App page first elsewhere, then prompts or explains', () => {
    const base = { slug: 'chores', appMode: null, documentSlug: 'chores', prompt: false };
    expect(installState({ ...base, appMode: 'chores' })).toBe('hidden');
    expect(installState({ ...base, appMode: 'chores', documentSlug: null, prompt: true })).toBe('hidden');
    expect(installState({ ...base, appMode: 'shopping' })).toBe('instructions');
    expect(installState({ ...base, documentSlug: null, prompt: true })).toBe('reload');
    expect(installState({ ...base, documentSlug: 'shopping', prompt: true })).toBe('reload');
    expect(installState({ ...base, prompt: true })).toBe('prompt');
    expect(installState(base)).toBe('instructions');
  });
  it('recognises iPhone and iPad (which reports a Mac with touch)', () => {
    expect(isIos({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5, platform: 'MacIntel' })).toBe(true);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0, platform: 'MacIntel' })).toBe(false);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Linux; Android 15)', maxTouchPoints: 5, platform: 'Linux armv8l' })).toBe(false);
  });
});

describe('in the Runtime', () => {
  const spec = { dslVersion: '2', name: 'Chores', entities: [], views: [] };
  const app = { appId: 'app', slug: 'chores', name: 'Chores', role: 'viewer', seq: 1, spec, expanded: { spec, derived: [] }, members: [] };
  let link: HTMLLinkElement;
  beforeEach(() => {
    vi.clearAllMocks(); setLocale('en'); resetAppMode(); setInstallPrompt(null); sessionStorage.clear();
    link = Object.assign(document.createElement('link'), { rel: 'manifest' }); link.setAttribute('href', '/manifest.webmanifest'); document.head.append(link);
    api.mockImplementation(async (url: string) => {
      if (url === '/api/notifications/config') return { publicKey: null };
      if (url.endsWith('/notifications')) return { muted: false };
      if (url === '/api/me') return { personId: 'ada', name: 'Ada', email: 'ada@example.org', locale: 'en', isOperator: true, isBuilder: false };
      if (url === '/api/apps') return [app];
      if (url === '/api/apps/app?expand=true') return app;
      return undefined;
    });
  });
  afterEach(() => { link.remove(); vi.unstubAllGlobals(); resetAppMode(); setInstallPrompt(null); });
  const show = (path: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter initialEntries={[path]}><AppRoutes /></TestRouter></QueryClientProvider>);
  const installButton = async () => within((await screen.findByRole('heading', { name: 'Install this App' })).closest('section')!).getByRole('button', { name: 'Install this App' });

  it('asks to load the App page when the document links another manifest', async () => {
    const assign = vi.fn(); vi.stubGlobal('location', { ...window.location, assign });
    show('/a/chores/settings');
    const button = await installButton();
    expect(button.dataset.installState).toBe('reload');
    await userEvent.click(button); expect(assign).toHaveBeenCalledWith('/a/chores/settings?install=1');
  });
  it('explains the steps without an install event, in a dialog', async () => {
    link.setAttribute('href', '/a/chores/manifest.webmanifest');
    show('/a/chores/settings');
    const button = await installButton(); expect(button.dataset.installState).toBe('instructions');
    await userEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Install Chores' });
    expect(dialog.textContent).toContain('Install app or Add to Home screen');
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('opens the instructions by itself after loading the App page for them', async () => {
    link.setAttribute('href', '/a/chores/manifest.webmanifest');
    show('/a/chores/settings?install=1');
    expect(await screen.findByRole('dialog', { name: 'Install Chores' })).toBeDefined();
  });
  it("uses the browser's install dialog when there is one", async () => {
    link.setAttribute('href', '/a/chores/manifest.webmanifest');
    const prompt = vi.fn().mockResolvedValue(undefined);
    setInstallPrompt(Object.assign(new Event('beforeinstallprompt'), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) }));
    show('/a/chores/settings');
    const button = await installButton(); expect(button.dataset.installState).toBe('prompt');
    await userEvent.click(button);
    expect(prompt).toHaveBeenCalledOnce();
    expect(await screen.findByText('Installed. Open Chores from your home screen or app list.')).toBeDefined();
  });
  it('in the installed App: no install offer, no way back to Apps, and the rest of Boglya opens in the browser', async () => {
    link.setAttribute('href', '/a/chores/manifest.webmanifest');
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', addEventListener() {}, removeEventListener() {} }));
    sessionStorage.setItem('boglya.appMode', 'chores');
    show('/a/chores/settings');
    expect(await screen.findByRole('heading', { name: 'Chores', level: 1 })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Install this App' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Apps' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Your circle navigation' });
    expect(within(nav).getAllByRole('link').map(a => [a.getAttribute('href'), a.getAttribute('target'), a.textContent])).toEqual([
      ['/home/connections', '_blank', 'Connections (opens in the browser)'], ['/home/account', '_blank', 'Account (opens in the browser)'],
    ]);
    expect(screen.queryByRole('link', { name: 'Boglya' })).toBeNull();
    const device = screen.getAllByRole('link').find(a => a.getAttribute('href') === '/home/account#notifications')!;
    expect([device.textContent, device.getAttribute('target')]).toEqual(['Set up notifications on this device (opens in the browser)', '_blank']);
  });
  it('in a browser tab: the usual navigation', async () => {
    show('/a/chores/settings');
    expect(await screen.findByRole('link', { name: 'Apps' })).toBeDefined();
    expect(within(screen.getByRole('navigation', { name: 'Your circle navigation' })).getAllByRole('link').every(a => !a.getAttribute('target'))).toBe(true);
  });
});
