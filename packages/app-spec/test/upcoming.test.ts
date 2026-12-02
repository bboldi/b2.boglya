import { expect, it } from 'vitest';
import { ALL_FEATURES, BLOCK_CATALOG, DEFAULT_LIMITS, validateSpec } from '../src/index.ts';
import type { Block } from '../src/types.ts';
const validate = (block: Block) => validateSpec({ dslVersion: '2', name: 'Work', entities: BLOCK_CATALOG.exampleEntities, views: [{ key: 'work', label: 'Work', blocks: [block] }] }, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
it('validates bounded agendas, explicit row date presentation and stored numeric board sums', () => {
  expect(validate({ type: 'calendar', entity: 'task', dateField: 'due', mode: 'agenda', agendaDays: 90, dates: 'relative', overdue: 'due' }).ok).toBe(true);
  expect(validate({ type: 'board', entity: 'task', groupBy: 'stage', sum: 'cost', dates: 'absolute' }).ok).toBe(true);
  for (const agendaDays of [0, 91, 1.5]) expect(validate({ type: 'calendar', entity: 'task', dateField: 'due', mode: 'agenda', agendaDays }).ok).toBe(false);
  expect(validate({ type: 'board', entity: 'task', groupBy: 'stage', sum: 'title' })).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/views/0/blocks/0/sum' })]) });
  expect(validate({ type: 'list', entity: 'task', overdue: 'cost' })).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/views/0/blocks/0/overdue' })]) });
});
