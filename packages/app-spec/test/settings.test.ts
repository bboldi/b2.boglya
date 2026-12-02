import { expect, test } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, bindFilter, describeControls, evaluateExpression, expandDefaults, fieldDisplay, interpolateSettings, openQuestions, reconcile, validateBrief, validateSpec, type AppSpec, type EvalContext } from '../src/index.ts';
import { recipe } from './helpers.ts';

const draft = (): AppSpec => ({
  dslVersion: '2', name: 'Settings', settings: [
    { key: 'currency', label: 'Currency', type: 'text', suggestions: ['EUR', 'HUF'], default: 'EUR' },
    { key: 'rate', label: 'Rate', type: 'decimal', scale: 2, default: '1.25' },
    { key: 'limit', label: 'Limit', type: 'integer', default: 10 },
    { key: 'day', label: 'Day', type: 'date' }, { key: 'treasurer', label: 'Treasurer', type: 'person' },
    { key: 'enabled', label: 'Enabled', type: 'boolean', default: false },
    { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }], default: 'open' },
  ], entities: [{ key: 'item', label: 'Item', allowPrivate: false, titleField: 'name', fields: [
    { key: 'name', label: 'Name', type: 'text', suggestions: ['Milk'], default: { var: 'app.currency' } },
    { key: 'amount', label: 'Amount', type: 'decimal', default: { var: 'app.rate' }, currency: { var: 'app.currency' } },
    { key: 'day', label: 'Day', type: 'date', default: { var: 'app.day' } },
    { key: 'person', label: 'Person', type: 'person', default: { var: 'app.treasurer' } },
    { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }], default: { var: 'app.stage' } },
  ], actions: [{ key: 'copy', label: 'Copy', steps: [{ create: 'item', values: { amount: { var: 'app.rate' }, stage: { var: 'app.stage' } } }] }] }],
  views: [{ key: 'all', label: 'All', blocks: [
    { type: 'heading', text: 'Limit: {app.limit}; {{app.unknown}}' },
    { type: 'list', entity: 'item', create: true, filter: { field: 'amount', op: 'gte', value: { var: 'app.rate' } }, trailing: { control: 'button', label: 'Copy {app.rate}', on: { press: 'copy' } } },
  ] }],
});
const check = (s: unknown) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

test('Setting types, suggestions, defaults, metadata, expressions, filters and text references validate together', () => {
  expect(check(draft())).toMatchObject({ ok: true });
  expect(describeControls(draft()).some(c => c.line.includes('App Setting "Rate"'))).toBe(true);
});

