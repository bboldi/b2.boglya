import { expect, it } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, combineValues, convertValue, dateTimeInstant, evaluateExpression, normalizeInput, reconcile, toOutput, validateSpec, type AppSpec, type Expression, type StoredField } from '../src/index.ts';

const optional: StoredField = { id: 'f_aaaaaaaaaa', key: 'at', label: 'At', type: 'dateTime', time: 'optional' };
const required: StoredField = { ...optional, time: undefined };
const ctx = { memberIds: new Set<string>() };
const spec = (field: unknown): unknown => ({ dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }, field] }] });
const validate = (s: unknown) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

it('validates time only as optional on dateTime Fields, through the JSON schema and validator', () => {
  expect(validate(spec(optional)).ok).toBe(true);
  expect(validate(spec(required)).ok).toBe(true);
  for (const time of ['required', false, '', null]) expect(validate(spec({ ...optional, time })).ok).toBe(false);
  for (const type of ['date', 'text', 'number']) expect(validate(spec({ ...optional, type })).ok).toBe(false);
});
it('accepts real dates only with the option and returns date-only values unchanged', () => {
  expect(normalizeInput(optional, '2026-03-29', ctx)).toEqual({ ok: true, value: '2026-03-29' });
  expect(normalizeInput(optional, '2026-03-29T10:00:00+02:00', ctx)).toEqual({ ok: true, value: '2026-03-29T08:00:00Z' });
  for (const bad of ['2026-02-30', '2026-13-01', '2026-3-29', '2026-03-29T10:00']) expect(normalizeInput(optional, bad, ctx).ok).toBe(false);
  expect(normalizeInput(required, '2026-03-29', ctx).ok).toBe(false);
  expect(toOutput(optional, '2026-03-29')).toBe('2026-03-29');
});
it('preserves dates when converting to optional time, and refuses to invent a time on removal', () => {
  const date: StoredField = { ...required, type: 'date' }, text: StoredField = { ...required, type: 'text' };
  const tz = { tz: 'America/New_York' };
  for (const from of [date, text, optional]) expect(convertValue(from, optional, '2026-11-01', tz)).toEqual({ ok: true, value: '2026-11-01' });
  expect(convertValue(optional, date, '2026-11-01', tz)).toEqual({ ok: true, value: '2026-11-01' });
  expect(convertValue(optional, required, '2026-11-01', tz)).toEqual({ ok: false });
  expect(convertValue(optional, required, '2026-11-01T08:00:00Z', tz)).toEqual({ ok: true, value: '2026-11-01T08:00:00Z' });
  const before = reconcile(null, spec({ ...required, id: undefined }) as AppSpec, new Set());
  if (!before.ok) throw new Error('fixture');
  const after = reconcile(before.next, spec({ ...optional, id: undefined }) as AppSpec, new Set());
  expect(after.ok && after.summary.typeChanged).toEqual([]);
  expect(after.ok && after.next.entities[0]!.fields[1]!.id).toBe(before.next.entities[0]!.fields[1]!.id);
});
it.each([
  ['Europe/Budapest', '2026-03-29', '2026-03-28T23:00:00.000Z'],
  ['Europe/Budapest', '2026-03-30', '2026-03-29T22:00:00.000Z'],
  ['Europe/Budapest', '2026-10-25', '2026-10-24T22:00:00.000Z'],
  ['America/New_York', '2026-11-01', '2026-11-01T04:00:00.000Z'],
])('uses local midnight for expressions and aggregates in %s on %s', (timezone, day, instant) => {
  expect(dateTimeInstant(day, timezone)).toBe(instant);
  const entity = { key: 'task', label: 'Task', titleField: 'at', fields: [optional] };
  expect(evaluateExpression({ field: 'at' }, { entity, record: { values: { at: day } }, timezone, today: day })).toBe(instant);
  expect(combineValues('min', 'dateTime', [day, instant.replace('00.000Z', '01.000Z')], timezone)).toBe(instant);
});

it('compares midnight against equal instants and sub-millisecond fractions exactly', () => {
  const expression = (fn: 'eq' | 'lt', value: string): Expression => ({ fn, args: [{ field: 'at' }, { value, type: 'dateTime' }] });
  const context = { today: '2026-10-25', timezone: 'Europe/Budapest', entity: { key: 'task', label: 'Task', titleField: 'at', fields: [optional] }, record: { values: { at: '2026-10-25' } } };
  expect(evaluateExpression(expression('eq', '2026-10-24T22:00:00Z'), context)).toBe(true);
  expect(evaluateExpression(expression('lt', '2026-10-24T22:00:00.0000001Z'), context)).toBe(true);
  expect(combineValues('min', 'dateTime', ['2026-10-24T22:00:00.0000001Z', '2026-10-25'], context.timezone)).toBe('2026-10-24T22:00:00.000Z');
});
