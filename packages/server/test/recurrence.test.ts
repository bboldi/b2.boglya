import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testDb } from './helpers.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { createRecords, getRecord, updateRecord } from '../src/domain/records.ts';
import { patchRecord, undoRecord } from '../src/domain/record-patch.ts';
import { runAction, undoAction } from '../src/domain/actions.ts';
import { queryRecords } from '../src/domain/query.ts';
import { exportApp, importApp } from '../src/domain/archive.ts';
import { withIdempotency } from '../src/domain/idempotency.ts';
const close: (() => void)[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-15T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); close.splice(0).forEach(f => f()); });
const daily = { every: 1, unit: 'day' };
async function world(dateTime = false) {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'con', 'other', 'viewer']) db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run(id, id, `${id}@x.io`, new Date().toISOString(), new Date().toISOString());
  const owner = actorOf('owner'), con = actorOf('con'), other = actorOf('other'), viewer = actorOf('viewer');
  const complete = { update: 'task', values: { done: { value: true } } };
  const { appId } = create(db, owner, { dslVersion: '2', name: 'Tasks', timezone: 'Europe/Belgrade', entities: [{ key: 'task', label: 'Task', titleField: 'name', completedBy: 'done', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'due', label: 'Due', type: dateTime ? 'dateTime' : 'date', ...(dateTime && { time: 'optional' }), remind: { before: 'P0D' } }, { key: 'other_date', label: 'Other date', type: 'date', remind: { before: 'P0D' } }, { key: 'done', label: 'Done', type: 'boolean', default: false }, { key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'due' },
  ], actions: [
    { key: 'complete', label: 'Complete', steps: [complete] },
    { key: 'twice', label: 'Twice', steps: [complete, complete] },
    { key: 'bulk', label: 'Bulk', steps: [{ ...complete, where: { field: 'done', op: 'eq', value: false } }] },
    { key: 'edit_complete', label: 'Edit and complete', steps: [{ update: 'task', values: { name: { value: 'Changed' } } }, complete] },
  ] }] });
  setMember(db, owner, appId, 'con', 'contributor'); setMember(db, owner, appId, 'other', 'contributor'); setMember(db, owner, appId, 'viewer', 'viewer');
  const record = (values: Record<string, unknown> = {}, visibility: 'shared' | 'private' = 'shared') => createRecords(db, con, appId, 'task', [{ values: { name: 'Task', due: '2026-11-15', recurrence: daily, ...values }, visibility }])[0]!;
  const read = (id: string) => getRecord(db, con, appId, id);
  const patch = (id: string, values: Record<string, unknown>, ifValues?: Record<string, unknown>) => patchRecord(db, con, appId, id, { values, ifValues });
  const count = () => db.prepare('SELECT count(*) AS n FROM record_event').get()!.n;
  return { db, owner, con, other, viewer, appId, record, read, patch, count };
}
it('initializes and preserves the anchor, re-anchors manual edits, and keeps dormant rules', async () => {
  const w = await world(), r = w.record();
  expect(r.values.recurrence).toEqual({ ...daily, basis: 'due', anchor: '2026-11-15' });
  const count = w.count(); w.patch(r.id, { recurrence: r.values.recurrence, due: '2026-11-15' }); expect(w.count()).toBe(count);
  expect(w.patch(r.id, { due: '2026-12-01' }).values.recurrence).toMatchObject({ anchor: '2026-12-01' });
  expect(() => w.patch(r.id, { recurrence: { ...daily, anchor: '2020-01-01' } })).toThrow(/anchor/);
  expect(() => w.record({ recurrence: { ...daily, anchor: '2020-01-01' } })).toThrow(/anchor/);
  const dormant = w.patch(r.id, { due: null }); expect(dormant.values.recurrence).not.toHaveProperty('anchor');
  expect(() => w.patch(r.id, { done: true }, { due: null })).toThrow(/Set due/);
  expect(w.patch(r.id, { due: '2026-11-16' }).values.recurrence).toMatchObject({ anchor: '2026-11-16' });
  expect(w.patch(r.id, { recurrence: null }).values.due).toBe('2026-11-16');
});
it('requires the original linked date, conflicts on a second device and undoes the complete diff', async () => {
  const w = await world(), r = w.record(), baseline = { done: false, due: r.values.due };
  expect(() => w.patch(r.id, { done: true })).toThrow(/read the Record, then send ifValues with its date/);
  const out = w.patch(r.id, { done: true }, baseline);
  expect(out).toMatchObject({ id: r.id, values: { due: '2026-11-16', done: false, recurrence: { anchor: '2026-11-15' } }, recurrence: { field: 'due', previousDate: '2026-11-15', nextDate: '2026-11-16' } });
  expect(() => w.patch(r.id, { done: true }, baseline)).toThrow(code('CONFLICT'));
  expect(w.count()).toBe(2);
  undoRecord(w.db, w.con, w.appId, r.id, out.undo!);
  expect(w.read(r.id).values).toEqual(r.values);
  expect(() => undoRecord(w.db, w.con, w.appId, r.id, out.undo!)).toThrow(code('CONFLICT'));
});
it('uses merged date/rule changes for completion and makes anchor/date/done one Undo', async () => {
  const w = await world(), r = w.record();
  const out = w.patch(r.id, { due: '2027-01-31', recurrence: { every: 1, unit: 'month', monthDay: 31 }, done: true }, { due: '2026-11-15' });
  expect(out.values).toMatchObject({ due: '2027-02-28', done: false, recurrence: { anchor: '2027-01-31' } });
  undoRecord(w.db, w.con, w.appId, r.id, out.undo!); expect(w.read(r.id).values).toEqual(r.values);
});
it('creation and reopening do not advance; exhausted rules retain their date and suppress only the linked Reminder', async () => {
  const w = await world(), r = w.record({ done: true }); expect(r.values.due).toBe('2026-11-15');
  expect(w.patch(r.id, { done: true })).not.toHaveProperty('recurrence');
  expect(w.patch(r.id, { done: false }).values.due).toBe('2026-11-15');
  const terminal = w.patch(r.id, { recurrence: { ...daily, until: '2026-11-15' }, done: true }, { due: '2026-11-15' });
  expect(terminal).toMatchObject({ values: { due: '2026-11-15', done: true }, recurrence: { nextDate: null } });
  expect(w.db.prepare('SELECT 1 FROM reminder_occurrence WHERE active=1').get()).toBeUndefined();
  undoRecord(w.db, w.con, w.appId, r.id, terminal.undo!);
  expect(w.db.prepare('SELECT 1 FROM reminder_occurrence WHERE active=1').get()).toBeDefined();
});
it('reconciles Reminder identities and restores the original identity with Undo', async () => {
  const w = await world(), r = w.record();
  const original = w.db.prepare('SELECT id FROM reminder_occurrence WHERE active=1').get()!.id as string;
  const out = w.patch(r.id, { done: true }, { due: '2026-11-15' });
  expect(w.db.prepare('SELECT id FROM reminder_occurrence WHERE active=1').get()!.id).not.toBe(original);
  expect(w.db.prepare('SELECT active FROM reminder_occurrence WHERE id=?').get(original)!.active).toBe(0);
  undoRecord(w.db, w.con, w.appId, r.id, out.undo!);
  expect(w.db.prepare('SELECT id FROM reminder_occurrence WHERE active=1').get()!.id).toBe(original);
});
it('checks generated date assertions atomically, including History and Reminders', async () => {
  const w = await world(), r = w.record(); const spec = describeApp(w.db, w.owner, w.appId).spec;
  spec.entities[0]!.assert = [{ when: { fn: 'lte', args: [{ field: 'due' }, { value: '2026-11-15', type: 'date' }] }, message: 'Date limit' }];
  update(w.db, w.owner, w.appId, 1, spec);
  const reminders = w.db.prepare('SELECT * FROM reminder_occurrence').all();
  expect(() => w.patch(r.id, { done: true }, { due: r.values.due })).toThrow(code('VALIDATION_ERROR'));
  expect(w.read(r.id).values).toEqual(r.values); expect(w.count()).toBe(1);
  expect(w.db.prepare('SELECT * FROM reminder_occurrence').all()).toEqual(reminders);
});
it('Actions check a subject baseline once before writing; duplicate and unguarded bulk completion roll back', async () => {
  const w = await world(), r = w.record();
  const input = { entity: 'task', recordId: r.id, ifValues: { due: '2026-11-15', name: 'Task' } };
  expect(() => runAction(w.db, w.con, w.appId, { ...input, action: 'twice' })).toThrow(/twice/);
  expect(w.count()).toBe(1); expect(w.read(r.id).values).toEqual(r.values);
  expect(() => runAction(w.db, w.con, w.appId, { entity: 'task', action: 'bulk' })).toThrow(/ifValues/);
  expect(w.count()).toBe(1);
  const out = runAction(w.db, w.con, w.appId, { ...input, action: 'edit_complete' });
  expect(out.recurrence).toMatchObject({ nextDate: '2026-11-16' });
  expect(w.read(r.id).values).toMatchObject({ name: 'Changed', done: false, due: '2026-11-16' });
  undoAction(w.db, w.con, w.appId, out.receipt!.id); expect(w.read(r.id).values).toEqual(r.values);
  expect(() => runAction(w.db, w.con, w.appId, { ...input, action: 'complete', ifValues: { due: '2020-01-01' } })).toThrow(code('CONFLICT'));
});
it('idempotent completion replays across midnight, later edits and Undo without advancing again', async () => {
  const w = await world(), r = w.record(), input = { values: { done: true }, ifValues: { due: '2026-11-15' } };
  const run = () => withIdempotency(w.db, { connectionId: 'web/con', tool: 'test', key: 'one' }, input, { authorize: () => {}, run: () => w.patch(r.id, input.values, input.ifValues), read: out => out });
  const out = run(); undoRecord(w.db, w.con, w.appId, r.id, out.undo!);
  vi.setSystemTime(new Date('2026-11-16T01:00:00Z'));
  expect(run().recurrence).toEqual(out.recurrence); expect(w.read(r.id).values.due).toBe('2026-11-15');
  w.patch(r.id, { due: '2026-12-01' }); expect(run().recurrence).toEqual(out.recurrence); expect(w.read(r.id).values.due).toBe('2026-12-01');
});
it('keeps private Records and forged IDs behind ordinary shared permissions', async () => {
  const w = await world(), r = w.record({}, 'private');
  for (const actor of [w.other, w.viewer]) expect(() => patchRecord(w.db, actor, w.appId, r.id, { values: { done: true }, ifValues: { due: '2026-11-15' } })).toThrow(code('NOT_FOUND'));
  expect(() => updateRecord(w.db, w.owner, w.appId, r.id, { done: true }, { ifValues: { due: '2026-11-15' } })).toThrow(code('FORBIDDEN'));
  expect(() => w.patch('r_forged0000000000', { done: true })).toThrow(code('NOT_FOUND'));
});
it('queries emptiness, rejects comparison and sort, and round-trips rules/anchors and full History in an archive', async () => {
  const w = await world(), r = w.record(); w.record({ recurrence: null });
  w.patch(r.id, { done: true }, { due: '2026-11-15' });
  for (const op of ['isEmpty', 'isNotEmpty'] as const) expect(queryRecords(w.db, w.con, w.appId, { entity: 'task', filter: { field: 'recurrence', op } }).records).toHaveLength(1);
  expect(() => queryRecords(w.db, w.con, w.appId, { entity: 'task', filter: { field: 'recurrence', op: 'eq', value: 'x' } })).toThrow(code('VALIDATION_ERROR'));
  expect(() => queryRecords(w.db, w.con, w.appId, { entity: 'task', sort: [{ field: 'recurrence' }] })).toThrow(code('VALIDATION_ERROR'));
  const source = JSON.parse(exportApp(w.db, w.owner, w.appId));
  const imported = importApp(w.db, w.owner, JSON.stringify(source)), result = JSON.parse(exportApp(w.db, w.owner, imported.appId));
  expect(result.records.map((x: any) => x.data)).toEqual(source.records.map((x: any) => x.data));
  expect(result.history.map((x: any) => [x.kind, x.before, x.after])).toEqual(source.history.map((x: any) => [x.kind, x.before, x.after]));
  // An external archive may order properties differently or omit the default basis; keep the original phase.
  const recurrenceId = describeApp(w.db, w.owner, w.appId).spec.entities[0]!.fields.find(f => f.type === 'recurrence')!.id;
  const originalRule = source.records[0].data[recurrenceId];
  source.records[0].data[recurrenceId] = { anchor: originalRule.anchor, unit: originalRule.unit, every: originalRule.every };
  const canonical = importApp(w.db, w.owner, JSON.stringify(source));
  const row = w.db.prepare('SELECT id FROM record WHERE app_id=? ORDER BY rowid LIMIT 1').get(canonical.appId) as { id: string };
  const echoed = getRecord(w.db, w.owner, canonical.appId, row.id).values.recurrence;
  expect(echoed).toEqual(originalRule);
  expect(updateRecord(w.db, w.owner, canonical.appId, row.id, { recurrence: echoed }).values.recurrence).toEqual(originalRule);
});

