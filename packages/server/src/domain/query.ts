import { BUDGETS, dateTimeKey, decimalOrder, normalizeInput, queryIssues, type Condition, type Filter, type RelativeDate, type Sort, type StoredEntity, type StoredField } from '@boglya/app-spec';
import { expressionQuery, expressionSql } from '../db/expressions.ts';
import { readSnapshot } from '../db/tx.ts';
import { createHash } from 'node:crypto';
import type { Database } from '../db/open.ts';
import { BoglyaError, validation } from '../errors.ts';
import type { Actor } from './policy.ts';
import { visibleSql } from './policy.ts';
import { entityByKey, load, present, readableTargets, targetEntity, type Ctx as RecCtx, type RecordOut, type Row } from './records.ts';
import { EvaluationBudget } from './evaluationBudget.ts';
import { derivedFields, prepareDerived } from './derived-query.ts';
import { localDate, localMidnight, MAX_INSTANT, nextDay, relativeRange } from './relativeDates.ts';
import type { TitleSearch } from './title-search.ts';

export type FilterCtx = { entity: StoredEntity; tz: string; now: Date; personId: string;
  computed?: (field: StoredField) => string;
  /** Relation support: target Entity id by Field, and the subset of ids that are live targets the actor can read. */
  relation?: { targetId(f: StoredField): string | undefined; readable(f: StoredField, ids: string[]): string[] };
  /** Aggregates: the SQL value of a Field of the outer Record (`$id` for the Record itself); the query must select it as `p`. */
  thisSql?: (key: string, decimal?: boolean) => string | undefined };
type Ctx = FilterCtx;
export type Sql = { sql: string; params: unknown[] };
/**
 * Filter values only a bound filter of the App Spec holds (bindFilter of app-spec): one local day, a range of local
 * days (end excluded), "matches nothing", and `thisRef`, a Field of the outer Record compared in SQL. Never accepted
 * from a caller: records_query validates its filter with queryIssues first, which takes literal values only.
 */
type BoundOnly = { day: string } | { range: { start: string; end: string } } | { none: true } | { thisRef: string };
const boundValue = (v: unknown): BoundOnly | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && ('day' in v || 'range' in v || 'none' in v || 'thisRef' in v) ? v as BoundOnly : undefined;
type Kind = 'text' | 'choice' | 'multi' | 'number' | 'decimal' | 'boolean' | 'date' | 'dateTime' | 'instant' | 'plain';

const FIELD_ID = /^[a-z]_[0-9a-z]+$/;
const SPECIAL: ReadonlyMap<string, { col: string; kind: Kind }> = new Map([
  ['$createdBy', { col: 'r.created_by', kind: 'plain' }], ['$visibility', { col: 'r.visibility', kind: 'plain' }],
  ['$createdAt', { col: 'r.created_at', kind: 'instant' }], ['$updatedAt', { col: 'r.updated_at', kind: 'instant' }],
]);

// UTC comparison keys omit Z and trim only fractional zeros, preserving whole-second digits.
export const instantSql = (x: string) => `(substr(${x}, 1, 19) || rtrim(rtrim(substr(${x}, 20), 'Z0'), '.'))`;

/** SQL comparison value. The id comes from the Spec (never from input) and is checked before interpolation. */
export function fieldSql(f: StoredField, ctx?: Pick<FilterCtx, 'tz' | 'computed'>): string {
  if (f.type === 'computed' || f.type === 'rollup') {
    if (!ctx?.computed) throw new Error('Computed SQL needs its App context');
    return ctx.computed(f);
  }
  if (!FIELD_ID.test(f.id)) throw new Error(`unsafe field id: ${f.id}`);
  const x = `json_extract(r.data, '$."${f.id}"')`;
  return f.type === 'dateTime' ? `datetime_key(${x}, '${(ctx?.tz ?? 'UTC').replaceAll("'", "''")}')` : x;
}

function target(entity: StoredEntity, key: string, ctx?: FilterCtx): { x: string; kind: Kind; f?: StoredField } {
  const s = SPECIAL.get(key);
  if (s) return { x: s.kind === 'instant' ? instantSql(s.col) : s.col, kind: s.kind };
  const f = entity.fields.find((y) => y.key === key);
  if (!f) throw validation(`Unknown field "${key}"`); // unreachable after queryIssues
  const type = f.type === 'computed' || f.type === 'rollup' ? f.resultType : f.type;
  const kind: Kind = type === 'multiChoice' ? 'multi' : type === 'longText' ? 'text'
    : (['text', 'choice', 'number', 'decimal', 'boolean', 'date', 'dateTime'] as string[]).includes(type) ? type as Kind : 'plain';
  return { x: kind === 'decimal' ? `decimal_order(${fieldSql(f, ctx)})` : fieldSql(f, ctx), kind, f };
}

