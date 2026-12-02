import { expect, it } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, normalizeInput, queryIssues, reconcile, validateSpec, type AppSpec } from '../src/index.ts';
const spec = (): AppSpec => ({ dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'name', completedBy: 'done', fields: [
  { key: 'name', label: 'Name', type: 'text' }, { key: 'due', label: 'Due', type: 'dateTime', time: 'optional' }, { key: 'done', label: 'Done', type: 'boolean', default: false }, { key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'due' },
] }] });
it('validates the binding and keeps recurrence outside expressions, Actions, sort, group and aggregates', () => {
  expect(validateSpec(spec(), { features: ALL_FEATURES, limits: DEFAULT_LIMITS }).ok).toBe(true);
  const bad = (change: (s: any) => void) => { const s = spec(); change(s); expect(validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS }).ok).toBe(false); };
  bad(s => { delete s.entities[0].completedBy; });
  bad(s => { s.entities[0].completedBy = 'name'; });
  bad(s => { s.entities[0].fields[3].of = 'name'; });
  bad(s => { s.entities[0].fields[3].required = true; });
  bad(s => { s.entities[0].fields[3].default = {}; });
  bad(s => { s.entities[0].fields.push({ ...s.entities[0].fields[3], key: 'other' }); });
  bad(s => { s.entities[0].assert = [{ when: { fn: 'isEmpty', args: [{ field: 'recurrence' }] }, message: 'No' }]; });
  bad(s => { s.entities[0].actions = [{ key: 'set', label: 'Set', steps: [{ update: 'task', values: { recurrence: null } }] }]; });
  bad(s => { s.views = [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', sort: [{ field: 'recurrence' }] }] }]; });
  bad(s => { s.views = [{ key: 'all', label: 'All', blocks: [{ type: 'chart', entity: 'task', value: { agg: 'count' }, groupBy: { field: 'recurrence' } }] }]; });
  bad(s => { s.views = [{ key: 'all', label: 'All', blocks: [{ type: 'metric', entity: 'task', value: { agg: 'min', field: 'recurrence' } }] }]; });
  for (const op of ['isEmpty', 'isNotEmpty']) expect(queryIssues(spec().entities[0]!, { filter: { field: 'recurrence', op } })).toEqual([]);
  for (const op of ['eq', 'ne', 'in', 'contains', 'gt']) expect(queryIssues(spec().entities[0]!, { filter: { field: 'recurrence', op, value: 'x' } }).length).toBeGreaterThan(0);
  expect(queryIssues(spec().entities[0]!, { sort: [{ field: 'recurrence' }] }).length).toBeGreaterThan(0);
});
it('requires replacing the Recurrence identity when retargeting or changing date representation; renames keep identities', () => {
  const current = reconcile(null, spec(), new Set()); if (!current.ok) throw new Error('fixture');
  const next = structuredClone(current.next); next.entities[0]!.fields.push({ key: 'other', label: 'Other', type: 'date', id: 'f_other000' });
  (next.entities[0]!.fields[3] as any).of = 'other';
  expect(reconcile(current.next, next, new Set()).ok).toBe(false);
  const changed = structuredClone(current.next); (changed.entities[0]!.fields[1] as any).time = undefined;
  expect(reconcile(current.next, changed, new Set()).ok).toBe(false);
  const renamed = structuredClone(current.next); renamed.entities[0]!.fields[1]!.key = 'day'; (renamed.entities[0]!.fields[3] as any).of = 'day';
  expect(reconcile(current.next, renamed, new Set()).ok).toBe(true);
});
it('normalizes bounded object values and clears only with null', () => {
  const field = { type: 'recurrence' as const, key: 'recurrence', label: 'Recurrence', of: 'due', id: 'f_rule0000' };
  expect(normalizeInput(field, { unit: 'week', every: 2, weekdays: ['thu', 'mon'] }, { memberIds: new Set() })).toEqual({ ok: true, value: { every: 2, unit: 'week', weekdays: ['mon', 'thu'], basis: 'due' } });
  expect(normalizeInput(field, null, { memberIds: new Set() })).toEqual({ ok: true, value: undefined });
  expect(normalizeInput(field, '', { memberIds: new Set() }).ok).toBe(false);
});
