import type { StoredEntity, StoredSpec } from '@boglya/app-spec';

type Reference = 'person' | 'relation';
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Reference literals are supported in filters; expression literals and Field defaults are ordinary text. */
export function mapSpecReferences(spec: StoredSpec, map: (type: Reference, id: string) => string): StoredSpec {
  const entity = (key: unknown) => spec.entities.find(e => e.key === key);
  const literal = (value: unknown, type: Reference): unknown =>
    typeof value === 'string' ? map(type, value) : Array.isArray(value) ? value.map(v => literal(v, type)) : value;
  const visit = (value: unknown, scope?: StoredEntity): unknown => {
    if (Array.isArray(value)) return value.map(v => visit(v, scope));
    if (!object(value)) return value;
    const own = typeof value.key === 'string' && Array.isArray(value.fields) ? entity(value.key) : undefined;
    const here = own ?? entity(value.entity) ?? scope;
    const target = entity(value.from ?? value.create ?? value.update ?? value.trash) ?? here;
    const fieldType = value.field === '$createdBy' ? 'person' : here?.fields.find(f => f.key === value.field)?.type;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (key === 'value' && typeof value.op === 'string' && (fieldType === 'person' || fieldType === 'relation')) return [key, literal(child, fieldType)];
      return [key, visit(child, key === 'where' ? target : here)];
    }));
  };
  return visit(spec) as StoredSpec;
}