/** A filter value in the target's comparison form (option ids, 1/0, normalised instants). */
function param(t: { kind: Kind; f?: StoredField }, v: unknown, ctx: Ctx): unknown {
  if (typeof v === 'object' && v !== null && 'currentPerson' in v) return ctx.personId;
  switch (t.kind) {
    // An unknown option key (only possible in a bound filter, e.g. a removed option) matches nothing.
    case 'choice': case 'multi': return (t.f as { options: { id: string; key: string }[] }).options.find((o) => o.key === v)?.id ?? null;
    case 'boolean': return v ? 1 : 0;
    case 'number': return Number(v);
    case 'decimal': return decimalOrder(v);
    case 'dateTime': case 'instant': {
      const r = normalizeInput(t.f ?? { id: '', key: '', label: '', type: 'dateTime' }, v, { memberIds: new Set() });
      return r.ok && typeof r.value === 'string' ? dateTimeKey(r.value, ctx.tz) : v;
    }
    default: return v;
  }
}

/** Range bound in the target's comparison form: local YYYY-MM-DD for dates, UTC otherwise. */
function bound(kind: Kind, iso: string, tz: string): string {
  if (kind === 'date') return localDate(iso, tz);
  if (kind !== 'dateTime' && kind !== 'instant') return iso;
  // The exclusive ceiling must include every fraction of the last supported second.
  return iso === MAX_INSTANT ? '9999-12-31T24:00:00' : iso.replace(/(?:\.000)?Z$/, '');
}

/** Same rule as records.ts resolution: a Relation is set when its stored id names a live Record of the target Entity. */
function relationCondition(c: Condition, f: StoredField, x: string, ctx: Ctx): Sql {
  const targetId = ctx.relation?.targetId(f);
  if (!targetId) return { sql: c.op === 'isEmpty' ? '1' : '0', params: [] };
  const live = `EXISTS (SELECT 1 FROM record t WHERE t.id = ${x} AND t.app_id = r.app_id AND t.entity_id = ? AND t.deleted_at IS NULL)`;
  if (c.op === 'isEmpty') return { sql: `NOT ${live}`, params: [targetId] };
  if (c.op === 'isNotEmpty') return { sql: live, params: [targetId] };
  if (c.value === undefined) throw validation(`Filter on "${c.field}" needs a value for ${c.op}`);
  const bv = boundValue(c.value);
  if (bv && 'none' in bv) return { sql: '0', params: [] };
  if (bv && 'thisRef' in bv) {
    const y = ctx.thisSql?.(bv.thisRef);
    if (!y || c.op !== 'eq') return { sql: '0', params: [] };
    // The outer Record itself is already known to be live and visible; any other target must be both for this reader.
    return bv.thisRef === '$id' ? { sql: `(${x} = ${y})`, params: [] }
      : { sql: `(${x} = ${y} AND EXISTS (SELECT 1 FROM record t WHERE t.id = ${x} AND t.app_id = r.app_id AND t.entity_id = ? AND t.deleted_at IS NULL AND ${visibleSql('t')}))`, params: [targetId] };
  }
  const asked = (Array.isArray(c.value) ? c.value : [c.value]).filter((v): v is string => typeof v === 'string');
  if (c.op === 'eq' && Array.isArray(c.value)) throw validation(`Filter on "${c.field}": eq takes one value; use "in" for a list`);
  // Unreadable or trashed ids are dropped, so filtering by them reveals nothing; none left matches nothing.
  const ids = ctx.relation!.readable(f, [...new Set(asked)]);
  return ids.length ? { sql: `${x} IN (${ids.map(() => '?').join(', ')})`, params: ids } : { sql: '0', params: [] };
}

