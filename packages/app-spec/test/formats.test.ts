import { expect, it } from 'vitest';
import { ALL_FEATURES, DEFAULT_LIMITS, describeControls, normalizeInput, validateSpec, type AppSpec, type Field, type StoredField, type TextFormat } from '../src/index.ts';
import { formatMessage, validContact } from '../src/formats.ts';

const field = (f: Field): StoredField => ({ ...f, id: 'f_contact' } as StoredField);
const contact = (format: TextFormat) => field({ key: 'contact', label: 'Contact', type: 'text', format });
const rating: Field = { key: 'rating', label: 'Rating', type: 'number', display: 'rating', integer: true, min: 1, max: 5 };
const spec = (): AppSpec => ({ dslVersion: '2', name: 'Contacts', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' }, contact('email'), rating,
] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'item', supporting: [{ control: 'rating', field: 'rating' }] }] }] });
const validate = (s: unknown) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

it.each<{ format: TextFormat; good: string[]; bad: string[] }>([
  { format: 'email', good: ['anna+books@example.co.uk', 'Ági@példa.hu'], bad: ['a', '@example.com', 'a@', 'a@b', 'a@@b.hu', 'a b@example.hu', 'a@example.hu\nBcc:x@y.hu', 'a?bcc=x@example.hu'] },
  { format: 'phone', good: ['+36 (30) 123-4567', '020 1234 5678', '112'], bad: ['+--()', '12', '1'.repeat(21), 'call me', '12+345', '+123\n456', '+123;456'] },
  { format: 'url', good: ['https://example.com/books/1?x=2#top', 'http://localhost:3000', 'https://példa.hu/olvasás'], bad: ['example.com', '//example.com', 'javascript:alert(1)', 'data:text/html,hello', 'ftp://example.com', 'https://', 'https://name:secret@example.com', 'https://example.com/\npath', 'https://example.com/a b'] },
])('checks $format identically for writes and presentation, without changing the input', ({ format, good, bad }) => {
  for (const value of [...good, ...bad]) {
    const valid = good.includes(value);
    expect(validContact(format, value), value).toBe(valid);
    const result = normalizeInput(contact(format), value, { memberIds: new Set() });
    if (valid) expect(result).toEqual({ ok: true, value });
    else expect(result).toMatchObject({ ok: false, format, message: expect.stringContaining(formatMessage(format)) });
  }
  expect(normalizeInput(contact(format), null, { memberIds: new Set() })).toEqual({ ok: true, value: undefined });
});

it('accepts only whole five-star values and keeps empty distinct', () => {
  for (const value of [1, 2, 3, 4, 5]) expect(normalizeInput(field(rating), value, { memberIds: new Set() })).toEqual({ ok: true, value });
  for (const value of [0, 6, 3.5, '3', NaN, Infinity]) expect(normalizeInput(field(rating), value, { memberIds: new Set() })).toMatchObject({ ok: false, format: 'rating' });
  expect(normalizeInput(field(rating), '', { memberIds: new Set() })).toEqual({ ok: true, value: undefined });
});

it('validates formats, defaults, rating bounds and Control bindings as closed schema choices', () => {
  expect(validate(spec()).ok).toBe(true);
  expect(describeControls(spec())[0]?.line).toContain('Rating on Item');
  for (const patch of [{ integer: false }, { integer: undefined }, { min: 0 }, { max: 10 }, { max: undefined }, { unit: 'stars' }, { default: 0 }]) {
    const s = spec(); s.entities[0]!.fields[2] = { ...rating, ...patch };
    expect(validate(s).ok, JSON.stringify(patch)).toBe(false);
  }
  for (const f of [{ ...contact('email'), default: 'bad' }, { ...contact('url'), default: 'javascript:alert(1)' }, { ...contact('phone'), default: 'hello' }, { ...contact('email'), type: 'longText' }, { ...rating, type: 'decimal' }, { ...contact('email'), format: 'html' }]) {
    const s = spec(); s.entities[0]!.fields[1] = f as Field;
    expect(validate(s).ok, JSON.stringify(f)).toBe(false);
  }
  for (const control of [{ control: 'rating' }, { control: 'rating', field: 'name' }, { control: 'rating', field: 'missing' }, { control: 'rating', field: 'rating', state: { value: 3 } }, { control: 'rating', field: 'rating', on: { rate: 'rate' } }]) {
    const s = spec(); s.views![0]!.blocks[0] = { type: 'list', entity: 'item', supporting: [control as never] };
    expect(validate(s).ok, JSON.stringify(control)).toBe(false);
  }
  const s = spec(); s.views![0]!.blocks = [{ type: 'control', control: 'rating', entity: 'item', field: 'rating' }];
  expect(validate(s).ok).toBe(false);
  s.views![0]!.variables = [{ name: 'selected', type: 'record', entity: 'item' }];
  s.views![0]!.blocks = [{ type: 'list', entity: 'item', select: 'selected' }, { type: 'control', control: 'rating', entity: 'item', field: 'rating', record: 'selected' }];
  expect(validate(s).ok).toBe(true);
});
