// What the Runtime needs to render one Block of a View (docs/app-spec-server.md): the Block's page of
// Records, and for every row the state of its Controls and its conditional presentation, evaluated for the reader.
import {
  bindFilter, blocksOf, boundField, conditionsOf, eventsOf, evaluateExpression, fieldDisplay, isControl, isDataBlock, linkOf, PeriodRangeError, periodRange, periodStart, previousPeriodRange, queryIssues, refKey, rowExprs, swipeItemsOf, viewsOf, walkExpr,
  type Block, type Control, type DataBlock, type Emphasis, type EmphasisValue, type EvalContext,
  type EvalValue, type Expression, type FieldRef, type Filter, type NumberDisplay, type PeriodRange, type QueryAggregate, type RowPart, type Sort, type StoredEntity, type TableTotal, type View, type ViewVariable,
} from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { readSnapshot } from '../db/tx.ts';
import { BoglyaError, notFound, validation } from '../errors.ts';
import { mayRun } from './actions.ts';
import { aggregateOf, type Group } from './aggregate.ts';
import { calendarAllDay, calendarDays, calendarWindow, type CalendarInput } from './calendar.ts';
import { EvaluationBudget } from './evaluationBudget.ts';
import { aggregateSource, aggregatesOf, blockContext, evalRecord, readVariables, rowContext, todayIn, type AggNode, type Env, type Variables } from './evaluate.ts';
import { createContext, selectFirst, visibleSelections } from './create-context.ts';
import { can, canEditRecord, type Actor } from './policy.ts';
import { queryPage, type QueryInput } from './query.ts';
import { load, present, visibleRow, type Ctx, type RecordOut, type Row } from './records.ts';
import { readTitleSearch, titleSearch } from './title-search.ts';

export type BlockInput = {
  /** Key of the View (a default View's Key is its Entity's Key). */
  view: string;
  /** JSON Pointer of the Block inside its View: "/blocks/1", or "/blocks/1/blocks/0" inside a section. */
  block: string;
  /** Values of the View's variables by name; one that is left out starts as README.md §4 says. */
  variables?: unknown;
  /** A further filter the person set, with literal values, ANDed with the Block's own. Same rules as records_query. */
  filter?: Filter;
  /** The person's own order, in place of the Block's `sort`. Only for a Block with `refine: true`. */
  sort?: Sort;
  /** Field Keys whose top-level `eq` condition of the Block's own filter the person turned off. Only for a Block with `refine: true`. */
  drop?: string[];
  /** Literal, accent- and case-insensitive title substring. Only for a refinable Block. */
  search?: string;
  calendar?: CalendarInput;
  /** Page just this board column; null includes missing and removed-option values. Summaries still cover the whole board. */
  board?: { column: string | null };
  cursor?: string; limit?: number; asOf?: string;
};

/** A row part, a Field reference or a Block as shown now. `state` and `target` only for a Control that has them. */
export type Shown = { visible: boolean; emphasis: EmphasisValue; labels?: string[]; state?: EvalValue | null; target?: EvalValue | null };
export type RowOut = {
  allDay?: boolean;
  id: string;
  /** Whether this person may change this Record (a Control bound to a Field is read-only otherwise). */
  editable: boolean;
  emphasis: EmphasisValue;
  labels?: string[];
  leading?: Shown; supporting?: Shown[]; trailing?: Shown;
  /** Only the Field references of `fields` that carry visibleWhen or emphasis, by Field key. */
  fields?: Record<string, Shown>;
};
export type BlockOut = {
  seq: number; asOf: string;
  /** The variable values the evaluation used, by name; null when unset. */
  variables: Record<string, EvalValue | PeriodRange | null>;
  block: Shown;
  can: { create: boolean; actions: Record<string, boolean> };
  create?: ReturnType<typeof createContext>;
  records?: RecordOut[]; nextCursor?: string | null; rows?: RowOut[];
  /** A stand-alone Control: the Record it works on (null when it has none or none is selected). */
  control?: { recordId: string | null; editable: boolean; record?: RecordOut };
  /** A metric: the aggregate, and with `compare` the same aggregate under the compare filter. */
  metric?: { value: EvalValue | null; records: number; compare?: { label: string; value: EvalValue | null } };
  /** A chart: the grouped aggregate (aggregate.ts). */
  chart?: { groups: Group[]; truncated: boolean; omitted?: number };
  board?: { groups: Group[] };
  calendar?: { day: string; from: string; to: string; days: { day: string; count: number }[] };
  /** Full-query table totals by Field key, independent of the loaded page. */
  totals?: Record<string, { agg: TableTotal; value: EvalValue | null; records: number; display: NumberDisplay }>;
  /** A heatmap: Records per day from `from` (a Monday) to `to` (today), only days with Records. */
  heatmap?: { from: string; to: string; days: { day: string; count: number }[] };
};

