import { expect, it } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, SLICE2_FEATURES, validateSpec, type AppSpec } from '../src/index.ts';

const draft = (): any => ({ dslVersion: '2', name: 'Totals', entities: [
  { key: 'item', label: 'Item', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' },
    { key: 'amount', label: 'Amount', type: 'decimal' },
    { key: 'hours', label: 'Hours', type: 'number' },
    { key: 'copy', label: 'Copy', type: 'computed', resultType: 'decimal', scale: 2, expression: { field: 'amount' } },
    { key: 'children', label: 'Children', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'item' } },
    { key: 'day', label: 'Day', type: 'computed', resultType: 'date', expression: { var: 'today' } },
  ] },
  { key: 'child', label: 'Child', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'item', label: 'Item', type: 'relation', target: 'item' },
  ] },
], views: [{ key: 'all', label: 'All', blocks: [{ type: 'table', entity: 'item', fields: ['amount', 'hours', 'copy', 'children'], totals: { amount: 'sum' } }] }] });
const validate = (spec: AppSpec) => validateSpec(spec, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

it('accepts explicit per-column operations for stored, Computed and Rollup numeric columns, including row parts', () => {
  for (const operation of ['sum', 'avg', 'min', 'max', 'count']) {
    const spec = draft(), block = spec.views[0].blocks[0];
    block.totals = { amount: operation, hours: operation, copy: operation, children: operation };
    expect(validate(spec).ok, JSON.stringify(validate(spec))).toBe(true);
    block.fields = ['amount', 'hours']; block.supporting = ['copy']; block.trailing = 'children';
    expect(validate(spec).ok).toBe(true);
  }
  const spec = draft(); delete spec.views[0].blocks[0].fields;
  expect(validate(spec).ok).toBe(true); // Amount is among the Runtime's default columns.
});

it('rejects nonnumeric, missing and undisplayed total Fields with a precise path', () => {
  for (const key of ['title', 'day', 'missing', 'children']) {
    const spec = draft(), block = spec.views[0].blocks[0];
    block.fields = ['amount', 'hours', 'copy', 'day']; block.totals = { [key]: 'sum' };
    expect(validate(spec)).toMatchObject({ ok: false, issues: expect.arrayContaining([
      expect.objectContaining({ path: `/views/0/blocks/0/totals/${key}` }),
    ]) });
  }
});

it('keeps totals table-only and refuses empty maps, wildcard inference and unknown operations', () => {
  for (const totals of [{}, true, { amount: 'median' }, { '$createdAt': 'count' }]) {
    const spec = draft(); spec.views[0].blocks[0].totals = totals;
    expect(validate(spec).ok).toBe(false);
  }
  for (const type of ['list', 'cards', 'board', 'calendar']) {
    const spec = draft(); spec.views[0].blocks[0].type = type;
    expect(validate(spec).ok).toBe(false);
  }
});

it('requires the aggregate feature for operations other than count', () => {
  const spec = draft();
  spec.entities[0].fields = spec.entities[0].fields.filter((f: any) => f.type !== 'computed');
  spec.views[0].blocks[0].fields = ['amount'];
  const options = { features: SLICE2_FEATURES, limits: DEFAULT_LIMITS };
  expect(validateSpec(spec, options)).toMatchObject({ ok: false, issues: [expect.objectContaining({ path: '/views/0/blocks/0/totals/amount' })] });
  spec.views[0].blocks[0].totals.amount = 'count';
  expect(validateSpec(spec, options).ok).toBe(true);
});
