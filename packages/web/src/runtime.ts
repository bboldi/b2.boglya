import { createContext, useContext } from 'react';
import type { Brief, StoredSpec, StoredEntity, StoredField, StoredView } from '@boglya/app-spec/types';
export type { StoredEntity, StoredField, StoredView };
export type Role = 'owner' | 'editor' | 'contributor' | 'viewer';
export type AppSummary = { appId: string; slug: string; name: string; description?: string; role: Role; icon?: string; accentColor?: string; hidden?: boolean };
/**
 * `GET /api/apps/:id?expand=true`. The Runtime renders `expanded.spec`: the App Spec with the defaults filled in (Views, the Fields of a
 * Block, each Entity's detail and form). `spec` is the App Spec as stored: what Settings shows and saves.
 */
export type App = AppSummary & { seq: number; brief?: Brief | null; settings?: { revision: number; values: Record<string, unknown> }; spec: StoredSpec; historicalIdentities?: { personId: string; name: string }[]; members: { personId: string; name: string; role: Role }[]; expanded: { spec: StoredSpec; derived: string[] } };
/** The open App and the person looking at it, for everything inside the App shell. */
export const RuntimeContext = createContext<{ app: App; personId: string }>(undefined as never);
export const useRuntime = () => useContext(RuntimeContext);
export type RelationValue = { id: string; title: string } | { hidden: true };
export function relationId(value: unknown): string | undefined { return typeof value === 'string' ? value : value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' ? value.id : undefined; }
export function hiddenRelation(value: unknown): value is { hidden: true } { return !!value && typeof value === 'object' && 'hidden' in value && value.hidden === true; }
export type RecordPage = { fields?: string[]; records: RecordOut[]; nextCursor?: string | null; asOf?: string };
export type RecordOut = { id: string; entity: string; visibility: 'shared' | 'private'; createdBy: string; createdAt: string; updatedAt: string; values: Record<string, unknown>; flags: { grandfathered: string[] } };
export function canRead(app: App, personId: string, record: RecordOut) { return record.visibility === 'shared' || record.createdBy === personId || app.role === 'owner'; }
export function canWrite(app: App, personId: string, record?: RecordOut) { return app.role !== 'viewer' && (!record || record.visibility === 'shared' || record.createdBy === personId); }
/** The Fields of an Entity's form in order: one flat list, or its groups one after the other. */
export function formFields(entity: StoredEntity): StoredField[] {
  const keys = entity.form?.fields ?? entity.form?.groups?.flatMap(group => group.fields) ?? [];
  return keys.flatMap(key => entity.fields.filter(field => field.key === key));
}
export function recordTitle(entity: StoredEntity | undefined, record: RecordOut): string {
  const field = entity?.fields.find(field => field.key === entity.titleField), value = record.values[entity?.titleField ?? ''];
  if (value == null) return record.id;
  if (typeof value === 'object' && 'removedOption' in value) return String(value.removedOption);
  return field?.type === 'choice' ? field.options.find(option => option.key === value)?.label ?? String(value) : String(value);
}