function condition(c: Condition, ctx: Ctx): Sql {
  const t = target(ctx.entity, c.field, ctx), { x } = t;
  if (t.f?.type === 'relation') return relationCondition(c, t.f, x, ctx);
  if (c.op === 'isEmpty') return { sql: `${x} IS NULL`, params: [] };
  if (c.op === 'isNotEmpty') return { sql: `${x} IS NOT NULL`, params: [] };
  const v = c.value;
  if (v === undefined) throw validation(`Filter on "${c.field}" needs a value for ${c.op}`);

  const bv = boundValue(v);
  if (bv && 'none' in bv) return { sql: '0', params: [] };
  if (bv && 'thisRef' in bv) {
    // Compared in SQL with a Field of the outer Record; an empty Field there matches no Record.
    const y = ctx.thisSql?.(bv.thisRef, t.kind === 'decimal');
    if (!y) return { sql: '0', params: [] };
    switch (c.op) {
      case 'eq': return { sql: `(${x} = ${y})`, params: [] };
      case 'ne': return { sql: `(${y} IS NOT NULL AND (${x} IS NULL OR ${x} <> ${y}))`, params: [] };
      case 'contains': return { sql: `(${y} IS NOT NULL AND instr(ulower(${x}), ulower(${y})) > 0)`, params: [] };
      case 'lt': case 'lte': case 'gt': case 'gte': return { sql: `(${x} ${{ lt: '<', lte: '<=', gt: '>', gte: '>=' }[c.op]} ${y})`, params: [] };
      default: throw validation(`Operator ${c.op} does not take {"this": ...}`);
    }
  }

  if (bv || (typeof v === 'object' && v !== null && 'relative' in v)) {
    // A day or a period is a half-open range of local days, compared exactly as a relative date is.
    const days = bv && 'day' in bv ? { start: bv.day, end: nextDay(bv.day) } : bv && 'range' in bv ? bv.range : undefined;
    const r = days ? undefined : relativeRange((v as { relative: RelativeDate }).relative, ctx.tz, ctx.now);
    const edge = (day: string) => (t.kind === 'date' ? day : bound(t.kind, localMidnight(day, ctx.tz), ctx.tz));
    const [s, e] = days ? [edge(days.start), edge(days.end)] : [bound(t.kind, r!.start, ctx.tz), bound(t.kind, r!.end, ctx.tz)];
    // README §4, half-open [s, e): lt before, lte before or within, gt after, gte within or after.
    switch (c.op) {
      case 'eq': return { sql: `(${x} >= ? AND ${x} < ?)`, params: [s, e] };
      case 'ne': return { sql: `(${x} IS NULL OR ${x} < ? OR ${x} >= ?)`, params: [s, e] };
      case 'lt': return { sql: `${x} < ?`, params: [s] };
      case 'lte': return { sql: `${x} < ?`, params: [e] };
      case 'gt': return { sql: `${x} >= ?`, params: [e] };
      case 'gte': return { sql: `${x} >= ?`, params: [s] };
      default: throw validation(`Operator ${c.op} does not take a relative date`);
    }
  }

  const list = (Array.isArray(v) ? v : [v]).map((y) => param(t, y, ctx));
  const ph = list.map(() => '?').join(', ');
  if (t.kind === 'multi') {
    const ids = [...new Set(list)];
    const eq = { sql: `(json_array_length(${x}) = ? AND (SELECT count(*) FROM json_each(${x}) WHERE value IN (${ids.map(() => '?').join(', ')})) = ?)`, params: [ids.length, ...ids, ids.length] };
    switch (c.op) {
      case 'eq': return eq;
      case 'ne': return { sql: `NOT COALESCE(${eq.sql}, 0)`, params: eq.params };
      case 'in': case 'contains': return list.length ? { sql: `EXISTS (SELECT 1 FROM json_each(${x}) WHERE value IN (${ph}))`, params: list } : { sql: '0', params: [] };
    }
  }
  if (c.op === 'in') return list.length ? { sql: `${x} IN (${ph})`, params: list } : { sql: '0', params: [] };
  if (Array.isArray(v)) throw validation(`Filter on "${c.field}": ${c.op} takes one value; use "in" for a list`);
  const p = list[0];
  switch (c.op) {
    case 'eq': return { sql: `${x} = ?`, params: [p] };
    case 'ne': return { sql: `(${x} IS NULL OR ${x} <> ?)`, params: [p] };
    case 'contains': return { sql: `instr(ulower(${x}), ulower(?)) > 0`, params: [p] };
    default: return { sql: `${x} ${{ lt: '<', lte: '<=', gt: '>', gte: '>=' }[c.op as 'lt']} ?`, params: [p] };
  }
}

