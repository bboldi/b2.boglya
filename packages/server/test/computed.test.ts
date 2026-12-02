import { afterEach, expect, it, vi } from 'vitest';
import { computedValue, evaluateExpression, type ComputedField, type Expression, type Stored } from '@boglya/app-spec';
import { expressionQuery, expressionSql } from '../src/db/expressions.ts';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { aggregateRecords } from '../src/domain/aggregate.ts';
import { sameRecordContext } from '../src/domain/assertions.ts';
import { presentRun, runAction } from '../src/domain/actions.ts';
import { updateAppSettings } from '../src/domain/app-settings.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { __testHooks, load, createRecords, getRecord, updateRecord } from '../src/domain/records.ts';
import { compileFilter, filterCtx, queryRecords } from '../src/domain/query.ts';
import { syncIndexes } from '../src/domain/indexes.ts';
import { testDb } from './helpers.ts';
import { actorOf, agentOf, code, create, update } from './fixtures.ts';

const close: (() => void)[] = [];
afterEach(() => { __testHooks.afterUpdate = undefined; vi.useRealTimers(); close.splice(0).forEach(f => f()); });
const fn = (fn: any, ...args: Expression[]): Expression => ({ fn, args });
const field = (key: string): Expression => ({ field: key });
const literal = (value: number): Expression => ({ value });
const computed = (key: string, resultType: ComputedField['resultType'], expression: Expression): ComputedField => ({ key, label: key, type: 'computed', resultType, expression, ...(resultType === 'decimal' ? { scale: 2, currency: 'EUR' } : {}) });
const draft = (): any => ({ dslVersion: '2', name: 'Computed', timezone: 'Europe/Budapest', settings: [{ key: 'rate', label: 'Rate', type: 'decimal', scale: 6, default: '1.25' }], entities: [{ key: 'item', label: 'Item', titleField: 'name', allowPrivate: true, fields: [
  { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'quantity', label: 'Quantity', type: 'number', integer: true },
  { key: 'price', label: 'Price', type: 'decimal', scale: 6 }, { key: 'start', label: 'From', type: 'date' }, { key: 'end', label: 'To', type: 'date' },
  computed('total', 'decimal', fn('mul', field('price'), field('quantity'))),
  computed('money', 'decimal', fn('mul', field('total'), { var: 'app.rate' })),
  computed('low', 'boolean', fn('lt', field('quantity'), literal(3))),
  computed('next', 'date', fn('addDays', field('start'), field('quantity'))),
  computed('label', 'text', fn('upper', field('name'))),
  computed('today', 'date', { var: 'today' }),
  computed('elapsed', 'number', fn('daysBetween', field('start'), { fn: 'today' })),
  computed('past', 'boolean', fn('lt', { value: '2026-03-29T00:00:00Z', type: 'dateTime' }, { fn: 'now' })),
], actions: [
  { key: 'raise', label: 'Raise', steps: [{ update: 'item', values: { quantity: fn('add', field('quantity'), literal(1)) } }] },
  { key: 'bad', label: 'Bad', steps: [{ create: 'item', values: { name: { value: 'must roll back' }, start: { value: '2026-03-29' }, end: { value: '2026-03-30' }, quantity: { value: 3 } } }, { update: 'item', values: { end: { value: '2025-01-01' } } }] },
] }], views: [{ key: 'all', label: 'All', blocks: [
  { type: 'table', entity: 'item', fields: ['total', 'low', 'next', 'label'], filter: { field: 'low', op: 'eq', value: true }, sort: [{ field: 'total', direction: 'desc' }], create: true },
  { type: 'metric', label: 'Total', entity: 'item', value: { agg: 'sum', field: 'total' } },
  { type: 'chart', chart: 'bar', entity: 'item', value: { agg: 'sum', field: 'total' }, groupBy: { field: 'low' } },
] }] });
async function world(spec = draft()) {
  const db = await testDb(); close.push(() => db.close());
  for (const p of ['owner', 'con', 'viewer']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(p, p, `${p}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), con = actorOf('con'), viewer = actorOf('viewer'), { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'con', 'contributor'); setMember(db, owner, appId, 'viewer', 'viewer');
  const add = (values: object, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'item', [{ values: { name: 'Item', ...values }, visibility }])[0]!;
  const q = (input: object = {}, who = con, budget?: EvaluationBudget) => queryRecords(db, who, appId, { entity: 'item', ...input }, budget);
  const agg = (aggregate: any, groupBy?: any) => aggregateRecords(db, con, appId, { entity: 'item', aggregate, groupBy });
  return { db, appId, owner, con, viewer, add, q, agg };
}

it('presents, filters, sorts, groups and aggregates Computed Fields through the same web/MCP services', async () => {
  const w = await world();
  const a = w.add({ name: 'Árvíz', quantity: 2, price: '0.100001', start: '2026-03-28' });
  const b = w.add({ name: 'Other', quantity: 4, price: '1.2', start: '2026-03-29' });
  w.add({ quantity: 1, price: '99' }, 'private'); w.add({});
  expect(getRecord(w.db, agentOf('con'), w.appId, a.id).values).toMatchObject({ total: '0.200002', money: '0.250003', label: 'ÁRVÍZ', low: true, next: '2026-03-30' });
  expect(w.q({ filter: { field: 'low', op: 'eq', value: true } }).records.map(r => r.id)).toEqual([a.id]);
  expect(w.q({ sort: [{ field: 'total', direction: 'desc' }] }).records.map(r => r.id).slice(0, 2)).toEqual([b.id, a.id]);
  expect(w.agg({ agg: 'sum', field: 'total' })).toMatchObject({ value: '5.000002', records: 3 });
  expect(w.agg({ agg: 'avg', field: 'total' })).toMatchObject({ value: '2.500001' });
  expect(w.agg({ agg: 'min', field: 'total' })).toMatchObject({ value: '0.200002' });
  expect(w.agg({ agg: 'max', field: 'next' })).toMatchObject({ value: '2026-04-02' });
  expect(w.agg({ agg: 'count' }, { field: 'low' })).toMatchObject({ groups: [
    { key: true, records: 1, value: 1 }, { key: false, records: 1, value: 1 }, { key: null, records: 1, value: 1 },
  ] });
  expect(w.agg({ agg: 'sum', field: 'total' }, { field: 'next', bucket: 'month' })).toMatchObject({ groups: [
    { key: '2026-03-01', value: '0.200002' }, { key: '2026-04-01', value: '4.80' }, { key: null, value: '0.00' },
  ] });
  expect(w.agg({ agg: 'count' }, { field: 'label' })).toMatchObject({ groups: expect.arrayContaining([expect.objectContaining({ key: 'ÁRVÍZ' })]) });
  const block = queryBlock(w.db, w.viewer, w.appId, { view: 'all', block: '/blocks/0' });
  expect(block.records!.map(r => r.id)).toEqual([a.id]);
  expect(queryBlock(w.db, w.con, w.appId, { view: 'all', block: '/blocks/1' }).metric!.value).toBe('5.000002');
  expect(queryBlock(w.db, w.con, w.appId, { view: 'all', block: '/blocks/2' }).chart!.groups).toHaveLength(3);
  const run = runAction(w.db, w.con, w.appId, { entity: 'item', action: 'raise', recordId: a.id });
  expect(presentRun(w.db, w.con, w.appId, run).subject!.values.total).toBe('0.300003');
  expect(() => updateRecord(w.db, w.con, w.appId, a.id, { total: '1' })).toThrow(/read-only/);
  expect(() => w.q({ filter: { field: 'low', op: 'eq', value: true } }, w.viewer)).not.toThrow();
  expect(() => syncIndexes(w.db, w.appId)).not.toThrow();
});

it('compares and paginates exact decimals that collapse to the same float, with empty values last', async () => {
  const w = await world();
  const values = ['999999999999999.999998', '-0.000001', '999999999999999.999999', '-999999999999999.999999'];
  for (const price of values) w.add({ name: price, price, quantity: 1 });
  w.add({ name: 'empty' });
  const names: unknown[] = [];
  let cursor: string | undefined;
  do { const page = w.q({ sort: [{ field: 'total' }], limit: 1, cursor }); names.push(...page.records.map(r => r.values.name)); cursor = page.nextCursor ?? undefined; } while (cursor);
  expect(names).toEqual([values[3], values[1], values[0], values[2], 'empty']);
  expect(w.q({ filter: { field: 'total', op: 'gte', value: values[2] } }).records.map(r => r.values.name)).toEqual([values[2]]);
});

it('recomputes on Spec and App Setting changes without writing derived data', async () => {
  const w = await world(), a = w.add({ price: '2', quantity: 3 });
  w.add({ price: '3', quantity: 2 });
  const cursor = w.q({ limit: 1, sort: [{ field: 'money' }] }).nextCursor;
  const app = describeApp(w.db, w.owner, w.appId);
  updateAppSettings(w.db, w.owner, w.appId, { values: { rate: '2' }, baseRevision: app.settings.revision, baseSeq: app.seq });
  expect(w.q({ filter: { field: 'money', op: 'eq', value: '12' } }).records[0]!.values.money).toBe('12.00');
  expect(() => w.q({ limit: 1, sort: [{ field: 'money' }], cursor })).toThrow(/Invalid cursor/);
  const spec = structuredClone(app.spec);
  (spec.entities[0]!.fields.find(f => f.key === 'money') as ComputedField).expression = field('price');
  update(w.db, w.owner, w.appId, app.seq, spec);
  expect(getRecord(w.db, w.con, w.appId, a.id).values.money).toBe('2.00');
  const data = JSON.parse((w.db.prepare('SELECT data FROM record WHERE id = ?').get(a.id) as { data: string }).data);
  expect(Object.keys(data)).toHaveLength(3);
});

it('aggregates Computed children in Rollups and resolves Computed Relation titles', async () => {
  const spec = draft();
  spec.entities[0].fields.push({ key: 'parent', label: 'Parent', type: 'relation', target: 'parent' });
  spec.entities.push({ key: 'parent', label: 'Parent', titleField: 'label', fields: [
    { key: 'name', label: 'Name', type: 'text' }, computed('label', 'text', fn('upper', field('name'))),
    { key: 'sum', label: 'Sum', type: 'rollup', resultType: 'decimal', scale: 2, expression: { agg: 'sum', from: 'item', via: 'parent', field: 'total', where: { field: 'low', op: 'eq', value: true } } },
  ] });
  const w = await world(spec), parent = createRecords(w.db, w.owner, w.appId, 'parent', [{ values: { name: 'Household' } }])[0]!;
  const item = w.add({ parent: parent.id, price: '0.100001', quantity: 2 });
  w.add({ parent: parent.id, price: '100', quantity: 4 });
  expect(item.values.parent).toEqual({ id: parent.id, title: 'HOUSEHOLD' });
  expect(getRecord(w.db, w.con, w.appId, parent.id).values.sum).toBe('0.200002');
});

it('keeps today independent of the reader, changes at App midnight, and pins the clock between pages', async () => {
  const w = await world();
  w.add({ name: 'A', quantity: 1, start: '2026-03-28' }); w.add({ name: 'B', quantity: 2, start: '2026-03-28' });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-03-28T22:59:59Z'));
  expect(w.q({ filter: { field: 'today', op: 'eq', value: '2026-03-28' } }, w.viewer).records).toHaveLength(2);
  const first = w.q({ limit: 1, sort: [{ field: 'today' }] });
  vi.setSystemTime(new Date('2026-03-28T23:00:00Z'));
  expect(w.q({ filter: { field: 'today', op: 'eq', value: '2026-03-29' } }).records).toHaveLength(2);
  const second = w.q({ limit: 1, sort: [{ field: 'today' }], cursor: first.nextCursor });
  expect(second.records[0]!.values.today).toBe('2026-03-28');
  expect(w.agg({ agg: 'min', field: 'today' })).toMatchObject({ value: '2026-03-29' });
});

it('checks assertions for create/update/Actions, expands dependencies, and grandfathers unrelated edits', async () => {
  const w = await world(), old = w.add({ start: '2026-03-29', end: '2026-03-28', quantity: 0 });
  const app = describeApp(w.db, w.owner, w.appId), spec = structuredClone(app.spec);
  spec.entities[0]!.assert = [
    { when: fn('gte', field('end'), field('start')), message: 'To must be on or after From.' },
    { when: fn('not', field('low')), message: 'Adj meg legalább 3 darabot.' },
  ];
  update(w.db, w.owner, w.appId, app.seq, spec);
  expect(updateRecord(w.db, w.con, w.appId, old.id, { name: 'Still editable' }).values.name).toBe('Still editable');
  expect(() => updateRecord(w.db, w.con, w.appId, old.id, { quantity: 1 })).toThrow(expect.objectContaining({ details: { assertions: [{ index: 1, fields: ['quantity'], message: 'Adj meg legalább 3 darabot.' }] } }));
  expect(() => updateRecord(w.db, w.con, w.appId, old.id, { end: '2026-03-28' })).toThrow(/To must/);
  updateRecord(w.db, w.con, w.appId, old.id, { quantity: 3, end: '2026-03-30' });
  const before = w.q().records.length;
  expect(() => createRecords(w.db, agentOf('con'), w.appId, 'item', [{ values: { name: 'Invalid', start: '2026-03-29', end: '2026-03-28', quantity: 3 } }])).toThrow(/To must/);
  expect(() => createRecords(w.db, w.con, w.appId, 'item', [
    { values: { name: 'Valid first', start: '2026-03-29', end: '2026-03-30', quantity: 3 } },
    { values: { name: 'Invalid second', start: '2026-03-29', end: '2026-03-28', quantity: 3 } },
  ])).toThrow(/To must/);
  expect(() => runAction(w.db, w.con, w.appId, { entity: 'item', action: 'bad', recordId: old.id })).toThrow(code('VALIDATION_ERROR'));
  expect(w.q().records).toHaveLength(before);
  expect(getRecord(w.db, w.con, w.appId, old.id).values.end).toBe('2026-03-30');
});

it('keeps one App clock across Action values, defaults and assertions when a run crosses midnight', async () => {
  const spec = draft();
  spec.entities[0].assert = [{ when: fn('or', fn('isEmpty', field('end')), fn('lte', field('end'), { var: 'today' })), message: 'To cannot be in the future.' }];
  spec.entities[0].actions.push({ key: 'midnight', label: 'Midnight', steps: [
    { update: 'item', values: { name: { value: 'must roll back' } } },
    { update: 'item', values: { end: { value: '2026-03-29' } } },
  ] });
  const w = await world(spec), item = w.add({ name: 'Before' });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-03-28T22:59:59Z'));
  __testHooks.afterUpdate = () => vi.setSystemTime(new Date('2026-03-28T23:00:00Z'));
  expect(() => runAction(w.db, w.con, w.appId, { entity: 'item', action: 'midnight', recordId: item.id })).toThrow(/To cannot be in the future/);
  expect(getRecord(w.db, w.con, w.appId, item.id).values.name).toBe('Before');
});

it('charges evaluated candidates before filtering/paging, excludes invisible rows, and checks the deadline', async () => {
  const w = await world();
  for (let i = 0; i < 12; i++) w.add({ quantity: 4, price: '1' });
  expect(() => w.q({ filter: { field: 'low', op: 'eq', value: true }, limit: 1 }, w.con, new EvaluationBudget({ records: 5 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  expect(() => w.q({ sort: [{ field: 'total' }], limit: 1 }, w.con, new EvaluationBudget({ deadlineMs: 0 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  for (let i = 0; i < 15; i++) w.add({ quantity: 1, price: '1' }, 'private');
  expect(w.q({ filter: { field: 'low', op: 'eq', value: true } }, w.con, new EvaluationBudget({ records: 14 })).records).toEqual([]);
});

it('property: SQL values and query decisions agree with JS for generated Records, decimals, empties, dates and DST', async () => {
  const w = await world(), c = load(w.db, w.con, w.appId), entity = c.spec.entities[0]!;
  let seed = 72813;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const clocks = ['2026-03-28T23:30:00Z', '2026-03-29T00:59:59Z', '2026-03-29T01:00:00Z', '2026-10-25T00:59:59Z', '2026-10-25T01:00:00Z', '2026-11-12T23:30:00Z'];
  const fields = entity.fields.filter(f => f.type === 'computed');
  for (const instant of clocks) {
    const now = new Date(instant);
    for (let i = 0; i < 100; i++) {
      const values = { name: i % 7 ? `Árvíz ${random()}` : '', quantity: (random() % 31) - 15,
        price: i % 9 ? i % 17 ? `${random() % 100000}.${String(random() % 1000000).padStart(6, '0')}` : '999999999999999.999999' : undefined,
        start: i % 5 ? `2026-${i % 2 ? '03-29' : '10-25'}` : undefined };
      const data = Object.fromEntries(entity.fields.flatMap(f => Object.hasOwn(values, f.key) && values[f.key as keyof typeof values] !== undefined ? [[f.id, values[f.key as keyof typeof values]]] : [])) as Record<string, Stored>;
      const ctx = sameRecordContext(c, entity, data, now);
      const expressions = fields.map(f => expressionSql(f.key, { entity, today: ctx.today, now: now.toISOString(), settings: c.spec.settings, appValues: c.appValues }));
      const low = compileFilter({ field: 'low', op: 'eq', value: true }, filterCtx(c, entity, now));
      const decimal = compileFilter({ field: 'total', op: 'gt', value: '0.123456' }, filterCtx(c, entity, now));
      const day = compileFilter({ field: 'today', op: 'eq', value: { relative: 'today' } }, filterCtx(c, entity, now));
      const sql = `SELECT ${expressions.map((s, j) => `${s} AS v${j}`).join(', ')}, CASE WHEN ${low.sql} THEN 1 ELSE 0 END AS low,
        CASE WHEN ${decimal.sql} THEN 1 ELSE 0 END AS decimal, CASE WHEN ${day.sql} THEN 1 ELSE 0 END AS day
        FROM (SELECT ? AS id, ? AS data, 'shared' AS visibility, 'owner' AS created_by) r`;
      const row = expressionQuery(w.db, new EvaluationBudget(), () => w.db.prepare(sql).get({ me: c.actor.personId, role: c.role }, ...low.params as string[], ...decimal.params as string[], ...day.params as string[], `r${i}`, JSON.stringify(data)))!;
      fields.forEach((f, j) => {
        const js = computedValue(f, ctx), expected = typeof js === 'boolean' ? Number(js) : js ?? null;
        expect(row[`v${j}`], `${instant}/${i}/${f.key}`).toEqual(expected);
      });
      // The SQL boolean used to select low stock is exactly the evaluator's decision, including absent inputs.
      expect(row.low === 1).toBe(evaluateExpression(field('low'), ctx) === true);
      expect(row.decimal === 1).toBe(evaluateExpression(fn('gt', field('total'), { value: '0.123456', type: 'decimal' }), ctx) === true);
      expect(row.day).toBe(1);
    }
  }
});
