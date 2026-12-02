import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const openAcceptanceDb = (dataDir: string, readOnly = true) =>
  new DatabaseSync(join(dataDir, 'boglya.sqlite'), { readOnly });

/** Compare all columns in primary-key order, including stored JSON and sequence numbers. */
export function appSnapshot(db: DatabaseSync, appId: string) {
  const rows = (table: string, order: string) => db.prepare(`SELECT * FROM ${table} WHERE app_id = ? ORDER BY ${order}`).all(appId);
  // Keep large evaluation fixtures out of assertion memory while still checking every stored Record.
  const records = createHash('sha256');
  let recordCount = 0;
  for (const row of db.prepare('SELECT * FROM record WHERE app_id = ? ORDER BY id').iterate(appId)) {
    records.update(JSON.stringify(row) + '\n');
    recordCount++;
  }
  return {
    app: db.prepare('SELECT * FROM app WHERE id = ?').get(appId),
    versions: rows('app_spec_version', 'seq'),
    elements: rows('app_element', 'id'),
    members: rows('app_member', 'person_id'),
    records: { count: recordCount, digest: records.digest('hex') },
    recordHistory: rows('record_event', 'seq'),
    settings: rows('app_setting_values', 'app_id'),
    settingHistory: rows('app_setting_event', 'seq'),
    actionRuns: rows('action_run', 'id'),
  };
}
