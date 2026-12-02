import { expect, it } from 'vitest';
import { parseDraft, sameFieldValue, sameValue } from './parse';
import type { StoredField } from '../runtime';
const f = (type: string, extra: object = {}) => ({ id: 'f', key: 'k', label: 'K', type, ...extra }) as unknown as StoredField;
it('parses numbers, keeps decimals as exact strings and checks scale', () => {
  expect(parseDraft(f('number'), ' 1.050 ')).toEqual({ ok: true, value: 1.05 });
  expect(parseDraft(f('number'), 'abc').ok).toBe(false);
  expect(parseDraft(f('decimal', { scale: 2 }), '999999999999999.99')).toEqual({ ok: true, value: '999999999999999.99' });
  expect(parseDraft(f('decimal', { scale: 2 }), '1.234').ok).toBe(false);
});
it('requires an offset on dateTime', () => {
  expect(parseDraft(f('dateTime'), '2026-11-05T12:30:00.123456+02:00').ok).toBe(true);
  expect(parseDraft(f('dateTime'), '2026-11-05T12:30').ok).toBe(false);
});
it('required rejects empty values but accepts false and 0', () => {
  for (const empty of [null, '', []]) expect(parseDraft(f('text', { required: true }), empty).ok).toBe(false);
  expect(parseDraft(f('boolean', { required: true }), false)).toEqual({ ok: true, value: false });
  expect(parseDraft(f('number', { required: true }), '0')).toEqual({ ok: true, value: 0 });
  expect(parseDraft(f('text'), '')).toEqual({ ok: true, value: null });
});
it('compares parsed values', () => { expect(sameValue(1.05, 1.05)).toBe(true); expect(sameValue(undefined, null)).toBe(true); expect(sameValue(['a'], ['b'])).toBe(false); });
it('one-Field no-op equality preserves exact decimals, all-day identity and sub-millisecond precision', () => {
  expect(sameFieldValue(f('decimal'), '9007199254740993.00', '9007199254740993')).toBe(true);
  expect(sameFieldValue(f('decimal'), '9007199254740993.00', '9007199254740992.99')).toBe(false);
  expect(sameFieldValue(f('text'), '1.20', '1.2')).toBe(false);
  expect(sameFieldValue(f('dateTime'), '2026-11-15T10:00:00.000Z', '2026-11-15T11:00:00+01:00')).toBe(true);
  expect(sameFieldValue(f('dateTime'), '2026-11-15', '2026-11-15T00:00:00Z')).toBe(false);
  expect(sameFieldValue(f('dateTime'), '2026-11-15T10:00:00.1234560Z', '2026-11-15T10:00:00.123456Z')).toBe(true);
  expect(sameFieldValue(f('dateTime'), '2026-11-15T10:00:00.123456Z', '2026-11-15T10:00:00.123457Z')).toBe(false);
});
it('accepts a decimal comma for numbers and decimals', () => {
  expect(parseDraft(f('decimal', { scale: 2 }), '12,50')).toEqual({ ok: true, value: '12.50' });
  expect(parseDraft(f('number'), '-0,5')).toEqual({ ok: true, value: -0.5 });
  expect(parseDraft(f('number'), '1,234,5').ok).toBe(false);
});
it('checks bounds, integers and Unicode length with Field labels', () => {
  expect(parseDraft(f('number', { min: 1, max: 5, integer: true }), '6')).toEqual({ ok: false, message: 'K must be at most 5.' });
  expect(parseDraft(f('number', { integer: true }), '2.5').ok).toBe(false);
  expect(parseDraft(f('decimal', { min: '0', scale: 2 }), '-0.01')).toEqual({ ok: false, message: 'K must be at least 0.' });
  expect(parseDraft(f('decimal', { max: '999999999999999.99', scale: 2 }), '999999999999999.99').ok).toBe(true);
  expect(parseDraft(f('text', { maxLength: 3 }), '😀😀😀').ok).toBe(true);
  expect(parseDraft(f('text', { maxLength: 3 }), 'abcd').ok).toBe(false);
});
