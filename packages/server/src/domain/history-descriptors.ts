import type { StoredEntity, StoredField, StoredSpec } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import type { HistoryRow } from './history.ts';

export type HistoricalEntityDescriptor = Pick<StoredEntity, 'id' | 'key' | 'label' | 'titleField'> & { fields: readonly StoredField[] };
export interface HistoricalFieldDescriptors {
  forEvent(db: Database, appId: string, entityId: string, event: Pick<HistoryRow, 'seq' | 'spec_seq' | 'at'>): HistoricalEntityDescriptor | undefined;
  /** Entity descriptors from oldest to newest, including the current definitions, for filters and historical labels. */
  entities(db: Database, appId: string): Iterable<HistoricalEntityDescriptor>;
}

export const specVersionDescriptors: HistoricalFieldDescriptors = {
  forEvent(db, appId, entityId, event) {
    const row = (event.spec_seq === null
      ? db.prepare('SELECT spec FROM app_spec_version WHERE app_id=? AND created_at<=? ORDER BY seq DESC LIMIT 1').get(appId, event.at)
      : db.prepare('SELECT spec FROM app_spec_version WHERE app_id=? AND seq=?').get(appId, event.spec_seq)) as { spec: string } | undefined;
    return row && (JSON.parse(row.spec) as StoredSpec).entities.find(e => e.id === entityId);
  },
  *entities(db, appId) {
    for (const { spec } of db.prepare('SELECT spec FROM app_spec_version WHERE app_id=? ORDER BY seq').all(appId) as { spec: string }[])
      yield* (JSON.parse(spec) as StoredSpec).entities;
  },
};

// Record services share the composed database across reads, writes and Relation lookups.
const sources = new WeakMap<Database, HistoricalFieldDescriptors>();
export function wireHistoryDescriptors(db: Database, source: HistoricalFieldDescriptors): void {
  sources.set(db, source);
}
export function historyDescriptorsFor(db: Database): HistoricalFieldDescriptors {
  return sources.get(db) ?? specVersionDescriptors;
}
