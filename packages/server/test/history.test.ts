import { afterEach, expect, it } from 'vitest';
import type { StoredEntity } from '@boglya/app-spec';
import { testDb } from './helpers.ts';
import { actorOf, agentOf, code, create, update, richHabit } from './fixtures.ts';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { createRecords, deleteRecords, restoreRecords, setVisibility, updateRecord } from '../src/domain/records.ts';
import { recordHistory, restoreFieldValue, type HistoricalFieldDescriptors } from '../src/domain/history.ts';
import { runAction } from '../src/domain/actions.ts';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(f => f()));
async function world() {
  const db = await testDb(); cleanup.push(() => db.close());
  for (const id of ['owner', 'con', 'viewer', 'editor', 'late', 'out']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const spec = { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true,
    fields: [{ key: 'title', label: 'Title', type: 'text', required: true }, { key: 'n', label: 'Amount', type: 'number' }] }] };
  const owner = actorOf('owner'), con = actorOf('con'), viewer = actorOf('viewer'), editor = actorOf('editor'), late = actorOf('late');
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'con', 'contributor'); setMember(db, owner, appId, 'viewer', 'viewer'); setMember(db, owner, appId, 'editor', 'editor');
  const add = (visibility: 'shared' | 'private' = 'shared') => createRecords(db, con, appId, 'task', [{ values: { title: 'Milk', n: 1 }, visibility }])[0]!;
  return { db, appId, spec, owner, con, viewer, editor, late, add };
}

it('captures every mutation, time, actor, connection, Spec and visibility transition; filters and pages', async () => {
  const w = await world(), { db, appId, con, owner } = w, r = w.add();
  updateRecord(db, agentOf('con'), appId, r.id, { n: 2 });
  deleteRecords(db, con, appId, [r.id]); restoreRecords(db, con, appId, [r.id]);
  setVisibility(db, con, appId, r.id, 'private'); setVisibility(db, con, appId, r.id, 'shared');
  const all = recordHistory(db, owner, appId).events;
  expect(all.map(e => e.kind)).toEqual(['visibility', 'visibility', 'restore', 'delete', 'update', 'create']);
  expect(all[0]).toMatchObject({ visibilityBefore: 'private', visibilityAfter: 'shared' });
  expect(all[4]).toMatchObject({ actor: { personId: 'con', name: 'con', connectionId: 'c_con', clientName: 'Test Agent' }, changes: [{ label: 'Amount', before: 1, after: 2 }] });
  expect(all.every(e => Number.isFinite(Date.parse(e.at)))).toBe(true);
  const first = recordHistory(db, owner, appId, { recordId: r.id, personId: 'con', entity: 'task', limit: 2 });
  const second = recordHistory(db, owner, appId, { recordId: r.id, personId: 'con', entity: 'task', limit: 2, cursor: first.nextCursor! });
  expect(second.events.map(e => e.kind)).toEqual(['restore', 'delete']);
  expect(() => recordHistory(db, owner, appId, { cursor: first.nextCursor! })).toThrow(/cursor/);
  expect(recordHistory(db, owner, appId, { personId: 'out' }).events).toEqual([]);
  expect(recordHistory(db, owner, appId, { from: '2020-01-01T00:00:00Z', to: '2021-01-01T00:00:00Z' }).events).toEqual([]);
  expect(() => recordHistory(db, owner, appId, { limit: 201 })).toThrow(code('VALIDATION_ERROR'));
  expect(() => recordHistory(db, actorOf('out'), appId)).toThrow(code('NOT_FOUND'));
});

it('requires Record visibility then and now, including Trash, membership changes and private → Shared', async () => {
  const w = await world(), { db, appId, owner, con, viewer, late } = w, r = w.add('private');
  updateRecord(db, con, appId, r.id, { n: 99 });
  expect(() => recordHistory(db, viewer, appId, { recordId: r.id })).toThrow(code('NOT_FOUND'));
  setVisibility(db, con, appId, r.id, 'shared');
  expect(recordHistory(db, viewer, appId).events).toEqual([]);
  updateRecord(db, con, appId, r.id, { n: 2 });
  expect(recordHistory(db, viewer, appId).events).toHaveLength(1);
  setMember(db, owner, appId, 'late', 'viewer');
  expect(recordHistory(db, late, appId).events).toEqual([]);
  setMember(db, owner, appId, 'viewer', null);
  updateRecord(db, con, appId, r.id, { n: 3 });
  setMember(db, owner, appId, 'viewer', 'viewer');
  expect(recordHistory(db, viewer, appId).events).toHaveLength(1);
  deleteRecords(db, con, appId, [r.id]);
  expect(recordHistory(db, viewer, appId, { recordId: r.id }).events.map(e => e.kind)).toEqual(['delete', 'update']);
  restoreRecords(db, con, appId, [r.id]); setVisibility(db, con, appId, r.id, 'private');
  expect(recordHistory(db, viewer, appId).events).toEqual([]);
  expect(recordHistory(db, owner, appId).events.length).toBeGreaterThan(5);
  // Former Owners may retain events they could see then, only while the Record is visible now.
  setMember(db, owner, appId, 'late', 'owner'); updateRecord(db, con, appId, r.id, { n: 4 });
  setMember(db, owner, appId, 'late', 'viewer'); setVisibility(db, con, appId, r.id, 'shared');
  expect(recordHistory(db, late, appId).events.some(e => e.changes.some(c => c.after === 4))).toBe(true);
});

