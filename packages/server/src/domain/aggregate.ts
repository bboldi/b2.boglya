// One aggregate over the visible Records of an Entity, whole or grouped (README.md §5.1 rules 5–8): what records_query
// answers with `aggregate`, and what the metric, chart and heatmap Blocks show.
import {
  combineValues, decimalOrder, localDay, periodStart, queryIssues, toOutput,
  type EvalValue, type Filter, type QueryAggregate, type StoredEntity, type StoredField,
} from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { BoglyaError, validation } from '../errors.ts';
import type { Actor } from './policy.ts';
import { visibleSql } from './policy.ts';
import { compileFilter, fieldSql, filterCtx, type Sql } from './query.ts';
import { entityByKey, load, resolveRelation, type Ctx } from './records.ts';
import { AGGREGATE_LIMITS, EvaluationBudget } from './evaluationBudget.ts';
import { expressionQuery } from '../db/expressions.ts';
import { readSnapshot } from '../db/tx.ts';
import { derivedFields, prepareDerived } from './derived-query.ts';
import type { TitleSearch } from './title-search.ts';
export { AGGREGATE_LIMITS, EVALUATION_LIMITS } from './evaluationBudget.ts';

export type Bucket = 'day' | 'week' | 'month' | 'year';
export type GroupBy = { field: string; bucket?: Bucket };
/** One group: its key (an option key, true or false, a person or Record id, or the first day of a bucket; null for empty), a label, the value and how many Records it holds. */
export type Group = { key: string | boolean | null; label: string; value: EvalValue | null; records: number };
export type Aggregated = { value: EvalValue | null; records: number } | { groups: Group[]; truncated: boolean; omitted?: number };

const NUMERIC = new Set(['number', 'decimal']), DATED = new Set(['date', 'dateTime']);
const GROUPABLE = new Set(['choice', 'boolean', 'person', 'relation', 'date', 'dateTime']);
const valueType = (f: StoredField) => f.type === 'computed' || f.type === 'rollup' ? f.resultType : f.type;

const raw = (f: StoredField, c: Ctx, entity: StoredEntity, now: Date) => {
  if (f.type === 'computed' || f.type === 'rollup') return fieldSql(f, filterCtx(c, entity, now));
  fieldSql(f);
  return `json_extract(r.data, '$."${f.id}"')`;
};

/** Checks an aggregate and its grouping against the Entity, with the messages an Agent can act on. */
function checked(entity: StoredEntity, value: QueryAggregate, groupBy?: GroupBy): { field?: StoredField; group?: StoredField } {
  if (!value || typeof value !== 'object' || !['count', 'sum', 'avg', 'min', 'max'].includes(value.agg))
    throw validation('aggregate must be {"agg": "count"} or {"agg": "sum" | "avg" | "min" | "max", "field": key}');
  let field: StoredField | undefined;
  if (value.agg === 'count') { if (value.field !== undefined) throw validation('aggregate: "count" takes no field; it counts Records'); }
  else {
    field = entity.fields.find((f) => f.key === value.field);
    if (!field) throw validation(`aggregate: "${value.field}" is not a Field of "${entity.key}"`);
    const ok = NUMERIC.has(valueType(field)) || ((value.agg === 'min' || value.agg === 'max') && DATED.has(valueType(field)));
    if (!ok) throw validation(`aggregate: "${value.agg}" needs a number or decimal Field${value.agg === 'min' || value.agg === 'max' ? ', or a date or dateTime one' : ''}; "${field.key}" is a ${field.type} Field`);
  }
  if (!groupBy) return { field };
  const group = entity.fields.find((f) => f.key === groupBy.field);
  if (!group || !(GROUPABLE.has(group.type) || group.type === 'computed' || group.type === 'rollup')) throw validation(`groupBy: "${groupBy.field}" must be a choice, boolean, person, relation, date or dateTime Field, or a Computed or Rollup Field of "${entity.key}"`);
  if (DATED.has(valueType(group)) !== (groupBy.bucket !== undefined))
    throw validation(DATED.has(valueType(group)) ? `groupBy: grouping by the ${valueType(group)} Field "${group.key}" needs a "bucket": day, week, month or year` : 'groupBy: bucket is only allowed on date and dateTime Fields');
  if (groupBy.bucket !== undefined && !['day', 'week', 'month', 'year'].includes(groupBy.bucket)) throw validation('groupBy: bucket must be day, week, month or year');
  return { field, group };
}

const bucketOf = (day: string, bucket: Bucket) => bucket === 'year' ? `${day.slice(0, 4)}-01-01` : periodStart(day, bucket === 'day' ? 'day' : bucket);

