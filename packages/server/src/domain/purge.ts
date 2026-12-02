import type { Database } from '../db/open.ts';

/** Every string inside a JSON value. */
function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* strings(x);
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) yield* strings(x);
}

/**
 * Permanently removes Apps with everything that belongs to them: App Spec Versions and element ids, memberships
 * (with "hidden" and "muted"), Records live and in Trash, Record History, Reminder occurrences and their push
 * deliveries, undo receipts, the idempotency entries that name the App or one of its Records, and the expression
 * indexes. An App may be live or in Trash. Returns how many Records went.
 *
 * Call inside a transaction. Foreign keys are enforced, so a table that references an App and is not listed here
 * makes the statement fail and the transaction roll back; it cannot leave an orphan row. Plain SQL only: migration
 * 008 runs this too, so it must not depend on the App Spec or on other domain code.
 */
export function purgeApps(db: Database, appIds: readonly string[]): { records: number } {
  let records = 0;
  if (!appIds.length) return { records };
  const gone = new Set(appIds);
  for (const appId of appIds) {
    const ids = (db.prepare('SELECT id FROM record WHERE app_id = ?').all(appId) as { id: string }[]).map((r) => r.id);
    records += ids.length;
    for (const id of ids) gone.add(id);
    db.prepare('DELETE FROM push_delivery WHERE occurrence_id IN (SELECT o.id FROM reminder_occurrence o JOIN record r ON r.id = o.record_id WHERE r.app_id = ?)').run(appId);
    db.prepare('DELETE FROM reminder_occurrence WHERE record_id IN (SELECT id FROM record WHERE app_id = ?)').run(appId);
    for (const table of ['action_run', 'record_event', 'record', 'app_member', 'app_element', 'app_spec_version'])
      db.prepare(`DELETE FROM ${table} WHERE app_id = ?`).run(appId);
    db.prepare('DELETE FROM app WHERE id = ?').run(appId);
    // Index names are ix_<app id>_<field id>; both parts are server-made ids of [a-z0-9_].
    const prefix = `ix_${appId}_`;
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'record' AND substr(name, 1, ?) = ?").all(prefix.length, prefix) as { name: string }[])
      { if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe index name: ${name}`); db.exec(`DROP INDEX ${name}`); }
  }
  // The idempotency table has no App column: an entry belongs to a removed App when its stored result names the
  // App or one of its Records.
  const drop = db.prepare('DELETE FROM idempotency WHERE connection_id = ? AND tool = ? AND key = ?');
  for (const row of db.prepare('SELECT connection_id, tool, key, response FROM idempotency').all() as { connection_id: string; tool: string; key: string; response: string }[]) {
    for (const s of strings(JSON.parse(row.response))) if (gone.has(s)) { drop.run(row.connection_id, row.tool, row.key); break; }
  }
  return { records };
}

/** One App: see purgeApps. */
export const purgeApp = (db: Database, appId: string): { records: number } => purgeApps(db, [appId]);
