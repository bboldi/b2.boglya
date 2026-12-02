import type { Database } from '../src/db/open.ts';
import { setHidden, setMember } from '../src/domain/apps.ts';
import { runAction } from '../src/domain/actions.ts';
import { withIdempotency } from '../src/domain/idempotency.ts';
import { syncIndexes } from '../src/domain/indexes.ts';
import { createRecords, deleteRecords, updateRecord } from '../src/domain/records.ts';
import { actorOf, create } from './fixtures.ts';

// Shared by the migration 008 test and the App Trash test: an App with a row in every table an App can have rows
// in, and a dump of the whole database to prove that removing an App leaves nothing behind.

export const NOW = '2026-11-01T08:00:00.000Z';

/** Two people, pat and con, each with a session and a push device. */
export function people(db: Database) {
  for (const id of ['pat', 'con']) {
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id, `${id}@x.io`, NOW, NOW);
    db.prepare('INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt) VALUES (?,?,?,?,?,?)').run(`s_${id}`, `t_${id}`, id, Date.now() + 86400_000, Date.now(), Date.now());
    db.prepare('INSERT INTO push_subscription (id, person_id, session_id, endpoint, p256dh, auth, vapid_key, created_at) VALUES (?,?,?,?,?,?,?,?)').run(`ps_${id}`, id, `s_${id}`, `https://push.example/${id}`, 'p', 'a', 'k', NOW);
  }
}

/**
 * A dslVersion 2 App made by the server's own code, with a row in every table an App can have rows in. `tag` keeps
 * the idempotency keys of a second App apart; `unattributed` adds a stored result that names no App and no Record.
 */
export function currentApp(db: Database, { tag = '', unattributed = true }: { tag?: string; unattributed?: boolean } = {}) {
  const pat = actorOf('pat'), con = actorOf('con');
  const { appId } = create(db, pat, {
    dslVersion: '2', name: 'Tasks', timezone: 'UTC',
    entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, assigneeField: 'who', fields: [
      { key: 'title', label: 'Title', type: 'text', required: true }, { key: 'who', label: 'Who', type: 'person' },
      { key: 'due', label: 'Due', type: 'date', remind: { before: 'P0D', unless: { field: 'done', op: 'eq', value: true } } },
      { key: 'done', label: 'Done', type: 'boolean', default: false }],
      actions: [{ key: 'finish', label: 'Finish', steps: [{ update: 'task', values: { done: { value: true } } }] }] }],
    views: [{ key: 'open', label: 'Open', blocks: [{ type: 'list', entity: 'task', create: true, filter: { field: 'done', op: 'eq', value: false }, sort: [{ field: 'due' }],
      leading: { control: 'check', field: 'done' }, trailing: { control: 'button', on: { press: 'finish' } } }] }],
  });
  setMember(db, pat, appId, 'con', 'contributor'); setHidden(db, con, appId, true);
  db.prepare('UPDATE app_member SET notifications_muted = 1 WHERE app_id = ? AND person_id = ?').run(appId, 'con');
  const [a, b, c] = createRecords(db, pat, appId, 'task', [{ values: { title: 'Bins', due: '2099-01-01', who: 'con' } }, { values: { title: 'Dishes', due: '2099-01-02' } }, { values: { title: 'Mine', due: '2099-01-03' }, visibility: 'private' }]);
  updateRecord(db, con, appId, a!.id, { title: 'Take out the bins' });
  deleteRecords(db, pat, appId, [b!.id]);
  runAction(db, pat, appId, { entity: 'task', action: 'finish', recordId: c!.id }); // an undo receipt, and Record History with the Action
  const occurrence = (db.prepare('SELECT id FROM reminder_occurrence WHERE record_id = ? AND active = 1').get(a!.id) as { id: string }).id;
  db.prepare("INSERT INTO push_delivery (occurrence_id, subscription_id, state, next_at) VALUES (?, 'ps_con', 'pending', ?)").run(occurrence, NOW);
  const scope = (key: string) => ({ connectionId: 'c_pat', tool: 'records_create', key });
  withIdempotency(db, scope(`current-1${tag}`), { n: 1 }, { authorize() {}, run: () => createRecords(db, pat, appId, 'task', [{ values: { title: 'Retried' } }]).map((r) => r.id), read: (ids) => ids });
  // A stored result that names no App and no Record: nothing says whose it is, and nothing can be read through it.
  if (unattributed) withIdempotency(db, { connectionId: 'c_pat', tool: 'app_spec_restore', key: `unattributed${tag}` }, { n: 2 }, { authorize() {}, run: () => ({ seq: 2, summary: { added: [], removed: [], renamed: [], typeChanged: [] } }), read: (r) => r });
  syncIndexes(db, appId);
  return { appId, pat, con, live: a!.id, trashed: b!.id };
}

export const tables = (db: Database) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
/** Every row of every table, and every index of the Record table. */
export const dump = (db: Database): Record<string, string[]> => ({
  ...Object.fromEntries(tables(db).filter((t) => t !== 'schema_migration').map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all().map((r) => JSON.stringify(r))])),
  indexes: (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'record' ORDER BY name").all() as { name: string; sql: string | null }[]).map((r) => JSON.stringify(r)),
});
/** The tables an App can have rows in; a fixture that fills each of them proves a removal reaches all of them. */
export const APP_TABLES = ['app', 'app_spec_version', 'app_element', 'app_member', 'record', 'record_event', 'reminder_occurrence', 'push_delivery', 'action_run', 'idempotency', 'indexes'];
