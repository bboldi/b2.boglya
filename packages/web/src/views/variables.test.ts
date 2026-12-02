import { expect, it } from 'vitest';
import type { ViewVariable } from '@boglya/app-spec';
import type { StoredView } from '../runtime';
import { boundDays, originParams, passOrigin, periodOf, readVariables, returnPath, shiftPeriod, stripDays, validDay, variableQuery, viewPath, writeVariable, type Known } from './variables';

const declared: ViewVariable[] = [{ name: 'day', type: 'day' }, { name: 'month', type: 'period', unit: 'month' }, { name: 'who', type: 'person' }, { name: 'stage', type: 'option', entity: 'task', field: 'stage' }, { name: 'task', type: 'record', entity: 'task' }, { name: 'q', type: 'text' }];
const known: Known = { members: ['p1', 'p2'], options: (entity, field) => entity === 'task' && field === 'stage' ? ['todo', 'done'] : [] };
const read = (query: string) => readVariables(declared, new URLSearchParams(query), known);

it('reads View Variable values from the URL by type and drops what is malformed, unknown or repeated', () => {
  expect(read('day=2026-11-11&month=2026-11-20&who=p2&stage=done&task=r_0123456789abcdef&q=milk')).toEqual({ day: '2026-11-11', month: { start: '2026-11-01', end: '2026-12-01' }, who: 'p2', stage: 'done', task: 'r_0123456789abcdef', q: 'milk' });
  expect(read('day=2026-02-30&month=soon&who=p9&stage=later&task=42&q=')).toEqual({});
  expect(read('day=2026-11-11&day=2026-11-12&other=1&from=today')).toEqual({});
  expect(read('')).toEqual({});
  expect(read(`q=${'x'.repeat(300)}`).q).toHaveLength(200);
  // Without the App's people and options only the form is checked.
  expect(readVariables(declared, new URLSearchParams('who=p9&stage=later'))).toEqual({ who: 'p9', stage: 'later' });
  expect([validDay('2024-02-29'), validDay('2026-02-29'), validDay('2026-1-1'), validDay(20261111)]).toEqual([true, false, false, false]);
});
it('writes one variable into the URL and leaves the other parameters alone', () => {
  const params = new URLSearchParams('day=2026-11-11&keep=1');
  expect(writeVariable(params, 'day', '2026-11-10').toString()).toBe('day=2026-11-10&keep=1');
  expect(writeVariable(params, 'month', { start: '2026-10-01', end: '2026-11-01' }).toString()).toBe('day=2026-11-11&keep=1&month=2026-10-01');
  expect(writeVariable(params, 'day', undefined).toString()).toBe('keep=1');
  expect(params.toString()).toBe('day=2026-11-11&keep=1');
});
it('links to a View with its variable values and returns to it from a Record', () => {
  const view = { id: 'v_1', key: 'today', label: 'Today', variables: declared, blocks: [] } as unknown as StoredView, values = read('q=a b&day=2026-11-11');
  expect(variableQuery(declared, values)).toBe('day=2026-11-11&q=a+b');
  expect(viewPath('habits', view, values)).toBe('/a/habits/v/today?day=2026-11-11&q=a+b');
  expect(viewPath('habits', view)).toBe('/a/habits/v/today');
  const origin = originParams(view, values);
  expect(origin).toEqual({ from: 'today', fv: 'day=2026-11-11&q=a+b' });
  expect(originParams(view, {})).toEqual({ from: 'today' });
  expect(returnPath('habits', [view], new URLSearchParams(origin), known)).toBe('/a/habits/v/today?day=2026-11-11&q=a+b');
  // The origin is parsed again, never echoed.
  expect(returnPath('habits', [view], new URLSearchParams({ from: 'today', fv: 'day=tomorrow&who=p9&x=1' }), known)).toBe('/a/habits/v/today');
  expect(returnPath('habits', [view], new URLSearchParams({ from: '//evil.example' }), known)).toBe('/a/habits/');
  expect(returnPath('habits', [view], new URLSearchParams(), known)).toBe('/a/habits/');
});
it('computes periods with weeks starting on Monday, and steps them', () => {
  expect(periodOf('week', '2026-11-12')).toEqual({ start: '2026-11-09', end: '2026-11-16' });
  expect(periodOf('week', '2026-11-15')).toEqual({ start: '2026-11-09', end: '2026-11-16' });
  expect(periodOf('month', '2026-12-31')).toEqual({ start: '2026-12-01', end: '2027-01-01' });
  expect(periodOf('year', '2026-06-01')).toEqual({ start: '2026-01-01', end: '2027-01-01' });
  expect(shiftPeriod('month', '2026-01-01', -1)).toEqual({ start: '2025-12-01', end: '2026-01-01' });
  expect(shiftPeriod('week', '2026-11-09', 1)).toEqual({ start: '2026-11-16', end: '2026-11-23' });
  expect(shiftPeriod('year', '2026-01-01', 2)).toEqual({ start: '2028-01-01', end: '2029-01-01' });
});
it('bounds a day variable by a relative date and lays out the day strip inside the bounds', () => {
  const today = '2026-11-12';
  expect(boundDays('today', today)).toEqual({ first: today, last: today });
  expect(boundDays('thisWeek', today)).toEqual({ first: '2026-11-09', last: '2026-11-15' });
  expect(boundDays('lastMonth', today)).toEqual({ first: '2026-10-01', last: '2026-10-31' });
  expect(boundDays('last7Days', today)).toEqual({ first: '2026-11-06', last: today });
  expect([boundDays(undefined, today), boundDays('past', today)]).toEqual([undefined, undefined]);
  expect(stripDays(today)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
  // With "max: today" the strip ends today, and keeps ending today while a recent day is chosen.
  expect(stripDays(today, undefined, today).at(-1)).toBe(today);
  expect(stripDays('2026-11-10', undefined, today)).toEqual(stripDays(today, undefined, today));
  expect(stripDays('2026-11-01', undefined, today)[3]).toBe('2026-11-01');
  expect(stripDays(today, today)[0]).toBe(today);
});

it('passes on only an existing View and valid state, ignoring repeated or oversized origin values', () => {
  const views = [{ id: 'v', key: 'list', label: 'List', variables: declared, blocks: [] }] as StoredView[];
  const pass = (query: string) => passOrigin(new URLSearchParams(query), views, known);
  expect(pass('from=list&fv=q%3Dmilk&prefill=x')).toEqual({ from: 'list', fv: 'q=milk' });
  expect(pass('from=list')).toEqual({ from: 'list' });
  expect(pass('from=list&fv=day%3Dsoon%26who%3Dp9%26task%3Dforged%26unknown%3D1')).toEqual({ from: 'list' });
  for (const query of ['', 'fv=q%3Dmilk', 'from=a&from=b', 'from=removed', 'from=https://evil.example', `from=${'x'.repeat(2001)}`]) {
    expect(pass(query)).toEqual({});
    expect(returnPath('habits', views, new URLSearchParams(query), known)).toBe('/a/habits/');
  }
  for (const query of ['from=list&fv=q%3Dmilk&fv=q%3Dbread', `from=list&fv=q%3D${'x'.repeat(2001)}`]) {
    expect(pass(query)).toEqual({ from: 'list' });
    expect(returnPath('habits', views, new URLSearchParams(query), known)).toBe('/a/habits/v/list');
  }
  expect(pass('from=list&fv=task%3D')).toEqual({ from: 'list', fv: 'task=' });
});
