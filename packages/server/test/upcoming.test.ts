import { afterEach, expect, it, vi } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, validateSpec, type AppSpec, type ChartBlock } from '@boglya/app-spec';
import { testDb } from './helpers.ts';
import { actorOf, code, create } from './fixtures.ts';
import { setMember } from '../src/domain/apps.ts';
import { createRecords } from '../src/domain/records.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';

const spec = (timezone = 'Europe/Budapest'): AppSpec => ({ dslVersion: '2', name: 'Upcoming', timezone, entities: [{ key: 'job', label: 'Job', titleField: 'title', allowPrivate: true, fields: [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'day', label: 'Day', type: 'date' }, { key: 'at', label: 'At', type: 'dateTime' },
  { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 }, { key: 'person', label: 'Person', type: 'person' },
  { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }, { key: 'done', label: 'Done' }] },
] }], views: [{ key: 'work', label: 'Work', variables: [{ name: 'day', type: 'day' }], blocks: [
  { type: 'calendar', entity: 'job', dateField: 'at', day: 'day', create: true, filter: { field: 'stage', op: 'eq', value: 'open' } },
  { type: 'calendar', entity: 'job', dateField: 'day', mode: 'agenda', agendaDays: 14 },
  { type: 'board', entity: 'job', groupBy: 'stage', sum: 'amount' },
  ...(['count', 'sum', 'avg', 'min', 'max'] as const).map(agg => ({ type: 'chart', chart: 'line', entity: 'job', value: { agg, ...(agg !== 'count' && { field: 'amount' }) }, groupBy: { field: 'day', bucket: 'day' } } as ChartBlock)),
] }] });
const cleanups: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); cleanups.splice(0).forEach(f => f()); });
async function world(timezone?: string) {
  const db = await testDb(); cleanups.push(() => db.close());
  for (const id of ['owner', 'reader']) db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES (?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader'), { appId } = create(db, owner, spec(timezone));
  setMember(db, owner, appId, 'reader', 'viewer');
  const add = (values: object, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'job', [{ values: { title: 'Job', stage: 'open', ...values }, visibility }])[0]!;
  const query = (index: number, input: object = {}, who = reader, budget?: EvaluationBudget) => queryBlock(db, who, appId, { view: 'work', block: `/blocks/${index}`, ...input }, budget);
  return { db, appId, owner, reader, add, query };
}
it.each([
  ['Europe/Budapest', '2026-03-29', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
  ['Europe/Budapest', '2026-10-25', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
  ['America/New_York', '2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
])('buckets calendar days across DST in %s on %s, under visibility and the Block filter', async (tz, day, start, end) => {
  const w = await world(tz);
  const first = w.add({ at: start }), last = w.add({ at: new Date(Date.parse(end) - 1).toISOString() });
  w.add({ at: new Date(Date.parse(start) - 1).toISOString() }); w.add({ at: end });
  w.add({ at: start, stage: 'done' }); w.add({ at: start }, 'private');
  const input = { variables: { day }, limit: 1 };
  const page = w.query(0, input);
  expect(page.records!.map(r => r.id)).toEqual([first.id]);
  expect(page.calendar?.days.find(d => d.day === day)).toEqual({ day, count: 2 });
  const next = w.query(0, { ...input, cursor: page.nextCursor });
  expect(next.records!.map(r => r.id)).toEqual([last.id]);
  expect(next.calendar).toEqual(page.calendar);
  expect(w.query(0, input, w.owner).calendar?.days.find(d => d.day === day)?.count).toBe(3);
  expect(() => w.query(0, input, w.reader, new EvaluationBudget({ records: 1 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
});
it('keeps the agenda range separate from selected day, collapses empty days and bounds every scan', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime('2026-11-12T23:30:00Z');
  const w = await world();
  const today = w.add({ day: '2026-11-13' }), upcoming = w.add({ day: '2026-11-26' });
  w.add({ day: '2026-11-27' }); w.add({ day: '2026-11-26' }, 'private');
  for (let n = 0; n < 10; n++) w.add({ day: '2000-01-01' });
  const out = w.query(1, { calendar: { day: '2027-01-01', month: '2027-01-01' }, limit: 1 }, w.reader, new EvaluationBudget({ records: 4 }));
  expect(out.calendar).toMatchObject({ day: '2027-01-01', from: '2026-11-13', to: '2026-11-27', days: [{ day: '2026-11-13', count: 1 }, { day: '2026-11-26', count: 1 }] });
  expect(out.records!.map(r => r.id)).toEqual([today.id]);
  expect(w.query(1, { calendar: { day: '2027-01-01' }, limit: 1, cursor: out.nextCursor }).records!.map(r => r.id)).toEqual([upcoming.id]);
  expect(() => w.query(1, { calendar: { start: '2026-02-30' } })).toThrow(code('VALIDATION_ERROR'));
});
it('returns full-query board counts and exact sums, including an empty-choice column, on every page', async () => {
  const w = await world();
  for (let i = 0; i < 123; i++) w.add({ amount: i === 0 ? '-2.00' : '1.01', stage: i % 2 ? 'done' : 'open' });
  w.add({ amount: '100.00' }, 'private'); w.add({ stage: null, amount: '2.50' });
  const page = w.query(2, { limit: 50 });
  expect(page.records).toHaveLength(50);
  expect(page.board!.groups).toEqual([
    { key: 'open', label: 'Open', value: '59.61', records: 62 }, { key: 'done', label: 'Done', value: '61.61', records: 61 }, { key: null, label: '', value: '2.50', records: 1 },
  ]);
  expect(w.query(2, { limit: 50, cursor: page.nextCursor }).board).toEqual(page.board);
  expect(w.query(2, { filter: { field: 'stage', op: 'eq', value: 'done' } }).board!.groups).toEqual([page.board!.groups[1]]);
  expect(w.query(2, {}, w.owner).board!.groups[0]!.records).toBe(63);
  expect(() => w.query(2, {}, w.reader, new EvaluationBudget({ records: 123 }))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
});
it('fills count/sum buckets only, leaves missing observations null, retains signed values and reports omitted groups', async () => {
  const w = await world();
  w.add({ day: '2026-03-28', amount: '-2.00' }); w.add({ day: '2026-03-30', amount: '4.00' });
  expect(w.query(3).chart!.groups.map(g => g.value)).toEqual([1, 0, 1]);
  expect(w.query(4).chart!.groups.map(g => g.value)).toEqual(['-2.00', '0.00', '4.00']);
  for (const index of [5, 6, 7]) expect(w.query(index).chart!.groups.map(g => g.value)).toEqual(['-2.00', null, '4.00']);
  w.add({ day: '2027-03-30', amount: '1.00' });
  const chart = w.query(4).chart!;
  expect(chart.groups).toHaveLength(100); expect(chart.truncated).toBe(true); expect(chart.omitted).toBe(268);
});
it('advises when compare drops a person or selection condition; does not silently rewrite it', () => {
  const app = spec(), view = app.views![0]!;
  view.variables!.push({ name: 'stage', type: 'option', entity: 'job', field: 'stage' });
  const conditions = [{ field: 'person', op: 'eq', value: { currentPerson: true } }, { field: 'stage', op: 'eq', value: { var: 'view.stage' } }] as const;
  view.blocks.push({ type: 'metric', entity: 'job', label: 'Mine', value: { agg: 'count' }, filter: { and: [...conditions] }, compare: { label: 'Before', filter: { field: 'day', op: 'eq', value: { relative: 'yesterday' } } } });
  const result = validateSpec(app, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.advice.filter(a => a.path.endsWith('/compare/filter'))).toHaveLength(2);
  const metric = view.blocks.at(-1)!;
  if (metric.type !== 'metric') return;
  metric.compare!.filter = { and: [...conditions, metric.compare!.filter] };
  const corrected = validateSpec(app, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
  expect(corrected.ok && corrected.advice.filter(a => a.path.endsWith('/compare/filter'))).toEqual([]);
});

it('validates caller filters before compiling either calendar markers or board summaries', async () => {
  const w = await world();
  for (const block of [0, 2]) {
    expect(() => w.query(block, { filter: { and: 'invalid' } })).toThrow(code('VALIDATION_ERROR'));
    expect(() => w.query(block, { filter: { field: 'title', op: 'eq', value: { this: '$id' } } })).toThrow(code('VALIDATION_ERROR'));
  }
  expect(() => w.query(0, { calendar: { month: '9999-12-01' } })).toThrow(code('VALIDATION_ERROR'));
});
