import { afterEach, expect, it } from 'vitest';
import { testDb } from './helpers.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { exportApp, importApp, MAX_ARCHIVE_BYTES } from '../src/domain/archive.ts';
import { appSettingsHistory, updateAppSettings } from '../src/domain/app-settings.ts';
import { createRecords, deleteRecords, getRecord, listTrash, updateRecord } from '../src/domain/records.ts';
import { recordHistory } from '../src/domain/history.ts';
import { purgeApp } from '../src/domain/purge.ts';
import { runCommitted } from '../src/db/tx.ts';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(f => f()));
async function world() {
  const db = await testDb(); cleanup.push(() => db.close());
  for (const id of ['owner', 'con', 'builder']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), con = actorOf('con'), builder = actorOf('builder');
  const spec = { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, assigneeField: 'who',
    fields: [{ key: 'title', label: 'Title', type: 'text', required: true }, { key: 'n', label: 'Amount', type: 'number' }, { key: 'who', label: 'Who', type: 'person' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'task' }] }] };
  const { appId } = create(db, owner, spec); setMember(db, owner, appId, 'con', 'contributor');
  const first = createRecords(db, con, appId, 'task', [{ values: { title: 'Private', n: 1, who: 'con' }, visibility: 'private' }])[0]!;
  const trash = createRecords(db, owner, appId, 'task', [{ values: { title: 'Deleted', parent: first.id } }])[0]!;
  deleteRecords(db, owner, appId, [trash.id]); updateRecord(db, con, appId, first.id, { n: 8 });
  const next = structuredClone(describeApp(db, owner, appId).spec); (next.entities[0]!.fields[1] as { min: number }).min = 5; update(db, owner, appId, 1, next);
  return { db, owner, con, builder, appId, first, trash };
}

it('round-trips versions, grandfathered values, Trash, Relations, private creators and History into an independent App', async () => {
  const { db, owner, builder, appId, first } = await world(), archive = exportApp(db, owner, appId), raw = JSON.parse(archive);
  expect(raw.members).toHaveLength(2); expect(raw.versions).toHaveLength(2); expect(raw.records).toHaveLength(2);
  const created = importApp(db, builder, archive), app = describeApp(db, builder, created.appId);
  expect(created.appId).not.toBe(appId); expect(app.seq).toBe(2); expect(app.members).toEqual([{ personId: 'builder', name: 'builder', role: 'owner' }]);
  const imported = db.prepare('SELECT * FROM record WHERE app_id=? AND deleted_at IS NULL').get(created.appId) as { id: string; created_by: string };
  expect(imported.id).not.toBe(first.id); expect(imported.created_by).toMatch(/^historical_/);
  expect(getRecord(db, builder, created.appId, imported.id)).toMatchObject({ visibility: 'private', values: { title: 'Private', n: 8 } });
  expect(listTrash(db, builder, created.appId)[0]?.values.parent).toEqual({ id: imported.id, title: 'Private' });
  const history = recordHistory(db, builder, created.appId).events;
  expect(history.map(e => e.kind)).toEqual(['update', 'delete', 'create', 'create']);
  expect(history[0]?.actor.name).toBe('con'); expect(history[0]?.changes[0]).toMatchObject({ before: 1, after: 8, restorable: false });
  expect(() => updateRecord(db, builder, created.appId, imported.id, { title: 'Changed' })).toThrow(code('FORBIDDEN'));
  expect(db.prepare('SELECT 1 FROM "user" WHERE id=?').get(imported.created_by)).toBeUndefined();
  expect(() => importApp(db, builder, exportApp(db, builder, created.appId))).not.toThrow();
  runCommitted(db, () => purgeApp(db, created.appId));
  expect(db.prepare('SELECT 1 FROM historical_identity WHERE app_id=?').get(created.appId)).toBeUndefined();
});

it('only maps Assignee values, never creators, history actors, membership or login identities', async () => {
  const { db, owner, builder, appId } = await world(), archive = exportApp(db, owner, appId);
  const created = importApp(db, builder, archive, { con: 'builder' });
  const row = db.prepare('SELECT id, created_by FROM record WHERE app_id=? AND deleted_at IS NULL').get(created.appId) as { id: string; created_by: string };
  expect(getRecord(db, builder, created.appId, row.id).values.who).toBe('builder');
  expect(row.created_by).not.toBe('builder'); expect(recordHistory(db, builder, created.appId).events[0]?.actor.personId).not.toBe('builder');
});

it('remaps typed person and Relation literals in Specs, preserving ordinary text and a Field whose Key is id', async () => {
  const { db, owner, builder, appId, first } = await world();
  const spec = structuredClone(describeApp(db, owner, appId).spec) as any;
  spec.entities[0].fields.push({ key: 'id', label: 'Note', type: 'text' });
  spec.entities[0].actions = [{ key: 'assign', label: 'Assign', steps: [{ update: 'task', where: { field: 'who', op: 'eq', value: 'con' }, values: { who: { var: 'me' }, parent: { this: '$id' }, id: { value: 'con' } } }] }];
  spec.views = [{ key: 'filtered', label: 'Filtered', blocks: [{ type: 'list', entity: 'task', create: true,
    filter: { and: [{ field: 'who', op: 'eq', value: 'con' }, { field: 'parent', op: 'in', value: [first.id] }] },
    rowEmphasis: [{ when: { fn: 'eq', args: [{ field: 'id' }, { value: 'con' }] }, use: 'success' }] }] }];
  update(db, owner, appId, 2, spec);
  const result = importApp(db, builder, exportApp(db, owner, appId)), imported = describeApp(db, builder, result.appId).spec as any;
  const row = db.prepare('SELECT id, created_by FROM record WHERE app_id=? AND deleted_at IS NULL').get(result.appId) as { id: string; created_by: string };
  expect(imported.entities[0].actions[0].steps[0].values).toEqual({ who: { var: 'me' }, parent: { this: '$id' }, id: { value: 'con' } });
  expect(imported.entities[0].actions[0].steps[0].where.value).toBe(row.created_by);
  expect(imported.views[0].blocks[0].filter.and.map((c: any) => c.value)).toEqual([row.created_by, [row.id]]);
  expect(imported.views[0].blocks[0].rowEmphasis[0].when.args[1]).toEqual({ value: 'con' });
});