const addDays = (day: string, n: number) => { const [y, m, d] = day.split('-').map(Number), t = new Date(0); t.setUTCFullYear(y!, m! - 1, d! + n); return t.toISOString().slice(0, 10); };

/** The card restriction must agree with aggregateOf's choice grouping, including removed options in Not set. */
function boardFilter(block: Block, entity: StoredEntity | undefined, input: unknown): Filter | undefined {
  if (input === undefined) return undefined;
  if (block.type !== 'board') throw validation('board is only available on a board Block');
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'column') || Object.keys(input).some(key => key !== 'column'))
    throw validation('board must be {"column": a current option Key or null}');
  const column = (input as { column: unknown }).column;
  const field = entity?.fields.find(f => f.key === block.groupBy);
  if (field?.type !== 'choice') throw validation('board groupBy must name a choice Field');
  if (column !== null && (typeof column !== 'string' || !field.options.some(option => option.key === column)))
    throw validation('board.column must be a current groupBy option Key or null for Not set');
  return column === null
    ? { or: [{ field: field.key, op: 'isEmpty' }, { not: { field: field.key, op: 'in', value: field.options.map(option => option.key) } }] }
    : { field: field.key, op: 'eq', value: column };
}
/** The value a View Variable starts with when the caller sends none (README.md §4). */
function startValue(v: ViewVariable, today: string, me: string): EvalValue | PeriodRange | undefined {
  if (v.type === 'day') return v.default === 'yesterday' ? addDays(today, -1) : v.default === 'tomorrow' ? addDays(today, 1) : today;
  if (v.type === 'person') return me;
  if (v.type !== 'period') return undefined;
  return periodRange(today, v.unit);
}

/** Alignment belongs to the View Variable, including when another Block reads it without an offset. */
function offsetVariables(view: View): Set<string> {
  const names = new Set<string>();
  const visit = (filter: Filter | undefined) => {
    for (const { condition: { value } } of conditionsOf(filter))
      if (typeof value === 'object' && value !== null && 'var' in value && value.offset === -1) names.add(value.var.slice(5));
  };
  for (const { block } of blocksOf(view, '')) {
    if ('filter' in block) visit(block.filter);
    if (block.type === 'metric') visit(block.compare?.filter);
    const roots = block.type === 'control' ? controlRoots(block) : isDataBlock(block) ? rowExprs(block, '').map(r => r.expr) : [];
    for (const expr of roots) walkExpr(expr, n => visit(linkOf(n)?.where));
  }
  return names;
}

const emphasisOf = (em: Emphasis | undefined, ctx: EvalContext): EmphasisValue =>
  em === undefined ? 'neutral' : typeof em === 'string' ? em : em.find((r) => evaluateExpression(r.when, ctx) === true)?.use ?? 'neutral';
const labelsOf = (em: Emphasis | undefined, ctx: EvalContext): { labels?: string[] } => {
  const labels = Array.isArray(em) ? em.filter(r => r.label && evaluateExpression(r.when, ctx) === true).map(r => r.label!) : [];
  return labels.length ? { labels } : {};
};
/** visibleWhen: shown only when it is true; false and empty both hide. */
const shown = (o: { visibleWhen?: Expression; emphasis?: Emphasis }, ctx: EvalContext): Shown =>
  ({ visible: o.visibleWhen === undefined || evaluateExpression(o.visibleWhen, ctx) === true, emphasis: emphasisOf(o.emphasis, ctx), ...labelsOf(o.emphasis, ctx) });

