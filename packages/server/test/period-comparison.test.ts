import { afterEach, expect, it, vi } from 'vitest';
import type { AppSpec, Filter, PeriodRange, PeriodUnit } from '@boglya/app-spec';
import { setMember } from '../src/domain/apps.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { createRecords } from '../src/domain/records.ts';
import { actorOf, code, create } from './fixtures.ts';
import { testDb } from './helpers.ts';

const close: (() => void)[] = [];
afterEach(() => { close.splice(0).forEach(fn => fn()); vi.useRealTimers(); });

async function world(unit: PeriodUnit = 'month', type: 'date' | 'dateTime' = 'date', offset = true, nested = false) {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader', 'other', 'outsider'])
    db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader'), other = actorOf('other');
  const scope = (previous: boolean): Filter => ({ and: [
    { field: 'person', op: 'eq', value: { var: 'view.person' } },
    { field: 'parent', op: 'eq', value: { var: 'view.parent' } },
    { field: 'date', op: 'eq', value: { var: 'view.span', ...(previous && offset && { offset: -1 as const }) } },
  ] });
  const spec: AppSpec = { dslVersion: '2', name: 'Amounts', entities: [
    { key: 'parent', label: 'Parent', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    { key: 'entry', label: 'Entry', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 },
      { key: 'date', label: 'Date', type, ...(type === 'dateTime' && { time: 'optional' as const }) },
      { key: 'person', label: 'Person', type: 'person' },
      { key: 'parent', label: 'Parent', type: 'relation', target: 'parent' },
    ] },
  ], views: [{ key: 'overview', label: 'Overview', variables: [
    { name: 'span', type: 'period', unit }, { name: 'person', type: 'person' }, { name: 'parent', type: 'record', entity: 'parent' },
  ], blocks: [
    { type: 'metric', label: 'Total', entity: 'entry', value: { agg: 'sum', field: 'amount' }, filter: scope(false), compare: { label: 'Previous period', filter: scope(true) } },
    { type: 'list', entity: 'parent', select: 'parent' },
    { type: 'list', entity: 'entry', filter: scope(false), create: true },
    ...(nested ? [{ type: 'list' as const, entity: 'parent', supporting: [{ control: 'progress' as const, state: { agg: 'sum' as const, from: 'entry', via: 'parent', field: 'amount', where: { field: 'date', op: 'eq' as const, value: { var: 'view.span' as const, offset: -1 as const } } }, target: { value: '100', type: 'decimal' as const } }] }] : []),
  ] }] };
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'reader', 'viewer');
  setMember(db, owner, appId, 'other', 'contributor');
  db.prepare('UPDATE app SET timezone=? WHERE id=?').run('Europe/Budapest', appId);
  const [parent, second] = createRecords(db, owner, appId, 'parent', [{ values: { name: 'One' } }, { values: { name: 'Two' } }]).map(r => r.id);
  const add = (date: string, amount: string, values: object = {}, actor = owner, visibility: 'shared' | 'private' = 'shared') =>
    createRecords(db, actor, appId, 'entry', [{ values: { name: date, date, amount, person: 'owner', parent, ...values }, visibility }]);
  const query = (span?: PeriodRange, block = '/blocks/0', actor = reader) => queryBlock(db, actor, appId, { view: 'overview', block, variables: { ...(span && { span }), parent, person: 'owner' } });
  return { db, appId, owner, reader, other, parent, second, add, query };
}

it('historical selection moves both totals and repeats person/parent restrictions under reader visibility', async () => {
  const w = await world();
  w.add('2024-05-10', '30.30'); w.add('2024-06-10', '20.20'); w.add('2024-07-10', '10.10');
  for (const date of ['2024-06-10', '2024-07-10']) {
    w.add(date, '500', { person: 'other' });
    w.add(date, '500', { parent: w.second });
    w.add(date, '99', {}, w.other, 'private');
  }
  const july = { start: '2024-07-01', end: '2024-08-01' }, june = { start: '2024-06-01', end: '2024-07-01' };
  expect(w.query(july).metric).toEqual({ value: '10.10', records: 1, compare: { label: 'Previous period', value: '20.20' } });
  expect(w.query(june).metric).toEqual({ value: '20.20', records: 1, compare: { label: 'Previous period', value: '30.30' } });
  expect(w.query(july, '/blocks/0', w.owner).metric).toMatchObject({ value: '109.10', compare: { value: '119.20' } });
  expect(() => w.query(july, '/blocks/0', actorOf('outsider'))).toThrow(code('NOT_FOUND'));
  expect(() => queryBlock(w.db, w.reader, 'a_forged', { view: 'overview', block: '/blocks/0', variables: { span: july } })).toThrow(code('NOT_FOUND'));
});

