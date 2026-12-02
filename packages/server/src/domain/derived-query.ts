// Prepare complete, bounded per-reader Rollup values before SQL filters, orders or aggregates them.
import { createHash } from 'node:crypto';
import type { Filter, StoredEntity, StoredField } from '@boglya/app-spec';
import { expressionQuery, type DerivedValues } from '../db/expressions.ts';
import { BoglyaError } from '../errors.ts';
import { addRollups } from './evaluate.ts';
import { DERIVED_QUERY_LIMIT } from './evaluationBudget.ts';
import { visibleSql } from './policy.ts';
import { compileFilter, filterCtx, type Sql } from './query.ts';
import type { Ctx, RecordOut, Row } from './records.ts';

const fieldsOf = (f: Filter): string[] => 'and' in f ? f.and.flatMap(fieldsOf) : 'or' in f ? f.or.flatMap(fieldsOf)
  : 'not' in f ? fieldsOf(f.not) : [f.field];

export function derivedFields(entity: StoredEntity, filters: Filter[], keys: (string | undefined)[] = []): StoredField[] {
  const used = new Set([...filters.flatMap(fieldsOf), ...keys]);
  return entity.fields.filter(f => f.type === 'rollup' && used.has(f.key));
}

/** A safe superset, preserving Boolean structure. NOT of a derived predicate cannot restrict candidates. */
function candidateFilter(f: Filter, rollups: Set<string>): Filter | undefined {
  if ('and' in f) {
    const rest = f.and.map(x => candidateFilter(x, rollups)).filter((x): x is Filter => !!x);
    return rest.length ? { and: rest } : undefined;
  }
  if ('or' in f) {
    const rest = f.or.map(x => candidateFilter(x, rollups));
    return rest.every((x): x is Filter => !!x) ? { or: rest } : undefined;
  }
  if ('not' in f) return fieldsOf(f).some(k => rollups.has(k)) ? undefined : f;
  return rollups.has(f.field) ? undefined : f;
}

export function prepareDerived(c: Ctx, entity: StoredEntity, filters: Filter[], fields: StoredField[], now: Date, titleSearch?: Sql): Sql & { params: string[]; values?: DerivedValues; revision?: string } {
  if (!fields.length) return { sql: '1', params: [] };
  const rollups = new Set(entity.fields.filter(f => f.type === 'rollup').map(f => f.key));
  const rest = filters.map(f => candidateFilter(f, rollups)).filter((f): f is Filter => !!f);
  const where = rest.length ? compileFilter({ and: rest }, filterCtx(c, entity, now)) : { sql: '1', params: [] };
  const rows = expressionQuery(c.db, c.budget, () => c.db.prepare(`SELECT r.* FROM record r
    WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')} AND ${where.sql} AND ${titleSearch?.sql ?? '1'} LIMIT ?`)
    .all({ me: c.actor.personId, role: c.role }, c.appId, entity.id, ...where.params as string[], ...(titleSearch?.params ?? []) as string[], c.budget.limit(DERIVED_QUERY_LIMIT))) as Row[];
  c.budget.consume(rows.length);
  if (rows.length > DERIVED_QUERY_LIMIT) throw new BoglyaError('DERIVED_QUERY_LIMIT_EXCEEDED',
    `Too many items to filter or sort by ${fields[0]!.label}; narrow the view.`, { field: fields[0]!.key, label: fields[0]!.label, limit: DERIVED_QUERY_LIMIT });
  // Presentation of unrelated Fields could traverse dependencies outside this query; evaluate only the needed Rollups.
  const records: RecordOut[] = rows.map(r => ({ id: r.id, entity: entity.key, visibility: r.visibility,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at, values: {}, flags: { grandfathered: [] } }));
  addRollups(c, rows, records, now, fields.map(f => f.key));
  c.budget.check();
  return { sql: rows.length ? `r.id IN (${rows.map(() => '?').join(', ')})` : '0', params: rows.map(r => r.id),
    values: new Map(records.map(r => [r.id, r.values])), revision: readerRevision(c, rows, records) };
}

/**
 * What this reader's derived page depends on: the candidates (stored data via updatedAt) and their Rollup values, which
 * already fold in every visible dependency. Bounded by the candidate limit; an invisible Private child changes neither.
 */
function readerRevision(c: Ctx, rows: Row[], records: RecordOut[]): string {
  const access = c.db.prepare('SELECT rowid, role, since_seq, until_seq FROM history_access WHERE app_id = ? AND person_id = ? ORDER BY rowid DESC LIMIT 1').get(c.appId, c.actor.personId);
  return createHash('sha256').update(JSON.stringify([c.actor.personId, c.role, access,
    rows.map(r => [r.id, r.updated_at, r.visibility]), records.map(r => r.values)])).digest('base64url');
}
