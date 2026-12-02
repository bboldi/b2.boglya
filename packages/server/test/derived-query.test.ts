import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from '../src/db/migrate.ts';
import { openDb, type Database } from '../src/db/open.ts';
import type { Filter } from '@boglya/app-spec';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { aggregateRecords } from '../src/domain/aggregate.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { DERIVED_QUERY_LIMIT, EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { createRecords, deleteRecords, restoreRecords, setVisibility, updateRecord } from '../src/domain/records.ts';
import { queryRecords } from '../src/domain/query.ts';
import { testDb } from './helpers.ts';
import { actorOf, agentOf, code, create, update } from './fixtures.ts';

const close: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); close.splice(0).forEach(f => f()); });
const positive: Filter = { field: 'total', op: 'gt', value: '0' };
const sort = [{ field: 'total', direction: 'desc' as const }];
const draft = (chain = false): any => ({ dslVersion: '2', name: 'Derived queries', entities: [
  { key: 'parent', label: 'Parent', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'group', label: 'Group', type: 'choice', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }] },
    { key: 'size', label: 'Size', type: 'number' },
    { key: 'total', label: 'Total', type: 'rollup', resultType: 'decimal', scale: 6,
      expression: { agg: 'sum', from: 'child', via: 'parent', field: chain ? 'subtotal' : 'amount' } },
    { key: 'count', label: 'Children', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'parent' } },
    { key: 'has', label: 'Has children', type: 'rollup', resultType: 'boolean', expression: { fn: 'gt', args: [{ agg: 'count', from: 'child', via: 'parent' }, { value: 0 }] } },
    { key: 'last', label: 'Last', type: 'rollup', resultType: 'date', expression: { agg: 'max', from: 'child', via: 'parent', field: 'day' } },
  ] },
  { key: 'child', label: 'Child', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'parent' },
    { key: 'amount', label: 'Amount', type: 'decimal', scale: 6 }, { key: 'day', label: 'Day', type: 'date' },
    ...(chain ? [{ key: 'subtotal', label: 'Subtotal', type: 'rollup', resultType: 'decimal', scale: 6, expression: { agg: 'sum', from: 'leaf', via: 'child', field: 'amount' } }] : []),
  ] },
  ...(chain ? [{ key: 'leaf', label: 'Leaf', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'child', label: 'Child', type: 'relation', target: 'child' }, { key: 'amount', label: 'Amount', type: 'decimal', scale: 6 },
  ] }] : []),
], views: [{ key: 'all', label: 'All', blocks: [
  { type: 'table', entity: 'parent', fields: ['total', 'count'], filter: positive, sort, refine: true, create: true },
  { type: 'metric', label: 'Matching parents', entity: 'parent', value: { agg: 'count' }, filter: positive },
  { type: 'metric', label: 'Sum', entity: 'parent', value: { agg: 'sum', field: 'total' }, filter: positive },
  { type: 'chart', chart: 'bar', entity: 'parent', value: { agg: 'sum', field: 'total' }, groupBy: { field: 'has' } },
  { type: 'board', entity: 'parent', groupBy: 'group', filter: positive },
] }] });

async function world(chain = false, database?: Database) {
  const db = database ?? await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader', 'viewer']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader'), viewer = actorOf('viewer'), { appId } = create(db, owner, draft(chain));
  setMember(db, owner, appId, 'reader', 'contributor'); setMember(db, owner, appId, 'viewer', 'viewer');
  const parents = (n = 1, visibility: 'shared' | 'private' = 'shared') => {
    const out = [];
    for (let start = 0; start < n; start += 100) out.push(...createRecords(db, owner, appId, 'parent', Array.from({ length: Math.min(100, n - start) }, (_, i) => ({ values: { name: `P${String(start + i).padStart(3, '0')}`, group: (start + i) % 2 ? 'b' : 'a', size: start + i }, visibility }))));
    return out;
  };
  const child = (parent: string, amount = '1', visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'child', [{ values: { name: 'Child', parent, amount, day: '2026-11-13' }, visibility }])[0]!;
  const q = (input: object = {}, who = reader, budget?: EvaluationBudget) => queryRecords(db, who, appId, { entity: 'parent', ...input }, budget);
  const agg = (input: object = {}, who = reader, budget?: EvaluationBudget) => aggregateRecords(db, who, appId, { entity: 'parent', aggregate: { agg: 'count' }, ...input }, budget);
  const block = (index: number, who = reader, input: object = {}) => queryBlock(db, who, appId, { view: 'all', block: `/blocks/${index}`, ...input });
  return { db, appId, owner, reader, viewer, parents, child, q, agg, block };
}

