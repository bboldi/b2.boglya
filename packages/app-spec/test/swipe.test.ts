import { expect, test } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, adviceFor, openQuestions, validateBrief, checkExpressions, describeControls, expandDefaults, mapBlockTexts, reconcile, validateSpec, type AppSpec, type Swipe } from '../src/index.ts';

function spec(swipe: Swipe = { start: [{ action: 'finish', icon: 'square-check', tone: 'success', full: true }], end: [{ action: 'remove', tone: 'danger' }] }): AppSpec {
  return { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'done', label: 'Done', type: 'boolean' }, { key: 'day', label: 'Day', type: 'date' },
  ], actions: [
    { key: 'finish', label: 'Finish', steps: [{ update: 'task', values: { done: { value: true } } }] },
    { key: 'remove', label: 'Delete', steps: [{ trash: 'task' }] },
    { key: 'add', label: 'Another', steps: [{ create: 'task', values: { title: { value: 'New task' } } }] },
  ] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [{ type: 'list', entity: 'task', swipe }] }] };
}
const validate = (input: unknown) => validateSpec(input, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
const issues = (input: unknown) => { const r = validate(input); expect(r.ok).toBe(false); return r.ok ? [] : r.issues; };
const path = '/views/0/blocks/0/swipe';

test('list, day calendar, agenda and nested section accept swipe; Actions may ignore their Record', () => {
  for (const block of [
    { type: 'list' }, { type: 'calendar', dateField: 'day' }, { type: 'calendar', dateField: 'day', mode: 'agenda' },
  ]) {
    const s = spec({ start: [{ action: 'add', full: true }, { action: 'finish', full: false }], end: [{ action: 'finish' }] });
    Object.assign(s.views![0]!.blocks[0]!, block);
    expect(validate(s)).toMatchObject({ ok: true });
    s.views![0]!.blocks = [{ type: 'section', label: 'Work', blocks: s.views![0]!.blocks as never }];
    expect(validate(s)).toMatchObject({ ok: true });
  }
});
test('unknown Actions and Actions of another Entity report the item action pointer', () => {
  const s = spec({ start: [{ action: 'other' }] });
  s.entities.push({ key: 'other', label: 'Other', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }], actions: [{ key: 'other', label: 'Other', steps: [{ open: 'detail' }] }] });
  for (const action of ['missing', 'other']) {
    (s.views![0]!.blocks[0] as { swipe: Swipe }).swipe.start![0]!.action = action;
    expect(issues(s)).toContainEqual({ path: `${path}/start/0/action`, message: expect.stringMatching(/not an Action of task/) });
  }
});
test('swipe uses button rules for required View Variables, including type and Entity', () => {
  const s = spec({ start: [{ action: 'finish' }] });
  s.entities[0]!.actions![0]!.needs = [{ name: 'day', type: 'day' }];
  s.entities[0]!.actions![0]!.steps = [{ update: 'task', values: { day: { var: 'view.day' } } }];
  expect(issues(s)).toContainEqual({ path: `${path}/start/0/action`, message: expect.stringMatching(/needs.*day.*does not declare/) });
  s.views![0]!.variables = [{ name: 'day', type: 'person' }];
  expect(issues(s)).toContainEqual({ path: `${path}/start/0/action`, message: expect.stringMatching(/needs.*day.*declares it as/) });
  s.views![0]!.variables = [{ name: 'day', type: 'day' }];
  expect(validate(s)).toMatchObject({ ok: true });
  expect(checkExpressions(s).issues).toEqual([]);
});
test('only item zero can run on a full swipe and every trash step is destructive', () => {
  expect(issues(spec({ start: [{ action: 'add' }, { action: 'finish', full: true }] }))).toContainEqual({ path: `${path}/start/1/full`, message: expect.stringMatching(/Only item 0/) });
  const s = spec({ end: [{ action: 'remove', full: true }] });
  expect(issues(s)).toContainEqual({ path: `${path}/end/0/full`, message: expect.stringMatching(/trash step.*revealed and tapped/) });
  s.entities[0]!.actions![1]!.steps = [{ update: 'task', values: { done: { value: true } } }, { trash: 'task', where: { field: 'done', op: 'eq', value: true } }];
  expect(issues(s)).toContainEqual({ path: `${path}/end/0/full`, message: expect.stringMatching(/trash step/) });
});
test.each(['start', 'end'] as const)('%s requires 1–3 items; duplicates are forbidden only within a side', side => {
  expect(issues(spec({ [side]: [] }))).toContainEqual({ path: `${path}/${side}`, message: expect.stringMatching(/at least 1/) });
  expect(issues(spec({ [side]: Array(4).fill({ action: 'finish' }) }))).toContainEqual({ path: `${path}/${side}`, message: expect.stringMatching(/at most 3/) });
  expect(issues(spec({ [side]: [{ action: 'finish' }, { action: 'finish' }] }))).toContainEqual({ path: `${path}/${side}/1/action`, message: expect.stringMatching(/more than once/) });
  expect(validate(spec({ start: [{ action: 'finish' }, { action: 'add' }, { action: 'remove' }], end: [{ action: 'finish' }] }))).toMatchObject({ ok: true });
});
test.each(['cards', 'table', 'board', 'heading', 'text', 'control', 'metric', 'chart', 'heatmap', 'section'])('swipe is rejected on %s', type => {
  const s = spec();
  s.views![0]!.blocks[0] = ({ type, entity: 'task', text: 'Work', label: 'Work', groupBy: 'done', value: { agg: 'count' }, chart: 'bar', dateField: 'day', control: 'button', on: { press: 'finish' }, blocks: [{ type: 'text', text: 'Work' }], swipe: { start: [{ action: 'finish' }] } } as never);
  expect(issues(s)).toContainEqual({ path: '/views/0/blocks/0', message: 'unknown property "swipe"' });
});
test('icons must come from the catalog and tones use the existing success vocabulary', () => {
  expect(issues(spec({ start: [{ action: 'finish', icon: 'invented-icon' }] }))).toContainEqual({ path: `${path}/start/0/icon`, message: expect.stringMatching(/not a platform icon/) });
  expect(issues(spec({ start: [{ action: 'finish', tone: 'positive' as never }] }))).toContainEqual({ path: `${path}/start/0/tone`, message: expect.any(String) });
});
test('describe expands each swipe item into a sentence and reconciliation preserves positional items without ids', () => {
  const s = spec(), lines = describeControls(s);
  expect(lines.map(l => l.path)).toEqual([`${path}/start/0`, `${path}/end/0`]);
  expect(lines[0]!.line).toContain('full swipe or tap runs "Finish" (finish), which changes this Task');
  expect(lines[1]!.line).toContain('reveal and tap runs "Delete" (remove), which moves this Task to Trash');
  const saved = reconcile(null, s, new Set());
  expect(saved.ok).toBe(true);
  if (!saved.ok) return;
  const next = reconcile(saved.next, saved.next, new Set());
  expect(next.ok).toBe(true);
  expect(expandDefaults(saved.next).spec.views![0]!.blocks[0]).toMatchObject({ swipe: (s.views![0]!.blocks[0] as { swipe: Swipe }).swipe });
  expect(JSON.stringify((saved.next.views![0]!.blocks[0] as { swipe: Swipe }).swipe)).not.toContain('"id"');
});
test('explicit swipe labels follow Block label interpolation without mutating the Spec', () => {
  const block = spec({ start: [{ action: 'finish', label: 'Finish {app.name}' }] }).views![0]!.blocks[0]!;
  const mapped = mapBlockTexts(block, text => text.replace('{app.name}', 'Work'));
  expect(mapped).toMatchObject({ swipe: { start: [{ label: 'Finish Work' }] } });
  expect(block).toMatchObject({ swipe: { start: [{ label: 'Finish {app.name}' }] } });
});

