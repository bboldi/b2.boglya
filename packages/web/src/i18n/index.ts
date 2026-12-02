import { useSyncExternalStore } from 'react';
import en from './en.json';
import hu from './hu.json';
export type Locale = 'en' | 'hu';
export type TranslationKey = keyof typeof en;
export function chooseLocale(preferred?: string | null, browser = navigator.language): Locale {
  if (preferred === 'en' || preferred === 'hu') return preferred;
  return browser.toLowerCase().split('-')[0] === 'hu' ? 'hu' : 'en';
}
let locale = chooseLocale();
const listeners = new Set<() => void>();
export function setLocale(next: Locale) {
  document.documentElement.lang = next;
  if (locale === next) return;
  locale = next;
  listeners.forEach(listener => listener());
}
export function useLocale(): Locale {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => locale);
}
export const currentLocale = (): Locale => locale;
export function t(key: TranslationKey, vars: Record<string, string | number> = {}): string {
  const text = (locale === 'hu' ? hu : en)[key];
  return text.replace(/\{(\w+)\}/g, (match, name: string) => String(vars[name] ?? match));
}
const errors: Record<string, TranslationKey> = {
  EVALUATION_BUDGET_EXCEEDED: 'error.evaluationBudget',
  DERIVED_QUERY_LIMIT_EXCEEDED: 'error.derivedQueryLimit', INVALID_CURSOR: 'error.invalidCursor',
  LAST_OWNER: 'error.lastOwner', CONSENT_INVALID: 'error.consent',
  UNAUTHORIZED: 'error.unauthorized', FORBIDDEN: 'error.forbidden', NOT_FOUND: 'error.notfound', VALIDATION_ERROR: 'error.validation', CONFLICT: 'error.conflict', RATE_LIMITED: 'error.rate', NETWORK_ERROR: 'error.network', INVALID_EMAIL_OR_PASSWORD: 'error.credentials', INVALID_PASSWORD: 'error.credentials', USER_NOT_FOUND: 'error.credentials', AUTH_CANCELLED: 'error.passkey',
};
export function errorMessage(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  // Client-side validation messages are already translated (fields/parse.ts).
  if (code === 'CLIENT_VALIDATION' && error instanceof Error) return error.message;
  if (code === 'VALIDATION_ERROR' && typeof error === 'object' && error !== null && 'details' in error) {
    const details = error.details;
    if (details && typeof details === 'object' && 'format' in details && ['email', 'phone', 'url', 'rating'].includes(String(details.format)))
      return t(`error.format.${details.format as 'email' | 'phone' | 'url' | 'rating'}`);
  }
  if (code === 'DERIVED_QUERY_LIMIT_EXCEEDED' && typeof error === 'object' && error !== null) {
    const details = 'details' in error ? error.details : undefined;
    if (details && typeof details === 'object' && 'label' in details && typeof details.label === 'string')
      return t('error.derivedQueryFieldLimit', { field: details.label });
  }
  return t(errors[code] ?? 'error.generic');
}
