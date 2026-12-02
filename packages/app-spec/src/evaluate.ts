import { settingValue } from "./settings.ts";
// Pure, storage-independent evaluator for expressions (README.md §6). Aggregates and streaks are
// supplied by the caller through AggregateSource; nothing here reads Records other than the one in the context.

import type { AppSetting, FilterOp, PeriodUnit, RelativeDate } from "./types.ts";
import type { AggExpression, AggFn, Entity, Expression, Field, Filter, StreakExpression, VariableType } from "./types.ts";
import { isObj } from "./model.ts";
import { dateTimeInstant, dateTimeKey, normalizeInput } from "./values.ts";
import { PeriodRangeError, previousPeriodRange, type PeriodRange } from "./periods.ts";
export type { PeriodRange } from "./periods.ts";

/** A value as Agents see it: a decimal is its string, a choice its option key, a Relation its Record id. */
export type EvalValue = string | number | boolean | string[];
export interface EvalVariable {
  type: VariableType;
  value?: EvalValue | PeriodRange | null;
  /** Present for a declared period View Variable; Action needs have no calendar unit. */
  unit?: PeriodUnit;
  orEmpty?: boolean;
}

export interface EvalRecord {
  id?: string;
  /** Values by Field key. A derived Field's value may be given; otherwise it is evaluated from its expression. */
  values: Readonly<Record<string, EvalValue | null | undefined>>;
}

/**
 * How the server supplies what needs other Records. Either method may return undefined for "empty".
 * Contract (README.md §6.3): only Records the reader may see are counted; `count` and `sum` of no Records
 * are 0, while `avg`, `min` and `max` of none are empty.
 */
export interface AggregateSource {
  /** The value of an `agg` node for `ctx.record`. A decimal result is returned as its string. */
  aggregate(node: AggExpression, ctx: EvalContext): EvalValue | undefined;
  /** The value of a `streak` node for `ctx.record` (see streakLength). */
  streak(node: StreakExpression, ctx: EvalContext): number | undefined;
}

export interface EvalContext {
  /** Optional shared work/deadline check, also called inside derived expression chains. */
  check?: () => void;
  /** The Entity of `record`; tells decimal Fields from text ones and holds the derived Fields' expressions. */
  entity?: Entity;
  record?: EvalRecord;
  /** The current day in the App timezone, `YYYY-MM-DD`. */
  today: string;
  /** App timezone for date-only dateTime operands; UTC if omitted. */
  timezone?: string;
  /** The request timestamp, RFC 3339 in UTC. */
  now?: string;
  /** The current person's id. */
  me?: string;
  /** View Variables by name (without the `view.` prefix). */
  variables?: Readonly<Record<string, EvalVariable>>;
  settings?: readonly AppSetting[];
  appValues?: Readonly<Record<string, unknown>>;
  aggregates?: AggregateSource;
}

// ---- Exact decimals: an integer count of millionths (decimal Fields have at most 6 places) ----

const SCALE = 1_000_000n, LIMIT = 10n ** 21n;
class Dec {
  // No parameter property: the server runs this file with Node's type stripping, which cannot emit one.
  readonly n: bigint;
  constructor(n: bigint) { this.n = n; }
  static parse(s: string): Dec | undefined {
    const m = /^(-?)(\d{1,15})(?:\.(\d{1,6}))?$/.exec(s);
    if (!m) return undefined;
    const n = BigInt(m[2]! + (m[3] ?? "").padEnd(6, "0"));
    return new Dec(m[1] ? -n : n);
  }
  static of(v: number | Dec): Dec | undefined {
    if (v instanceof Dec) return v;
    return Number.isFinite(v) && Math.abs(v) < 1e15 ? Dec.parse(v.toFixed(6)) : undefined;
  }
  toString(): string {
    const a = this.n < 0n ? -this.n : this.n;
    const frac = (a % SCALE).toString().padStart(6, "0").replace(/0+$/, "");
    return `${this.n < 0n ? "-" : ""}${a / SCALE}${frac ? `.${frac}` : ""}`;
  }
}
/** Integer division rounded half away from zero. */
const divRound = (a: bigint, b: bigint): bigint => {
  const neg = (a < 0n) !== (b < 0n), x = a < 0n ? -a : a, y = b < 0n ? -b : b;
  const q = (2n * x + y) / (2n * y);
  return neg ? -q : q;
};
const dec = (n: bigint): Dec | undefined => (n > -LIMIT && n < LIMIT ? new Dec(n) : undefined);