function controlShown(c: Control, ctx: EvalContext): Shown {
  const out = shown(c, ctx), bound = boundField(c);
  if (bound !== undefined) out.state = ctx.record?.values[bound] ?? null;
  else if ('state' in c && c.state) out.state = evaluateExpression(c.state, ctx) ?? null;
  if ('target' in c && c.target) out.target = evaluateExpression(c.target, ctx) ?? null;
  return out;
}
const partShown = (p: RowPart, ctx: EvalContext): Shown => (isControl(p) ? controlShown(p, ctx) : typeof p === 'string' ? { visible: true, emphasis: 'neutral' } : shown(p, ctx));

/** Which Actions the Controls and swipe items trigger, and whether this person's role and Agent Grant allow every step of each. */
function permissions(c: Ctx, actor: Actor, entityKey: string, controls: Control[], swipeActions: string[] = []): BlockOut['can'] {
  const entity = c.spec.entities.find((e) => e.key === entityKey);
  const actions: Record<string, boolean> = {};
  for (const key of new Set([...controls.flatMap(ctl => eventsOf(ctl).map(([, key]) => key)), ...swipeActions])) {
    const a = entity?.actions?.find((x) => x.key === key);
    if (a) actions[key] = mayRun(actor, c.role, a);
  }
  return { create: can(actor, 'record.create', c.role), actions };
}

/**
 * The Block's own filter without the conditions the person turned off (README.md §5.2 rule 7). A Key in `drop` must
 * name a stored Field with exactly one top-level condition of the filter, and that condition must be `eq`: anything
 * else the Block declares always applies. This only ever removes a condition of the Spec; which Records the reader
 * may see is decided by `visibleSql` in the query, which no request can change.
 */
function withoutDropped(block: DataBlock, entity: StoredEntity, drop: string[]): Filter | undefined {
  const top: Filter[] = !block.filter ? [] : 'and' in block.filter ? block.filter.and : [block.filter];
  const gone = new Set<Filter>();
  for (const key of new Set(drop)) {
    if (!entity.fields.some((f) => f.key === key)) throw validation(`drop: "${key}" is not a Field of "${entity.key}". Name the Field Key of a condition of this Block's own filter`);
    const own = top.filter((f) => 'field' in f && f.field === key);
    if (own.length !== 1 || !('op' in own[0]!) || own[0]!.op !== 'eq')
      throw validation(`drop: this Block has no single top-level "eq" condition on "${key}" to turn off. Only such a condition of the Block's own filter can be dropped; every other condition always applies`);
    gone.add(own[0]!);
  }
  const rest = top.filter((f) => !gone.has(f));
  return !gone.size ? block.filter : !rest.length ? undefined : rest.length === 1 ? rest[0] : { and: rest };
}

/**
 * Evaluates one Block for the current person. A data Block returns a page of its Records (the Block's filter and
 * sort, with the View Variables bound) and one entry per Record with its row parts. Aggregates are computed once
 * per page, never per row, and a page with per-row aggregates holds at most 50 Records.
 */
export function queryBlock(db: Database, actor: Actor, appId: string, input: BlockInput, budget = new EvaluationBudget()): BlockOut {
  try { return readSnapshot(db, () => blockInSnapshot(db, actor, appId, input, budget)); }
  catch (err) { if (err instanceof PeriodRangeError) throw validation(err.message); throw err; }
}