test('Action option needs must match the exact Entity and Field, as with button Controls', () => {
  const s = spec({ start: [{ action: 'finish' }] });
  const phase = { key: 'phase', label: 'Phase', type: 'choice' as const, options: [{ key: 'done', label: 'Done' }] };
  s.entities[0]!.fields.push(phase);
  s.entities.push({ key: 'other', label: 'Other', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }, phase] });
  s.entities[0]!.actions![0]!.needs = [{ name: 'phase', type: 'option', entity: 'task', field: 'phase' }];
  s.entities[0]!.actions![0]!.steps = [{ update: 'task', values: { phase: { var: 'view.phase' } } }];
  s.views![0]!.variables = [{ name: 'phase', type: 'option', entity: 'other', field: 'phase' }];
  expect(issues(s)).toContainEqual({ path: `${path}/start/0/action`, message: expect.stringMatching(/needs.*task.*declares it as.*other/) });
});

test('swipe-only Actions are reachable Brief activities and suppress false unused/readonly advice', () => {
  const s = spec(); s.entities[0]!.allowPrivate = false;
  const brief = { mode: 'auto', answers: Object.fromEntries(['people', 'daily', 'done', 'numbers', 'sharing', 'elsewhere'].map(key => [key, { text: 'None.', by: 'agent' }])), activities: [{ text: 'Complete a task', view: 'tasks', action: 'finish' }] };
  expect(validateBrief(brief, s)).toMatchObject({ ok: true });
  expect(adviceFor(s).filter(i => i.message.includes('"finish"') || i.message.includes('"remove"'))).toEqual([]);
  expect(openQuestions(s).some(q => q.key === 'no-primary-activity')).toBe(false);
  s.entities[0]!.actions![0]!.steps = [{ update: 'task', values: { day: { var: 'today' } } }];
  expect(openQuestions(s)).toContainEqual(expect.objectContaining({ key: 'backfill', path: `${path}/start/0` }));
});
