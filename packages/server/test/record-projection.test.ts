import { afterEach, expect, it } from 'vitest';
import type { StoredEntity } from '@boglya/app-spec';
import { describeApp, setMember, validateDraft } from '../src/domain/apps.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { patchRecords } from '../src/domain/record-patch.ts';
import { createRecords, deleteRecords, getRecord } from '../src/domain/records.ts';
import { queryRecords, type QueryInput } from '../src/domain/query.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { testDb } from './helpers.ts';

const close: (() => void)[] = [];
afterEach(() => close.splice(0).forEach(f => f()));
const draft = (): any => ({ dslVersion: '2', name: 'Projection', entities: [
  { key: 'parent', label: 'Parent', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'size', label: 'Size', type: 'number', max: 10 },
    { key: 'double', label: 'Double', type: 'computed', resultType: 'number', expression: { fn: 'mul', args: [{ field: 'size' }, { value: 2 }] } },
    { key: 'quadruple', label: 'Quadruple', type: 'computed', resultType: 'number', expression: { fn: 'mul', args: [{ field: 'double' }, { value: 2 }] } },
    { key: 'relation', label: 'Relation', type: 'relation', target: 'parent' },
    { key: 'status', label: 'Status', type: 'choice', options: [{ key: 'old', label: 'Old' }, { key: 'current', label: 'Current' }] },
    { key: 'needed', label: 'Needed', type: 'text', required: true },
    { key: 'total', label: 'Total', type: 'rollup', resultType: 'decimal', scale: 6, expression: { agg: 'sum', from: 'child', via: 'parent', field: 'subtotal' } },
    { key: 'adjusted', label: 'Adjusted', type: 'rollup', resultType: 'decimal', scale: 6, expression: { fn: 'add', args: [{ field: 'total' }, { agg: 'count', from: 'child', via: 'parent' }] } },
    { key: 'count', label: 'Count', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'parent' } },
  ] },
  { key: 'child', label: 'Child', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'parent' },
    { key: 'subtotal', label: 'Subtotal', type: 'rollup', resultType: 'decimal', scale: 6, expression: { agg: 'sum', from: 'leaf', via: 'child', field: 'amount' } },
    { key: 'expensive', label: 'Expensive', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'leaf', via: 'child' } },
  ] },
  { key: 'leaf', label: 'Leaf', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'child', label: 'Child', type: 'relation', target: 'child' }, { key: 'amount', label: 'Amount', type: 'decimal', scale: 6 },
  ] },
] });

async function world(change: (spec: any) => void = () => {}) {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader'), spec = draft(); change(spec);
  expect(validateDraft(db, spec)).toMatchObject({ ok: true });
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'reader', 'contributor');
  const add = (entity: string, values: object, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, entity, [{ values: { ...(entity === 'parent' && { needed: 'yes' }), ...values }, visibility }], { storedOnly: true })[0]!;
  const entities = describeApp(db, owner, appId).spec.entities;
  const raw = (entity: StoredEntity, id: string, values: object, visibility = 'shared') => {
    const data = Object.fromEntries(Object.entries(values).map(([key, value]) => [entity.fields.find(f => f.key === key)!.id, value]));
    db.prepare('INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data) VALUES (?,?,?,?,?,?,?,?)').run(id, appId, entity.id, visibility, 'owner', '2026-01-01', '2026-01-01', JSON.stringify(data));
  };
  const q = (input: Omit<QueryInput, 'entity'> = {}, budget?: EvaluationBudget) => queryRecords(db, reader, appId, { entity: 'parent', ...input }, budget);
  return { db, appId, owner, reader, spec, entities, add, raw, q };
}
const budget = (records: number) => new EvaluationBudget({ records });

it('leaves full reads unchanged and reports projected Fields in Spec order with the title and normal metadata', async () => {
  const w = await world(), rec = w.add('parent', { name: 'Basil', size: 3 });
  const full = w.q();
  expect(full).not.toHaveProperty('fields');
  expect(full.records).toEqual([getRecord(w.db, w.reader, w.appId, rec.id)]);
  expect(w.q({ fields: ['quadruple', 'size'] })).toMatchObject({ fields: ['name', 'size', 'quadruple'], records: [
    { ...rec, values: { name: 'Basil', size: 3, quadruple: 12 } },
  ], nextCursor: null, asOf: expect.any(String) });
  expect(w.q({ fields: [] })).toMatchObject({ fields: ['name'], records: [{ ...rec, values: { name: 'Basil' } }] });
});