type V = string | number | boolean | string[] | Dec | undefined;
const DAY = /^\d{4}-\d{2}-\d{2}$/, INSTANT = /^\d{4}-\d{2}-\d{2}T/, DECIMAL = /^-?\d{1,15}(\.\d{1,6})?$/;
const empty = (v: unknown): v is undefined | null | "" => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const isNum = (v: V): v is number | Dec => typeof v === "number" || v instanceof Dec;
const safe = (n: number): number | undefined => (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : undefined);
const dayMs = (d: string): number | undefined => {
  if (!DAY.test(d)) return undefined;
  const [y, m, dd] = d.split("-").map(Number), t = new Date(0);
  t.setUTCFullYear(y!, m! - 1, dd!);
  return t.getUTCMonth() === m! - 1 && t.getUTCDate() === dd ? t.getTime() : undefined;
};

function arith(fn: string, a: V, b: V): V {
  if (!isNum(a) || !isNum(b)) return undefined;
  if (typeof a === "number" && typeof b === "number") {
    if (fn === "div" && b === 0) return undefined;
    return safe(fn === "add" ? a + b : fn === "sub" ? a - b : fn === "mul" ? a * b : a / b);
  }
  const x = Dec.of(a), y = Dec.of(b);
  if (!x || !y) return undefined;
  switch (fn) {
    case "add": return dec(x.n + y.n);
    case "sub": return dec(x.n - y.n);
    case "mul": return dec(divRound(x.n * y.n, SCALE));
    default: return y.n === 0n ? undefined : dec(divRound(x.n * SCALE, y.n));
  }
}

function round(a: V, digits: V): V {
  const d = digits === undefined ? 0 : typeof digits === "number" ? digits : NaN;
  if (!Number.isInteger(d) || d < 0 || d > 6) return undefined;
  if (a instanceof Dec) { const unit = 10n ** BigInt(6 - d); return dec(divRound(a.n, unit) * unit); }
  if (typeof a !== "number") return undefined;
  const k = 10 ** d;
  return safe((Math.sign(a) * Math.round(Math.abs(a) * k)) / k);
}

/** -1, 0 or 1; undefined when the two values cannot be ordered against each other. */
function compare(a: V, b: V): number | undefined {
  if (isNum(a) && isNum(b)) {
    if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
    const x = Dec.of(a), y = Dec.of(b);
    return !x || !y ? undefined : x.n < y.n ? -1 : x.n > y.n ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") {
    // Instants keep their fractional digits as text, so compare them as times first.
    if (INSTANT.test(a) && INSTANT.test(b)) { const x = dateTimeKey(a, "UTC")!, y = dateTimeKey(b, "UTC")!; return x < y ? -1 : x > y ? 1 : 0; }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  return undefined;
}

function equal(a: V, b: V): boolean | undefined {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x) => b.includes(x));
  const c = compare(a, b);
  return c === undefined ? undefined : c === 0;
}

/**
 * Combines the values of one Field over a set of Records for `sum`, `avg`, `min` or `max` (README.md §6.3), as the server
 * and any other reader must: empty values are skipped; `sum` over none is 0, `avg`, `min` and `max` over none are empty.
 * A decimal Field sums and averages exactly, to 6 places rounded half away from zero, and stays a decimal string; a number
 * Field gives a number; `min` and `max` of a date or dateTime Field give the earliest or latest value. `count` is the
 * number of Records, which only the caller knows. Any value of the wrong kind, or an overflow, makes the result empty.
 */
