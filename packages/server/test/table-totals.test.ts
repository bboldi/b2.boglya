import { afterEach, expect, it, vi } from 'vitest';
import type { TableTotal } from '@boglya/app-spec';
import { setMember } from '../src/domain/apps.ts';
import { queryBlock, type BlockInput } from '../src/domain/blocks.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { createRecords, deleteRecords } from '../src/domain/records.ts';
import { testDb } from './helpers.ts';
import { actorOf, code, create } from './fixtures.ts';

const close: (() => void)[] = [];
afterEach(() => { close.splice(0).forEach(fn => fn()); vi.useRealTimers(); });
const operations: TableTotal[] = ['sum', 'avg', 'min', 'max', 'count'];
async function world(rollupTotal = true) {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader');
  const { appId } = create(db, owner, { dslVersion: '2', name: 'Totals', timezone: 'UTC', settings: [{ key: 'currency', label: 'Currency', type: 'text', default: 'EUR' }], entities: [
    { key: 'item', label: 'Item', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'kind', label: 'Kind', type: 'boolean' },
      { key: 'day', label: 'Day', type: 'date' },
      { key: 'amount', label: 'Amount', type: 'decimal', scale: 6, currency: { var: 'app.currency' } },
      { key: 'hours', label: 'Hours', type: 'number', unit: 'h' },
      { key: 'copy', label: 'Copy', type: 'computed', resultType: 'decimal', scale: 6, expression: { field: 'amount' } },
      { key: 'earned', label: 'Earned', type: 'rollup', resultType: 'decimal', scale: 6, expression: { agg: 'sum', from: 'child', via: 'item', field: 'amount' } },
    ] },
    { key: 'child', label: 'Child', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'item', label: 'Item', type: 'relation', target: 'item' },
      { key: 'amount', label: 'Amount', type: 'decimal', scale: 6, currency: { var: 'app.currency' } },
    ] },
  ], views: [{ key: 'all', label: 'All', blocks: operations.map(agg => ({ type: 'table', entity: 'item', fields: ['amount', 'hours', 'copy', 'earned'],
    filter: { field: 'kind', op: 'eq', value: true }, refine: true, create: true, totals: { amount: agg, hours: agg, copy: agg, ...(rollupTotal && { earned: agg }) } })) }] });
  setMember(db, owner, appId, 'reader', 'viewer');
  const add = (values: Record<string, unknown>, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'item', [{ values: { name: 'Item', kind: true, ...values }, visibility }])[0]!;
  const child = (item: string, amount: string, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'child', [{ values: { name: 'Child', item, amount }, visibility }])[0]!;
  const query = (agg: TableTotal = 'sum', input: Partial<BlockInput> = {}, who = reader, budget?: EvaluationBudget) => queryBlock(db, who, appId, { view: 'all', block: `/blocks/${operations.indexOf(agg)}`, ...input }, budget);
  return { db, appId, owner, reader, add, child, query };
}

