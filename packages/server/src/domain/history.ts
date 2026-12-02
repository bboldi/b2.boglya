import { createHash } from 'node:crypto';
import { toOutput, type Stored, type StoredField } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { runCommitted } from '../db/tx.ts';
import { forbidden, notFound, validation } from '../errors.ts';
import { historyDescriptorsFor, type HistoricalFieldDescriptors } from './history-descriptors.ts';
import { can, canEditRecord, visibleSql, type Actor } from './policy.ts';
import { load, resolveRelation, updateRecord, type Ctx, type Row } from './records.ts';

export { specVersionDescriptors, type HistoricalEntityDescriptor, type HistoricalFieldDescriptors } from './history-descriptors.ts';

export type HistoryInput = { recordId?: string; personId?: string; entity?: string; from?: string; to?: string; limit?: number; cursor?: string };
export type HistoryRow = {
  seq: number; app_id: string; record_id: string; kind: 'create' | 'update' | 'delete' | 'restore' | 'visibility';
  actor_id: string; connection_id: string | null; client_name: string | null; at: string;
  before: string | null; after: string | null; visibility_then: string | null; visibility_after: string | null;
  creator: string | null; spec_seq: number | null; action_id: string | null; action_key: string | null; run_id: string | null;
};
// New events require proven membership and visibility at the event as well as now.
// Pre-migration events have no access timeline; retain only the Owner/creator exception.
const thenSql = `((e.spec_seq IS NULL AND (:role='owner' OR e.creator=:me)) OR EXISTS (
  SELECT 1 FROM history_access h WHERE h.app_id=e.app_id AND h.person_id=:me
    AND e.seq>h.since_seq AND (h.until_seq IS NULL OR e.seq<=h.until_seq)
    AND (e.visibility_then='shared' OR e.creator=:me OR h.role='owner'))) `;

export function personName(db: Database, appId: string, id: string): string {
  return (db.prepare('SELECT name FROM "user" WHERE id=? UNION ALL SELECT name FROM historical_identity WHERE id=? AND app_id=? LIMIT 1')
    .get(id, id, appId) as { name: string } | undefined)?.name ?? id;
}

function historyValue(c: Ctx, field: StoredField, value: Stored | undefined): unknown {
  if (value === undefined) return null;
  if (field.type === 'relation') return typeof value === 'string' ? resolveRelation(c, field, value) ?? null : null;
  if (field.type === 'person') return { id: value, name: personName(c.db, c.appId, String(value)) };
  if ('options' in field) {
    const label = (id: string) => field.options.find(o => o.id === id)?.label ?? id;
    return Array.isArray(value) ? value.map(label) : label(String(value));
  }
  return toOutput(field, value);
}

function presentEvent(c: Ctx, event: HistoryRow, row: Row, descriptors: HistoricalFieldDescriptors) {
  const entity = descriptors.forEvent(c.db, c.appId, row.entity_id, event);
  const before = JSON.parse(event.before ?? '{}') as Record<string, Stored>, after = JSON.parse(event.after ?? '{}') as Record<string, Stored>;
  const active = c.spec.entities.find(e => e.id === row.entity_id);
  let oldFields: Map<string, StoredField> | undefined;
  const fieldOf = (id: string) => {
    const field = entity?.fields.find(f => f.id === id) ?? active?.fields.find(f => f.id === id);
    if (field) return field;
    if (!oldFields) {
      oldFields = new Map();
      for (const e of descriptors.entities(c.db, c.appId)) if (e.id === row.entity_id) for (const f of e.fields) oldFields.set(f.id, f);
    }
    return oldFields.get(id);
  };
  const editable = row.deleted_at === null && canEditRecord(c.actor, c.role, { visibility: row.visibility, createdBy: row.created_by });
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => JSON.stringify(before[id]) !== JSON.stringify(after[id])).map(id => {
    const field = fieldOf(id);
    const current = active?.fields.find(f => f.id === id);
    return { fieldId: id, key: field?.key ?? null, label: field?.label ?? id, type: field?.type ?? null,
      before: field ? historyValue(c, field, before[id]) : null, after: field ? historyValue(c, field, after[id]) : null,
      restorable: editable && !!current && !['rollup', 'computed', 'file'].includes(current.type) };
  });
  const via = event.client_name ?? (event.connection_id ? (c.db.prepare('SELECT client_name FROM agent_connection WHERE id=?').get(event.connection_id) as { client_name: string } | undefined)?.client_name ?? null : null);
  const titleEntity = active ?? entity;
  const titleField = titleEntity?.fields.find(f => f.key === titleEntity.titleField);
  const title = titleField ? historyValue(c, titleField, JSON.parse(row.data)[titleField.id]) : null;
  return { title: typeof title === 'string' || typeof title === 'number' ? String(title) : row.id, seq: event.seq, recordId: row.id, entity: entity?.key ?? active?.key ?? row.entity_id, entityLabel: entity?.label ?? active?.label ?? row.entity_id,
    kind: event.kind, at: event.at, actor: { personId: event.actor_id, name: personName(c.db, c.appId, event.actor_id), connectionId: event.connection_id, clientName: via },
    action: event.action_id ? { id: event.action_id, key: event.action_key, runId: event.run_id } : null,
    visibilityBefore: event.visibility_then, visibilityAfter: event.visibility_after, changes };
}

