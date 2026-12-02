import { readAppSettings } from './app-settings.ts';
import { createHash } from 'node:crypto';
import { TZDate, tzOffset } from '@date-fns/tz';
import { bindFilter, isDateOnly, normalizeInput, type Filter, type StoredEntity, type StoredSpec } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { compileFilter } from './query.ts';

/** Days are calendar days in the App timezone; hours/minutes are elapsed time. */
export function reminderInstant(value: string, type: 'date' | 'dateTime', before: string, timezone: string, time = '09:00'): string | null {
  if (type === 'dateTime' && isDateOnly(value)) return null;
  const offset = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(before);
  if (!offset) return null;
  const [days, hours, minutes] = offset.slice(1).map(n => Number(n ?? 0));
  if (![days, hours, minutes].every(Number.isSafeInteger)) return null;
  let date: TZDate;
  if (type === 'date') {
    const [y, m, d] = value.split('-').map(Number), [h, min] = time.split(':').map(Number);
    date = new TZDate(y!, m! - 1, d!, h!, min!, 0, 0, timezone);
    if (y! < 100) date.setFullYear(y!);
  } else date = new TZDate(new Date(value).getTime(), timezone);
  if (days) date.setDate(date.getDate() - days);
  let ms = date.getTime();
  if (type === 'date' || days) {
    // TZDate can choose either side of an overlap depending on the host timezone; prefer the earlier wall-time match.
    const offset = tzOffset(timezone, date), previousOffset = tzOffset(timezone, new Date(ms - 86400_000));
    const earlier = ms - (previousOffset - offset) * 60_000;
    if (previousOffset > offset && tzOffset(timezone, new Date(earlier)) === previousOffset) ms = earlier;
  }
  ms -= hours! * 3600_000 + minutes! * 60_000;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

/**
 * True while `remind.unless` of a date Field holds for the Record: then that Field sends no Reminder (README.md §3.4).
 * The validator keeps `unless` to stored Fields of the Record and literal values, so the answer changes only when
 * the Record or the App Spec does, which is when the Reminders are reconciled. The clock and the reader are unused.
 */
function suppressed(db: Database, recordId: string, entity: StoredEntity, unless: Filter, tz: string, appId: string, spec: StoredSpec): boolean {
  const q = compileFilter(bindFilter(unless, { today: '', appValues: spec.settings?.length ? readAppSettings(db, appId, spec).values : {} }) as Filter, { entity, tz, now: new Date(), personId: '' });
  return db.prepare(`SELECT 1 FROM record r WHERE r.id = ? AND COALESCE(${q.sql}, 0)`).get(recordId, ...(q.params as string[])) !== undefined;
}

/** Called inside the same transaction as every Record/Spec mutation. Stable IDs survive retries and reopening. */
export function reconcileReminders(db: Database, recordId: string): void {
  const previous = new Set(db.prepare('SELECT id FROM reminder_occurrence WHERE record_id=? AND active=1').all(recordId).map(r => r.id));
  db.prepare('UPDATE reminder_occurrence SET active = 0 WHERE record_id = ?').run(recordId);
  const row = db.prepare(`SELECT r.*, a.timezone, v.spec FROM record r JOIN app a ON a.id = r.app_id
    JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE r.id = ? AND r.deleted_at IS NULL AND a.deleted_at IS NULL`).get(recordId) as { data: string; entity_id: string; app_id: string; created_by: string; timezone: string; spec: string } | undefined;
  if (row) {
    const spec = JSON.parse(row.spec) as StoredSpec, entity = spec.entities.find(e => e.id === row.entity_id);
    const data = JSON.parse(row.data) as Record<string, unknown>;
    if (entity) {
      const assignee = entity.fields.find(f => f.key === entity.assigneeField);
      const person = assignee && typeof data[assignee.id] === 'string' ? data[assignee.id] as string : row.created_by;
      const recurrence = entity.fields.find(f => f.type === 'recurrence');
      const done = entity.fields.find(f => f.key === entity.completedBy);
      for (const f of entity.fields) {
        if ((f.type !== 'date' && f.type !== 'dateTime') || !f.remind || typeof data[f.id] !== 'string') continue;
        if (recurrence?.type === 'recurrence' && recurrence.of === f.key && data[recurrence.id] && done && data[done.id] === true) continue;
        const value = data[f.id] as string;
        if (!normalizeInput(f, value, { memberIds: new Set() }).ok) continue;
        if (f.remind.unless && suppressed(db, recordId, entity, f.remind.unless, row.timezone, row.app_id, spec)) continue;
        const due = reminderInstant(value, f.type, f.remind.before, row.timezone, spec.reminderTime);
        if (!due) continue;
        const id = createHash('sha256').update(JSON.stringify([recordId, f.id, person, value, f.remind.before, due])).digest('hex');
        db.prepare(`INSERT INTO reminder_occurrence(id,record_id,field_id,person_id,due_at,active) VALUES(?,?,?,?,?,1)
          ON CONFLICT(id) DO UPDATE SET active = 1`).run(id, recordId, f.id, person, due);
        if (!previous.has(id)) db.prepare("UPDATE push_delivery SET state='pending',next_at=? WHERE occurrence_id=? AND state='cancelled'").run(due,id);
      }
    }
  }
  db.prepare(`UPDATE push_delivery SET state = 'cancelled' WHERE state = 'pending' AND occurrence_id IN
    (SELECT id FROM reminder_occurrence WHERE record_id = ? AND active = 0)`).run(recordId);
}

export function reconcileAppReminders(db: Database, appId: string): void {
  for (const r of db.prepare('SELECT id FROM record WHERE app_id = ?').all(appId) as { id: string }[]) reconcileReminders(db, r.id);
}