it('totals the full visible filtered query on every page, including refinement and omitted pages', async () => {
  const w = await world();
  for (let i = 0; i < 73; i++) w.add({ name: `Item ${String(i).padStart(2, '0')}`, amount: '0.10', hours: 1 });
  w.add({ amount: '90', kind: false }); w.add({ amount: '99' }, 'private');
  const trashed = w.add({ amount: '88' }); deleteRecords(w.db, w.owner, w.appId, [trashed.id]);
  let cursor: string | undefined;
  const ids: string[] = [];
  do {
    const page = w.query('sum', { limit: 30, cursor });
    expect(page.totals!.amount).toMatchObject({ agg: 'sum', value: '7.300000', records: 73 });
    expect(page.totals!.hours).toMatchObject({ value: 73, display: { unit: 'h' } });
    ids.push(...page.records!.map(r => r.id)); cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(new Set(ids).size).toBe(73);
  expect(w.query('sum', { filter: { field: 'name', op: 'eq', value: 'Item 00' } }).totals!.amount!.value).toBe('0.100000');
  expect(w.query('sum', { drop: ['kind'], sort: [{ field: 'amount', direction: 'desc' }] }).totals!.amount).toMatchObject({ value: '97.300000', records: 74 });
  expect(w.query('sum', {}, w.owner).totals!.amount).toMatchObject({ value: '106.300000', records: 74 });
  expect(() => w.query('sum', { limit: 1 }, w.reader, new EvaluationBudget({ records: 150 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(() => w.query('sum', { filter: { field: 'missing', op: 'eq', value: 1 } })).toThrow(code('VALIDATION_ERROR'));
});

it('preserves exact decimals, inherited currency and units for stored, Computed and reader-specific Rollup columns', async () => {
  const w = await world(), a = w.add({ amount: '9007199254740.000001', hours: 2 }), b = w.add({ amount: '0.000003', hours: 4 });
  w.add({}); w.child(a.id, '0.000001'); w.child(b.id, '0.000002'); w.child(b.id, '100', 'private');
  const expected = {
    sum: ['9007199254740.000004', 6, '0.000003'], avg: ['4503599627370.000002', 3, '0.000001'],
    min: ['0.000003', 2, '0.000000'], max: ['9007199254740.000001', 4, '0.000002'], count: [2, 2, 3],
  };
  for (const agg of operations) {
    const totals = w.query(agg, { limit: 1 }).totals!;
    expect([totals.amount!.value, totals.hours!.value, totals.earned!.value]).toEqual(expected[agg]);
    expect(totals.copy!.value).toEqual(totals.amount!.value);
    expect(Object.values(totals).every(total => total.records === 3)).toBe(true);
    for (const key of ['amount', 'copy', 'earned']) expect(totals[key]!.display).toEqual(agg === 'count' ? {} : { scale: 6, currency: { var: 'app.currency' } });
    expect(totals.hours!.display).toEqual(agg === 'count' ? {} : { unit: 'h' });
  }
  expect(w.query('sum', { filter: { field: 'earned', op: 'gt', value: '0.000001' } }).totals!.earned!.value).toBe('0.000002');
  expect(w.query('sum', {}, w.owner).totals!.earned!.value).toBe('100.000003');
});

it('keeps empty sum/count at zero and avg/min/max empty, and includes signed values', async () => {
  const w = await world();
  for (const agg of operations) expect(w.query(agg).totals!.amount).toMatchObject({ value: agg === 'sum' ? '0.000000' : agg === 'count' ? 0 : null, records: 0 });
  w.add({ amount: '-2.50' }); w.add({ amount: '1.25' });
  expect(w.query().totals!.amount!.value).toBe('-1.250000');
});

it('totals stored and Computed columns beyond 500 Records without imposing the Rollup candidate bound', async () => {
  const w = await world(false);
  for (let i = 0; i < 501; i++) w.add({ amount: '0.10', hours: 0 });
  w.add({});
  const sum = w.query('sum', { limit: 1 }).totals!;
  expect(sum.amount).toMatchObject({ value: '50.100000', records: 502 });
  expect(sum.copy).toMatchObject({ value: '50.100000', records: 502 });
  const count = w.query('count', { limit: 1 }).totals!;
  for (const total of Object.values(count)) expect(total).toMatchObject({ value: 501, records: 502, display: {} });
});

it('fails the whole Block above 500 Rollup candidates and on shared budget/deadline exhaustion', async () => {
  const w = await world();
  for (let i = 0; i < 500; i++) w.add({});
  w.add({}, 'private');
  expect(w.query('count', { limit: 1 }).totals!.earned!.value).toBe(500);
  w.add({});
  for (const agg of operations) expect(() => w.query(agg, { limit: 1 })).toThrow(code('DERIVED_QUERY_LIMIT_EXCEEDED'));
  expect(() => w.query('sum', { limit: 1 })).toThrow(/narrow the view/i);
  expect(w.query('sum', { filter: { field: 'name', op: 'eq', value: 'Absent' } }).totals!.earned!.value).toBe('0.000000');
  expect(() => w.query('sum', { limit: 1 }, w.reader, new EvaluationBudget({ records: 10 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(() => w.query('sum', {}, w.reader, new EvaluationBudget({ deadlineMs: 0 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
});

it('shares one clock with the page when totals are queried using a pinned cursor', async () => {
  const w = await world();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime('2026-11-13T12:00:00Z');
  w.add({ amount: '1', day: '2026-11-13' }); w.add({ amount: '2', day: '2026-11-13' });
  const filter = { field: 'day', op: 'eq' as const, value: { relative: 'today' as const } };
  const first = w.query('sum', { limit: 1, filter });
  vi.setSystemTime('2026-11-14T00:01:00Z');
  const next = w.query('sum', { limit: 1, cursor: first.nextCursor!, filter });
  expect(next.asOf).toBe(first.asOf); expect(next.totals).toEqual(first.totals);
  expect(next.totals!.amount!.value).toBe('3.000000');
  expect(w.query('sum', { filter }).totals!.amount!.value).toBe('0.000000');
});
