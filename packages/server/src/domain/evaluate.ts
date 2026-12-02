// Server-side evaluation of expressions (README.md §6): the pure evaluator of app-spec for the
// non-aggregate part, and the `agg` and `streak` nodes answered for a whole page of Records with one query each.
import {
  BUDGETS, bindFilter, combineValues, computedValue, evaluateExpression, localDay, periodStart, previousPeriod, streakLength, toOutput, walkExpr,
  type AggExpression, type AggregateSource, type Entity, type EvalContext, type EvalRecord, type EvalValue, type EvalVariable, type Expression,
  type Filter, type PeriodUnit, type Stored, type StoredEntity, type StoredField, type StreakExpression, type VariableType,
} from '@boglya/app-spec';
import { validation } from '../errors.ts';
import { visibleSql } from './policy.ts';
import { compileFilter, fieldSql, filterCtx, type Sql } from './query.ts';
import { present, resolveIn, resolveRelation, type Ctx, type RecordOut, type Row } from './records.ts';
import { isDay, nextDay } from './relativeDates.ts';
import { expressionQuery } from '../db/expressions.ts';
import { sameRecordContext } from './assertions.ts';

/** View Variables by name; `orEmpty` is copied from an `option` variable's declaration (README.md §4 rule 3). */
export type Variables = Record<string, EvalVariable>;
/** Everything an evaluation shares: the reader, the clock and the View Variables. */
export type Env = { c: Ctx; now: Date; variables?: Variables };