it('filters and sorts the complete set before paging, with identical Runtime/MCP counts and aggregates', async () => {
  const w = await world(), parents = w.parents(73);
  for (const [i, p] of parents.entries()) if (i % 2) w.child(p.id, String(i));
  for (const who of [w.reader, w.viewer, agentOf('reader')]) {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = w.q({ filter: positive, sort, limit: 7, cursor }, who);
      ids.push(...page.records.map(r => r.id)); cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(parents.filter((_, i) => i % 2).reverse().map(r => r.id));
    expect(new Set(ids).size).toBe(36);
    expect(w.agg({ filter: positive }, who)).toMatchObject({ value: 36, records: 36 });
    expect(w.agg({ aggregate: { agg: 'sum', field: 'total' }, filter: positive }, who)).toMatchObject({ value: '1296.000000', records: 36 });
    expect(w.block(0, who, { limit: 7 }).records!.map(r => r.id)).toEqual(ids.slice(0, 7));
    expect(w.block(1, who).metric).toEqual({ value: 36, records: 36 });
    expect(w.block(2, who).metric).toEqual({ value: '1296.000000', records: 36 });
    expect(w.block(3, who).chart!.groups).toMatchObject([{ key: true, value: '1296.000000', records: 36 }, { key: false, value: '0.000000', records: 37 }]);
    expect(w.block(4, who).board!.groups).toMatchObject([{ key: 'b', value: 36, records: 36 }]);
  }
});

it('uses exact decimal and date comparisons, null-last sorting, and Boolean filter semantics', async () => {
  const w = await world(), [a, b, empty] = w.parents(3);
  w.child(a!.id, '999999999999999.999998'); w.child(b!.id, '999999999999999.999999');
  expect(w.q({ filter: { field: 'total', op: 'gte', value: '999999999999999.999999' }, sort }).records.map(r => r.id)).toEqual([b!.id]);
  expect(w.q({ sort }).records.map(r => r.id)).toEqual([b!.id, a!.id, empty!.id]);
  expect(w.q({ sort: [{ field: 'last', direction: 'desc' }] }).records.at(-1)!.id).toBe(empty!.id);
  expect(w.q({ filter: { not: { field: 'last', op: 'eq', value: '2026-11-13' } } }).records.map(r => r.id)).toEqual([empty!.id]);
  expect(w.q({ filter: { or: [positive, { field: 'name', op: 'eq', value: empty!.values.name as string }] } }).records).toHaveLength(3);
  expect(w.agg({ aggregate: { agg: 'max', field: 'last' } })).toMatchObject({ value: '2026-11-13' });
  expect(w.agg({ groupBy: { field: 'last', bucket: 'month' } })).toMatchObject({ groups: [{ key: '2026-11-01', value: 2 }, { key: null, value: 1 }] });
});

it('bounds only visible candidates after safe stored restrictions, including OR and NOT', async () => {
  const w = await world();
  expect(DERIVED_QUERY_LIMIT).toBe(500);
  w.parents(500); w.parents(2, 'private');
  expect(w.q({ filter: positive }).records).toEqual([]);
  w.parents();
  const query = () => w.q({ filter: positive, limit: 1 });
  expect(query).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
  expect(query).toThrow(/Too many items.*Total.*narrow/i);
  expect(() => w.agg({ filter: positive })).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
  const narrowed: Filter = { and: [{ field: 'group', op: 'eq', value: 'b' }, positive] };
  expect(w.q({ filter: narrowed, sort }).records).toEqual([]);
  expect(w.agg({ filter: narrowed })).toMatchObject({ value: 0, records: 0 });
  for (const filter of [{ or: [positive, { field: 'group', op: 'eq', value: 'b' }] }, { not: narrowed }] as Filter[])
    expect(() => w.q({ filter })).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
});

it('ignores another member’s Private children for filter, order, count, cursors, budget and errors', async () => {
  const w = await world(), [a, b] = w.parents(2);
  w.child(a!.id, '1');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date());
  const input = { sort, limit: 1 }, before = w.q(input), count = w.agg({ filter: positive }), blocks = [w.block(0), w.block(1), w.block(3)];
  const message = () => { try { w.q(input, w.reader, new EvaluationBudget({ records: 1 })); } catch (e) { return e; } };
  const error = message();
  for (let i = 0; i < 60; i++) w.child(b!.id, '999', 'private');
  expect(w.q(input)).toEqual(before);
  expect(w.q({ ...input, cursor: before.nextCursor! }).records[0]!.id).toBe(b!.id);
  expect(w.agg({ filter: positive })).toEqual(count);
  expect([w.block(0), w.block(1), w.block(3)]).toEqual(blocks);
  expect(message()).toEqual(error);
  expect(w.q({ filter: positive }).records.map(r => r.id)).toEqual([a!.id]);
  expect(w.q(input, w.owner).records[0]!.id).toBe(b!.id);
});