export function combineValues(agg: Exclude<AggFn, "count">, type: "number" | "decimal" | "date" | "dateTime", values: readonly unknown[], timezone = "UTC"): EvalValue | undefined {
  const present = values.filter((v) => !empty(v)).map(v => type === "dateTime" && typeof v === "string" ? dateTimeInstant(v, timezone) : v);
  if (type === "date" || type === "dateTime") {
    if (agg !== "min" && agg !== "max") return undefined;
    const at = (v: unknown) => (typeof v !== "string" ? undefined : type === "date" ? dayMs(v) : Date.parse(v));
    let best: string | undefined, bestAt = 0;
    for (const v of present) {
      const t = at(v);
      if (t === undefined || Number.isNaN(t)) return undefined;
      const order = best === undefined ? 0 : type === "dateTime" ? compare(v as string, best)! : t - bestAt;
      if (best === undefined || (agg === "min" ? order < 0 : order > 0)) { best = v as string; bestAt = t; }
    }
    return best;
  }
  if (type === "number") {
    if (!present.every((v) => typeof v === "number" && Number.isFinite(v))) return undefined;
    const ns = present as number[];
    if (agg === "sum") return safe(ns.reduce((a, b) => a + b, 0));
    if (!ns.length) return undefined;
    if (agg === "avg") return safe(ns.reduce((a, b) => a + b, 0) / ns.length);
    return agg === "min" ? Math.min(...ns) : Math.max(...ns);
  }
  const ds = present.map((v) => (typeof v === "string" ? Dec.parse(v) : typeof v === "number" ? Dec.of(v) : undefined));
  if (ds.some((d) => d === undefined)) return undefined;
  const ns = (ds as Dec[]).map((d) => d.n), total = ns.reduce((a, b) => a + b, 0n);
  if (agg === "sum") return dec(total)?.toString();
  if (!ns.length) return undefined;
  if (agg === "avg") return dec(divRound(total, BigInt(ns.length)))?.toString();
  return new Dec(ns.reduce((a, b) => (agg === "min" ? (b < a ? b : a) : (b > a ? b : a)))).toString();
}

/** Evaluates an expression. Empty and every failure (division by zero, overflow, a wrong type) yield undefined. */
export function evaluateExpression(e: Expression, ctx: EvalContext): EvalValue | undefined {
  try {
    const v = evaluate(e, ctx, 0);
    return v instanceof Dec ? v.toString() : v;
  } catch (err) { if (err instanceof RangeError) return undefined; throw err; }
}

const fieldOf = (ctx: EvalContext, key: string): Field | undefined => ctx.entity?.fields.find((f) => f.key === key);
const isDecimal = (f: Field | undefined) => f?.type === "decimal" || ((f?.type === "computed" || f?.type === "rollup") && f.resultType === "decimal");

function readField(key: string, ctx: EvalContext, depth: number): V {
  if (!ctx.record) return undefined;
  const f = fieldOf(ctx, key);
  let raw: V | null;
  if (Object.hasOwn(ctx.record.values, key)) raw = ctx.record.values[key];
  else if (f?.type === "computed" || f?.type === "rollup") {
    // Validated Specs are acyclic; the guard only protects against an unvalidated one.
    if (depth > (ctx.entity?.fields.length ?? 32)) return undefined;
    const v = evaluate(f.expression, ctx, depth + 1);
    if (f.type === "computed") {
      if (f.resultType === "decimal" && typeof v === "number") return Dec.of(v);
      if (f.resultType === "number" && f.integer && (typeof v !== "number" || !Number.isInteger(v))) return undefined;
    }
    return v;
  } else return undefined;
  if (empty(raw)) return undefined;
  if (f?.type === "dateTime" && typeof raw === "string") return dateTimeInstant(raw, ctx.timezone ?? "UTC");
  return isDecimal(f) && typeof raw === "string" ? Dec.parse(raw) : raw;
}