/**
 * The aggregate over the live Records of `entity` the reader may see (visibleSql) that match `bound` (a Spec filter with its
 * variables bound) and `filter` (literal values only, as records_query takes). Empty-set rules as README.md §6.3 rule 6.
 * Groups are in a fixed order: options in Spec order, yes before no, people and Records by label, buckets by time; the
 * empty group last. More than 100 groups: the first 100 in that order, the latest 100 for buckets, and `truncated`.
 */
export function aggregateOf(c: Ctx, entity: StoredEntity, value: QueryAggregate, opts: { bound?: Filter; filter?: Filter; groupBy?: GroupBy; now?: Date; maxGroups?: number; fillTime?: boolean; countField?: string; titleSearch?: TitleSearch } = {}): Aggregated {
  // Table column counts exclude empty values; records_query and number Blocks still count Records.
  const { field, group } = checked(entity, value?.agg === 'count' && opts.countField ? { agg: 'sum', field: opts.countField } : value, opts.groupBy), now = opts.now ?? c.now;
  c.now = now;
  const filters = [opts.bound, opts.filter].filter((f): f is Filter => !!f);
  const search = opts.titleSearch?.(now);
  const prepared = prepareDerived(c, entity, filters, derivedFields(entity, filters, [field?.key, group?.key]), now, search);
  const fctx = filterCtx(c, entity, now);
  const parts = [opts.bound && compileFilter(opts.bound, fctx), opts.filter && compileFilter(opts.filter, fctx), search].filter((q): q is Sql => !!q);
  const where: Sql = parts.length ? { sql: parts.map((q) => q.sql).join(' AND '), params: parts.flatMap((q) => q.params) } : { sql: '1', params: [] };
  const columns = [field ? `${raw(field, c, entity, now)} AS v` : 'NULL AS v', group ? `${raw(group, c, entity, now)} AS g` : 'NULL AS g'].join(', ');
  const rows = expressionQuery(c.db, c.budget, () => c.db.prepare(`SELECT ${columns} FROM record r WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')} AND ${prepared.sql} AND ${where.sql} LIMIT ?`)
    .all({ me: c.actor.personId, role: c.role }, c.appId, entity.id, ...prepared.params, ...(where.params as string[]), c.budget.limit(AGGREGATE_LIMITS.records)), prepared.values) as { v: unknown; g: unknown }[];
  c.budget.consume(rows.length);
  // A decimal result is shown at its Field's scale, like a stored value ("7.50"); an average keeps any further places it has.
  const combine = (vs: unknown[]): EvalValue | null => {
    if (value.agg === 'count') return field ? vs.filter(v => v !== null && v !== undefined).length : vs.length;
    const type = valueType(field!);
    const v = combineValues(value.agg, type as 'number' | 'decimal' | 'date' | 'dateTime', vs, c.tz);
    return v === undefined ? null : type === 'decimal' && typeof v === 'string' ? toOutput({ id: field!.id, key: field!.key, label: field!.label, type: 'decimal', scale: 'scale' in field! ? field!.scale : undefined }, v) as string : v;
  };
  if (!group) {
    const result = { value: combine(rows.map((r) => r.v)), records: rows.length };
    c.budget.check();
    return result;
  }

  const by = new Map<string, { key: string | boolean | null; values: unknown[] }>();
  const keyOf = (g: unknown): string | boolean | null => {
    if (g === null || g === undefined || g === '') return null;
    if (valueType(group) === 'boolean') return g === true || g === 1;
    if (group.type === 'choice') return group.options.find((o) => o.id === g)?.key ?? null;
    if (group.type === 'relation') { const r = typeof g === 'string' ? resolveRelation(c, group, g) : undefined; return r && 'id' in r ? r.id : null; }
    if (valueType(group) === 'date' || valueType(group) === 'dateTime') {
      if (typeof g !== 'string') return null;
      return bucketOf(valueType(group) === 'date' ? g : localDay(g, c.tz), opts.groupBy!.bucket!);
    }
    return typeof g === 'string' || typeof g === 'number' ? String(g) : null;
  };
  for (const r of rows) {
    const key = keyOf(r.g), id = JSON.stringify(key);
    if (!by.has(id)) by.set(id, { key, values: [] });
    by.get(id)!.values.push(r.v);
  }
  const labels = labelsOf(c, group, [...by.values()].map((x) => x.key).filter((k): k is string => typeof k === 'string'));
  let groups: Group[] = [...by.values()].map(({ key, values }) => ({ key, label: key === null ? '' : typeof key === 'boolean' ? (key ? 'Yes' : 'No') : labels.get(key) ?? key, value: combine(values), records: values.length }));
  const rank = (g: Group): [number, string] => {
    if (g.key === null) return [Number.MAX_SAFE_INTEGER, ''];
    if (group.type === 'choice') return [group.options.findIndex((o) => o.key === g.key), ''];
    if (valueType(group) === 'boolean') return [g.key === true ? 0 : 1, ''];
    if (DATED.has(valueType(group))) return [0, String(g.key)];
    if (valueType(group) === 'number') return [Number(g.key), ''];
    if (valueType(group) === 'decimal') return [0, decimalOrder(g.key) ?? ''];
    return [0, g.label.toLocaleLowerCase()];
  };
  groups.sort((a, b) => { const [x, s] = rank(a), [y, t] = rank(b); return x - y || (s < t ? -1 : s > t ? 1 : 0); });
  const max = opts.maxGroups ?? AGGREGATE_LIMITS.groups;
  let omitted = 0;
  if (opts.fillTime && opts.groupBy?.bucket) {
    const dated = groups.filter(g => typeof g.key === 'string'), empty = groups.filter(g => g.key === null);
    const first = dated[0]?.key as string | undefined, last = dated.at(-1)?.key as string | undefined, bucket = opts.groupBy.bucket;
    if (first && last) {
      const index = (day: string) => bucket === 'year' ? Number(day.slice(0, 4)) : bucket === 'month' ? Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 : Math.floor(Date.parse(`${day}T00:00:00Z`) / (bucket === 'week' ? 7 : 1) / 86400000);
      const length = index(last) - index(first) + 1, found = new Map(dated.map(g => [g.key, g]));
      const filled: Group[] = [];
      let day = last;
      for (let n = 0; n < Math.min(length, max); n++) {
        filled.unshift(found.get(day) ?? { key: day, label: day, value: value.agg === 'count' ? 0 : value.agg === 'sum' ? combine([]) : null, records: 0 });
        const previous = new Date(`${day}T00:00:00Z`);
        if (bucket === 'year') previous.setUTCFullYear(previous.getUTCFullYear() - 1);
        else if (bucket === 'month') previous.setUTCMonth(previous.getUTCMonth() - 1);
        else previous.setUTCDate(previous.getUTCDate() - (bucket === 'week' ? 7 : 1));
        day = previous.toISOString().slice(0, 10);
      }
      omitted = Math.max(0, length - max);
      groups = [...filled, ...empty];
    }
  }
  omitted += Math.max(0, groups.length - max);
  const truncated = omitted > 0;
  if (truncated) groups = DATED.has(valueType(group)) ? groups.filter((g) => g.key !== null).slice(-max) : groups.slice(0, max);
  c.budget.check();
  return { groups, truncated, ...(omitted && { omitted }) };
}

