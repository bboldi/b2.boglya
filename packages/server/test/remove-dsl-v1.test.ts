import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type Database } from '../src/db/open.ts';
import { migrate } from '../src/db/migrate.ts';
import { describeApp } from '../src/domain/apps.ts';
import { queryRecords } from '../src/domain/query.ts';
import { createRecords, listTrash } from '../src/domain/records.ts';
import { createLog } from '../src/log.ts';
import { APP_TABLES, NOW, currentApp, dump, people, tables } from './app-rows.ts';

// Migration 008: every App whose current App Spec Version is not dslVersion 2 goes, with everything that belongs to it.
const MIGRATION = '008_remove_dsl_v1.ts';
const real = join(import.meta.dirname, '../src/db/migrations');
const dirs: string[] = [], dbs: Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) try { d.close(); } catch { /* already closed */ }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Apply every additive schema change except 008 so current service fixtures can seed both App dialects. */
async function before() {
  const dir = mkdtempSync(join(tmpdir(), 'boglya-v1-')); dirs.push(dir);
  const old = join(dir, 'migrations'); mkdirSync(old);
  for (const f of readdirSync(real)) if (f !== MIGRATION) copyFileSync(join(real, f), join(old, f));
  const db = openDb(join(dir, 'boglya.sqlite')); dbs.push(db);
  await migrate(db, { backupDir: join(dir, 'backups'), migrationsDir: old });
  people(db);
  let logged = '';
  const run = () => migrate(db, { backupDir: join(dir, 'backups'), log: createLog(new Writable({ write(c, _e, cb) { logged += c; cb(); } })) });
  return { dir, db, run, lines: () => logged.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { msg: string; apps: number; records: number }) };
}

/** Every identifier of the two removed Apps. None of them may be left anywhere in the database. */
const OLD = {
  apps: ['a_oldshop00000001', 'a_oldtrash0000001'], entity: 'e_olditem01', fields: ['f_oldname01', 'f_oldbuy001', 'f_olddue001'], option: 'o_oldopt001', view: 'v_oldview01',
  records: ['r_oldmilk00000001', 'r_oldbread0000001', 'r_oldsecret000001', 'r_oldtrashapp0001'], occurrence: 'occ_old_1', receipt: 'u_oldreceipt00001', slug: 'old-shopping',
} as const;
const markers: string[] = [...OLD.apps, OLD.entity, ...OLD.fields, OLD.option, OLD.view, ...OLD.records, OLD.occurrence, OLD.receipt, OLD.slug];