it('requires an Owner for export and a web Builder for import', async () => {
  const { db, owner, con, builder, appId } = await world(), archive = exportApp(db, owner, appId);
  expect(() => exportApp(db, con, appId)).toThrow(code('FORBIDDEN'));
  expect(() => exportApp(db, builder, appId)).toThrow(code('NOT_FOUND'));
  expect(() => importApp(db, { ...builder, isBuilder: false }, archive)).toThrow(code('FORBIDDEN'));
  expect(() => importApp(db, { ...builder, via: 'agent', connectionId: 'c', clientName: 'A', grant: 'build' }, archive)).toThrow(code('FORBIDDEN'));
});

it('rejects malformed schemas, oversized archives, duplicate and missing references, invalid Specs and values atomically', async () => {
  const { db, owner, builder, appId } = await world(), original = exportApp(db, owner, appId), count = db.prepare('SELECT count(*) AS n FROM app').get();
  const rejects = (mutate: (a: any) => void) => { const a = JSON.parse(original); mutate(a); expect(() => importApp(db, builder, JSON.stringify(a))).toThrow(code('VALIDATION_ERROR')); expect(db.prepare('SELECT count(*) AS n FROM app').get()).toEqual(count); };
  rejects(a => a.files = [{ path: '../../etc/passwd' }]);
  rejects(a => a.records.push(a.records[0]));
  rejects(a => a.history[0].record_id = 'missing');
  rejects(a => a.records[0].created_by = 'unknown');
  rejects(a => a.versions[0].spec.dslVersion = '1');
  rejects(a => a.records[0].data[a.versions[0].spec.entities[0].fields[1].id] = 'wrong');
  rejects(a => a.records[0].data = {});
  rejects(a => a.app.timezone = 'Invalid/Timezone');
  rejects(a => a.versions[1].spec.entities[0].fields[1].type = 'text');
  expect(() => importApp(db, builder, ' '.repeat(MAX_ARCHIVE_BYTES + 1))).toThrow(/20 MiB/);
  expect(() => importApp(db, builder, '{')).toThrow(/Malformed/);
  db.prepare("INSERT INTO setting(key,value) VALUES ('appQuotaPerBuilder','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
  expect(() => importApp(db, builder, original)).toThrow();
  expect(db.prepare('SELECT count(*) AS n FROM app').get()).toEqual(count);
});

it('carries App Setting values and their history, with people as Historical Identities', async () => {
  const { db, owner, builder, appId } = await world();
  const next = structuredClone(describeApp(db, owner, appId).spec);
  next.settings = [{ key: 'rate', label: 'Rate', type: 'decimal', scale: 2, default: '1.00' }, { key: 'treasurer', label: 'Treasurer', type: 'person' }] as typeof next.settings;
  update(db, owner, appId, 2, next);
  const { seq, settings } = describeApp(db, owner, appId);
  updateAppSettings(db, owner, appId, { values: { rate: '1.50', treasurer: 'con' }, baseRevision: settings.revision, baseSeq: seq });
  const raw = JSON.parse(exportApp(db, owner, appId));
  expect(Object.values(raw.settings.data)).toHaveLength(2);
  expect(raw.settingHistory.map((e: { kind: string }) => e.kind)).toEqual(['initialize', 'update']);

  const created = importApp(db, builder, JSON.stringify(raw)), app = describeApp(db, builder, created.appId);
  expect(app.settings.values.rate).toBe('1.50');
  const treasurer = app.settings.values.treasurer as string;
  expect(treasurer).toMatch(/^historical_/);
  expect(app.historicalIdentities).toContainEqual({ personId: treasurer, name: 'con' });
  const history = appSettingsHistory(db, builder, created.appId);
  expect(history.map(e => e.kind)).toEqual(['update', 'initialize']);
  expect(history[0]!.actorName).toBe('owner');
  expect(Object.values(history[0]!.after)).toEqual(['1.50', treasurer]);
  // The imported App's Settings stay writable for its new Owner, and the source App is untouched.
  updateAppSettings(db, builder, created.appId, { values: { rate: '2.00' }, baseRevision: app.settings.revision, baseSeq: app.seq });
  expect(describeApp(db, owner, appId).settings.values.rate).toBe('1.50');
});

it('refuses an archive whose App Setting values do not match their declaration', async () => {
  const { db, owner, builder, appId } = await world();
  const next = structuredClone(describeApp(db, owner, appId).spec);
  next.settings = [{ key: 'rate', label: 'Rate', type: 'decimal', scale: 2, default: '1.00' }] as typeof next.settings;
  update(db, owner, appId, 2, next);
  const raw = JSON.parse(exportApp(db, owner, appId));
  for (const entry of Object.values(raw.settings.data) as { value: unknown }[]) entry.value = 'not a number';
  expect(() => importApp(db, builder, JSON.stringify(raw))).toThrow(code('VALIDATION_ERROR'));
});
