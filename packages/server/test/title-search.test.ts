import { afterEach, expect, it, vi } from 'vitest';
import type { AppSpec, Field, TableBlock } from '@boglya/app-spec';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { queryBlock, type BlockInput } from '../src/domain/blocks.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { createRecords, deleteRecords } from '../src/domain/records.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { testDb } from './helpers.ts';

const close: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); close.splice(0).forEach(fn => fn()); });
async function world(type: 'text' | 'choice' | 'date' | 'computed' = 'text') {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader');
  const title: Field = type === 'computed' ? { key: 'title', label: 'Title', type, resultType: 'text', expression: { fn: 'concat', args: [{ field: 'source' }, { value: ' – Őr' }] } }
    : type === 'choice' ? { key: 'title', label: 'Title', type, options: [{ key: 'apple', label: 'Álma' }, { key: 'guard', label: 'Őr' }, { key: 'old', label: 'Régi' }] }
    : { key: 'title', label: 'Title', type };
  const spec: AppSpec = { dslVersion: '2', name: 'Search', entities: [
    { key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, fields: [title,
      { key: 'source', label: 'Source', type: 'text' }, { key: 'notes', label: 'Notes', type: 'longText' },
      { key: 'active', label: 'Active', type: 'boolean' }, { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 },
      { key: 'children', label: 'Children', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'parent' } },
    ] },
    { key: 'child', label: 'Child', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'task' }] },
  ], views: [{ key: 'tasks', label: 'Tasks', variables: [{ name: 'q', type: 'text' }], blocks: [
    { type: 'table', entity: 'task', fields: ['amount'], totals: { amount: 'sum' }, refine: true, create: true, filter: { and: [
      { field: 'active', op: 'eq', value: true }, { field: type === 'computed' ? 'source' : 'notes', op: 'contains', value: { var: 'view.q' } },
    ] } },
    { type: 'list', entity: 'task', refine: true }, { type: 'cards', entity: 'task', refine: true },
    { type: 'list', entity: 'task', refine: false }, { type: 'metric', entity: 'task', label: 'Count', value: { agg: 'count' } },
  ] }] };
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'reader', 'viewer');
  const add = (title: string | undefined, values: Record<string, unknown> = {}, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'task', [{
    values: { ...(title !== undefined && { [type === 'computed' ? 'source' : 'title']: title }), active: true, amount: '0.10', ...values }, visibility,
  }])[0]!;
  const query = (extra: Partial<BlockInput> = {}) => queryBlock(db, reader, appId, { view: 'tasks', block: '/blocks/0', ...extra });
  return { db, owner, reader, appId, add, query };
}

it('folds Hungarian and Unicode accents/case, with literal punctuation and title-only matching', async () => {
  const w = await world();
  for (const title of ['Álma', 'ALMA', 'A\u0301lma', 'Őr', 'O\u030Br', '100%_?!', '🙂中文', 'ΩΜΈΓΑ']) w.add(title);
  w.add('Other', { source: 'alma', notes: 'alma' });
  for (const [search, length] of [['alma', 3], ['ÁLMA', 3], ['A\u0301LMA', 3], ['or', 2], ['ŐR', 2], ['%_', 1], ['?!', 1], ['🙂中', 1], ['ωμεγα', 1], ['100X', 0]] as const) {
    const out = w.query({ search });
    expect(out.records, search).toHaveLength(length);
    expect(out.totals!.amount!.records).toBe(length);
  }
  expect(w.query({ filter: { field: 'title', op: 'contains', value: 'alma' } }).records).toHaveLength(1); // Ordinary contains still distinguishes accents.
});

it('combines declared search, ordinary refinement and Block defaults, before paging and full-query totals', async () => {
  const w = await world();
  createRecords(w.db, w.owner, w.appId, 'task', Array.from({ length: 80 }, (_, i) => ({ values: { title: i < 10 ? `Other ${i}` : `Álma ${i}`, active: true, notes: i % 2 ? 'keep' : 'skip', amount: '0.10' } })));
  w.add('Álma inactive', { active: false, notes: 'keep', amount: '2.00' });
  const hidden = w.add('Álma private', { notes: 'keep', amount: '99.00' }, 'private');
  const trashed = w.add('Álma trashed', { notes: 'keep', amount: '88.00' }); deleteRecords(w.db, w.owner, w.appId, [trashed.id]);
  const input = { search: '  alma  ', variables: { q: 'keep' }, limit: 7 };
  let page = w.query(input), ids = page.records!.map(r => r.id);
  expect(page.totals!.amount).toMatchObject({ value: '3.50', records: 35 });
  const firstCursor = page.nextCursor!;
  while (page.nextCursor) {
    page = w.query({ ...input, cursor: page.nextCursor });
    expect(page.totals!.amount).toMatchObject({ value: '3.50', records: 35 });
    ids.push(...page.records!.map(r => r.id));
  }
  expect(new Set(ids).size).toBe(35); expect(ids).not.toContain(hidden.id);
  expect(w.query({ variables: { q: 'keep' } }).totals!.amount!.records).toBe(40); // Clearing Runtime search retains the declared condition.
  expect(w.query({ ...input, drop: ['active'], filter: { field: 'active', op: 'eq', value: false } }).totals!.amount).toMatchObject({ value: '2.00', records: 1 });
  expect(() => w.query({ ...input, search: 'other', cursor: firstCursor })).toThrow(code('VALIDATION_ERROR'));
  for (const block of ['/blocks/1', '/blocks/2']) expect(w.query({ block, search: 'alma' }).records).toHaveLength(50);
});

