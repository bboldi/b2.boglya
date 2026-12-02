import { TestRouter } from './test-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRoutes } from './router';
import { setLocale } from './i18n';
import { isIosSafari, loadSuggestion, resetAppMode, saveSuggestion, setInstallPrompt, suggestInstall, suggestionKey, withDismissal, withSnooze, withVisit, type Suggestion } from './install';
import { testApp, testBlock } from './test-app';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
vi.mock('./live', () => ({ useLive: vi.fn() }));

const day = (d: number) => new Date(2026, 10, d, 12);
const visits = (...days: number[]) => days.reduce((s, d) => withVisit(s, day(d)), { days: [], dismissals: 0 } as Suggestion);
const base = { now: day(20), state: 'prompt' as const, iosSafari: false, standalone: false, formOpen: false };

describe('install suggestion rules', () => {
  it('appears from the third separate day the App was opened on this device', () => {
    expect(suggestInstall({ ...base, suggestion: visits(1) })).toBe(false);
    expect(suggestInstall({ ...base, suggestion: visits(1, 1, 1, 2, 2) })).toBe(false); // Many visits, two days.
    expect(visits(1, 1, 2).days).toEqual(['2026-11-01', '2026-11-02']);
    expect(suggestInstall({ ...base, suggestion: visits(1, 2, 5) })).toBe(true);
    expect(visits(1, 2, 3, 4, 5).days).toHaveLength(3); // Only the last few days are kept.
  });
  it('"Not now" snoozes it for 30 days, and a second "Not now" stops it for good', () => {
    const once = withDismissal(visits(1, 2, 3), day(3));
    expect(suggestInstall({ ...base, suggestion: once, now: new Date(2026, 11, 2, 11) })).toBe(false); // 29 days later.
    expect(suggestInstall({ ...base, suggestion: once, now: new Date(2026, 11, 3, 13) })).toBe(true); // 30 days later.
    const twice = withDismissal(once, new Date(2026, 11, 3, 13));
    expect(suggestInstall({ ...base, suggestion: twice, now: new Date(2028, 0, 1) })).toBe(false);
  });
  it('showing the iOS steps rests it for 30 days and does not count as "Not now"', () => {
    const shown = withSnooze(visits(1, 2, 3), day(3));
    expect(shown.dismissals).toBe(0);
    const ios = { ...base, state: 'instructions' as const, iosSafari: true };
    expect(suggestInstall({ ...ios, suggestion: shown, now: new Date(2026, 11, 2, 11) })).toBe(false); // 29 days later.
    expect(suggestInstall({ ...ios, suggestion: shown, now: new Date(2026, 11, 3, 13) })).toBe(true); // 30 days later.
  });
  it('is not shown once installed, in its own window, in a form, or where the browser cannot install', () => {
    const ready = visits(1, 2, 3);
    expect(suggestInstall({ ...base, suggestion: { ...ready, installed: true } })).toBe(false);
    expect(suggestInstall({ ...base, suggestion: ready, state: 'hidden' })).toBe(false); // This App, installed.
    // The Boglya PWA or another installed App: only where that browser itself offers to install this App (App pages are
    // outside Boglya's scope); never the iOS steps, which do not work from a Home Screen web app.
    expect(suggestInstall({ ...base, suggestion: ready, standalone: true })).toBe(true);
    expect(suggestInstall({ ...base, suggestion: ready, standalone: true, state: 'instructions', iosSafari: true })).toBe(false);
    expect(suggestInstall({ ...base, suggestion: ready, standalone: true, state: 'reload', iosSafari: true })).toBe(false);
    expect(suggestInstall({ ...base, suggestion: ready, formOpen: true })).toBe(false);
    expect(suggestInstall({ ...base, suggestion: ready, state: 'instructions' })).toBe(false); // Firefox, Safari on a Mac.
    expect(suggestInstall({ ...base, suggestion: ready, state: 'reload' })).toBe(false); // An install event for another manifest.
    expect(suggestInstall({ ...base, suggestion: ready, state: 'reload', iosSafari: true })).toBe(true);
    expect(suggestInstall({ ...base, suggestion: ready, state: 'instructions', iosSafari: true })).toBe(true);
    expect(suggestInstall({ ...base, suggestion: null })).toBe(false); // No storage: nothing could be remembered.
  });
  it('keeps its state per App in localStorage, and survives broken or missing storage', () => {
    localStorage.clear();
    expect(loadSuggestion('a1')).toEqual({ days: [], dismissals: 0 });
    saveSuggestion('a1', { days: ['2026-11-01'], dismissals: 1, snoozedUntil: 5 });
    expect(loadSuggestion('a1')).toEqual({ days: ['2026-11-01'], dismissals: 1, snoozedUntil: 5 });
    expect(loadSuggestion('a2')).toEqual({ days: [], dismissals: 0 });
    localStorage.setItem(suggestionKey('a1'), '{oops'); expect(loadSuggestion('a1')).toEqual({ days: [], dismissals: 0 });
    const broken = { get localStorage(): Storage { throw new DOMException('denied', 'SecurityError'); } } as unknown as Window;
    expect(loadSuggestion('a1', broken)).toBeNull();
    expect(() => saveSuggestion('a1', { days: [], dismissals: 0 }, broken)).not.toThrow();
  });
  it('recognises Safari on iOS, not other iOS browsers', () => {
    const ua = (rest: string) => ({ userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`, maxTouchPoints: 5 });
    expect(isIosSafari(ua('Version/18.0 Mobile/15E148 Safari/604.1'))).toBe(true);
    expect(isIosSafari(ua('CriOS/130.0 Mobile/15E148 Safari/604.1'))).toBe(false);
    expect(isIosSafari({ userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36', maxTouchPoints: 5 })).toBe(false);
  });
});

describe('install in the Runtime', () => {
  const app = testApp({ dslVersion: '2', name: 'Chores', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text', required: true }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }] } as never, { slug: 'chores' });
  let link: HTMLLinkElement;
  const prompt = vi.fn();
  const installEvent = (outcome: 'accepted' | 'dismissed') => { prompt.mockResolvedValue(undefined); setInstallPrompt(Object.assign(new Event('beforeinstallprompt'), { prompt, userChoice: Promise.resolve({ outcome }) })); };
  beforeEach(() => {
    vi.clearAllMocks(); setLocale('en'); resetAppMode(); setInstallPrompt(null); sessionStorage.clear(); localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(day(20));
    link = Object.assign(document.createElement('link'), { rel: 'manifest' }); link.setAttribute('href', '/a/chores/manifest.webmanifest'); document.head.append(link);
    api.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === '/api/notifications/config') return { publicKey: null };
      if (url.endsWith('/notifications')) return { muted: false };
      if (url === '/api/me') return { personId: 'ada', name: 'Ada', email: 'ada@example.org', locale: 'en', isOperator: false, isBuilder: false };
      if (url === '/api/apps') return [{ appId: app.appId, slug: app.slug, name: app.name, role: app.role }];
      if (url === '/api/apps/app?expand=true') return app;
      if (url.endsWith('/blocks/query')) return testBlock(app, JSON.parse(String(options?.body)), []);
      return undefined;
    });
  });
  afterEach(() => { link.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAppMode(); setInstallPrompt(null); });
  const show = (path: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter initialEntries={[path]}><AppRoutes /></TestRouter></QueryClientProvider>);
  const seen = (...days: number[]) => saveSuggestion(app.appId, visits(...days));
  const heading = () => screen.findByRole('heading', { name: 'All', level: 2 });

  it("offers Install this App in the App's menu, with the same flow as Settings", async () => {
    show('/a/chores/v/all');
    const nav = await screen.findByRole('navigation', { name: 'Chores' });
    const entry = within(nav).getByRole('button', { name: 'Install this App' });
    expect(entry.dataset.installState).toBe('instructions');
    await userEvent.click(entry);
    expect(screen.getByRole('dialog', { name: 'Install Chores' }).textContent).toContain('Install app or Add to Home screen');
  });
  it('the menu entry loads the App page first when the document links another manifest, and is gone in the installed App', async () => {
    link.setAttribute('href', '/manifest.webmanifest');
    const assign = vi.fn(); vi.stubGlobal('location', { ...window.location, assign });
    const first = show('/a/chores/v/all?q=milk');
    await userEvent.click(within(await screen.findByRole('navigation', { name: 'Chores' })).getByRole('button', { name: 'Install this App' }));
    expect(assign).toHaveBeenCalledWith('/a/chores/v/all?q=milk&install=1');
    first.unmount();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', addEventListener() {}, removeEventListener() {} }));
    sessionStorage.setItem('boglya.appMode', 'chores'); resetAppMode();
    show('/a/chores/v/all');
    await heading();
    expect(screen.queryByRole('button', { name: 'Install this App' })).toBeNull();
  });
  it('suggests installing on the third day, and "Not now" hides it and snoozes it', async () => {
    installEvent('accepted'); seen(10, 15);
    show('/a/chores/v/all');
    const card = await screen.findByRole('region', { name: 'Install Chores on this device for one-tap access' });
    expect(card.contains(document.activeElement)).toBe(false); // It does not take focus.
    within(card).getByRole('button', { name: 'Not now' }).focus();
    await userEvent.click(within(card).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
    expect(document.activeElement).toBe(await heading());
    expect(loadSuggestion(app.appId)).toMatchObject({ dismissals: 1, snoozedUntil: day(20).getTime() + 30 * 86_400_000 });
  });
  it('is not suggested before the third day, nor on a form or management screen', async () => {
    installEvent('accepted'); seen(19);
    const first = show('/a/chores/v/all');
    await heading();
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
    expect(loadSuggestion(app.appId)?.days).toEqual(['2026-11-19', '2026-11-20']);
    first.unmount();
    seen(10, 15);
    const second = show('/a/chores/new/task');
    await screen.findByRole('heading', { name: 'New Task' });
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
    second.unmount();
    show('/a/chores/settings');
    await screen.findByRole('heading', { name: 'Settings' });
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
  });
  it('Install opens the browser dialog; once installed it is not suggested again', async () => {
    installEvent('accepted'); seen(10, 15);
    show('/a/chores/v/all');
    const card = await screen.findByRole('region', { name: /one-tap access/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Install' }));
    expect(prompt).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
    await vi.waitFor(() => expect(loadSuggestion(app.appId)?.installed).toBe(true));
  });
  it('a refused browser dialog counts as "Not now"', async () => {
    installEvent('dismissed'); seen(10, 15);
    show('/a/chores/v/all');
    await userEvent.click(within(await screen.findByRole('region', { name: /one-tap access/ })).getByRole('button', { name: 'Install' }));
    await vi.waitFor(() => expect(loadSuggestion(app.appId)).toMatchObject({ dismissals: 1 }));
    expect(loadSuggestion(app.appId)?.installed).toBeUndefined();
  });
  it('is not shown behind the install steps right after the page reloaded for them', async () => {
    seen(10, 15);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    const first = show('/a/chores/v/all');
    expect(await screen.findByRole('region', { name: /one-tap access/ })).toBeDefined(); // Safari on iOS, no install event.
    first.unmount();
    show('/a/chores/v/all?install=1');
    expect(await screen.findByRole('dialog', { name: 'Install Chores' })).toBeDefined();
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull();
  });
  it('in the Boglya PWA: suggested only where the browser offers to install the App', async () => {
    seen(10, 15);
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', addEventListener() {}, removeEventListener() {} }));
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    const first = show('/a/chores/v/all');
    await heading();
    expect(screen.queryByRole('region', { name: /one-tap access/ })).toBeNull(); // iOS cannot install from a Home Screen web app.
    first.unmount();
    installEvent('accepted');
    show('/a/chores/v/all');
    expect(await screen.findByRole('region', { name: 'Install Chores on this device for one-tap access' })).toBeDefined();
  });
});
