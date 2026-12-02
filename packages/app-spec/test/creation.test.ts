import { expect, it } from 'vitest';
import { DEFAULT_LIMITS, SLICE3_FEATURES, openQuestions, validateSpec, type AppSpec } from '../src/index.ts';

export const contextSpec = (): AppSpec => ({
  dslVersion: '2', name: 'Events', entities: [
    { key: 'event', label: 'Event', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }] },
    { key: 'guest', label: 'Guest', titleField: 'name', allowPrivate: false, form: { fields: ['name'] }, fields: [
      { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'event', label: 'Event', type: 'relation', target: 'event', required: true },
      { key: 'rsvp', label: 'RSVP', type: 'choice', options: [{ key: 'yes', label: 'Yes' }] },
      { key: 'tags', label: 'Tags', type: 'multiChoice', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }] },
    ] },
  ], views: [{ key: 'events', label: 'Events', variables: [{ name: 'event', type: 'record', entity: 'event', selectFirst: true }], blocks: [
    { type: 'list', entity: 'event', select: 'event', create: { values: {}, primary: true } },
    { type: 'list', entity: 'guest', quickAdd: true, create: { values: { event: { var: 'view.event' }, rsvp: 'yes', tags: ['a', 'b'] }, label: 'Add guest' } },
  ] }],
});
const check = (spec: AppSpec) => validateSpec(spec, { features: SLICE3_FEATURES, limits: DEFAULT_LIMITS });
it('accepts literals, View Variables, selectFirst and quickAdd with a supplied required Relation', () => {
  expect(check(contextSpec()).ok).toBe(true);
});
it.each(['list', 'cards', 'table', 'board', 'calendar'] as const)('supports explicit creation on %s Blocks', type => {
  const s = contextSpec(), b: any = s.views![0]!.blocks[1]!;
  b.type = type;
  if (type === 'board') b.groupBy = 'rsvp';
  if (type === 'calendar') { s.entities[1]!.fields.push({ key: 'day', label: 'Day', type: 'date' }); b.dateField = 'day'; }
  expect(check(s).ok).toBe(true);
});
it('requires every creation destination to supply a required Field omitted from the form', () => {
  const s = contextSpec(); (s.views![0]!.blocks[1]! as any).create = true;
  expect(check(s)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/entities/1/form' }), expect.objectContaining({ path: '/views/0/blocks/1/quickAdd' })]) });
});
it.each([
  { nope: 'x' }, { event: { var: 'view.missing' } }, { name: { var: 'view.event' } }, { event: { var: 'view.day' } },
  { event: 'not-an-id' }, { rsvp: 'no' }, { tags: ['a', 'a'] }, { event: { field: 'event' } }, { name: { var: 'app.name' } }, { name: '' },
])('rejects invalid creation values %j', values => {
  const s = contextSpec(), b: any = s.views![0]!.blocks[1]!;
  b.create.values = { ...b.create.values, ...values };
  expect(check(s).ok).toBe(false);
});
it('takes an App Setting as a creation value when its type fits the Field, as for a Field default', () => {
  const s = contextSpec(), b: any = s.views![0]!.blocks[1]!;
  s.settings = [{ key: 'answer', label: 'Default answer', type: 'choice', options: [{ key: 'yes', label: 'Yes' }] }, { key: 'rate', label: 'Rate', type: 'decimal' }];
  b.create.values.rsvp = { var: 'app.answer' };
  expect(check(s).ok).toBe(true);
  b.create.values.name = { var: 'app.rate' };
  expect(check(s)).toMatchObject({ ok: false, issues: [expect.objectContaining({ path: '/views/0/blocks/1/create/values/name', message: expect.stringContaining('cannot fill a text Field') })] });
});
it('matches option variables to the same Field and day variables to dates', () => {
  const s = contextSpec(), v = s.views![0]!, b: any = v.blocks[1]!;
  v.variables!.push({ name: 'rsvp', type: 'option', entity: 'guest', field: 'rsvp' }, { name: 'day', type: 'day' });
  s.entities[1]!.fields.push({ key: 'day', label: 'Day', type: 'date' });
  b.create.values.rsvp = { var: 'view.rsvp' }; b.create.values.day = { var: 'view.day' };
  expect(check(s).ok).toBe(true);
  b.create.values.name = { var: 'view.rsvp' };
  expect(check(s).ok).toBe(true); // A choice option can also supply text.
});
it('allows one explicit primary and rejects two', () => {
  const s = contextSpec(); (s.views![0]!.blocks[1]! as any).create.primary = true;
  expect(check(s)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/views/0/blocks' })]) });
});
it('allows bounded plain-text emphasis labels', () => {
  const s = contextSpec(), b: any = s.views![0]!.blocks[0]!;
  b.rowEmphasis = [{ when: { value: true }, use: 'warning', label: 'Low' }, { when: { value: true }, use: 'danger', label: 'Expired' }];
  expect(check(s).ok).toBe(true);
  b.rowEmphasis[0].label = 'x'.repeat(81);
  expect(check(s).ok).toBe(false);
});
it('asks privacy once with the undecided Entities and skips non-tick counts', () => {
  const s = contextSpec(); delete s.entities[0]!.allowPrivate; delete s.entities[1]!.allowPrivate;
  s.entities[0]!.fields.push({ key: 'guests', label: 'Guests', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'guest', via: 'event' } });
  const questions = openQuestions(s);
  expect(questions.filter(q => q.key === 'private-option')).toHaveLength(1);
  expect(questions.find(q => q.key === 'private-option')?.question).toContain('Event, Guest');
  expect(questions.filter(q => q.key === 'tracked-per-person')).toEqual([]);
});