it('restores only one Field using stable identity, validates current rules and writes a new event', async () => {
  const w = await world(), { db, appId, con, viewer, owner } = w, r = w.add();
  updateRecord(db, con, appId, r.id, { n: 7 });
  const event = recordHistory(db, con, appId).events[0]!, fieldId = event.changes[0]!.fieldId;
  updateRecord(db, con, appId, r.id, { title: 'Bread' });
  expect(restoreFieldValue(db, con, appId, r.id, event.seq, fieldId).values).toEqual({ title: 'Bread', n: 1 });
  expect(recordHistory(db, con, appId).events[0]).toMatchObject({ kind: 'update', changes: [{ before: 7, after: 1 }] });
  expect(() => restoreFieldValue(db, viewer, appId, r.id, event.seq, fieldId)).toThrow(code('FORBIDDEN'));
  const spec = structuredClone(describeApp(db, owner, appId).spec);
  (spec.entities[0]!.fields[1] as { min: number }).min = 5;
  update(db, owner, appId, 1, spec);
  expect(() => restoreFieldValue(db, con, appId, r.id, event.seq, fieldId)).toThrow(/no longer validates/);
  spec.entities[0]!.fields.pop(); update(db, owner, appId, 2, spec);
  expect(() => restoreFieldValue(db, con, appId, r.id, event.seq, fieldId)).toThrow(/Field no longer exists/);
  const p = createRecords(db, con, appId, 'task', [{ values: { title: 'Private' }, visibility: 'private' }])[0]!, privateEvent = recordHistory(db, owner, appId, { recordId: p.id }).events[0]!;
  expect(privateEvent.changes.every(c => !c.restorable)).toBe(true);
  expect(() => restoreFieldValue(db, owner, appId, p.id, privateEvent.seq, privateEvent.changes[0]!.fieldId)).toThrow(code('FORBIDDEN'));
});

it('records Action runs and rolls History back with failed Record transactions', async () => {
  const w = await world(), { db, owner } = w, recipe = richHabit();
  const app = create(db, owner, recipe.spec), h = createRecords(db, owner, app.appId, 'habit', [{ values: { name: 'Run' } }])[0]!;
  runAction(db, agentOf('owner'), app.appId, { entity: 'habit', action: 'log_day', recordId: h.id, context: { day: '2026-11-13' } });
  expect(recordHistory(db, owner, app.appId).events[0]).toMatchObject({ action: { key: 'log_day', runId: expect.any(String) }, actor: { clientName: 'Test Agent' } });
  const count = db.prepare('SELECT count(*) AS n FROM record_event').get();
  expect(() => createRecords(db, owner, app.appId, 'habit', [{ values: { name: 'Good' } }, { values: { name: null } }])).toThrow();
  expect(db.prepare('SELECT count(*) AS n FROM record_event').get()).toEqual(count);
});

it('captures stored value conversions made by App Spec changes', async () => {
  const w = await world(), r = w.add(), spec = structuredClone(describeApp(w.db, w.owner, w.appId).spec);
  (spec.entities[0]!.fields[1] as { type: string }).type = 'text';
  update(w.db, w.owner, w.appId, 1, spec);
  expect(recordHistory(w.db, w.owner, w.appId).events[0]).toMatchObject({ kind: 'update', changes: [{ label: 'Amount', before: null, after: '1' }] });
  expect(recordHistory(w.db, w.owner, w.appId, { recordId: r.id }).events).toHaveLength(2);
});