function evaluate(n: Expression, ctx: EvalContext, depth: number): V {
  ctx.check?.();
  if ("agg" in n) {
    const r = ctx.record ? ctx.aggregates?.aggregate(n, ctx) : undefined;
    return empty(r) ? undefined : typeof r === "string" && DECIMAL.test(r) ? Dec.parse(r) : r;
  }
  if ("streak" in n) return ctx.record ? ctx.aggregates?.streak(n, ctx) : undefined;
  if ("var" in n) {
    if (n.var === "today") return ctx.today;
    if (n.var === "me") return empty(ctx.me) ? undefined : ctx.me;
    if (n.var.startsWith("app.")) {
      const key = n.var.slice(4), value = settingValue(ctx.appValues, key);
      if (empty(value)) return undefined;
      const type = ctx.settings?.find(s => s.key === key)?.type;
      return type === "decimal" && typeof value === "string" ? Dec.parse(value) : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : undefined;
    }
    const v = ctx.variables?.[n.var.slice(5)]?.value;
    return empty(v) || isObj(v) ? undefined : (v as EvalValue);
  }
  if ("this" in n) return empty(ctx.record?.id) ? undefined : ctx.record!.id;
  if ("value" in n) {
    if (n.type === "decimal") return typeof n.value === "string" ? Dec.parse(n.value) : undefined;
    if (n.type === "date" || n.type === "dateTime") {
      const r = normalizeInput({ id: "", key: "literal", label: "Literal", type: n.type }, n.value, { memberIds: new Set() });
      return r.ok ? r.value as string | undefined : undefined;
    }
    return n.value === "" ? undefined : n.value;
  }
  if ("field" in n) return readField(n.field, ctx, depth);

  const args = n.args ?? [], arg = (i: number): V => (i < args.length ? evaluate(args[i]!, ctx, depth) : undefined);
  switch (n.fn) {
    case "coalesce": for (let i = 0; i < args.length; i++) { const v = arg(i); if (v !== undefined) return v; } return undefined;
    case "isEmpty": return arg(0) === undefined;
    case "if": { const c = arg(0); return typeof c !== "boolean" ? undefined : c ? arg(1) : arg(2); }
    case "and": return args.every((_, i) => arg(i) === true);
    case "or": return args.some((_, i) => arg(i) === true);
    case "today": return ctx.today;
    case "now": return empty(ctx.now) ? undefined : ctx.now;
  }
  const v = args.map((_, i) => arg(i));
  if (v.some((x) => x === undefined)) return undefined;
  const [a, b] = v;
  switch (n.fn) {
    case "add": case "sub": case "mul": case "div": return arith(n.fn, a, b);
    case "round": return round(a, b);
    case "eq": return equal(a, b);
    case "ne": { const r = equal(a, b); return r === undefined ? undefined : !r; }
    case "lt": case "lte": case "gt": case "gte": {
      const c = compare(a, b);
      return c === undefined ? undefined : n.fn === "lt" ? c < 0 : n.fn === "lte" ? c <= 0 : n.fn === "gt" ? c > 0 : c >= 0;
    }
    case "not": return typeof a === "boolean" ? !a : undefined;
    case "daysBetween": {
      const x = typeof a === "string" ? dayMs(a) : undefined, y = typeof b === "string" ? dayMs(b) : undefined;
      return x === undefined || y === undefined ? undefined : Math.round((y - x) / 86_400_000);
    }
    case "addDays": {
      const x = typeof a === "string" ? dayMs(a) : undefined, days = b instanceof Dec ? Number(b.toString()) : b;
      if (x === undefined || typeof days !== "number" || !Number.isInteger(days)) return undefined;
      const t = new Date(x + days * 86_400_000), y = t.getUTCFullYear();
      if (Number.isNaN(t.getTime()) || y < 1 || y > 9999) return undefined;
      return t.toISOString().slice(0, 10);
    }
    case "concat": return v.every((x) => typeof x === "string") ? v.join("") : undefined;
    case "lower": return typeof a === "string" ? a.toLowerCase() : undefined;
    case "upper": return typeof a === "string" ? a.toUpperCase() : undefined;
    case "length": return typeof a === "string" ? [...a].length : undefined;
  }
  return undefined;
}