/** Labels of group keys: option labels, people's names, Record titles (only of Records the reader may see); a bucket is its own label. */
function labelsOf(c: Ctx, f: StoredField, keys: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (f.type === 'choice') for (const o of f.options) out.set(o.key, o.label);
  if (f.type === 'person' && keys.length) {
    const rows = c.db.prepare(`SELECT id, name FROM "user" WHERE id IN (${keys.map(() => '?').join(', ')})`).all(...keys) as { id: string; name: string }[];
    for (const r of rows) out.set(r.id, r.name);
  }
  if (f.type === 'relation') for (const k of keys) { const r = resolveRelation(c, f, k); if (r && 'title' in r) out.set(k, r.title); }
  return out;
}

/** records_query with `aggregate`: the same filter rules as a page of Records, answered with one aggregate instead. */
export function aggregateRecords(db: Database, actor: Actor, appId: string, input: { entity: string; filter?: Filter; aggregate: QueryAggregate; groupBy?: GroupBy; asOf?: string }, budget = new EvaluationBudget()): Aggregated & { asOf: string } {
  return readSnapshot(db, () => aggregateInSnapshot(db, actor, appId, input, budget));
}

function aggregateInSnapshot(db: Database, actor: Actor, appId: string, input: { entity: string; filter?: Filter; aggregate: QueryAggregate; groupBy?: GroupBy; asOf?: string }, budget: EvaluationBudget): Aggregated & { asOf: string } {
  const c = load(db, actor, appId, budget), entity = entityByKey(c, input.entity);
  if ('fields' in input && input.fields !== undefined) throw validation('fields cannot be used with aggregate');
  const issues = queryIssues(entity, { filter: input.filter });
  if (issues.length) throw new BoglyaError('VALIDATION_ERROR', issues.map((i) => `${i.path}: ${i.message}`).join('; '), { issues });
  const now = input.asOf !== undefined ? new Date(input.asOf) : new Date();
  if (Number.isNaN(now.getTime())) throw validation('asOf must be an ISO instant');
  return { ...aggregateOf(c, entity, input.aggregate, { filter: input.filter, groupBy: input.groupBy, now }), asOf: now.toISOString() };
}