/** Two dslVersion 1 Apps as the removed server stored them (one live, one in Trash), written row by row. */
function oldApps(db: Database) {
  const [shop, trashedApp] = OLD.apps, [milk, bread, secret, inTrashApp] = OLD.records, [name, bought, due] = OLD.fields;
  const spec = (title: string) => JSON.stringify({ dslVersion: '1', name: title, timezone: 'UTC',
    entities: [{ id: OLD.entity, key: 'item', label: 'Item', titleField: 'name', allowPrivate: true, deadline: { field: 'due', doneWhen: { field: 'bought', op: 'eq', value: true } }, fields: [
      { id: name, key: 'name', label: 'Name', type: 'text' }, { id: bought, key: 'bought', label: 'Bought', type: 'boolean', quickToggle: true },
      { id: due, key: 'due', label: 'Due', type: 'date', remind: { before: 'P0D' } }, { id: 'f_oldstore1', key: 'store', label: 'Store', type: 'choice', options: [{ id: OLD.option, key: 'lidl', label: 'Lidl' }] }] }],
    views: [{ id: OLD.view, key: 'all', label: 'All', type: 'list', entity: 'item', filter: { field: 'bought', op: 'eq', value: false } }] });
  const app = db.prepare('INSERT INTO app (id, slug, name, timezone, current_seq, created_by, created_at, deleted_at) VALUES (?,?,?,?,?,?,?,?)');
  app.run(shop, OLD.slug, 'Old shopping', 'UTC', 2, 'pat', NOW, null); app.run(trashedApp, `${OLD.slug}-2`, 'Old in Trash', 'UTC', 1, 'con', NOW, NOW);
  const version = db.prepare('INSERT INTO app_spec_version (app_id, seq, spec, summary, actor_id, connection_id, created_at, brief) VALUES (?,?,?,?,?,NULL,?,NULL)');
  version.run(shop, 1, spec('Old'), '{}', 'pat', NOW); version.run(shop, 2, spec('Old shopping'), '{}', 'pat', NOW); version.run(trashedApp, 1, spec('Old in Trash'), '{}', 'con', NOW);
  const element = db.prepare('INSERT INTO app_element (app_id, id, kind) VALUES (?,?,?)');
  for (const [id, kind] of [[OLD.entity, 'entity'], [name, 'field'], [bought, 'field'], [due, 'field'], [OLD.option, 'option'], [OLD.view, 'view']] as const) { element.run(shop, id, kind); element.run(trashedApp, id, kind); }
  db.prepare("INSERT INTO app_member (app_id, person_id, role, hidden_at, notifications_muted) VALUES (?, 'pat', 'owner', NULL, 0), (?, 'con', 'editor', ?, 1), (?, 'con', 'owner', NULL, 0)").run(shop, shop, NOW, trashedApp);
  const record = db.prepare('INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, deleted_at, data) VALUES (?,?,?,?,?,?,?,?,?)');
  record.run(milk, shop, OLD.entity, 'shared', 'pat', NOW, NOW, null, JSON.stringify({ [name]: 'Milk', [due]: '2099-01-01' }));
  record.run(bread, shop, OLD.entity, 'shared', 'con', NOW, NOW, NOW, JSON.stringify({ [name]: 'Bread' })); // in Trash
  record.run(secret, shop, OLD.entity, 'private', 'con', NOW, NOW, null, JSON.stringify({ [name]: 'Secret', [bought]: true }));
  record.run(inTrashApp, trashedApp, OLD.entity, 'shared', 'con', NOW, NOW, null, JSON.stringify({ [name]: 'Left behind' }));
  const event = db.prepare('INSERT INTO record_event (app_id, record_id, kind, actor_id, connection_id, at, before, after, visibility_then, creator) VALUES (?,?,?,?,?,?,?,?,?,?)');
  event.run(shop, milk, 'create', 'pat', null, NOW, null, JSON.stringify({ [name]: 'Milk' }), 'shared', 'pat');
  event.run(shop, bread, 'delete', 'con', 'c_con', NOW, null, null, 'shared', 'con');
  event.run(shop, 'r_oldpurged000001', 'create', 'pat', null, NOW, null, '{}', 'shared', 'pat'); // History of a Record that was purged already
  event.run(trashedApp, inTrashApp, 'create', 'con', null, NOW, null, '{}', 'shared', 'con');
  db.prepare('INSERT INTO reminder_occurrence (id, record_id, field_id, person_id, due_at, active) VALUES (?,?,?,?,?,1)').run(OLD.occurrence, milk, due, 'pat', '2099-01-01T09:00:00.000Z');
  db.prepare("INSERT INTO push_delivery (occurrence_id, subscription_id, state, next_at) VALUES (?, 'ps_pat', 'pending', ?)").run(OLD.occurrence, NOW);
  db.prepare('INSERT INTO action_run (id, app_id, person_id, action_id, action_key, spec_seq, last_event, created_at) VALUES (?,?,?,?,?,?,?,?)').run(OLD.receipt, shop, 'pat', 'a_old', 'x', 2, 1, NOW);
  const idem = db.prepare('INSERT INTO idempotency (connection_id, tool, key, request_hash, response, created_at) VALUES (?,?,?,?,?,?)');
  idem.run('c_pat', 'records_create', 'old-records', 'h1', JSON.stringify([milk, secret]), NOW);
  idem.run('c_pat', 'app_create', 'old-app', 'h2', JSON.stringify({ appId: shop, slug: OLD.slug, seq: 1, summary: {} }), NOW);
  idem.run('c_con', 'app_update_spec', 'old-update', 'h3', JSON.stringify({ seq: 2, summary: {}, unconverted: [{ recordId: bread, field: 'name', value: 'x' }] }), NOW);
  for (const [a, f] of [[shop, name], [shop, due], [trashedApp, name]] as const)
    db.exec(`CREATE INDEX ix_${a}_${f} ON record (app_id, entity_id, json_extract(data, '$."${f}"')) WHERE deleted_at IS NULL`);
}

const withoutOld = (d: Record<string, string[]>) => Object.fromEntries(Object.entries(d).map(([t, rows]) => [t, rows.filter((r) => !markers.some((m) => r.includes(m)) && !r.includes('r_oldpurged000001'))]));