/** Compiles a validated filter to SQL over `record r`. All values are bound parameters. */
export function compileFilter(filter: Filter, ctx: Ctx): Sql {
  const join = (fs: Filter[], op: string): Sql => {
    const parts = fs.map((f) => compileFilter(f, ctx));
    return { sql: `(${parts.map((q) => q.sql).join(` ${op} `)})`, params: parts.flatMap((q) => q.params) };
  };
  if ('and' in filter) return join(filter.and, 'AND');
  if ('or' in filter) return join(filter.or, 'OR');
  // An empty value makes a comparison NULL; NOT must still treat it as "no match".
  if ('not' in filter) { const q = compileFilter(filter.not, ctx); return { sql: `NOT COALESCE(${q.sql}, 0)`, params: q.params }; }
  return condition(filter, ctx);
}

/** Sort key expression. Choice Fields sort by option order; removed options after active ones in both directions. */
function sortSql(entity: StoredEntity, key: string, desc: boolean, ctx: FilterCtx): Sql {
  const t = target(entity, key, ctx);
  // Cursors carry raw sort values: sorting by a Relation would expose hidden target ids.
  if (t.f?.type === 'relation') throw validation(`Sorting by the Relation "${key}" is not supported`);
  // REAL: node:sqlite throws on reading an INTEGER above 2^53, which older or raw data may hold.
  if (t.kind === 'number') return { sql: `CAST(${t.x} AS REAL)`, params: [] };
  if (t.kind !== 'choice') return { sql: t.x, params: [] };
  const opts = (t.f as { options: { id: string }[] }).options;
  return { sql: `(CASE ${t.x} ${opts.map((_, i) => `WHEN ? THEN ${i}`).join(' ')} ELSE iif(${t.x} IS NULL, NULL, ${desc ? -1 : opts.length}) END)`, params: opts.map((o) => o.id) };
}

const DAY_MS = 86_400_000;
/** asOf is only the clock for date classification, never authorisation; bounded to one day around server time. */
function parseAsOf(v: unknown): Date {
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw validation('asOf must be an ISO instant in UTC, e.g. 2026-11-06T12:00:00.000Z');
  if (Math.abs(d.getTime() - Date.now()) > DAY_MS) throw validation('asOf is more than one day away from the server time; reload');
  return d;
}

// Cursor: { h: hash of (entity, filter, sort, Spec seq, Settings, projection), k: [sort values..., id], a: asOf }.
type Cursor = (string | number | null)[];
const queryHash = (entityId: string, filter: unknown, sort: unknown, seq: number, settings: unknown, fields?: string[]) =>
  createHash('sha256').update(JSON.stringify([entityId, filter ?? null, sort, seq, settings, fields ?? null])).digest('base64url').slice(0, 12);
const encode = (h: string, k: Cursor, a: string) => Buffer.from(JSON.stringify({ h, k, a })).toString('base64url');
function parseCursor(s: string): { h?: unknown; k?: unknown; a?: unknown } | undefined {
  try { const c = JSON.parse(Buffer.from(s, 'base64url').toString()); return typeof c === 'object' && c !== null ? c : undefined; } catch { return undefined; }
}
function decode(c: ReturnType<typeof parseCursor>, h: string, n: number, derived = false): { k: Cursor; a?: unknown } {
  if (!c || c.h !== h) {
    if (derived) throw new BoglyaError('INVALID_CURSOR', 'Invalid cursor: the items, access or query changed. Reload to start again.');
    throw validation('Invalid cursor (it belongs to a different query)');
  }
  const k = c.k;
  const ok = Array.isArray(k) && k.length === n + 1 && typeof k[n] === 'string'
    && k.every((v) => v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)));
  if (!ok) throw validation('Invalid cursor');
  return { k: k as Cursor, a: c.a };
}

export type QueryInput = { entity: string; fields?: string[]; filter?: Filter; sort?: Sort; limit?: number; cursor?: string; asOf?: string };
type RecordPage = { fields?: string[]; records: RecordOut[]; nextCursor: string | null; asOf: string };