it('rejects stale or cross-reader cursors on data, visibility, membership, Spec and query changes', async () => {
  const w = await world(), [a, b] = w.parents(2), child = w.child(a!.id, '1');
  const input = { sort, limit: 1 }, cursor = () => w.q(input).nextCursor!, stale = (old: string, who = w.reader) => expect(() => w.q({ ...input, cursor: old }, who)).toThrow(code('INVALID_CURSOR'));
  stale(cursor(), w.viewer);
  expect(() => w.q({ ...input, filter: positive, cursor: cursor() })).toThrow(code('INVALID_CURSOR'));
  let old = cursor(); updateRecord(w.db, w.owner, w.appId, child.id, { amount: '2' }); stale(old);
  old = cursor(); deleteRecords(w.db, w.owner, w.appId, [child.id]); stale(old);
  old = cursor(); restoreRecords(w.db, w.owner, w.appId, [child.id]); stale(old);
  old = cursor(); setVisibility(w.db, w.owner, w.appId, child.id, 'private'); stale(old);
  old = cursor(); setVisibility(w.db, w.owner, w.appId, child.id, 'shared'); stale(old);
  old = cursor(); w.child(b!.id); stale(old);
  old = cursor(); setMember(w.db, w.owner, w.appId, 'reader', 'viewer'); stale(old);
  old = cursor(); const app = describeApp(w.db, w.owner, w.appId); update(w.db, w.owner, w.appId, app.seq, app.spec); stale(old);
});

it('binds cursors only to what the derived page depends on, without scanning the rest of the App', async () => {
  const w = await world(), [a, b, c] = w.parents(3), groupA: Filter = { and: [positive, { field: 'group', op: 'eq', value: 'a' }] };
  w.child(a!.id, '3'); w.child(c!.id, '1');
  for (let i = 0; i < 400; i++) w.child(b!.id, '1'); // b is group "b": outside the candidates
  const input = { filter: groupA, sort, limit: 1 }, first = w.q(input, w.reader, new EvaluationBudget({ records: 50 }));
  expect(first.records.map(r => r.id)).toEqual([a!.id]);
  w.child(b!.id, '5');
  expect(w.q({ ...input, cursor: first.nextCursor! }).records.map(r => r.id)).toEqual([c!.id]);
  w.child(c!.id, '5');
  expect(() => w.q({ ...input, cursor: first.nextCursor! })).toThrow(code('INVALID_CURSOR'));
});

it('shares the work budget and deadline through Rollup chains, including invisible leaf dependencies', async () => {
  const w = await world(true), [a, b] = w.parents(2), ca = w.child(a!.id), cb = w.child(b!.id);
  const leaf = (child: string, amount: string, visibility: 'private' | 'shared' = 'shared') => createRecords(w.db, w.owner, w.appId, 'leaf', [{ values: { name: 'Leaf', child, amount }, visibility }]);
  leaf(ca.id, '4'); leaf(cb.id, '2'); leaf(cb.id, '100', 'private');
  expect(w.q({ sort }).records.map(r => r.values.total)).toEqual(['4.000000', '2.000000']);
  expect(w.agg({ filter: { field: 'total', op: 'gt', value: '3' } })).toMatchObject({ value: 1 });
  expect(w.agg({ aggregate: { agg: 'sum', field: 'total' } })).toMatchObject({ value: '6.000000' });
  expect(() => w.q({ sort }, w.reader, new EvaluationBudget({ records: 10 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(() => w.agg({ filter: positive }, w.reader, new EvaluationBudget({ deadlineMs: 0 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
});

it('holds one SQLite snapshot when another connection changes a dependency during the query', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'boglya-derived-')), path = join(dir, 'test.sqlite');
  const db = openDb(path); await migrate(db, { backupDir: '' });
  const w = await world(false, db), writer = openDb(path);
  close.push(() => writer.close(), () => rmSync(dir, { recursive: true, force: true }));
  const [a, b] = w.parents(2), child = w.child(a!.id, '4'); w.child(b!.id, '2');
  const prepare = db.prepare.bind(db);
  let changed = false;
  db.prepare = ((sql: string) => {
    if (!changed && sql.startsWith('SELECT * FROM (SELECT r.*') && sql.includes('record_expression')) {
      changed = true;
      updateRecord(writer, w.owner, w.appId, child.id, { amount: '1' });
    }
    return prepare(sql);
  }) as typeof db.prepare;
  let first;
  try { first = w.q({ sort, limit: 1 }); } finally { db.prepare = prepare; }
  expect(changed).toBe(true);
  expect(first.records[0]).toMatchObject({ id: a!.id, values: { total: '4.000000' } });
  expect(() => w.q({ sort, limit: 1, cursor: first.nextCursor! })).toThrow(code('INVALID_CURSOR'));
  expect(w.q({ sort, limit: 1 }).records[0]!.id).toBe(b!.id);
  expect(db.isTransaction).toBe(false);
});
