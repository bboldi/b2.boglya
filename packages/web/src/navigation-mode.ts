import { useSyncExternalStore } from 'react';
import type { AppSpec } from '@boglya/app-spec/types';

export type NavigationMode = NonNullable<AppSpec['navigation']>;
const storageKey = 'boglya-app-navigation';
const listeners = new Set<() => void>();
let preferences: Record<string, NavigationMode> = {}, listening = false;
const valid = (value: unknown): value is NavigationMode => value === 'menu' || value === 'tabs';
function parse(text: string | null): Record<string, NavigationMode> {
  try {
    const value: unknown = JSON.parse(text ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, NavigationMode] => valid(entry[1])));
  } catch { /* Ignore a malformed preference store. */ }
  return {};
}
function read() { try { return parse(localStorage.getItem(storageKey)); } catch { return {}; } }
function notify() { listeners.forEach(listener => listener()); }
export function initNavigation() {
  preferences = read(); notify();
  if (listening) return;
  listening = true;
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    preferences = event.key === null ? read() : parse(event.newValue); notify();
  });
}
/** An explicit device choice wins; old Specs retain menu navigation. */
export const resolveNavigation = (spec: AppSpec['navigation'], own?: NavigationMode): NavigationMode => own ?? spec ?? 'menu';
export function setAppNavigation(appId: string, value: NavigationMode | undefined) {
  preferences = { ...preferences };
  if (value) preferences[appId] = value; else delete preferences[appId];
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* A blocked store must not prevent changing the current tab. */ }
  notify();
}
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
export const useAppNavigation = (appId: string) => useSyncExternalStore(subscribe, () => Object.hasOwn(preferences, appId) ? preferences[appId] : undefined);