it.each<[PeriodUnit, string, string, string, string]>([
  ['month', '2026-01-01', '2026-02-01', '2025-12-01', '2025-12-31'],
  ['month', '2024-03-01', '2024-04-01', '2024-02-01', '2024-02-29'],
  ['year', '2025-01-01', '2026-01-01', '2024-01-01', '2024-02-29'],
  ['week', '2024-01-01', '2024-01-08', '2023-12-25', '2023-12-31'],
])('compares a selected %s across calendar boundaries', async (unit, start, end, before, last) => {
  const w = await world(unit);
  w.add(before, '1.11'); w.add(last, '2.22'); w.add(start, '4.44'); w.add(end, '100');
  expect(w.query({ start, end }).metric).toMatchObject({ value: '4.44', compare: { value: '3.33' } });
});

it.each([
  { start: '2026-04-01', end: '2026-05-01', lower: '2026-02-28T23:00:00Z', beforeLower: '2026-02-28T22:59:59.999999Z', beforeUpper: '2026-03-31T21:59:59.999999Z', upper: '2026-03-31T22:00:00Z', beforeEnd: '2026-04-30T21:59:59.999999Z', atEnd: '2026-04-30T22:00:00Z', previousDay: '2026-03-29' },
  { start: '2026-11-01', end: '2026-12-01', lower: '2026-09-30T22:00:00Z', beforeLower: '2026-09-30T21:59:59.999999Z', beforeUpper: '2026-10-31T22:59:59.999999Z', upper: '2026-10-31T23:00:00Z', beforeEnd: '2026-11-30T22:59:59.999999Z', atEnd: '2026-11-30T23:00:00Z', previousDay: '2026-10-25' },
])('dateTime bounds are exclusive and App-local across DST: $start', async r => {
  const w = await world('month', 'dateTime');
  for (const date of [r.lower, r.beforeUpper, r.upper, r.beforeEnd, r.previousDay, r.start]) w.add(date, '1');
  for (const date of [r.beforeLower, r.atEnd, r.end]) w.add(date, '100');
  expect(w.query(r).metric).toMatchObject({ value: '3.00', compare: { value: '3.00' } });
  if (r.start === '2026-11-01') {
    w.add('2026-10-25T02:30:00+02:00', '1'); w.add('2026-10-25T02:30:00+01:00', '1');
    expect(w.query(r).metric!.compare!.value).toBe('5.00');
  }
});

it.each<PeriodUnit>(['week', 'month', 'year'])('server defaults retain the declared %s unit', async unit => {
  const w = await world(unit);
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  w.add('2025-12-29', '2'); w.add('2025-12-22', '3'); w.add('2026-01-01', '5');
  const result = w.query();
  if (unit === 'week') {
    expect(result.variables.span).toEqual({ start: '2025-12-29', end: '2026-01-05' });
    expect(result.metric).toMatchObject({ value: '7.00', compare: { value: '3.00' } });
  } else {
    expect(result.variables.span).toEqual({ start: '2026-01-01', end: unit === 'month' ? '2026-02-01' : '2027-01-01' });
    expect(result.metric).toMatchObject({ value: '5.00', compare: { value: '5.00' } });
  }
});

it('a variable used with an offset anywhere in the View requires alignment on every Block request', async () => {
  const w = await world();
  for (const span of [
    { start: '2026-01-02', end: '2026-02-02' }, { start: '2026-01-01', end: '2026-03-01' },
    { start: '0000-01-01', end: '0000-02-01' }, { start: '9999-12-01', end: '10000-01-01' },
  ]) for (const block of ['/blocks/0', '/blocks/2']) expect(() => w.query(span, block)).toThrow(code('VALIDATION_ERROR'));
});

it('offset-free View Variables still accept arbitrary ranges unchanged', async () => {
  const w = await world('month', 'date', false);
  w.add('2026-01-02', '2'); w.add('2026-01-07', '3'); w.add('2026-01-08', '100');
  expect(w.query({ start: '2026-01-02', end: '2026-01-08' }).metric).toMatchObject({ value: '5.00', compare: { value: '5.00' } });
});

it('offsets in per-Record aggregate filters use the same declared unit and alignment checks', async () => {
  const w = await world('month', 'date', false, true);
  w.add('2024-02-29', '2'); w.add('2024-03-01', '100');
  const result = w.query({ start: '2024-03-01', end: '2024-04-01' }, '/blocks/3');
  expect(result.rows!.find(r => r.id === w.parent)!.supporting![0]!.state).toBe('2');
  expect(() => w.query({ start: '2024-03-02', end: '2024-04-02' }, '/blocks/2')).toThrow(code('VALIDATION_ERROR'));
});
