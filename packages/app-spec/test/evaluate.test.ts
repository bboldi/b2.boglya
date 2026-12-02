import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  bindFilter, combineValues, evaluateExpression, type AggregateSource, type Entity, type EvalContext, type Expression, type Filter,
} from "../src/index.ts";
import { recipe } from "./helpers.ts";

// README.md §6: the non-aggregate part of the language, on one Record and a context.
const entity: Entity = {
  key: "task", label: "Task", titleField: "title",
  fields: [
    { key: "title", label: "Title", type: "text" },
    { key: "hours", label: "Hours", type: "number" },
    { key: "rate", label: "Rate", type: "decimal", scale: 2 },
    { key: "code", label: "Code", type: "text" },
    { key: "done", label: "Done", type: "boolean" },
    { key: "due", label: "Due", type: "date" },
    { key: "at", label: "At", type: "dateTime" },
    { key: "tags", label: "Tags", type: "multiChoice", options: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
    { key: "project", label: "Project", type: "relation", target: "project" },
    { key: "cost", label: "Cost", type: "computed", resultType: "decimal", scale: 2, expression: { fn: "mul", args: [{ field: "hours" }, { field: "rate" }] } },
    { key: "late", label: "Late", type: "computed", resultType: "boolean", expression: { fn: "and", args: [{ fn: "lt", args: [{ field: "due" }, { var: "today" }] }, { fn: "not", args: [{ field: "done" }] }] } },
    { key: "logged", label: "Logged", type: "rollup", resultType: "number", expression: { agg: "count", from: "log", via: "task" } },
  ],
};
const ctx = (values: Record<string, unknown> = {}, extra: Partial<EvalContext> = {}): EvalContext => ({
  entity, record: { id: "r_0000000000000001", values: values as never }, today: "2026-11-12", now: "2026-11-12T08:00:00Z", me: "u_me", ...extra,
});
const ev = (e: Expression, values?: Record<string, unknown>, extra?: Partial<EvalContext>) => evaluateExpression(e, ctx(values, extra));
const f = (field: string): Expression => ({ field });
const v = (value: string | number | boolean): Expression => ({ value });
const fn = (name: string, ...args: Expression[]) => ({ fn: name, args }) as Expression;

test("field, value, var and this read the Record and the context", () => {
  expect(ev(f("title"), { title: "Paint" })).toBe("Paint");
  expect(ev(f("title"), {})).toBeUndefined();
  expect(ev(f("title"), { title: "" })).toBeUndefined(); // absent equals empty
  expect(ev(f("tags"), { tags: [] })).toBeUndefined();
  expect(ev(v(3))).toBe(3);
  expect(ev({ var: "today" })).toBe("2026-11-12");
  expect(ev({ var: "me" })).toBe("u_me");
  expect(ev({ this: "$id" })).toBe("r_0000000000000001");
  expect(evaluateExpression({ this: "$id" }, { today: "2026-11-12" })).toBeUndefined();
  expect(evaluateExpression(f("title"), { today: "2026-11-12" })).toBeUndefined();
});

test("View Variables: by name, empty when unset; a period has no single value", () => {
  const variables = { day: { type: "day", value: "2026-11-10" }, who: { type: "person" }, month: { type: "period", value: { start: "2026-11-01", end: "2026-12-01" } } } as const;
  expect(ev({ var: "view.day" }, {}, { variables })).toBe("2026-11-10");
  expect(ev({ var: "view.who" }, {}, { variables })).toBeUndefined();
  expect(ev({ var: "view.month" }, {}, { variables })).toBeUndefined();
  expect(ev({ var: "view.nope" }, {}, { variables })).toBeUndefined();
  expect(ev(fn("eq", f("due"), { var: "view.day" }), { due: "2026-11-10" }, { variables })).toBe(true);
});

test("arithmetic: numbers stay numbers; any decimal makes the result an exact decimal", () => {
  expect(ev(fn("add", v(1), v(2)))).toBe(3);
  expect(ev(fn("div", v(1), v(4)))).toBe(0.25);
  expect(ev(fn("add", f("rate"), v(1)), { rate: "0.10" })).toBe("1.1");
  expect(ev(fn("add", f("rate"), f("rate")), { rate: "0.10" })).toBe("0.2"); // not 0.30000000000000004 territory
  expect(ev(fn("mul", f("hours"), f("rate")), { hours: 3, rate: "19.99" })).toBe("59.97");
  expect(ev(fn("div", f("rate"), v(3)), { rate: "10.00" })).toBe("3.333333");
  expect(ev(fn("sub", f("rate"), v(20)), { rate: "12.50" })).toBe("-7.5");
  expect(ev(fn("mul", f("rate"), f("rate")), { rate: "999999999999999" })).toBeUndefined(); // overflow yields empty
});

test("failures yield empty, never an error", () => {
  expect(ev(fn("div", v(1), v(0)))).toBeUndefined();
  expect(ev(fn("div", f("rate"), v(0)), { rate: "1.00" })).toBeUndefined();
  expect(ev(fn("add", v(Number.MAX_SAFE_INTEGER), v(10)))).toBeUndefined();
  expect(ev(fn("add", f("title"), v(1)), { title: "x" })).toBeUndefined();
  expect(ev(fn("add", f("hours"), v(1)), {})).toBeUndefined(); // an empty argument makes the result empty
  expect(ev(fn("addDays", f("due"), v(1.5)), { due: "2026-11-12" })).toBeUndefined();
  let deep: Expression = v(1);
  for (let i = 0; i < 20000; i++) deep = fn("round", deep);
  expect(ev(deep)).toBeUndefined();
});

test("round: half away from zero, to 0..6 digits", () => {
  expect(ev(fn("round", v(2.5)))).toBe(3);
  expect(ev(fn("round", v(-2.5)))).toBe(-3);
  expect(ev(fn("round", v(1.2345), v(2)))).toBe(1.23);
  expect(ev(fn("round", f("rate"), v(1)), { rate: "1.25" })).toBe("1.3");
  expect(ev(fn("round", f("rate")), { rate: "-0.50" })).toBe("-1");
  expect(ev(fn("round", v(1), v(7)))).toBeUndefined();
});

test("comparisons: by value, with numbers and decimals mixed and instants compared as times", () => {
  expect(ev(fn("eq", f("rate"), v(1.5)), { rate: "1.50" })).toBe(true);
  expect(ev(fn("gt", f("rate"), f("hours")), { rate: "10.00", hours: 9 })).toBe(true);
  expect(ev(fn("lt", f("code"), v("b")), { code: "a" })).toBe(true);
  expect(ev(fn("eq", f("code"), v("1.50")), { code: "1.5" })).toBe(false); // text stays text
  expect(ev(fn("lt", f("due"), { var: "today" }), { due: "2026-11-11" })).toBe(true);
  expect(ev(fn("lt", f("at"), fn("now")), { at: "2026-11-12T07:59:59.5Z" })).toBe(true);
  expect(ev(fn("gt", f("at"), v("2026-11-12T08:00:00Z")), { at: "2026-11-12T08:00:00.5Z" })).toBe(true);
  expect(ev(fn("eq", f("tags"), f("tags")), { tags: ["a", "b"] })).toBe(true);
  expect(ev(fn("ne", f("project"), { this: "$id" }), { project: "r_0000000000000002" })).toBe(true);
  expect(ev(fn("lte", f("done"), v(true)), { done: false })).toBe(true);
  expect(ev(fn("eq", f("hours"), f("title")), { hours: 1, title: "1" })).toBeUndefined();
  expect(ev(fn("eq", f("hours"), v(1)), {})).toBeUndefined();
});

test("and, or treat empty as false; not, if and coalesce follow README §6.4", () => {
  expect(ev(fn("and", f("done"), v(true)), {})).toBe(false);
  expect(ev(fn("or", f("done"), v(true)), {})).toBe(true);
  expect(ev(fn("not", f("done")), {})).toBeUndefined();
  expect(ev(fn("if", f("done"), v("yes"), v("no")), { done: false })).toBe("no");
  expect(ev(fn("if", f("done"), v("yes"), fn("div", v(1), v(0))), { done: true })).toBe("yes"); // only the taken branch
  expect(ev(fn("if", f("done"), v("yes"), v("no")), {})).toBeUndefined();
  expect(ev(fn("coalesce", f("title"), v("Untitled")), {})).toBe("Untitled");
  expect(ev(fn("isEmpty", f("title")), {})).toBe(true);
  expect(ev(fn("isEmpty", f("title")), { title: "x" })).toBe(false);
});

test("dates and text", () => {
  expect(ev(fn("today"))).toBe("2026-11-12");
  expect(ev(fn("now"))).toBe("2026-11-12T08:00:00Z");
  expect(ev(fn("daysBetween", f("due"), { var: "today" }), { due: "2026-11-02" })).toBe(10);
  expect(ev(fn("daysBetween", { var: "today" }, f("due")), { due: "2026-11-02" })).toBe(-10);
  expect(ev(fn("addDays", f("due"), v(30)), { due: "2026-02-28" })).toBe("2026-03-30");
  expect(ev(fn("addDays", f("due"), v(-1)), { due: "2024-03-01" })).toBe("2024-02-29");
  expect(ev(fn("daysBetween", v("2026-02-30"), { var: "today" }))).toBeUndefined();
  expect(ev(fn("concat", f("title"), v(" / "), f("code")), { title: "Paint", code: "A1" })).toBe("Paint / A1");
  expect(ev(fn("upper", f("title")), { title: "Paint" })).toBe("PAINT");
  expect(ev(fn("lower", f("title")), { title: "Paint" })).toBe("paint");
  expect(ev(fn("length", f("title")), { title: "🙂ok" })).toBe(3);
});

test("derived Fields: a given value is used; otherwise the Field's own expression is evaluated", () => {
  expect(ev(f("cost"), { hours: 2, rate: "10.50" })).toBe("21");
  expect(ev(f("cost"), { cost: "99.00", hours: 2, rate: "10.50" })).toBe("99");
  expect(ev(f("late"), { due: "2026-11-01", done: false })).toBe(true);
  expect(ev(fn("add", f("cost"), v(1)), { hours: 2, rate: "10.50" })).toBe("22");
});

test("aggregates and streaks come from the caller's AggregateSource; without one they are empty", () => {
  const seen: string[] = [];
  const aggregates: AggregateSource = {
    aggregate: (n, c) => { seen.push(`${n.agg} ${n.from} for ${c.record?.id}`); return n.agg === "sum" ? "12.50" : 4; },
    streak: (n) => n.streak.atLeast + 6,
  };
  const count: Expression = { agg: "count", from: "log", via: "task" };
  expect(ev(fn("gt", count, v(0)))).toBeUndefined();
  expect(ev(fn("gt", count, v(0)), {}, { aggregates })).toBe(true);
  expect(ev({ agg: "sum", from: "log", via: "task", field: "amount" }, {}, { aggregates })).toBe("12.5");
  expect(ev(fn("add", { agg: "sum", from: "log", via: "task", field: "amount" }, v(1)), {}, { aggregates })).toBe("13.5");
  expect(ev({ streak: { from: "log", via: "task", dateField: "day", period: "day", atLeast: 1 } }, {}, { aggregates })).toBe(7);
  // A Rollup Field with no supplied value is evaluated through the same source.
  expect(ev(f("logged"), {}, { aggregates })).toBe(4);
  expect(ev(f("logged"), { logged: 9 }, { aggregates })).toBe(9);
  expect(seen[0]).toBe("count log for r_0000000000000001");
  // No Record, no aggregate.
  expect(evaluateExpression(count, { today: "2026-11-12", aggregates })).toBeUndefined();
});

test("the habit check of Recipe 2 evaluates from a count", () => {
  const { spec } = recipe(2);
  const state: Expression = spec.views[0].blocks[1].leading.state;
  const run = (n: number) => evaluateExpression(state, { entity: spec.entities[0], record: { id: "r_1", values: {} }, today: "2026-11-12", aggregates: { aggregate: () => n, streak: () => 0 } });
  expect(run(0)).toBe(false);
  expect(run(1)).toBe(true);
});

// ---- bindFilter ----

const bind = (flt: Filter, extra: Partial<EvalContext> = {}, values: Record<string, unknown> = { project: "r_0000000000000002", due: "2026-11-20", hours: 2 }) => bindFilter(flt, ctx(values, extra));

test("bindFilter: today, me and literal values pass through as the forms the query engine takes", () => {
  expect(bind({ field: "day", op: "eq", value: { var: "today" } })).toEqual({ field: "day", op: "eq", value: { relative: "today" } });
  expect(bind({ field: "$createdBy", op: "eq", value: { var: "me" } })).toEqual({ field: "$createdBy", op: "eq", value: { currentPerson: true } });
  const plain: Filter = { and: [{ field: "done", op: "eq", value: false }, { not: { field: "title", op: "isEmpty" } }, { field: "due", op: "eq", value: { relative: "thisWeek" } }] };
  expect(bind(plain)).toEqual(plain);
});

test("bindFilter: this reads the Record in scope; an empty Field matches nothing", () => {
  expect(bind({ field: "task", op: "eq", value: { this: "$id" } })).toEqual({ field: "task", op: "eq", value: "r_0000000000000001" });
  expect(bind({ field: "project", op: "eq", value: { this: "project" } })).toEqual({ field: "project", op: "eq", value: "r_0000000000000002" });
  expect(bind({ field: "amount", op: "gt", value: { this: "hours" } })).toEqual({ field: "amount", op: "gt", value: 2 });
  expect(bind({ field: "day", op: "eq", value: { this: "title" } })).toEqual({ field: "day", op: "eq", value: { none: true } });
  expect(bind({ field: "price", op: "lt", value: { this: "cost" } }, {}, { hours: 2, rate: "10.50" })).toEqual({ field: "price", op: "lt", value: "21" });
});

test("bindFilter: View Variables by type; a condition on an unset one is dropped", () => {
  const variables = {
    day: { type: "day", value: "2026-11-10" }, month: { type: "period", value: { start: "2026-11-01", end: "2026-12-01" } },
    who: { type: "person", value: "u_2" }, cat: { type: "option" }, q: { type: "text", value: "" }, sel: { type: "record", value: "r_0000000000000009" },
  } as const;
  const b = (flt: Filter) => bind(flt, { variables });
  expect(b({ field: "day", op: "eq", value: { var: "view.day" } })).toEqual({ field: "day", op: "eq", value: { day: "2026-11-10" } });
  expect(b({ field: "date", op: "eq", value: { var: "view.month" } })).toEqual({ field: "date", op: "eq", value: { range: { start: "2026-11-01", end: "2026-12-01" } } });
  expect(b({ field: "assignee", op: "eq", value: { var: "view.who" } })).toEqual({ field: "assignee", op: "eq", value: "u_2" });
  expect(b({ field: "project", op: "eq", value: { var: "view.sel" } })).toEqual({ field: "project", op: "eq", value: "r_0000000000000009" });
  expect(b({ field: "category", op: "eq", value: { var: "view.cat" } })).toBeUndefined();
  expect(b({ and: [{ field: "done", op: "eq", value: false }, { field: "category", op: "eq", value: { var: "view.cat" } }] })).toEqual({ and: [{ field: "done", op: "eq", value: false }] });
  expect(b({ and: [{ or: [{ field: "title", op: "contains", value: { var: "view.q" } }] }, { not: { field: "category", op: "eq", value: { var: "view.cat" } } }] })).toBeUndefined();
});

test("bindFilter: orEmpty on an option variable also matches an empty Field, only for eq and only while an option is chosen", () => {
  const eq: Filter = { field: "store", op: "eq", value: { var: "view.store" } };
  const b = (flt: Filter, value?: string, orEmpty = true) => bind(flt, { variables: { store: { type: "option", value, orEmpty } } });
  expect(b(eq, "lidl")).toEqual({ or: [{ field: "store", op: "eq", value: "lidl" }, { field: "store", op: "isEmpty" }] });
  expect(b(eq, "lidl", false)).toEqual({ field: "store", op: "eq", value: "lidl" });
  expect(b(eq)).toBeUndefined();
  expect(b({ field: "store", op: "ne", value: { var: "view.store" } }, "lidl")).toEqual({ field: "store", op: "ne", value: "lidl" });
  expect(b({ and: [{ field: "bought", op: "eq", value: false }, eq] }, "aldi"))
    .toEqual({ and: [{ field: "bought", op: "eq", value: false }, { or: [{ field: "store", op: "eq", value: "aldi" }, { field: "store", op: "isEmpty" }] }] });
});

test("the package loads under Node's type stripping, which is how the server runs it", () => {
  // Strip-only mode rejects syntax that needs emitting (parameter properties, enums); tsc and vitest do not notice.
  const index = new URL("../src/index.ts", import.meta.url).href;
  const script = `import(${JSON.stringify(index)}).then((m) => console.log(typeof m.evaluateExpression, typeof m.validateSpec))`;
  const out = execFileSync(process.execPath, ["--no-warnings", "-e", script], { encoding: "utf8" });
  expect(out.trim()).toBe("function function");
});

test("combineValues: exact decimals, numbers, earliest and latest dates, and the empty-set rules", () => {
  expect(combineValues("sum", "decimal", ["0.10", "0.20", null, "1"])).toBe("1.3");
  expect(combineValues("avg", "decimal", ["1", "2", "2"])).toBe("1.666667");
  expect(combineValues("min", "decimal", ["-1.5", "2"])).toBe("-1.5");
  expect(combineValues("sum", "decimal", [])).toBe("0");
  expect(combineValues("sum", "number", [])).toBe(0);
  expect(combineValues("avg", "number", [])).toBeUndefined();
  expect(combineValues("max", "number", [3, 9, undefined, 4])).toBe(9);
  expect(combineValues("avg", "number", [1, 2])).toBe(1.5);
  expect(combineValues("min", "date", ["2026-11-03", "2026-01-31", ""])).toBe("2026-01-31");
  expect(combineValues("max", "dateTime", ["2026-11-03T10:00:00Z", "2026-11-03T11:00:00.5Z"])).toBe("2026-11-03T11:00:00.5Z");
  expect(combineValues("sum", "date", ["2026-11-03"])).toBeUndefined();
  expect(combineValues("sum", "number", ["3"])).toBeUndefined();
  expect(combineValues("max", "date", ["2026-02-30"])).toBeUndefined();
});