function blockInSnapshot(db: Database, actor: Actor, appId: string, input: BlockInput, budget: EvaluationBudget): BlockOut {
  const c = load(db, actor, appId, budget);
  budget.check();
  const views = viewsOf(c.spec);
  const view = views.find((v) => v.key === input.view);
  if (!view) throw validation(`"${input.view}" is not a View of this App (Views: ${views.map((v) => v.key).join(', ')})`);
  const block: Block | undefined = blocksOf(view, '').find((b) => b.path === input.block)?.block;
  if (!block) throw validation(`View "${view.key}" has no Block at "${input.block}". Address a Block by its JSON Pointer inside the View, for example "/blocks/0"`);
  const refinable = (block.type === 'list' || block.type === 'cards' || block.type === 'table') && block.refine === true;
  if (input.search !== undefined && !refinable) throw validation('search is only available on a list, cards or table Block with "refine": true');
  const search = readTitleSearch(input.search);
  const columnFilter = boardFilter(block, 'entity' in block ? c.spec.entities.find(e => e.key === block.entity) : undefined, input.board);

  const declared = view.variables ?? [];
  const variables: Variables = readVariables(c, declared,
    visibleSelections(c, view, input.variables), `View "${view.key}"`, false);
  const today = todayIn(c.tz, new Date());
  for (const v of declared) {
    if (variables[v.name]!.value === undefined) variables[v.name]!.value = startValue(v, today, actor.personId);
    if (v.type === 'option' && v.orEmpty) variables[v.name]!.orEmpty = true;
  }
  for (const name of offsetVariables(view)) {
    const v = variables[name]!;
    previousPeriodRange(v.value as PeriodRange, v.unit!);
  }
  selectFirst(c, view, variables, input.variables);
  const used = Object.fromEntries(declared.map((v) => [v.name, variables[v.name]!.value ?? null]));

  if (block.type === 'control') {
    const env: Env = { c, now: new Date(), variables };
    const recordId = block.record === undefined ? undefined : variables[block.record]?.value;
    let row: Row | undefined;
    // The variable was checked as a visible Record of the Entity; a Record that is gone since reads as "none selected".
    if (typeof recordId === 'string') {
      try { row = visibleRow(c, recordId); }
      catch (err) { if (!(err instanceof BoglyaError) || err.code !== 'NOT_FOUND') throw err; }
    }
    const entity = c.spec.entities.find((e) => e.key === block.entity);
    if (!entity) throw notFound();
    let ctx = blockContext(env);
    let subject: RecordOut | undefined;
    if (row) {
      const rec = present(c, [row], env.now)[0]!, record = evalRecord(c, entity, row);
      subject = rec;
      const nodes = aggregatesOf(controlRoots(block), entity, false);
      ctx = rowContext(env, entity, { id: record.id, values: { ...record.values, ...rollupValues(entity, rec) } }, aggregateSource(env, entity, nodes, [row.id]));
    }
    return {
      seq: c.seq, asOf: env.now.toISOString(), variables: used, block: controlShown(block, ctx), can: permissions(c, actor, block.entity, [block]),
      control: { recordId: row?.id ?? null, editable: !!row && canEditRecord(actor, c.role, { visibility: row.visibility, createdBy: row.created_by }), ...(subject && { record: subject }) },
    };
  }

  if (!isDataBlock(block)) {
    const env: Env = { c, now: new Date(), variables };
    const out: BlockOut = { seq: c.seq, asOf: env.now.toISOString(), variables: used, block: shown(block, blockContext(env)), can: { create: false, actions: {} } };
    if (block.type !== 'metric' && block.type !== 'chart' && block.type !== 'heatmap') return out;
    const entity = c.spec.entities.find((e) => e.key === block.entity);
    if (!entity) throw notFound();
    // The Block's filter was validated with the App Spec; binding resolves its View Variables (an unset one does not restrict).
    const bind = (f: Filter | undefined) => (f ? bindFilter(f, blockContext(env)) as Filter | undefined : undefined);
    const whole = (f: Filter | undefined, value: QueryAggregate) => aggregateOf(c, entity, value, { bound: bind(f), now: env.now }) as { value: EvalValue | null; records: number };
    if (block.type === 'metric') {
      const m = whole(block.filter, block.value);
      out.metric = { ...m, ...(block.compare && { compare: { label: block.compare.label, value: whole(block.compare.filter, block.value).value } }) };
    } else if (block.type === 'chart') {
      out.chart = aggregateOf(c, entity, block.value, { bound: bind(block.filter), groupBy: block.groupBy, now: env.now, fillTime: true }) as { groups: Group[]; truncated: boolean };
    } else {
      const to = todayIn(c.tz, env.now), from = addDays(periodStart(to, 'week'), -7 * ((block.weeks ?? 26) - 1));
      const window: Filter = { field: block.dateField, op: 'eq', value: { range: { start: from, end: addDays(to, 1) } } as never };
      const filter = bind(block.filter);
      const g = aggregateOf(c, entity, { agg: 'count' }, { bound: filter ? { and: [filter, window] } : window, groupBy: { field: block.dateField, bucket: 'day' }, now: env.now, maxGroups: 7 * 53 }) as { groups: Group[] };
      out.heatmap = { from, to, days: g.groups.filter((x) => typeof x.key === 'string' && x.key >= from && x.key <= to).map((x) => ({ day: x.key as string, count: x.records })) };
    }
    return out;
  }

  const entity = c.spec.entities.find((e) => e.key === block.entity);
  if (!entity) throw notFound();
  const creation = createContext(c, view, block, variables);
  if (creation.missing.length) return {
    seq: c.seq, asOf: new Date().toISOString(), variables: used,
    block: shown(block, blockContext({ c, now: new Date(), variables })), can: { create: false, actions: {} },
    create: creation, records: [], rows: [], nextCursor: null,
  };
  const roots = rowExprs(block, '').map((r) => r.expr);
  const nodes: AggNode[] = aggregatesOf(roots, entity, false);
  // The Block's own filter was validated with the App Spec; binding resolves its View Variables (an unset one does not restrict).
  // `today` and `me` stay symbolic here; the query resolves them with the page's own clock.
  // The person's refinement: their own order, and the Block conditions they turned off. The Spec decides whether a Block offers it.
  if ((input.sort !== undefined || input.drop !== undefined) && !refinable)
    throw validation(`This Block does not take "sort" or "drop": a person can filter and sort only a list, cards or table Block that has "refine": true in the App Spec`);
  const own = input.drop?.length ? withoutDropped(block, entity, input.drop) : block.filter;
  let bound = own ? bindFilter(own, blockContext({ c, now: new Date(), variables })) as Filter | undefined : undefined;
  const query: QueryInput = { entity: block.entity, sort: input.sort?.length ? input.sort : block.sort, filter: input.filter, limit: input.limit, cursor: input.cursor, asOf: input.asOf };
  // Summaries compile caller filters before queryPage; apply its literal-only validation first.
  if (block.type === 'calendar' || block.type === 'board') {
    const issues = queryIssues(entity, { filter: input.filter });
    if (issues.length) throw new BoglyaError('VALIDATION_ERROR', issues.map(issue => `${issue.path}: ${issue.message}`).join('; '), { issues });
  }
  const summary: Pick<BlockOut, 'calendar' | 'board' | 'totals'> = {};
  if (block.type === 'calendar') {
    const selected = block.day ? variables[block.day]?.value : undefined;
    const range = calendarDays(input.calendar, typeof selected === 'string' ? selected : today, today, block.mode === 'agenda', block.agendaDays ?? 14, !!block.day);
    const field = entity.fields.find(f => f.key === block.dateField)!;
    const window = calendarWindow(field, range.from, range.to, c.tz);
    const markers = calendarWindow(field, range.markersFrom, range.markersTo, c.tz);
    const strip = calendarWindow(field, addDays(range.day, -6), addDays(range.day, 7), c.tz);
    const within: Filter = { or: [window, markers, strip] };
    const counts = aggregateOf(c, entity, { agg: 'count' }, { bound: bound ? { and: [bound, within] } : within, filter: input.filter, groupBy: { field: block.dateField, bucket: 'day' }, maxGroups: 150 }) as { groups: Group[] };
    summary.calendar = { day: range.day, from: range.from, to: range.to, days: counts.groups.filter(g => typeof g.key === 'string').map(g => ({ day: g.key as string, count: g.records })) };
    bound = bound ? { and: [bound, window] } : window;
    query.sort = [{ field: block.dateField, direction: 'asc' }];
  } else if (input.calendar !== undefined) throw validation('calendar is only available on a calendar Block');
  if (block.type === 'board') {
    const grouped = aggregateOf(c, entity, block.sum ? { agg: 'sum', field: block.sum } : { agg: 'count' }, { bound, filter: input.filter, groupBy: { field: block.groupBy }, maxGroups: 101 }) as { groups: Group[] };
    summary.board = { groups: grouped.groups };
    // Summaries use the complete board filter; only card paging (and its cursor identity) uses the column restriction.
    if (columnFilter) bound = bound ? { and: [bound, columnFilter] } : columnFilter;
  }
  const searchPredicate = titleSearch(c, entity, search);
  const page = queryPage(c, query, { bound, titleSearch: searchPredicate, perRow: nodes.length > 0, ...(block.type === 'calendar' && { allDayField: entity.fields.find(f => f.key === block.dateField) }) });
  if (block.type === 'table' && block.totals) {
    summary.totals = Object.fromEntries(Object.entries(block.totals).map(([key, agg]) => {
      const field = entity.fields.find(f => f.key === key)!;
      const result = aggregateOf(c, entity, agg === 'count' ? { agg } : { agg, field: key }, {
        bound, filter: input.filter, titleSearch: searchPredicate, now: page.now, ...(agg === 'count' && { countField: key }),
      }) as { value: EvalValue | null; records: number };
      return [key, { agg, ...result, display: agg === 'count' ? {} : fieldDisplay(field, entity, c.spec) }];
    }));
  }
  const env: Env = { c, now: page.now, variables };
  const source = aggregateSource(env, entity, nodes, page.rows.map((r) => r.id));
  const parts = [block.leading, ...(block.supporting ?? []), block.trailing].filter((p): p is RowPart => p !== undefined);
  const rows = page.rows.map((row, i): RowOut => {
    const record = evalRecord(c, entity, row);
    const ctx = rowContext(env, entity, { id: record.id, values: { ...record.values, ...rollupValues(entity, page.records[i]!) } }, source);
    const refs = (block.fields ?? []).filter((r): r is Exclude<FieldRef, string> => typeof r === 'object');
    return {
      id: row.id,
      ...(block.type === 'calendar' ? { allDay: calendarAllDay(page.records[i]!.values[block.dateField]) } : {}),
      editable: canEditRecord(actor, c.role, { visibility: row.visibility, createdBy: row.created_by }),
      emphasis: emphasisOf(block.rowEmphasis, ctx), ...labelsOf(block.rowEmphasis, ctx),
      ...(block.leading !== undefined ? { leading: partShown(block.leading, ctx) } : {}),
      ...(block.supporting ? { supporting: block.supporting.map((p) => partShown(p, ctx)) } : {}),
      ...(block.trailing !== undefined ? { trailing: partShown(block.trailing, ctx) } : {}),
      ...(refs.length ? { fields: Object.fromEntries(refs.map((r) => [refKey(r), shown(r, ctx)])) } : {}),
    };
  });
  return {
    seq: c.seq, asOf: page.asOf, variables: used, block: shown(block, blockContext(env)),
    create: creation, can: { ...permissions(c, actor, block.entity, parts.filter(isControl), swipeItemsOf(block, "").map(({ item }) => item.action)), create: can(actor, 'record.create', c.role) && creation.writable },
    ...summary, records: page.records, nextCursor: page.nextCursor, rows,
  };
}