it('validates Field Keys, duplicates, metadata, array shape and the 50-requested-Field limit after App authorization', async () => {
  const w = await world();
  for (const fields of [null, 'name', {}, [4], ['size', 'size'], ['missing'], ['$createdAt'], ['$visibility'], ['createdAt'], Array.from({ length: 51 }, (_, i) => `f${i}`)]) {
    expect(() => w.q({ fields: fields as string[] })).toThrow(code('VALIDATION_ERROR'));
  }
  expect(() => queryRecords(w.db, w.reader, 'a_forged', { entity: 'parent', fields: ['missing'] })).toThrow(code('NOT_FOUND'));
  const large = await world(spec => {
    spec.entities[0].fields.push(...Array.from({ length: 50 }, (_, i) => ({ key: `f${i}`, label: `F${i}`, type: 'text' })));
  });
  expect(large.q({ fields: Array.from({ length: 50 }, (_, i) => `f${i}`) }).fields).toHaveLength(51);
});

it('skips unrelated Rollups and Relations, including unrelated Rollups and Relations of nested aggregate children', async () => {
  const w = await world(), parent = w.add('parent', { name: 'Basil' });
  const child = w.add('child', { name: 'Watering', parent: parent.id });
  for (let i = 0; i < 20; i++) w.add('leaf', { name: 'Amount', child: child.id, amount: '0.100001' });
  expect(() => w.q({}, budget(5))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(w.q({ fields: [] }, budget(1)).records[0]!.values).toEqual({ name: 'Basil' });
  // One parent, one child, twenty leaves, one child count; no child Relation or unrelated child Rollup.
  expect(w.q({ fields: ['adjusted'] }, budget(23)).records[0]!.values).toEqual({ name: 'Basil', adjusted: '3.000020' });
  w.add('parent', { name: 'Linked', relation: parent.id });
  expect(w.q({ fields: [], filter: { field: 'name', op: 'eq', value: 'Linked' } }, budget(1)).records[0]!.values).toEqual({ name: 'Linked' });
});

it('bulk update presents Computed and Rollup Fields after all writes, and rolls back on an exhausted Evaluation Budget', async () => {
  const w = await world(), parent = w.add('parent', { name: 'Basil', size: 3 });
  const child = w.add('child', { name: 'Watering', parent: parent.id });
  const leaf = w.add('leaf', { name: 'Amount', child: child.id, amount: '0.100001' });
  const items = [{ recordId: parent.id, values: { size: 4 } }, { recordId: leaf.id, values: { amount: '0.200002' } }];
  const before = getRecord(w.db, w.reader, w.appId, parent.id);
  const history = () => w.db.prepare('SELECT record_id, kind FROM record_event WHERE app_id=? ORDER BY seq').all(w.appId);
  const events = history();
  expect(() => patchRecords(w.db, w.reader, w.appId, items, budget(9), 'bulk-derived')).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(getRecord(w.db, w.reader, w.appId, parent.id)).toEqual(before);
  expect(getRecord(w.db, w.reader, w.appId, leaf.id).values.amount).toBe('0.100001');
  expect(history()).toEqual(events);
  expect(w.db.prepare('SELECT 1 FROM idempotency WHERE key=?').get('bulk-derived')).toBeUndefined();
  expect(patchRecords(w.db, w.reader, w.appId, items, new EvaluationBudget(), 'bulk-derived').records).toMatchObject([
    { id: parent.id, values: { size: 4, quadruple: 16, total: '0.200002' } },
    { id: leaf.id, values: { amount: '0.200002' } },
  ]);
});

it('still prepares omitted filter/sort dependencies, preserving candidate limits and the Rollup page cap', async () => {
  const w = await world(), a = w.add('parent', { name: 'A', size: 2 }), b = w.add('parent', { name: 'B', size: 4 });
  w.add('child', { name: 'Child', parent: b.id });
  expect(w.q({ fields: [], filter: { field: 'double', op: 'gt', value: 4 } }).records.map(r => r.id)).toEqual([b.id]);
  expect(w.q({ fields: [], sort: [{ field: 'count', direction: 'desc' }] }).records.map(r => r.id)).toEqual([b.id, a.id]);
  expect(w.q({ fields: [], filter: { field: 'count', op: 'gt', value: 0 } }).records[0]!.values).toEqual({ name: 'B' });
  expect(() => w.q({ fields: [], limit: 51 })).toThrow(code('VALIDATION_ERROR'));
  for (let i = 0; i < 500; i++) w.raw(w.entities[0]!, `r_bulk${i}`, { name: `Bulk${i}` });
  expect(() => w.q({ fields: [], sort: [{ field: 'count' }] })).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
  expect(w.q({ fields: [], sort: [{ field: 'count' }], filter: { field: 'name', op: 'eq', value: 'B' } }).records.map(r => r.id)).toEqual([b.id]);
});

it('binds canonical projection into cursors and pins the clock across pages', async () => {
  const w = await world();
  for (const name of ['A', 'B', 'C']) w.add('parent', { name, size: 3 });
  const first = w.q({ fields: ['size', 'double'], sort: [{ field: 'name' }], limit: 1 });
  const next = w.q({ fields: ['double', 'name', 'size'], sort: [{ field: 'name' }], limit: 1, cursor: first.nextCursor! });
  expect(next.records[0]!.values).toEqual({ name: 'B', size: 3, double: 6 });
  expect(next.asOf).toBe(first.asOf);
  for (const fields of [undefined, [], ['size']]) expect(() => w.q({ fields, sort: [{ field: 'name' }], cursor: first.nextCursor! })).toThrow(code('VALIDATION_ERROR'));
  const derived = w.q({ fields: [], sort: [{ field: 'count' }], limit: 1 });
  expect(() => w.q({ fields: ['count'], sort: [{ field: 'count' }], cursor: derived.nextCursor! })).toThrow(code('INVALID_CURSOR'));
});

it('keeps privacy, grandfathered flags and historical option labels limited to emitted Fields', async () => {
  const w = await world(), hidden = w.add('parent', { name: 'Private' }, 'private');
  const linked = w.add('parent', { name: 'Linked', relation: hidden.id, status: 'old' });
  const spec = structuredClone(w.spec);
  spec.entities[0].fields.find((f: any) => f.key === 'status').options.shift();
  update(w.db, w.owner, w.appId, 1, spec);
  const entity = w.entities[0]!, size = entity.fields.find(f => f.key === 'size')!, needed = entity.fields.find(f => f.key === 'needed')!;
  w.db.prepare('UPDATE record SET data = json_remove(json_set(data, ?, 99), ?) WHERE id = ?').run(`$.${size.id}`, `$.${needed.id}`, linked.id);
  const page = w.q({ fields: ['size', 'status', 'relation'] });
  expect(page.records).toHaveLength(1);
  expect(page.records[0]!.values).toEqual({ name: 'Linked', size: 99, status: { removedOption: 'Old' }, relation: { hidden: true } });
  expect(page.records[0]!.flags.grandfathered).toEqual(['size', 'status']);
  expect(w.q({ fields: [] }).records[0]!.flags.grandfathered).toEqual([]);
  deleteRecords(w.db, w.owner, w.appId, [hidden.id]);
  expect(w.q({ fields: ['relation'] }).records[0]!.values).toEqual({ name: 'Linked' });
});

it('evaluates a Computed title and its transitive dependencies even for title-only reads', async () => {
  const w = await world(spec => {
    spec.entities[0].fields.push({ key: 'caption', label: 'Caption', type: 'computed', resultType: 'text', expression: { field: 'name' } });
    spec.entities[0].fields.push({ key: 'title', label: 'Title', type: 'computed', resultType: 'text', expression: { field: 'caption' } });
    spec.entities[0].titleField = 'title';
  });
  w.add('parent', { name: 'Basil' });
  expect(w.q({ fields: [] }, budget(1))).toMatchObject({ fields: ['title'], records: [{ values: { title: 'Basil' } }] });
});