it('all-day dateTime stays all-day without a Reminder after advancing', async () => {
  const w = await world(true), r = w.record();
  expect(w.patch(r.id, { done: true }, { due: '2026-11-15' }).values.due).toBe('2026-11-16');
  expect(w.db.prepare('SELECT * FROM reminder_occurrence').all()).toEqual([]);
});
it('terminal recurrence suppression leaves unrelated date Reminders active; clearing the rule rearms its date', async () => {
  const w = await world(), r = w.record({ recurrence: { ...daily, until: '2026-11-15' }, other_date: '2026-11-15' });
  w.patch(r.id, { done: true }, { due: '2026-11-15' });
  const entity = describeApp(w.db, w.owner, w.appId).spec.entities[0]!;
  expect(w.db.prepare('SELECT field_id FROM reminder_occurrence WHERE active=1').all()).toEqual([{ field_id: entity.fields.find(f => f.key === 'other_date')!.id }]);
  w.patch(r.id, { recurrence: null });
  expect(w.db.prepare('SELECT field_id FROM reminder_occurrence WHERE active=1').all()).toHaveLength(2);
});

it('the authored Reminder condition also applies after automatic advancement', async () => {
  const w = await world(), spec = describeApp(w.db, w.owner, w.appId).spec;
  const due = spec.entities[0]!.fields.find(f => f.key === 'due')!;
  if (due.type !== 'date') throw new Error('fixture');
  due.remind!.unless = { field: 'name', op: 'eq', value: 'Quiet' };
  update(w.db, w.owner, w.appId, 1, spec);
  const r = w.record(); expect(w.db.prepare('SELECT id FROM reminder_occurrence WHERE active=1').all()).toHaveLength(1);
  w.patch(r.id, { done: true, name: 'Quiet' }, { due: '2026-11-15' });
  expect(w.db.prepare('SELECT id FROM reminder_occurrence WHERE active=1').all()).toEqual([]);
});