it('searches displayed current and historical choice labels, dates and missing-title Record IDs', async () => {
  const w = await world('choice');
  const apple = w.add('apple'), old = w.add('old'), missing = w.add(undefined);
  const described = describeApp(w.db, w.owner, w.appId), spec = structuredClone(described.spec);
  const field = spec.entities[0]!.fields[0]!;
  if (field.type !== 'choice') throw new Error('choice expected');
  field.options = field.options.filter(o => o.key !== 'old'); field.options[0]!.label = 'Körte';
  update(w.db, w.owner, w.appId, described.seq, spec);
  expect(w.query({ search: 'korte' }).records!.map(r => r.id)).toEqual([apple.id]);
  expect(w.query({ search: 'apple' }).records).toEqual([]);
  expect(w.query({ search: 'alma' }).records).toEqual([]);
  expect(w.query({ search: 'regi' }).records!.map(r => r.id)).toEqual([old.id]);
  expect(w.query({ search: missing.id }).records!.map(r => r.id)).toEqual([missing.id]);
  const dates = await world('date'), date = dates.add('2026-11-15');
  expect(dates.query({ search: '2026-11' }).records!.map(r => r.id)).toEqual([date.id]);
  expect(dates.query({ search: '15/11' }).records).toEqual([]);
});

it('evaluates Computed text titles within the existing budget and retains the pinned clock', async () => {
  const w = await world('computed');
  const apple = w.add('Álma'), other = w.add('Other');
  expect(w.query({ search: 'alma – or' }).records!.map(r => r.id)).toEqual([apple.id]);
  expect(w.query({ search: 'or', variables: { q: 'Other' } }).records!.map(r => r.id)).toEqual([other.id]);
  const missing = w.add(undefined);
  expect(w.query({ search: missing.id }).records!.map(r => r.id)).toEqual([missing.id]);
  expect(() => queryBlock(w.db, w.reader, w.appId, { view: 'tasks', block: '/blocks/1', search: 'or' }, new EvaluationBudget({ records: 1 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  const described = describeApp(w.db, w.owner, w.appId), spec = structuredClone(described.spec), field = spec.entities[0]!.fields[0]!;
  if (field.type !== 'computed') throw new Error('computed expected');
  const clock = new Date(); clock.setUTCHours(23, 59, 59, 0);
  field.expression = { fn: 'concat', args: [{ field: 'source' }, { fn: 'if', args: [
    { fn: 'eq', args: [{ var: 'today' }, { value: clock.toISOString().slice(0, 10), type: 'date' }] }, { value: ' – Őr' }, { value: 'Tomorrow' },
  ] }] };
  update(w.db, w.owner, w.appId, described.seq, spec);
  // The first page's clock is also encoded by the normal query cursor.
  vi.useFakeTimers(); vi.setSystemTime(clock);
  const first = w.query({ search: 'or', limit: 1 });
  vi.advanceTimersByTime(2000);
  const next = w.query({ search: 'or', limit: 1, cursor: first.nextCursor! });
  expect(next.asOf).toBe(first.asOf);
  expect(next.records).toHaveLength(1);
  expect(next.totals).toEqual(first.totals);
});

it('narrows Rollup candidates with title search for both pages and totals without relaxing the 500-candidate bound', async () => {
  const w = await world();
  for (let offset = 0; offset < 600; offset += 100) createRecords(w.db, w.owner, w.appId, 'task', Array.from({ length: 100 }, (_, i) => ({ values: { title: offset + i === 599 ? 'Néedle' : `Other ${offset + i}`, active: true, amount: '0.10' } })));
  expect(() => w.query({ block: '/blocks/1', sort: [{ field: 'children' }] })).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
  const described = describeApp(w.db, w.owner, w.appId), spec = structuredClone(described.spec);
  const table = spec.views![0]!.blocks[0] as TableBlock;
  table.fields = ['amount', 'children']; table.totals = { amount: 'sum', children: 'sum' };
  update(w.db, w.owner, w.appId, described.seq, spec);
  const out = w.query({ search: 'needle', sort: [{ field: 'children' }] });
  expect(out.records!.map(r => r.values.title)).toEqual(['Néedle']);
  expect(out.totals!.amount).toMatchObject({ value: '0.10', records: 1 });
  expect(out.totals!.children).toMatchObject({ value: 0, records: 1 });
});

it('validates type and 100 Unicode code points, rejects every non-refinable Block and authorizes first', async () => {
  const w = await world();
  const missing = w.add(undefined);
  const privateMissing = w.add(undefined, {}, 'private');
  expect(w.query({ search: privateMissing.id }).records).toEqual([]);
  expect(w.query({ search: missing.id }).records!.map(r => r.id)).toEqual([missing.id]);
  expect(w.query({ search: ' \n\t ' }).records).toHaveLength(1);
  expect(w.query({ search: '🙂'.repeat(100) }).records).toEqual([]);
  for (const search of [null, false, 2, [], {}, 'a'.repeat(101), '🙂'.repeat(101)]) expect(() => w.query({ search: search as string })).toThrow(code('VALIDATION_ERROR'));
  for (const block of ['/blocks/3', '/blocks/4']) for (const search of ['', 'alma']) expect(() => w.query({ block, search })).toThrow(code('VALIDATION_ERROR'));
  expect(() => queryBlock(w.db, w.reader, 'forged', { view: 'tasks', block: '/blocks/0', search: 123 as never })).toThrow(code('NOT_FOUND'));
});