describe('migration 008: dslVersion 1 Apps are removed', () => {
  it('removes every dslVersion 1 App without trace and leaves a dslVersion 2 App untouched', async () => {
    const { dir, db, run, lines } = await before();
    const cur = currentApp(db);
    const clean = dump(db); // the database with the dslVersion 2 App only
    oldApps(db);
    const seeded = dump(db);
    // The fixture puts something of the old Apps into every table that can hold something of an App.
    for (const t of APP_TABLES)
      expect(seeded[t]!.length, t).toBeGreaterThan(clean[t]!.length);
    expect(withoutOld(seeded)).toEqual(clean);

    expect((await run()).applied).toEqual([MIGRATION]);

    const after = dump(db);
    for (const [table, rows] of Object.entries(after)) for (const m of [...markers, 'r_oldpurged000001']) expect(rows.join('\n'), `${m} in ${table}`).not.toContain(m);
    expect(after).toEqual(clean);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(lines()).toEqual([expect.objectContaining({ msg: 'Removed 2 dslVersion 1 Apps with 4 Records', apps: 2, records: 4 })]);

    // The App that stays is whole: its Spec and Brief, Records, Trash, Record History, Reminders, receipts and retries.
    expect(describeApp(db, cur.pat, cur.appId)).toMatchObject({ spec: { dslVersion: '2', name: 'Tasks' }, brief: { mode: 'auto' }, members: [{ personId: 'con', role: 'contributor' }, { personId: 'pat', role: 'owner' }] });
    expect(queryRecords(db, cur.con, cur.appId, { entity: 'task' }).records.map((r) => r.values.title)).toEqual(['Take out the bins', 'Retried']);
    expect(listTrash(db, cur.pat, cur.appId).map((r) => r.id)).toEqual([cur.trashed]);
    expect(db.prepare('SELECT count(*) AS n FROM record_event WHERE app_id = ?').get(cur.appId)!.n).toBeGreaterThanOrEqual(6);
    expect(db.prepare("SELECT state FROM push_delivery").all()).toEqual([{ state: 'pending' }]);
    expect(db.prepare('SELECT count(*) AS n FROM action_run WHERE app_id = ?').get(cur.appId)!.n).toBe(1);
    expect(db.prepare('SELECT key FROM idempotency ORDER BY key').all()).toEqual([{ key: 'current-1' }, { key: 'unattributed' }]);
    expect(createRecords(db, cur.con, cur.appId, 'task', [{ values: { title: 'New' } }])).toHaveLength(1);
    // The people, their sessions and their devices are not the App's: they stay.
    expect(db.prepare('SELECT id FROM push_subscription ORDER BY id').all()).toEqual([{ id: 'ps_con' }, { id: 'ps_pat' }]);

    // The backup taken before the migration still holds what was removed; the next start applies nothing.
    const backups = readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('pre-migration-'));
    expect(backups).toHaveLength(1);
    const saved = openDb(join(dir, 'backups', backups[0]!)); dbs.push(saved);
    expect(saved.prepare('SELECT count(*) AS n FROM record WHERE app_id = ?').get(OLD.apps[0]!)!.n).toBe(3);
    expect((await run()).applied).toEqual([]);
    expect(dump(db).app).toHaveLength(1);
  });

  it('changes nothing in a database that holds only dslVersion 2 Apps, and says so', async () => {
    const { db, run, lines } = await before();
    currentApp(db);
    const clean = dump(db);
    expect((await run()).applied).toEqual([MIGRATION]);
    expect(dump(db)).toEqual(clean);
    expect(lines()).toEqual([expect.objectContaining({ msg: 'Removed 0 dslVersion 1 Apps with 0 Records', apps: 0, records: 0 })]);
  });

  it('runs on an empty and on a new database', async () => {
    const { db, run, lines } = await before();
    expect((await run()).applied).toEqual([MIGRATION]);
    expect(lines()).toEqual([expect.objectContaining({ apps: 0, records: 0 })]);
    const fresh = openDb(':memory:'); dbs.push(fresh);
    expect((await migrate(fresh, { backupDir: '' })).applied).toContain(MIGRATION);
    expect(tables(fresh)).toEqual(tables(db));
  });

  it('rolls back completely when something still points to a removed App', async () => {
    const { db, run } = await before();
    oldApps(db);
    // A table a later release might add, referencing an App, that this migration does not know.
    db.exec(`CREATE TABLE later_feature (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES app(id)); INSERT INTO later_feature VALUES ('x', '${OLD.apps[0]}')`);
    const seeded = dump(db);
    await expect(run()).rejects.toThrow(/FOREIGN KEY/);
    expect(dump(db)).toEqual(seeded);
    expect(db.prepare('SELECT 1 FROM schema_migration WHERE name = ?').get(MIGRATION)).toBeUndefined();
  });
});
