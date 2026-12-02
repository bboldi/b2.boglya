import type { Logger } from 'pino';
import type { Database } from '../open.ts';
import { purgeApps } from '../../domain/purge.ts';

/**
 * dslVersion 1 is gone: this server reads only dslVersion 2 App Specs. Permanently removes every App whose current
 * App Spec Version is not dslVersion 2, with everything that belongs to it (domain/purge.ts, the same removal the
 * App Trash purge uses): its App Spec Versions and element ids, memberships (with "hidden" and "muted"), Records
 * live and in Trash, Record History, Reminder occurrences and their push deliveries, undo receipts, the idempotency
 * entries that name it or one of its Records, and its expression indexes. The App itself may be live or in Trash.
 * Nothing is converted and nothing can be restored from the database afterwards; the pre-migration backup that
 * `migrate` takes still holds it.
 *
 * Foreign keys are enforced while this runs, so a table that references an App and is not removed makes the
 * migration fail and roll back; it cannot leave an orphan row.
 */
export default function removeDslV1Apps(db: Database, log: Logger): void {
  const apps = (db.prepare(`SELECT a.id FROM app a JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE json_extract(v.spec, '$.dslVersion') IS NOT '2'`).all() as { id: string }[]).map((r) => r.id);
  const { records } = purgeApps(db, apps);
  log.info({ apps: apps.length, records }, `Removed ${apps.length} dslVersion 1 App${apps.length === 1 ? '' : 's'} with ${records} Record${records === 1 ? '' : 's'}`);
}