/** A request projection names only Field Keys; metadata always remains in the Record envelope. */
function projection(entity: StoredEntity, fields: unknown): string[] | undefined {
  if (fields === undefined) return undefined;
  if (!Array.isArray(fields) || fields.length > 50 || fields.some(key => typeof key !== 'string')) throw validation('fields must be an array of at most 50 distinct Field Keys');
  const selected = new Set(fields as string[]);
  if (selected.size !== fields.length) throw validation('fields must not contain duplicate Field Keys');
  for (const key of selected) if (!entity.fields.some(f => f.key === key)) throw validation(`Unknown Field Key "${key}" in fields; metadata cannot be projected`);
  selected.add(entity.titleField);
  return entity.fields.filter(f => selected.has(f.key)).map(f => f.key);
}

/**
 * Keyset-paginated query over the caller's visible, live Records of one Entity.
 * Order: the sort keys, then `id`. Empty values sort last in both directions. No scan LIMIT: page size, the
 * filter limits and the recordsPerApp quota bound every scan.
 */
export function queryRecords(db: Database, actor: Actor, appId: string, input: QueryInput, budget = new EvaluationBudget()): RecordPage {
  return readSnapshot(db, () => {
    const c = load(db, actor, appId, budget); // resolves the role first: unknown or invisible App is NOT_FOUND
    const { fields, records, nextCursor, asOf } = queryPage(c, input);
    return { ...(fields !== undefined && { fields }), records, nextCursor, asOf };
  });
}

/**
 * One page of a query, for records_query and for a Block. `opts.bound` is a Block's own filter, already
 * validated with its App Spec and bound to the View Variables; it is ANDed with the caller's filter and never comes
 * from a request. `opts.perRow` says the caller evaluates aggregates for every row of the page.
 */
export function queryPage(c: RecCtx, input: QueryInput, opts: { bound?: Filter; perRow?: boolean; allDayField?: StoredField; titleSearch?: TitleSearch } = {}): RecordPage & { rows: Row[]; now: Date } {
  const { db, actor, appId } = c;
  const entity = entityByKey(c, input.entity);
  const fields = projection(entity, input.fields);
  const rollups = new Set(entity.fields.filter((f) => f.type === 'rollup').map((f) => f.key));
  const limit = input.limit ?? 50, max = rollups.size || opts.perRow ? BUDGETS.rowsPerPageWithAggregates : 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) throw validation(max === 200 ? 'limit must be an integer from 1 to 200'
    : `limit must be an integer from 1 to ${max}: ${rollups.size ? `"${entity.key}" has Rollup Fields, which are computed` : 'this Block computes aggregates'} for every Record of a page. Use nextCursor for more`);
  const issues = queryIssues(entity, { filter: input.filter, sort: input.sort });
  if (issues.length) throw new BoglyaError('VALIDATION_ERROR', issues.map((i) => `${i.path}: ${i.message}`).join('; '), { issues });

  const sort = input.sort?.length ? input.sort : [{ field: '$createdAt' }];
  const filters = [opts.bound, input.filter].filter((f): f is Filter => !!f);
  const derived = derivedFields(entity, filters, sort.map(s => s.field));
  // A derived page's hash includes the reader's revision, known only after the candidates are prepared at the cursor's clock.
  const raw = input.cursor === undefined ? undefined : parseCursor(input.cursor);
  const pinned = typeof raw?.a === 'string' ? raw.a : undefined;
  // Later pages keep the first page's clock, so relative filters cannot shift between pages.
  if (pinned !== undefined && input.asOf !== undefined && pinned !== input.asOf) throw validation('Invalid cursor (it belongs to a different asOf)');
  const now = input.asOf !== undefined ? parseAsOf(input.asOf) : pinned !== undefined ? parseAsOf(pinned) : c.now;
  c.now = now;
  const search = opts.titleSearch?.(now);
  const prepared = prepareDerived(c, entity, filters, derived, now, search);
  const hash = queryHash(entity.id, opts.bound ? [opts.bound, input.filter ?? null] : input.filter, sort, c.seq,
    [c.appValues, ...(search ? [search] : []), ...(prepared.revision ? [prepared.revision] : [])], fields);
  const cur = input.cursor === undefined ? undefined : decode(raw, hash, sort.length + (opts.allDayField ? 1 : 0), !!derived.length);
  const ctx = filterCtx(c, entity, now);
  const keys = sort.map((s) => ({ ...sortSql(entity, s.field, s.direction === 'desc', ctx), desc: s.direction === 'desc' }));
  // A timed midnight ties with an all-day value; calendars put the all-day row first, including across pages.
  if (opts.allDayField) {
    const f = opts.allDayField;
    fieldSql(f, ctx); // validates the Spec id before interpolation
    keys.splice(1, 0, { sql: `CASE WHEN length(json_extract(r.data, '$."${f.id}"')) = 10 THEN 0 ELSE 1 END`, params: [], desc: false });
  }
  const parts = [opts.bound && compileFilter(opts.bound, ctx), input.filter && compileFilter(input.filter, ctx)].filter((q): q is Sql => !!q);
  const where: Sql = parts.length ? { sql: parts.map((q) => q.sql).join(' AND '), params: parts.flatMap((q) => q.params) } : { sql: '1', params: [] };

  // Keyset: (s_i IS NULL) ascending, then s_i in its direction (skipped when the cursor's value is NULL), then id.
  const after: Sql = { sql: '1', params: [] };
  if (cur) {
    const comps: { e: string; op: string; v: unknown }[] = [];
    keys.forEach((k, i) => {
      comps.push({ e: `(s${i} IS NULL)`, op: '>', v: cur.k[i] === null ? 1 : 0 });
      if (cur.k[i] !== null) comps.push({ e: `s${i}`, op: k.desc ? '<' : '>', v: cur.k[i] });
    });
    comps.push({ e: 'id', op: '>', v: cur.k[keys.length] });
    const ors = comps.map((cp, i) => [...comps.slice(0, i).map((p) => `${p.e} = ?`), `${cp.e} ${cp.op} ?`].join(' AND '));
    after.sql = `(${ors.map((o) => `(${o})`).join(' OR ')})`;
    after.params = comps.flatMap((cp, i) => [...comps.slice(0, i).map((p) => p.v), cp.v]);
  }

  const sql = `SELECT * FROM (SELECT r.*, ${keys.map((k, i) => `${k.sql} AS s${i}`).join(', ')} FROM record r
      WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')} AND ${prepared.sql} AND ${where.sql} AND ${search?.sql ?? '1'})
    WHERE ${after.sql}
    ORDER BY ${keys.map((k, i) => `(s${i} IS NULL), s${i} ${k.desc ? 'DESC' : 'ASC'}`).join(', ')}, id LIMIT ?`;
  const rows = expressionQuery(db, c.budget, () => db.prepare(sql).all({ me: actor.personId, role: c.role }, ...(keys.flatMap((k) => k.params) as string[]),
    appId, entity.id, ...prepared.params, ...(where.params as string[]), ...(search?.params ?? []) as string[], ...(after.params as string[]), c.budget.limit(limit)), prepared.values) as (Row & Record<string, string | number | null>)[];
  c.budget.consume(rows.length);
  const page = rows.slice(0, limit), last = page[page.length - 1];
  return {
    rows: page, now, ...(fields !== undefined && { fields }),
    records: present(c, page, now, fields),
    nextCursor: rows.length > limit && last ? encode(hash, [...keys.map((_, i) => last[`s${i}`] ?? null), last.id], now.toISOString()) : null,
    asOf: now.toISOString(),
  };
}

