import { expect, test } from 'vitest';
import {
  ALL_FEATURES, DEFAULT_LIMITS, PeriodRangeError, bindFilter, checkExpressions, periodRange, previousPeriodRange, validateSpec,
  type EvalContext, type Filter, type PeriodUnit,
} from '../src/index.ts';
import { recipe } from './helpers.ts';

const previous = { var: 'view.month', offset: -1 } as const;
const filter: Filter = { field: 'date', op: 'eq', value: previous };
const spec = () => {
  const s = recipe(5).spec;
  s.views[0].blocks[0].compare = { label: 'Previous period', filter };
  return s;
};
const validate = (s: unknown) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

test.each<[PeriodUnit, string, string, string, string]>([
  ['month', '2024-03-01', '2024-04-01', '2024-02-01', '2024-03-01'],
  ['month', '2025-03-01', '2025-04-01', '2025-02-01', '2025-03-01'],
  ['month', '2026-01-01', '2026-02-01', '2025-12-01', '2026-01-01'],
  ['year', '2025-01-01', '2026-01-01', '2024-01-01', '2025-01-01'],
  ['week', '2024-01-01', '2024-01-08', '2023-12-25', '2024-01-01'],
  ['week', '2026-03-30', '2026-04-06', '2026-03-23', '2026-03-30'],
])('previous %s of %s is a whole calendar period', (unit, start, end, before, after) => {
  expect(previousPeriodRange({ start, end }, unit)).toEqual({ start: before, end: after });
});

test('current/default periods use the same calendar boundaries, including years below 100', () => {
  expect(periodRange('2024-02-29', 'month')).toEqual({ start: '2024-02-01', end: '2024-03-01' });
  expect(periodRange('2024-01-07', 'week')).toEqual({ start: '2024-01-01', end: '2024-01-08' });
  expect(periodRange('0099-12-31', 'year')).toEqual({ start: '0099-01-01', end: '0100-01-01' });
});

test.each<[PeriodUnit, string, string]>([
  ['month', '2026-01-02', '2026-02-02'],
  ['month', '2026-01-01', '2026-03-01'],
  ['month', '2026-02-01', '2026-02-28'],
  ['week', '2026-03-24', '2026-03-31'],
  ['week', '2026-03-23', '2026-04-06'],
  ['year', '2024-02-01', '2025-02-01'],
  ['month', '0000-01-01', '0000-02-01'],
  ['week', '0000-01-03', '0000-01-10'],
  ['year', '0000-01-01', '0001-01-01'],
  ['month', '9999-12-01', '10000-01-01'],
  ['month', '2026-02-30', '2026-03-01'],
])('misaligned or unrepresentable %s %s..%s fails', (unit, start, end) => {
  expect(() => previousPeriodRange({ start, end }, unit)).toThrow(PeriodRangeError);
});

test('binding shifts the supplied historical range using its declared unit; omission retains arbitrary ranges', () => {
  const context: EvalContext = { today: '2026-11-15', variables: { month: { type: 'period', unit: 'month', value: { start: '2024-03-01', end: '2024-04-01' } } } };
  expect(bindFilter(filter, context)).toEqual({ field: 'date', op: 'eq', value: { range: { start: '2024-02-01', end: '2024-03-01' } } });
  context.variables = { month: { type: 'period', value: { start: '2024-03-02', end: '2024-03-11' } } };
  expect(bindFilter({ ...filter, value: { var: 'view.month' } }, context)).toEqual({ ...filter, value: { range: { start: '2024-03-02', end: '2024-03-11' } } });
  expect(() => bindFilter(filter, context)).toThrow(PeriodRangeError);
  context.variables = { month: { type: 'period', unit: 'month', value: { start: '2024-03-02', end: '2024-03-11' } } };
  expect(() => bindFilter(filter, context)).toThrow(PeriodRangeError);
  context.variables = { month: { type: 'period', unit: 'month' } };
  expect(bindFilter(filter, context)).toBeUndefined();
});

test('offset is filter-only and supported on date/dateTime Fields, including derived dates', () => {
  for (const type of ['date', 'dateTime', 'computed', 'rollup']) {
    const s = spec();
    if (type === 'computed' || type === 'rollup') {
      s.entities[0].fields.push({ key: 'derived', label: 'Derived', type, resultType: 'date', expression: { var: 'today' } });
      s.views[0].blocks[0].compare.filter = { ...filter, field: 'derived' };
      // Check just filter typing: a Rollup Field separately requires an aggregate.
      expect(checkExpressions(s).issues.filter(i => i.path.startsWith('/views'))).toEqual([]);
    } else {
      s.entities[0].fields[3].type = type;
      if (type === 'dateTime') delete s.entities[0].fields[3].defaultToday;
      expect(validate(s)).toMatchObject({ ok: true });
    }
  }
  const s = spec();
  s.views[0].blocks[0].visibleWhen = { fn: 'isEmpty', args: [previous] };
  expect(validate(s).ok).toBe(false);
});

test.each([0, 1, -2, '-1', null, true])('schema rejects offset %j', offset => {
  const s = spec();
  s.views[0].blocks[0].compare.filter = { ...filter, value: { var: 'view.month', offset } };
  expect(validate(s).ok).toBe(false);
});

test.each(['day', 'person', 'option', 'record', 'text'])('offset rejects a %s View Variable', type => {
  const s = spec();
  s.views[0].variables.push({ name: 'other', type, ...(type === 'option' ? { entity: 'expense', field: 'category' } : type === 'record' ? { entity: 'expense' } : {}) });
  s.views[0].blocks[0].compare.filter = { ...filter, value: { var: 'view.other', offset: -1 } };
  expect(checkExpressions(s).issues).toContainEqual(expect.objectContaining({ path: '/views/0/blocks/0/compare/filter/value/offset' }));
});

test.each(['today', 'me', 'app.day'])('offset rejects %s', name => {
  const s = spec();
  s.settings = [{ key: 'day', label: 'Day', type: 'date' }];
  s.views[0].blocks[0].compare.filter = { ...filter, value: { var: name, offset: -1 } };
  expect(validate(s)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/views/0/blocks/0/compare/filter/value/offset' })]) });
});

test('a period offset still requires a compatible Field and operator', () => {
  const s = spec();
  s.views[0].blocks[0].compare.filter = { ...filter, field: 'amount' };
  expect(validate(s).ok).toBe(false);
  for (const op of ['contains', 'in', 'isEmpty']) {
    s.views[0].blocks[0].compare.filter = { ...filter, op };
    expect(validate(s).ok).toBe(false);
  }
});

test('Action period needs have no unit and reject offsets, while offset-free ranges still work', () => {
  const s = spec();
  s.entities[0].actions = [{ key: 'clear', label: 'Clear', needs: [{ name: 'month', type: 'period' }], steps: [{ trash: 'expense', where: filter }] }];
  expect(validate(s)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/entities/0/actions/0/steps/0/where/value/offset' })]) });
  s.entities[0].actions[0].steps[0].where = { ...filter, value: { var: 'view.month' } };
  expect(validate(s).ok).toBe(true);
});