test('unknown Settings, removal while referenced and incompatible references fail with useful paths', () => {
  for (const mutate of [
    (s: AppSpec) => { s.settings = s.settings!.filter(s => s.key !== 'currency'); },
    (s: AppSpec) => { s.entities[0]!.fields[0] = { key: 'name', label: 'Name', type: 'text', default: { var: 'app.rate' } }; },
    (s: AppSpec) => { s.views![0]!.blocks[0] = { type: 'text', text: '{app.missing}' }; },
    (s: AppSpec) => { s.entities[0]!.fields[1] = { key: 'amount', label: 'Amount', type: 'decimal', currency: { var: 'app.rate' } }; },
    (s: AppSpec) => { s.settings!.push({ key: 'currency', label: 'Duplicate', type: 'text' }); },
    (s: AppSpec) => { s.settings![1] = { key: 'rate', label: 'Rate', type: 'integer', default: 1.5 }; },
  ]) {
    const s = draft(); mutate(s); const result = check(s);
    expect(result.ok, JSON.stringify(result)).toBe(false);
    if (!result.ok) expect(result.issues.some(i => /Setting|Default|integer/.test(i.message))).toBe(true);
  }
  const s = draft(); (s.views![0]!.blocks[1] as any).filter.value = { var: 'app.currency' };
  expect(check(s)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/views/0/blocks/1/filter/value' })]) });
});

test('App Setting and option renames keep IDs, removed IDs cannot be reused, and in-place type changes are rejected', () => {
  const first = reconcile(null, draft(), new Set()); if (!first.ok) throw new Error('fixture');
  const current = first.next, changed = structuredClone(current), old = current.settings![0]!;
  changed.settings![0]!.key = 'money';
  const result = reconcile(current, changed, new Set([old.id]));
  expect(result).toMatchObject({ ok: true, next: { settings: [expect.objectContaining({ id: old.id, key: 'money' }), ...current.settings!.slice(1)] }, summary: { renamed: [{ id: old.id, from: 'setting:currency', to: 'setting:money' }] } });
  const typed: AppSpec = { ...current, settings: [{ id: old.id, key: old.key, label: old.label, type: 'integer', default: 5 }, ...current.settings!.slice(1)] };
  const issue = { path: '/settings/0/type', message: expect.stringMatching(/distinct App Setting with a new Key/) };
  expect(reconcile(current, typed, new Set([old.id]))).toMatchObject({ ok: false, issues: [issue] });
  delete typed.settings![0]!.id;
  expect(reconcile(current, typed, new Set([old.id]))).toMatchObject({ ok: false, issues: [issue] });
  const without = { ...current, settings: current.settings!.slice(1) };
  expect(reconcile(without, current, new Set([old.id]))).toMatchObject({ ok: false, issues: [expect.objectContaining({ path: '/settings/0', message: expect.stringMatching(/never reused/) })] });
});

test('decimal Settings use exact arithmetic, and empty Settings match nothing in filters', () => {
  const ctx: EvalContext = { today: '2026-11-13', settings: draft().settings, appValues: { rate: '1.25', currency: 'EUR', enabled: false } };
  expect(evaluateExpression({ fn: 'mul', args: [{ var: 'app.rate' }, { value: 3 }] }, ctx)).toBe('3.75');
  expect(evaluateExpression({ var: 'app.enabled' }, ctx)).toBe(false);
  expect(evaluateExpression({ fn: 'coalesce', args: [{ var: 'app.limit' }, { value: 10 }] }, ctx)).toBe(10);
  expect(bindFilter({ field: 'amount', op: 'gte', value: { var: 'app.rate' } }, ctx)).toEqual({ field: 'amount', op: 'gte', value: '1.25' });
  expect(bindFilter({ field: 'amount', op: 'gte', value: { var: 'app.limit' } }, ctx)).toEqual({ field: 'amount', op: 'gte', value: { none: true } });
});

test('only required Settings without a default raise Brief questions, independently for each key', () => {
  const { spec, brief } = recipe(1);
  spec.settings = [{ key: 'first', label: 'First', type: 'text', required: true }, { key: 'second', label: 'Second', type: 'person', required: true }, { key: 'optional', label: 'Optional', type: 'text' }, { key: 'zero', label: 'Zero', type: 'integer', required: true, default: 0 }];
  expect(openQuestions(spec).filter(q => q.key.startsWith('app-setting:')).map(q => q.key)).toEqual(['app-setting:first', 'app-setting:second']);
  expect(validateBrief(brief, spec).ok).toBe(false);
  brief.decisions = [...(brief.decisions ?? []), { question: 'app-setting:first', answer: 'Ask in Settings', by: 'agent' }, { question: 'app-setting:second', answer: 'The Owner will choose', by: 'agent' }];
  expect(validateBrief(brief, spec)).toEqual({ ok: true, brief });
});

test('placeholder escaping and replacement never expand data, display metadata preserves references', () => {
  expect(interpolateSettings('{app.limit} {{app.limit}} {app.limit}', () => '{app.rate}')).toBe('{app.rate} {app.limit} {app.rate}');
  const s = draft(), e = s.entities[0]!;
  expect(fieldDisplay(e.fields[1]!, e, s)).toEqual({ scale: 2, currency: { var: 'app.currency' }, unit: undefined });
  expect(expandDefaults(s).spec.settings).toEqual(s.settings);
});

test('empty Settings named like object properties stay empty, and every required Setting can have a Brief decision', () => {
  const ctx: EvalContext = { today: '2026-11-13', appValues: {} };
  expect(evaluateExpression({ var: 'app.constructor' }, ctx)).toBeUndefined();
  expect(bindFilter({ field: 'name', op: 'eq', value: { var: 'app.constructor' } }, ctx)).toEqual({ field: 'name', op: 'eq', value: { none: true } });
  const { spec, brief } = recipe(1);
  spec.settings = Array.from({ length: 20 }, (_, i) => ({ key: `setting${i}`, label: `Setting ${i}`, type: 'text', required: true }));
  delete spec.entities[0].allowPrivate;
  brief.decisions = openQuestions(spec, brief).map(q => ({ question: q.key, answer: 'Fill later', by: 'agent' }));
  expect(brief.decisions.length).toBeGreaterThan(20);
  expect(validateBrief(brief, spec).ok).toBe(true);
});