/**
 * The conditional presentation of a Record's detail (README.md §5.3): one entry per Field reference of its Entity's
 * `detail` that carries visibleWhen or emphasis, by Field key, evaluated for the reader with that Record in scope.
 * A detail expression holds no aggregate and no View Variable; it may read the Record's Rollup Fields.
 */
export function queryDetail(db: Database, actor: Actor, appId: string, recordId: string, budget = new EvaluationBudget()): { seq: number; fields: Record<string, Shown> } {
  const c = load(db, actor, appId, budget);
  const row = visibleRow(c, recordId), env: Env = { c, now: new Date() };
  const entity = c.spec.entities.find((e) => e.id === row.entity_id);
  if (!entity) throw notFound();
  const layout = entity.detail;
  const refs = [...(layout?.fields ?? []), ...(layout?.groups ?? []).flatMap((g) => g.fields)].filter((r): r is Exclude<FieldRef, string> => typeof r === 'object');
  const rec = present(c, [row], env.now)[0]!, record = evalRecord(c, entity, row);
  const ctx = rowContext(env, entity, { id: record.id, values: { ...record.values, ...rollupValues(entity, rec) } }, aggregateSource(env, entity, [], [row.id]));
  return { seq: c.seq, fields: Object.fromEntries(refs.map((r) => [refKey(r), shown(r, ctx)])) };
}

/** The roots of a stand-alone Control: its state, target and conditional presentation. */
function controlRoots(c: Control): Expression[] {
  const out: Expression[] = [];
  if (c.visibleWhen) out.push(c.visibleWhen);
  if (Array.isArray(c.emphasis)) out.push(...c.emphasis.map((r) => r.when));
  if ('state' in c && c.state) out.push(c.state);
  if ('target' in c && c.target) out.push(c.target);
  return out;
}

/** The Rollup Field values already computed for a Record, so a row expression reads them and does not count again. */
function rollupValues(entity: StoredEntity, rec: RecordOut): Record<string, EvalValue> {
  const out: Record<string, EvalValue> = {};
  for (const f of entity.fields) if (f.type === 'rollup' && rec.values[f.key] !== undefined) out[f.key] = rec.values[f.key] as EvalValue;
  return out;
}