/** The filter context of a Record query over `entity` for the Ctx's actor. */
export const filterCtx = (c: RecCtx, entity: StoredEntity, now: Date): FilterCtx =>
  ({ entity, tz: c.tz, now, personId: c.actor.personId,
    computed: f => `(CASE WHEN ${visibleSql('r')} THEN ${expressionSql(f.key, { entity, timezone: c.tz, today: localDate(now.toISOString(), c.tz), now: now.toISOString(), settings: c.spec.settings, appValues: c.appValues })} END)`,
    relation: { targetId: (f) => targetEntity(c, f)?.id, readable: (f, ids) => readableTargets(c, f, ids) } });

/**
 * Ids of the visible, live Records of `entity` that a bound filter matches, newest first, at most
 * `limit`. Used by Action steps with a `where`.
 */
export function matchIds(c: RecCtx, entity: StoredEntity, bound: Filter | undefined, now: Date, limit: number): string[] {
  const where = bound ? compileFilter(bound, filterCtx(c, entity, now)) : { sql: '1', params: [] };
  const rows = expressionQuery(c.db, c.budget, () => c.db.prepare(`SELECT r.id FROM record r WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')} AND ${where.sql}
    ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`).all({ me: c.actor.personId, role: c.role }, c.appId, entity.id, ...(where.params as string[]), Math.min(limit, c.budget.limit()))) as { id: string }[];
  c.budget.consume(rows.length);
  return rows.map((r) => r.id);
}
