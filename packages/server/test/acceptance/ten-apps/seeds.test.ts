import { describe, expect, it } from 'vitest';
import { NOW, TODAY, corpus, seedPlan, seedValue } from './corpus.ts';

describe('ten-App seed fixtures', () => {
  it('resolves forward references in a stable dependency order, even with duplicate titles', () => {
    const seeds = { records: {
      child: [{ key: 'second', values: { name: 'Same title', parent: '@parent:first' } }, { key: 'first', values: { name: 'Same title', parent: '@parent:first' } }],
      parent: [{ key: 'first', values: { name: 'Parent' } }],
    } };
    expect(seedPlan(seeds).map(({ entity, seed }) => `${entity}:${seed.key}`)).toEqual(['parent:first', 'child:second', 'child:first']);
    expect(seedValue({ parent: ['@parent:first'], note: 'Same title' }, { parent: { first: 'r_parent' } })).toEqual({ parent: ['r_parent'], note: 'Same title' });
  });

  it('rejects missing, duplicate and cyclic keys and unknown Action targets before seeding', () => {
    expect(() => seedPlan({ records: { child: [{ key: 'one', values: { parent: '@parent:missing' } }] } })).toThrow('Unknown seed reference @parent:missing');
    expect(() => seedPlan({ records: { child: [{ key: 'one', values: {} }, { key: 'one', values: {} }] } })).toThrow('Duplicate seed key');
    expect(() => seedPlan({ records: { child: [{ key: 'one', values: { parent: '@child:two' } }, { key: 'two', values: { parent: '@child:one' } }] } })).toThrow('Cyclic seed references');
    expect(() => seedPlan({ records: {}, actions: [{ entity: 'plant', key: 'missing', action: 'water', context: {} }] })).toThrow('Unknown Action seed plant:missing');
    expect(() => seedValue('@plant:missing', {})).toThrow('Unresolved seed reference');
    expect(() => seedValue('{todai}', {})).toThrow('Unknown seed clock placeholder');
  });

  it('uses the fixed App day and instant for every date placeholder', () => {
    expect(seedValue(['{today}', '{today-0}', '{today-40}', '{today+47}', '{now+26h}'], {})).toEqual([
      TODAY, TODAY, '2026-10-04', '2026-12-30', '2026-11-14T01:30:00Z',
    ]);
    expect(NOW.slice(0, 10)).toBe('2026-11-12');
  });

  it('contains all ten Apps and valid reference plans', () => {
    expect(corpus).toHaveLength(10);
    for (const app of corpus) expect(seedPlan(app.seeds).length, app.key).toBeGreaterThan(0);
  });
});
