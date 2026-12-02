import { internalFailure } from '../log.ts';
import type { Database } from './open.ts';

/** Runs a hook after commit; a failing hook must not fail a committed change. */
export function fire(fn: () => void) {
  try { fn(); } catch { internalFailure('App hook failed'); }
}

export function tx<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** One read snapshot across candidate selection, dependency evaluation, revisions and presentation. */
export function readSnapshot<T>(db: Database, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try { const result = fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Post-commit hook queue; non-null while a runCommitted transaction is active.
let queue: (() => void)[] | null = null;

/**
 * Re-entrant write transaction: a nested call joins the outer one. Hooks queued with afterCommit run once, after the
 * outermost commit. Mutators that use this (records, withIdempotency) must NOT be called inside a plain `tx`,
 * because that would nest a second BEGIN IMMEDIATE and fail; wrap the caller in runCommitted instead.
 */
export function runCommitted<T>(db: Database, fn: () => T): T {
  if (queue) return fn();
  queue = [];
  let r: T;
  try { r = tx(db, fn); } catch (e) { queue = null; throw e; }
  const q = queue;
  queue = null;
  q.forEach(fire);
  return r;
}
export const afterCommit = (fn: () => void) => queue!.push(fn);