it('presents Record History from Field descriptors after old App Spec Versions are removed', async () => {
  const { db, appId, owner, con, spec } = await world();
  const options = [{ key: 'open', label: 'Open' }, { key: 'done', label: 'Done' }];
  const task = spec.entities[0]!;
  update(db, owner, appId, 1, { ...spec, entities: [{ ...task, fields: [...task.fields, { key: 'state', label: 'State', type: 'choice', options }] }] });
  const oldSpec = describeApp(db, owner, appId).spec, oldEntity = oldSpec.entities[0]!;
  const r = createRecords(db, con, appId, 'task', [{ values: { title: 'Milk', n: 7, state: 'open' } }])[0]!;
  updateRecord(db, con, appId, r.id, { n: 9, state: 'done' });
  const input = { recordId: r.id }, expected = recordHistory(db, owner, appId, input);
  expect(expected.events[0]!.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'n', type: 'number', label: 'Amount', before: 7, after: 9 }),
    expect.objectContaining({ key: 'state', type: 'choice', label: 'State', before: 'Open', after: 'Done' }),
  ]));

  const currentSpec = structuredClone(oldSpec), entity = currentSpec.entities[0]!;
  const { id, key, label } = entity.fields[1]!;
  entity.fields[1] = { id, key, label, type: 'text' };
  const state = entity.fields.find(f => f.type === 'choice')!;
  state.key = 'phase'; state.label = 'Phase'; state.options[0]!.label = 'Queued'; state.options.pop();
  update(db, owner, appId, 2, currentSpec);
  const latest = describeApp(db, owner, appId).spec.entities[0]!;
  deleteRecords(db, con, appId, [r.id]);
  const afterChange = recordHistory(db, owner, appId, input);
  expect(afterChange.events[0]).toMatchObject({ kind: 'delete', changes: expect.arrayContaining([
    expect.objectContaining({ key: 'n', type: 'number', label: 'Amount', before: 9, after: null }),
  ]) });
  db.prepare('DELETE FROM app_spec_version WHERE app_id=? AND seq<3').run(appId);

  const descriptor = ({ id, key, label, titleField, fields }: StoredEntity) => ({ id, key, label, titleField, fields });
  const bySeq = new Map([[2, descriptor(oldEntity)], [3, descriptor(latest)]]);
  const descriptors: HistoricalFieldDescriptors = {
    forEvent: (_db, id, entityId, event) => id === appId && entityId === oldEntity.id && event.spec_seq !== null ? bySeq.get(event.spec_seq) : undefined,
    entities: (_db, id) => id === appId ? bySeq.values() : [],
  };
  const degraded = recordHistory(db, owner, appId, input).events.find(e => e.seq === expected.events[0]!.seq)!;
  expect(degraded.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ fieldId: oldEntity.fields[1]!.id, key: null, before: null, after: null }),
    expect.objectContaining({ key: 'phase', label: 'Phase', before: 'Queued', after: oldEntity.fields.find(f => f.type === 'choice')!.options[1]!.id }),
  ]));
  expect(recordHistory(db, owner, appId, { ...input, entity: 'task' }, descriptors)).toEqual(afterChange);
});

it('does not expose newly promoted Owners to private-period events they could not read then', async () => {
  const w = await world(), r = w.add('private');
  setMember(w.db, w.owner, w.appId, 'editor', 'owner');
  expect(recordHistory(w.db, w.editor, w.appId).events).toEqual([]);
  updateRecord(w.db, w.con, w.appId, r.id, { n: 2 });
  expect(recordHistory(w.db, w.editor, w.appId).events).toHaveLength(1);
});

it('redacts Relation targets under current visibility and restores only currently valid targets', async () => {
  const w = await world(), spec = structuredClone(describeApp(w.db, w.owner, w.appId).spec) as any;
  spec.entities[0].fields.push({ key: 'parent', label: 'Parent', type: 'relation', target: 'task' });
  update(w.db, w.owner, w.appId, 1, spec);
  const target = w.add(), child = w.add();
  updateRecord(w.db, w.con, w.appId, child.id, { parent: target.id });
  const event = recordHistory(w.db, w.editor, w.appId, { recordId: child.id }).events[0]!;
  setVisibility(w.db, w.con, w.appId, target.id, 'private');
  const json = JSON.stringify(recordHistory(w.db, w.editor, w.appId, { recordId: child.id }));
  expect(json).not.toContain(target.id); expect(json).toContain('"hidden":true');
  expect(() => restoreFieldValue(w.db, w.editor, w.appId, child.id, event.seq, event.changes[0]!.fieldId, 'after')).toThrow(/no longer validates/);
});

it('labels removed Fields in Trash snapshots and refuses removed choice values', async () => {
  const w = await world(), r = w.add(), spec = structuredClone(describeApp(w.db, w.owner, w.appId).spec) as any;
  spec.entities[0].fields.push({ key: 'state', label: 'State', type: 'choice', options: [{ key: 'a', label: 'First' }, { key: 'b', label: 'Second' }] });
  update(w.db, w.owner, w.appId, 1, spec);
  updateRecord(w.db, w.con, w.appId, r.id, { state: 'b' });
  const event = recordHistory(w.db, w.con, w.appId).events[0]!;
  const current = structuredClone(describeApp(w.db, w.owner, w.appId).spec) as any;
  current.entities[0].fields[2].options.pop(); current.entities[0].fields.splice(1, 1);
  update(w.db, w.owner, w.appId, 2, current);
  expect(() => restoreFieldValue(w.db, w.con, w.appId, r.id, event.seq, event.changes[0]!.fieldId, 'after')).toThrow(/no longer validates/);
  deleteRecords(w.db, w.con, w.appId, [r.id]);
  expect(recordHistory(w.db, w.owner, w.appId).events[0]!.changes).toContainEqual(expect.objectContaining({ label: 'Amount', before: 1, after: null, restorable: false }));
});
