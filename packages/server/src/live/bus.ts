import { settingHooks } from '../domain/app-settings.ts';
import type { Database } from '../db/open.ts';
import { fire } from '../db/tx.ts';
import { appHooks } from '../domain/apps.ts';
import { recordHooks, type Visibility } from '../domain/records.ts';

export type LiveEvent =
  | { kind: 'record'; appId: string; recordId: string; visibilityBefore: Visibility | null; visibilityAfter: Visibility; createdBy: string; liveChanged?: boolean }
  | { kind: 'settings'; appId: string }
  | { kind: 'spec'; appId: string; seq: number }
  | { kind: 'access'; appId: string; personId: string }
  | { kind: 'personRemoved'; personId: string };

const listeners = new Set<(e: LiveEvent) => void>();

/** In-process event bus; a failing listener is logged and never affects the emitter or other listeners. */
export const bus = {
  emit(e: LiveEvent): void { for (const fn of [...listeners]) fire(() => fn(e)); },
  on(fn: (e: LiveEvent) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
};

const wired = new WeakSet<object>();
const onPersonRemoved = (personId: string) => bus.emit({ kind: 'personRemoved', personId });

/** Routes domain hooks onto the bus; returns the onRemoved callback for removePerson. Chains hooks already set (e.g. wireIndexes). */
export function wireLive(db: Database): (personId: string) => void {
  if (wired.has(recordHooks.onChanged)) return onPersonRemoved; // already wired; a second call must not double-emit
  const spec = appHooks.onSpecChanged, access = appHooks.onAccessChanged, rec = recordHooks.onChanged, settings = settingHooks.onChanged;
  appHooks.onSpecChanged = (appId) => {
    fire(() => spec(appId));
    const row = db.prepare('SELECT current_seq FROM app WHERE id = ?').get(appId) as { current_seq: number } | undefined;
    if (row) bus.emit({ kind: 'spec', appId, seq: row.current_seq });
  };
  appHooks.onAccessChanged = (appId, personId) => { fire(() => access(appId, personId)); bus.emit({ kind: 'access', appId, personId }); };
  recordHooks.onChanged = (appId, recordId, info) => { fire(() => rec(appId, recordId, info)); bus.emit({ kind: 'record', appId, recordId, ...info }); };
  settingHooks.onChanged = appId => { fire(() => settings(appId)); bus.emit({ kind: 'settings', appId }); };
  wired.add(recordHooks.onChanged); // marks wiring; wireIndexes only wraps onSpecChanged, so this survives it
  return onPersonRemoved;
}
