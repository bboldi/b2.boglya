/** Unsaved creation-form drafts, memory only (never storage): survive in-app navigation, die with the tab or on sign-out. */
const visibility = new Map<string, 'shared' | 'private'>();
export const readVisibility = (key: string) => visibility.get(key) ?? 'shared';
export const writeVisibility = (key: string, value: 'shared' | 'private') => { visibility.set(key, value); };
const drafts = new Map<string, Record<string, unknown>>();
export type WriteIntent = { path: string; method: string; body: string; key: string; operation?: string };
const intents = new Map<string, WriteIntent>();
export const readIntent = (key: string) => intents.get(key);
export function writeIntent(key: string, intent?: WriteIntent) { if (intent) intents.set(key, intent); else intents.delete(key); }
export const draftKey = (personId: string, appId: string, entityKey: string, prefill: string | null) => [personId, appId, entityKey, prefill ?? ''].join('/');
export const readDraft = (key: string) => drafts.get(key);
export function writeDraft(key: string, values: Record<string, unknown>) { if (Object.keys(values).length) drafts.set(key, values); else drafts.delete(key); }
export const clearDraft = (key: string) => { drafts.delete(key); visibility.delete(key); intents.delete(key); };
/** Sign-out or access loss: drop every draft of that person (or all). */
export function clearDrafts(prefix = '') { for (const key of new Set([...drafts.keys(), ...visibility.keys(), ...intents.keys()])) if (key.startsWith(prefix)) clearDraft(key); }