export const todayIn = (tz: string, now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
const baseContext = (env: Env): EvalContext =>
  ({ timezone: env.c.tz, today: todayIn(env.c.tz, env.now), now: env.now.toISOString(), me: env.c.actor.personId, variables: env.variables, settings: env.c.spec.settings, appValues: env.c.appValues, check: () => env.c.budget.check() });

/**
 * A Record as expressions read it: values by Field key in the form Agents see (a decimal as its string, a choice as
 * its option key, a Relation as the id of its target). A Relation whose target is in Trash or hidden from the
 * reader, and a removed option, read as empty.
 */
export function evalRecord(c: Ctx, entity: StoredEntity, row: Row, keys?: ReadonlySet<string>): EvalRecord {
  const data = JSON.parse(row.data) as Record<string, Stored>, values: Record<string, EvalValue> = {};
  for (const f of entity.fields) {
    if (keys && !keys.has(f.key)) continue;
    const s = data[f.id];
    if (s === undefined || f.type === 'file' || f.type === 'computed' || f.type === 'rollup') continue;
    if (f.type === 'relation') {
      const r = typeof s === 'string' ? resolveRelation(c, f, s) : undefined;
      if (r && 'id' in r) values[f.key] = r.id;
      continue;
    }
    const out = toOutput(f, s);
    if (Array.isArray(out)) values[f.key] = out.filter((x): x is string => typeof x === 'string');
    else if (typeof out === 'string' || typeof out === 'number' || typeof out === 'boolean') values[f.key] = out;
  }
  return { id: row.id, values };
}

/** Replaces every {"this": key} value by the server-internal {"thisRef": key}, which the query engine compares in SQL. */
function markThis(f: Filter): Filter {
  if ('and' in f) return { and: f.and.map(markThis) };
  if ('or' in f) return { or: f.or.map(markThis) };
  if ('not' in f) return { not: markThis(f.not) };
  const v = f.value;
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'this' in v ? { ...f, value: { thisRef: v.this } as never } : f;
}

/** An `agg` or `streak` node: each is answered for a whole page of Records at once. */
export type AggNode = AggExpression | StreakExpression;

/**
 * The `agg` and `streak` nodes of the given expressions, for one batch each. With `deep`, also those of the Rollup and
 * Computed Fields of `entity` the expressions read.
 */
export function aggregatesOf(exprs: Expression[], entity: Entity, deep: boolean): AggNode[] {
  const out: AggNode[] = [], seen = new Set<string>();
  const visit = (e: Expression) => walkExpr(e, (n) => {
    if ('streak' in n || 'agg' in n) { out.push(n); return; }
    if (!deep || !('field' in n) || seen.has(n.field)) return;
    seen.add(n.field);
    const f = entity.fields.find((x) => x.key === n.field);
    if (f && (f.type === 'rollup' || f.type === 'computed')) visit(f.expression);
  });
  exprs.forEach(visit);
  return out;
}

/** The stored value of a Field as JSON holds it (a decimal as its string, a dateTime as written), for values that are combined in JS. */
const rawSql = (f: StoredField, env: Env, entity: StoredEntity) => {
  if (f.type === 'computed') return fieldSql(f, filterCtx(env.c, entity, env.now));
  fieldSql(f);
  return `json_extract(r.data, '$."${f.id}"')`;
};

/**
 * The Records of `from` that point through `via` to one of the Records `ids` of `outer` and match `where`, as SQL: the
 * part after SELECT … FROM. Only Records the reader may see, with the rule records_query applies (visibleSql); never
 * Records in Trash. A `{"this": key}` in `where` is compared with the page's Record in SQL.
 */
function children(env: Env, outer: StoredEntity, from: StoredEntity, via: StoredField, where: Filter | undefined, ids: string[]): Sql {
  const { c } = env;
  const fctx = {
    ...filterCtx(c, from, env.now),
    thisSql: (key: string, decimal?: boolean) => {
      if (key === '$id') return 'p.id';
      const f = outer.fields.find((x) => x.key === key);
      if (!f) return undefined;
      const x = fieldSql(f, filterCtx(c, outer, env.now)).replaceAll('r.', 'p.');
      return decimal ? `decimal_order(${x})` : f.type === 'number' || f.type === 'decimal' ? `CAST(${x} AS REAL)` : x;
    },
  };
  const bound = where ? bindFilter(markThis(where), baseContext(env)) : undefined;
  const w = bound ? compileFilter(bound as Filter, fctx) : { sql: '1', params: [] };
  return {
    sql: `record p JOIN record r ON r.app_id = p.app_id AND ${fieldSql(via)} = p.id
    WHERE p.app_id = ? AND p.id IN (${ids.map(() => '?').join(', ')}) AND r.entity_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')} AND ${w.sql}`,
    params: [c.appId, ...ids, from.id, ...w.params],
  };
}
const run = (env: Env, select: string, from: Sql) => {
  const rows = expressionQuery(env.c.db, env.c.budget, () => env.c.db.prepare(`SELECT ${select} FROM ${from.sql} LIMIT ?`)
    .all({ me: env.c.actor.personId, role: env.c.role }, ...(from.params as string[]), env.c.budget.limit())) as Record<string, unknown>[];
  env.c.budget.consume(rows.length);
  return rows;
};

/**
 * One `agg` for a page: its value for each of the Records `ids` of `outer`. `count` groups a bounded scan; `sum`, `avg`,
 * `min` and `max` read the matching values in one query and combine them exactly (combineValues). An aggregated Rollup
 * Field of `from` is first computed for those Records, which is how chains work (README.md §6.3 rule 4).
 */
function aggFor(env: Env, outer: StoredEntity, node: AggExpression, ids: string[]): Map<string, EvalValue> {
  const out = new Map<string, EvalValue>();
  const from = env.c.spec.entities.find((e) => e.key === node.from), via = from?.fields.find((f) => f.key === node.via);
  if (!from || via?.type !== 'relation' || !ids.length) return out;
  const set = children(env, outer, from, via, node.where, ids);
  if (node.agg === 'count') {
    const rows = expressionQuery(env.c.db, env.c.budget, () => env.c.db.prepare(`SELECT id, count(*) AS n FROM (SELECT p.id AS id FROM ${set.sql} LIMIT ?) GROUP BY id`)
      .all({ me: env.c.actor.personId, role: env.c.role }, ...(set.params as string[]), env.c.budget.limit())) as { id: string; n: number }[];
    env.c.budget.consume(rows.reduce((n, r) => n + r.n, 0));
    for (const r of rows) out.set(r.id, r.n);
    return out;
  }
  const field = from.fields.find((f) => f.key === node.field);
  if (!field) return out;
  const values = new Map<string, unknown[]>(ids.map((id) => [id, []]));
  let type: 'number' | 'decimal' | 'date' | 'dateTime' | undefined = field.type === 'number' || field.type === 'decimal' || field.type === 'date' || field.type === 'dateTime' ? field.type : undefined;
  if (field.type === 'computed') type = field.resultType === 'boolean' || field.resultType === 'text' ? undefined : field.resultType;
  if (field.type === 'rollup') {
    type = field.resultType === 'boolean' ? undefined : field.resultType;
    const rows = run(env, 'p.id AS parent, r.*', set) as (Row & { parent: string })[];
    const recs = present(env.c, rows, env.now, [field.key]);
    rows.forEach((r, i) => values.get(r.parent)!.push(recs[i]!.values[field.key]));
  } else {
    for (const r of run(env, `p.id AS id, ${rawSql(field, env, from)} AS v`, set)) values.get(r.id as string)!.push(r.v);
  }
  if (!type) return out;
  for (const [id, vs] of values) { const v = combineValues(node.agg, type, vs, env.c.tz); if (v !== undefined) out.set(id, v); }
  return out;
}

/**
 * One `streak` for a page: for each of the Records `ids` of `outer`, the number of consecutive periods with at least
 * `atLeast` matching Records (streakLength). One query reads the days of the matching Records within the look-back.
 */
function streakFor(env: Env, outer: StoredEntity, node: StreakExpression, ids: string[]): Map<string, number> {
  const out = new Map<string, number>(), s = node.streak, { c } = env;
  const from = c.spec.entities.find((e) => e.key === s.from), via = from?.fields.find((f) => f.key === s.via), date = from?.fields.find((f) => f.key === s.dateField);
  if (!from || via?.type !== 'relation' || !date || (date.type !== 'date' && date.type !== 'dateTime') || !ids.length) return out;
  const today = todayIn(c.tz, env.now);
  let first = periodStart(today, s.period);
  for (let i = 1; i < BUDGETS.streakLookBack; i++) first = previousPeriod(first, s.period);
  const set = children(env, outer, from, via, s.where, ids), x = rawSql(date, env, from);
  const window = compileFilter({ field: date.key, op: 'eq', value: { range: { start: first, end: nextDay(today) } } as never }, filterCtx(c, from, env.now));
  const counts = new Map<string, Map<string, number>>(ids.map((id) => [id, new Map()]));
  const rows = run(env, `p.id AS id, ${x} AS d`, { sql: `${set.sql} AND ${window.sql}`, params: [...set.params, ...window.params] });
  for (const r of rows) {
    if (typeof r.d !== 'string') continue;
    const day = date.type === 'date' ? r.d : localDay(r.d, c.tz);
    if (day < first || day > today) continue;
    const by = counts.get(r.id as string)!;
    by.set(day, (by.get(day) ?? 0) + 1);
  }
  for (const [id, by] of counts) out.set(id, streakLength([...by].map(([period, count]) => ({ period, count })), { today, period: s.period, atLeast: s.atLeast }));
  return out;
}

/** Answers the `agg` and `streak` nodes of a page from batched queries; a node that was not batched is a programming error. */
export function aggregateSource(env: Env, outer: StoredEntity, nodes: AggNode[], ids: string[]): AggregateSource {
  const done = new Map<AggNode, Map<string, EvalValue>>();
  for (const n of new Set(nodes)) {
    env.c.budget.check();
    done.set(n, 'streak' in n ? streakFor(env, outer, n, ids) : aggFor(env, outer, n, ids));
  }
  env.c.budget.check();
  const answer = (node: AggNode, ctx: EvalContext) => {
    const byRecord = done.get(node);
    if (!byRecord) throw new Error('aggregate was not prepared for this page');
    return byRecord.get(ctx.record?.id ?? '');
  };
  return {
    // count and sum of nothing are 0; avg, min and max of nothing are empty (README.md §6.3 rule 6).
    aggregate(node, ctx) { return answer(node, ctx) ?? (node.agg === 'count' ? 0 : node.agg === 'sum' ? (sumType(env, node) === 'decimal' ? '0' : 0) : undefined); },
    streak(node, ctx) { return (answer(node, ctx) as number | undefined) ?? 0; },
  };
}
const sumType = (env: Env, node: AggExpression) => {
  const f = env.c.spec.entities.find((e) => e.key === node.from)?.fields.find((x) => x.key === node.field);
  return f?.type === 'rollup' || f?.type === 'computed' ? f.resultType : f?.type;
};

/** The evaluation context of one Record of a page. */
export const rowContext = (env: Env, entity: StoredEntity, record: EvalRecord, aggregates: AggregateSource): EvalContext =>
  ({ ...baseContext(env), entity, record, aggregates });
/** The evaluation context of an expression with no Record in scope (a Block's own visibleWhen and emphasis). */
export const blockContext = (env: Env): EvalContext => baseContext(env);

const scaled = (v: EvalValue, scale: number): EvalValue => {
  if (typeof v !== 'string' && typeof v !== 'number') return v;
  const [i, f = ''] = String(v).split('.');
  return scale || f ? `${i}.${f.padEnd(scale, '0')}` : i!;
};

/**
 * Adds the Rollup Fields of the Records to `recs` (same order as `rows`), like Computed Fields: read-only
 * values next to the stored ones. Each aggregate is one grouped query per page of at most 50 Records. An empty
 * result is left out, as an empty stored Field is.
 */
export function addRollups(c: Ctx, rows: Row[], recs: RecordOut[], now: Date, keys?: readonly string[]): void {
  if (!rows.length) return;
  const env: Env = { c, now };
  for (const entity of c.spec.entities) {
    const computed = entity.fields.filter(f => f.type === 'computed').filter(f => keys === undefined || keys.includes(f.key));
    if (computed.length) rows.forEach((row, i) => {
      if (row.entity_id !== entity.id) return;
      const ctx = sameRecordContext(c, entity, JSON.parse(row.data), now);
      for (const f of computed) {
        const value = computedValue(f, ctx);
        if (value !== undefined) recs[i]!.values[f.key] = value;
      }
    });
    const fields = entity.fields.filter((f) => f.type === 'rollup').filter(f => keys === undefined || keys.includes(f.key));
    if (!fields.length) continue;
    const at = rows.map((r, i) => (r.entity_id === entity.id ? i : -1)).filter((i) => i >= 0);
    if (!at.length) continue;
    const nodes = aggregatesOf(fields.map((f) => f.expression), entity, true);
    // Expand only same-Record dependencies; aggregate source Fields belong to their child Entity.
    const dependencies = new Set<string>();
    const visit = (expr: Expression) => walkExpr(expr, node => {
      if ('agg' in node || 'streak' in node || !('field' in node) || dependencies.has(node.field)) return;
      dependencies.add(node.field);
      const field = entity.fields.find(f => f.key === node.field);
      if (field?.type === 'computed' || field?.type === 'rollup') visit(field.expression);
    });
    fields.forEach(f => visit(f.expression));
    for (let k = 0; k < at.length; k += BUDGETS.rowsPerPageWithAggregates) {
      const page = at.slice(k, k + BUDGETS.rowsPerPageWithAggregates);
      const source = aggregateSource(env, entity, nodes, page.map((i) => rows[i]!.id));
      for (const i of page) {
        const ctx = rowContext(env, entity, evalRecord(c, entity, rows[i]!, dependencies), source);
        for (const f of fields) {
          const v = evaluateExpression(f.expression, ctx);
          if (v !== undefined) recs[i]!.values[f.key] = f.resultType === 'decimal' ? scaled(v, f.scale ?? 2) : v;
        }
      }
    }
  }
}

// ---- View Variables and Action context ----

export type Declared = { name: string; type: VariableType; entity?: string; field?: string; unit?: PeriodUnit };
const HINT: Record<VariableType, string> = {
  day: 'a day written YYYY-MM-DD, for example "2026-11-12"',
  period: 'a range of days {"start": "YYYY-MM-DD", "end": "YYYY-MM-DD"} with the end day excluded',
  person: 'the id of an App Member',
  option: 'an option key',
  record: 'a Record id',
  text: 'text of at most 200 characters',
};
const show = (v: unknown) => { const s = JSON.stringify(v) ?? String(v); return s.length > 60 ? `${s.slice(0, 60)}…` : s; };

/**
 * Checks the values a caller supplies for View Variables (a Block's View, or the `needs` of an Action) against their
 * declared types. `what` names the thing in messages. With `required`, every declared variable must have a value;
 * otherwise a missing one stays unset. A name that is not declared is an error, so a typing mistake is never silent.
 */
export function readVariables(c: Ctx, declared: Declared[], input: unknown, what: string, required: boolean): Variables {
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) throw validation(`${what}: the values must be an object keyed by variable name`);
  const given = (input ?? {}) as Record<string, unknown>, out: Variables = {};
  const names = declared.map((d) => `"${d.name}" (${d.type})`).join(', ') || 'none';
  for (const k of Object.keys(given)) if (!declared.some((d) => d.name === k)) throw validation(`${what} has no variable "${k}". It takes: ${names}`);
  for (const d of declared) {
    const v = given[d.name], bad = (why: string) => validation(`${what}: "${d.name}" must be ${HINT[d.type]}. ${why}`);
    const meta = { type: d.type, ...(d.type === 'period' && d.unit && { unit: d.unit }) };
    if (v === undefined || v === null || v === '') {
      if (required) throw validation(`${what} needs a value for "${d.name}": ${HINT[d.type]}. It takes: ${names}`);
      out[d.name] = meta;
      continue;
    }
    const entity = d.entity === undefined ? undefined : c.spec.entities.find((e) => e.key === d.entity);
    switch (d.type) {
      case 'day': if (!isDay(v)) throw bad(`Got ${show(v)}`); break;
      case 'period': {
        const r = v as { start?: unknown; end?: unknown };
        if (typeof v !== 'object' || Array.isArray(v) || !isDay(r.start) || !isDay(r.end) || !(r.start < r.end)) throw bad(`Got ${show(v)}`);
        out[d.name] = { ...meta, value: { start: r.start, end: r.end } };
        continue;
      }
      case 'person': if (typeof v !== 'string' || !c.members.has(v)) throw bad(`${show(v)} is not a member of this App`); break;
      case 'option': {
        const f = entity?.fields.find((x) => x.key === d.field), keys = f && 'options' in f ? f.options.map((o) => o.key) : [];
        if (typeof v !== 'string' || !keys.includes(v)) throw bad(`${show(v)} is not an option of "${d.entity}.${d.field}" (${keys.join(', ')})`);
        break;
      }
      case 'record': {
        // One message for missing, trashed, wrong-Entity and unreadable Records: reveals nothing.
        const r = typeof v === 'string' && entity ? resolveIn(c, entity.id, v) : undefined;
        if (!r || !('id' in r)) throw bad(`${show(v)} is not a Record of "${d.entity}" you can see`);
        break;
      }
      case 'text': if (typeof v !== 'string' || [...v].length > 200) throw bad(`Got ${show(v)}`); break;
    }
    out[d.name] = { ...meta, value: v as EvalValue };
  }
  return out;
}
