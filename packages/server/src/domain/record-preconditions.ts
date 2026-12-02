import { normalizeInput, type Stored, type StoredField } from '@boglya/app-spec';
import { BoglyaError } from '../errors.ts';
import { toRec, type Ctx, type Row } from './records.ts';

/** Compare stored identities without enforcing newer input limits on a read baseline. */
function matches(c: Ctx, field: StoredField, expected: unknown, stored: Stored | undefined): boolean {
  if (field.type === 'relation' && expected && typeof expected === 'object' && 'id' in expected) expected = expected.id;
  const limits = { min: undefined, max: undefined, maxLength: Number.MAX_SAFE_INTEGER, format: undefined, integer: undefined, display: undefined };
  const unconstrained = { ...field, ...limits,
    ...(field.type === 'dateTime' && { time: 'optional' as const }),
    ...(field.type === 'decimal' && { scale: Math.max(field.scale ?? 2, ...[expected, stored].map(v => typeof v === 'string' ? (v.split('.')[1]?.length ?? 0) : 0)) }),
  } as StoredField;
  const members = new Set(c.members);
  if (field.type === 'person' && typeof stored === 'string') members.add(stored);
  const wanted = normalizeInput(unconstrained, expected, { memberIds: members });
  if (!wanted.ok) return false;
  // Choice input uses Keys; normalization resolves them to the stored option identities, never labels.
  const current = field.type === 'choice' || field.type === 'multiChoice' ? { ok: true as const, value: stored }
    : normalizeInput(unconstrained, stored, { memberIds: members });
  return current.ok && JSON.stringify(wanted.value) === JSON.stringify(current.value);
}

export function checkValues(c: Ctx, row: Row, expected: Record<string, unknown>) {
  const entity = c.spec.entities.find(e => e.id === row.entity_id)!, stored = JSON.parse(row.data) as Record<string, Stored>;
  const fields = Object.keys(expected).filter(key => {
    const field = entity.fields.find(f => f.key === key);
    return !field || !matches(c, field, expected[key], stored[field.id]);
  });
  if (!fields.length) return;
  // Present through the normal reader: hidden Relation targets must never expose their stored ids or titles.
  const values = toRec(c, row).values;
  const currentValues = Object.fromEntries(fields.filter(key => entity.fields.some(f => f.key === key)).map(key => [key, values[key] ?? null]));
  throw new BoglyaError('CONFLICT', 'Field values changed since they were read', { fields, currentValues });
}