export function recordHistory(db: Database, actor: Actor, appId: string, input: HistoryInput = {}, descriptors: HistoricalFieldDescriptors = historyDescriptorsFor(db)) {
  const c = load(db, actor, appId);
  if (!can(actor, 'app.read', c.role)) throw forbidden('Not allowed: app.read');
  if (input.recordId) {
    const row = db.prepare(`SELECT r.* FROM record r WHERE r.app_id=:app AND r.id=:id AND ${visibleSql('r')}`)
      .get({ app: appId, id: input.recordId, me: actor.personId, role: c.role });
    if (!row) throw notFound();
  }
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw validation('History limit must be between 1 and 200');
  for (const value of [input.from, input.to]) if (value !== undefined && (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))) throw validation('History time must be an ISO instant with timezone');
  const from = input.from ? new Date(input.from).toISOString() : null, to = input.to ? new Date(input.to).toISOString() : null;
  if (from && to && from >= to) throw validation('History from must be before to');
  let entityId: string | null = null;
  if (input.entity) {
    for (const e of descriptors.entities(db, appId)) if (e.key === input.entity || e.id === input.entity) entityId = e.id;
    if (!entityId) throw notFound();
  }
  const binding = createHash('sha256').update(JSON.stringify([appId, actor.personId, input.recordId, input.personId, entityId, from, to])).digest('hex');
  let beforeSeq = Number.MAX_SAFE_INTEGER;
  if (input.cursor) {
    try { const p = JSON.parse(Buffer.from(input.cursor, 'base64url').toString()) as { binding: string; seq: number };
      if (p.binding !== binding || !Number.isSafeInteger(p.seq) || p.seq < 1) throw new Error(); beforeSeq = p.seq;
    } catch { throw validation('Invalid History cursor for this query'); }
  }
  const events = db.prepare(`SELECT e.* FROM record_event e JOIN record r ON r.id=e.record_id AND r.app_id=e.app_id
    WHERE e.app_id=:app AND e.seq<:seq AND ${visibleSql('r')} AND ${thenSql}
      AND (:rid IS NULL OR e.record_id=:rid) AND (:person IS NULL OR e.actor_id=:person)
      AND (:entity IS NULL OR r.entity_id=:entity) AND (:from IS NULL OR e.at>=:from) AND (:to IS NULL OR e.at<:to)
    ORDER BY e.seq DESC LIMIT :limit`).all({ app: appId, seq: beforeSeq, me: actor.personId, role: c.role,
      rid: input.recordId ?? null, person: input.personId ?? null, entity: entityId, from, to, limit: limit + 1 }) as HistoryRow[];
  const page = events.slice(0, limit);
  return { events: page.map(e => presentEvent(c, e, db.prepare('SELECT * FROM record WHERE id=?').get(e.record_id) as Row, descriptors)),
    nextCursor: events.length > limit ? Buffer.from(JSON.stringify({ binding, seq: page.at(-1)!.seq })).toString('base64url') : null };
}

export function restoreFieldValue(db: Database, actor: Actor, appId: string, recordId: string, seq: number, fieldId: string, side: 'before' | 'after' = 'before') {
  return runCommitted(db, () => {
    const c = load(db, actor, appId);
    const event = db.prepare(`SELECT e.* FROM record_event e JOIN record r ON r.id=e.record_id AND r.app_id=e.app_id
      WHERE e.app_id=:app AND e.record_id=:rid AND e.seq=:seq AND ${visibleSql('r')} AND ${thenSql}`)
      .get({ app: appId, rid: recordId, seq, me: actor.personId, role: c.role }) as HistoryRow | undefined;
    if (!event) throw notFound();
    if (side !== 'before' && side !== 'after') throw validation('Choose before or after');
    const row = db.prepare('SELECT * FROM record WHERE id=?').get(recordId) as Row;
    if (!canEditRecord(actor, c.role, { visibility: row.visibility, createdBy: row.created_by })) throw forbidden('Not allowed to change this Record');
    if (row.deleted_at) throw validation('Restore the Record from Trash before restoring a Field value');
    const before = JSON.parse(event.before ?? '{}') as Record<string, Stored>, after = JSON.parse(event.after ?? '{}') as Record<string, Stored>;
    if (!Object.hasOwn(before, fieldId) && !Object.hasOwn(after, fieldId)) throw validation('This event has no change for that Field');
    const field = c.spec.entities.find(e => e.id === row.entity_id)?.fields.find(f => f.id === fieldId);
    if (!field) throw validation('Cannot restore this value: the Field no longer exists');
    const value = (side === 'before' ? before : after)[fieldId];
    try { return updateRecord(db, actor, appId, recordId, { [field.key]: value === undefined ? null : toOutput(field, value) }); }
    catch (err) { if (err instanceof Error && 'code' in err && err.code === 'VALIDATION_ERROR') throw validation(`Cannot restore this value: it no longer validates. ${err.message}`); throw err; }
  });
}