// ---- Filters: resolving var and this values ----

/** A filter value with every `var` and `this` resolved. */
export type BoundValue =
  | string | number | boolean | (string | number)[]
  | { relative: RelativeDate }
  | { currentPerson: true }
  /** One local day: a date Field equals it, a dateTime Field falls within it. */
  | { day: string }
  /** A range of local days, `end` excluded; compared as a {"relative": ...} range is. */
  | { range: PeriodRange }
  /** The `this` Field was empty: the condition matches no Record. */
  | { none: true };
export type BoundFilter =
  | { and: BoundFilter[] } | { or: BoundFilter[] } | { not: BoundFilter }
  | { field: string; op: FilterOp; value?: BoundValue };

/**
 * Resolves the `var` and `this` values of a filter against a context, leaving what the query engine
 * already understands. A condition whose value is an empty View Variable is dropped (an unset selector does not
 * restrict); a group left empty is dropped with it, and undefined means "no filter". An `eq` condition on a set
 * `option` variable with `orEmpty` also matches an empty Field: it becomes `{"or": [that condition, isEmpty]}`.
 */
export function bindFilter(f: Filter, ctx: EvalContext): BoundFilter | undefined {
  if ("and" in f || "or" in f) {
    const l = ("and" in f ? f.and : f.or).map((c) => bindFilter(c, ctx)).filter((c): c is BoundFilter => c !== undefined);
    return l.length === 0 ? undefined : "and" in f ? { and: l } : { or: l };
  }
  if ("not" in f) { const c = bindFilter(f.not, ctx); return c && { not: c }; }
  const v = f.value;
  if (!isObj(v) || !("var" in v || "this" in v)) return f as BoundFilter;
  const bound = (value: BoundValue): BoundFilter => ({ field: f.field, op: f.op, value });
  if ("this" in v) {
    const key = v.this as string, r = ctx.record;
    const raw = key === "$id" ? r?.id : r && Object.hasOwn(r.values, key) ? r.values[key] : evaluateExpression({ field: key }, ctx);
    return bound(empty(raw) || Array.isArray(raw) ? { none: true } : raw);
  }
  if (v.var === "today") return bound({ relative: "today" });
  if (v.var === "me") return bound({ currentPerson: true });
  if ((v.var as string).startsWith("app.")) {
    const key = (v.var as string).slice(4), value = settingValue(ctx.appValues, key);
    return bound(empty(value) || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ? { none: true } : value);
  }
  const x = ctx.variables?.[(v.var as string).slice(5)];
  if (!x || empty(x.value)) return undefined;
  if (x.type === "period") {
    if (!isObj(x.value)) return undefined;
    const range = x.value as unknown as PeriodRange;
    if ("offset" in v && v.offset === -1) {
      if (!x.unit) throw new PeriodRangeError("offset: -1 requires a declared period View Variable with a calendar unit");
      return bound({ range: previousPeriodRange(range, x.unit) });
    }
    return bound({ range });
  }
  if (isObj(x.value) || Array.isArray(x.value)) return undefined;
  const out = bound(x.type === "day" ? { day: String(x.value) } : (x.value as string | number | boolean));
  return x.orEmpty && x.type === "option" && f.op === "eq" ? { or: [out, { field: f.field, op: "isEmpty" }] } : out;
}
