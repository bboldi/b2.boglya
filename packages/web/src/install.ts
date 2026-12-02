import { useSyncExternalStore } from 'react';
/**
 * Installing one App as its own PWA (docs/install.md).
 *
 * App mode: the page runs as an installed App. The App's manifest starts it at `/a/<slug>/?pwa=app`; at start-up
 * `recordLaunch` keeps that slug for this window (sessionStorage outlives in-App navigation and reloads) and removes the
 * marker from the address. App mode is that slug while the display mode is standalone, so the same marker opened in a
 * browser tab does nothing, and the main Boglya PWA (which never starts with the marker) never enters it.
 */
const KEY = 'boglya.appMode';
const MARKER = 'pwa';
const SLUG = /^\/a\/([a-z0-9-]{1,40})(?:\/|$)/;
export const slugOfPath = (pathname: string) => SLUG.exec(pathname)?.[1] ?? null;

export function isStandalone(win: Window = window): boolean {
  return !!win.matchMedia?.('(display-mode: standalone)').matches || (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function storage(win: Window): Storage | null { try { return win.sessionStorage; } catch { return null; } }

/** Runs once before the router: reads and removes the launch marker. */
export function recordLaunch(win: Window = window): void {
  const url = new URL(win.location.href);
  if (url.searchParams.get(MARKER) !== 'app') return;
  const slug = slugOfPath(url.pathname);
  if (slug && isStandalone(win)) try { storage(win)?.setItem(KEY, slug); } catch { /* App mode is a convenience */ }
  url.searchParams.delete(MARKER);
  win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash);
}
/** The slug of the App this window runs as, or null in a browser tab and in the main Boglya PWA. */
export function appModeSlug(win: Window = window): string | null {
  if (!isStandalone(win)) return null;
  try { return storage(win)?.getItem(KEY) ?? null; } catch { return null; }
}
let launched: string | null | undefined;
/** Fixed for the life of the page: a window does not change what it was launched as. */
export function useAppMode(): string | null { return launched ??= appModeSlug(); }
/** Tests only. */
export function resetAppMode() { launched = undefined; }

/** The App whose manifest this document links (the server links it in the HTML of App pages), or null for Boglya's. */
export function documentAppSlug(doc: Document = document): string | null {
  const href = doc.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? '';
  return /^\/a\/([a-z0-9-]{1,40})\/manifest\.webmanifest$/.exec(href)?.[1] ?? null;
}

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
let deferred: InstallPrompt | null = null, installed = false;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
/** Chrome and Android fire beforeinstallprompt once per page load, often before any screen mounts, so it is kept from start-up. */
export function listenForInstall(win: Window = window): void {
  win.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferred = event as InstallPrompt; notify(); });
  win.addEventListener('appinstalled', () => { deferred = null; installed = true; notify(); });
}
const snapshot = () => deferred;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useInstallPrompt(): InstallPrompt | null { return useSyncExternalStore(subscribe, snapshot, snapshot); }
export const wasInstalled = () => installed;
/** Shows the browser's own install dialog; the event can be used once. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null; notify();
  await event.prompt();
  return (await event.userChoice).outcome === 'accepted';
}
/** Tests only. */
export function setInstallPrompt(event: InstallPrompt | null) { deferred = event; installed = false; notify(); }

/**
 * What "Install this App" offers on an App's page:
 * - hidden: this window already runs as that App;
 * - reload: the document still links another manifest (the person came here inside the app, not by loading this App's
 *   page), so the App's page must be loaded first; installing now would install that other manifest;
 * - prompt: the browser's own install dialog is available (Chrome, Edge, Android);
 * - instructions: no install event (Safari on iOS and macOS, Firefox, or the App is already installed): explain the steps.
 */
export type InstallState = 'hidden' | 'reload' | 'prompt' | 'instructions';
export function installState({ slug, appMode, documentSlug, prompt }: { slug: string; appMode: string | null; documentSlug: string | null; prompt: boolean }): InstallState {
  if (appMode === slug) return 'hidden';
  if (documentSlug !== slug) return 'reload';
  return prompt ? 'prompt' : 'instructions';
}
/** iPhone and iPad (iPadOS reports a Mac with touch). */
export function isIos(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> & { platform?: string } = navigator): boolean {
  return /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}
/** Safari itself on iPhone and iPad; other iOS browsers (Chrome, Firefox, Edge, Google) have other menus. */
export function isIosSafari(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> & { platform?: string } = navigator): boolean {
  return isIos(nav) && /Safari\//.test(nav.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(nav.userAgent);
}

/**
 * The install suggestion: a small card inside the App that recommends installing it (docs/install.md). Its state is
 * per device and per App, in localStorage (never on the server), and every access is guarded: without storage the
 * suggestion never shows, as nothing could be remembered.
 *
 * Rule: from the third separate day (local calendar day) on which the App was opened on this device. "Not now" snoozes
 * it for 30 days; a second "Not now" stops it for good, and so does installing from it.
 */
export const SUGGEST_ON_DAY = 3;
export const SNOOZE_DAYS = 30;
const DAY_MS = 86_400_000;
export type Suggestion = { days: string[]; dismissals: number; snoozedUntil?: number; installed?: boolean };
export const suggestionKey = (appId: string) => `boglya.installSuggestion:${appId}`;
function local(win: Window): Storage | null { try { return win.localStorage; } catch { return null; } }
/** Null when storage cannot be read (then nothing is suggested); an unreadable entry starts over. */
export function loadSuggestion(appId: string, win: Window = window): Suggestion | null {
  let text: string | null;
  try { const store = local(win); if (!store) return null; text = store.getItem(suggestionKey(appId)); } catch { return null; }
  try {
    const raw = JSON.parse(text ?? 'null') as Partial<Suggestion> | null;
    if (!raw || typeof raw !== 'object') return { days: [], dismissals: 0 };
    return {
      days: Array.isArray(raw.days) ? raw.days.filter((day): day is string => typeof day === 'string').slice(-SUGGEST_ON_DAY) : [],
      dismissals: typeof raw.dismissals === 'number' ? raw.dismissals : 0,
      ...(typeof raw.snoozedUntil === 'number' && { snoozedUntil: raw.snoozedUntil }),
      ...(raw.installed === true && { installed: true }),
    };
  } catch { return { days: [], dismissals: 0 }; }
}
export function saveSuggestion(appId: string, suggestion: Suggestion, win: Window = window): void {
  try { local(win)?.setItem(suggestionKey(appId), JSON.stringify(suggestion)); } catch { /* a convenience only */ }
}
const dayOf = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/** Counts today once; only the last few days are kept. */
export function withVisit(suggestion: Suggestion, now: Date): Suggestion {
  const day = dayOf(now);
  return suggestion.days.includes(day) ? suggestion : { ...suggestion, days: [...suggestion.days, day].slice(-SUGGEST_ON_DAY) };
}
/** The install steps were shown (iOS): rests for SNOOZE_DAYS; not a dismissal, since the steps may not have been followed. */
export function withSnooze(suggestion: Suggestion, now: Date): Suggestion {
  return { ...suggestion, snoozedUntil: now.getTime() + SNOOZE_DAYS * DAY_MS };
}
/** "Not now": snoozed for SNOOZE_DAYS; the second time, for good. */
export function withDismissal(suggestion: Suggestion, now: Date): Suggestion {
  return { ...suggestion, dismissals: suggestion.dismissals + 1, snoozedUntil: now.getTime() + SNOOZE_DAYS * DAY_MS };
}
/**
 * Whether to show the suggestion now:
 * - the browser can install this App (its install event is here), or it is Safari on iOS (Share › Add to Home Screen);
 * - in a standalone window (the Boglya PWA, or another installed App; this App's own window is `hidden`), only when the
 *   browser itself offered to install this App there: App pages are outside Boglya's scope (`/home/`), so a browser may
 *   offer it, and iOS, which cannot add to the Home Screen from a Home Screen web app, never does;
 * - the App was opened on this device on SUGGEST_ON_DAY separate days, it was not installed from here, not dismissed
 *   twice and is not snoozed;
 * - the person is not in a form (a Record form or detail, a management screen, an open dialog, a focused field).
 */
export function suggestInstall({ suggestion, now, state, iosSafari, standalone, formOpen }: { suggestion: Suggestion | null; now: Date; state: InstallState; iosSafari: boolean; standalone: boolean; formOpen: boolean }): boolean {
  if (!suggestion || formOpen || state === 'hidden') return false;
  if (state !== 'prompt' && (standalone || !iosSafari)) return false;
  if (suggestion.installed || suggestion.dismissals >= 2 || (suggestion.snoozedUntil ?? 0) > now.getTime()) return false;
  return suggestion.days.length >= SUGGEST_ON_DAY;
}
