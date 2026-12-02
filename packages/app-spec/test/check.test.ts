import { test, expect } from "vitest";
import { BUDGETS, checkExpressions } from "../src/index.ts";
import { CHECK, ENTRY, HABIT, HABITS, LIST, TODAY, expectIssue, expectIssues, habit, mut, recipe } from "./helpers.ts";

// README.md §6 to §10: the type checker alone, on schema-valid Specs. Recipe 2 is the accepting case of most rules.
const chk = (s: any) => checkExpressions(s).issues;
const PROGRESS = `${LIST}/supporting/1`;
const count = (extra: object = {}) => ({ agg: "count", from: "entry", via: "habit", ...extra });
/** Adds an Action to habit; it becomes /entities/0/actions/2. */
const withAction = (steps: unknown[], needs?: unknown[]) => mut((s) => { s.entities[0].actions.push({ key: "extra", label: "Extra", ...(needs ? { needs } : {}), steps }); });
const STEP = `${HABIT}/actions/2/steps/0`;
const tasks = () => recipe(6).spec;

test("the Recipes type-check, and the checker reports what each Action needs", () => {
  for (let n = 1; n <= 6; n++) expect(chk(recipe(n).spec)).toEqual([]);
  const info = checkExpressions(habit()).actions.get("habit")!.get("log_day")!;
  expect([...info.needs]).toEqual([["day", { type: "day", entity: undefined, field: undefined }]]);
  expect(info.usesRecord).toBe(true);
});

// ---- §6 Expressions ----

test("field: must be a Field of the Record in scope, and not a file", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].state = { field: "zzz" }; })), `${PROGRESS}/state`, /unknown Field "zzz" of habit/);
  const s = mut((x) => { x.entities[0].fields.push({ key: "photo", label: "Photo", type: "file" }); x.views[0].blocks[1].supporting[1].visibleWhen = { fn: "isEmpty", args: [{ field: "photo" }] }; });
  expectIssue(chk(s), `${PROGRESS}/visibleWhen/args/0`, /file Field/);
});

test("field: Relation typing is retained, but Computed Fields cannot resolve another Record", () => {
  const s = mut((x) => { x.entities[1].fields.push({ key: "linked", label: "Linked", type: "computed", resultType: "boolean", expression: { fn: "not", args: [{ fn: "isEmpty", args: [{ field: "habit" }] }] } }); });
  expectIssue(chk(s), `${ENTRY}/fields/2/expression/args/0/args/0`, /cannot read a Relation/);
  const bad = mut((x) => { x.entities[1].fields.push({ key: "linked", label: "Linked", type: "computed", resultType: "boolean", expression: { fn: "eq", args: [{ field: "habit" }, { value: "x" }] } }); });
  expect(chk(bad)).toEqual(expect.arrayContaining([expect.objectContaining({ path: `${ENTRY}/fields/2/expression/args/1`, message: expect.stringMatching(/same type/) }), expect.objectContaining({ message: expect.stringContaining("cannot read a Relation") })]));
});

test("fn: argument types and counts", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].target = { fn: "add", args: [{ field: "target" }, { value: "a" }] }; })), `${PROGRESS}/target/args/1`);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].target = { fn: "round", args: [] }; })), `${PROGRESS}/target`, /takes 1 to 2/);
});

test("budget: an expression is at most 8 levels deep and has at most 50 nodes", () => {
  const nest = (n: number) => { let e: any = { field: "target" }; for (let i = 0; i < n; i++) e = { fn: "round", args: [e] }; return e; };
  expect(chk(mut((s) => { s.views[0].blocks[1].supporting[1].target = nest(7); }))).toEqual([]); // depth 8
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].target = nest(8); })), `${PROGRESS}/target`, /9 levels deep; at most 8/);
  const wide = { fn: "and", args: Array.from({ length: 6 }, () => ({ fn: "and", args: Array(8).fill({ value: true }) })) }; // 55 nodes
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].visibleWhen = wide; })), `${PROGRESS}/visibleWhen`, /55 nodes; at most 50/);
});

test("agg: from is an Entity and via a Relation of it that points to this Record's Entity (one hop)", () => {
  const E = `${HABIT}/fields/3/expression`;
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].expression.from = "nope"; })), `${E}/from`, /not an Entity/);
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].expression.via = "day"; })), `${E}/via`, /is a date Field\. Use habit\./);
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].expression.via = "zzz"; })), `${E}/via`, /not a Field of entry/);
  // The other direction is not a hop an aggregate can make: habit has no Relation to entry.
  const back = mut((s) => { s.entities[1].fields.push({ key: "n", label: "N", type: "rollup", resultType: "number", expression: { agg: "count", from: "habit", via: "name" } }); });
  expectIssue(chk(back), `${ENTRY}/fields/2/expression/via`, /habit has no Relation to entry/);
  expectIssue(chk(mut((s) => { s.entities[0].fields[4].expression.streak.via = "day"; })), `${HABIT}/fields/4/expression/streak/via`);
});

test("agg: count takes no field; the others need a Field of the right type", () => {
  const E = `${HABIT}/fields/3/expression`;
  // The progress Control reads week_count as a number, so it goes when the Field's type is under test.
  const set = (o: object, extra: object = {}) => mut((s) => { Object.assign(s.entities[0].fields[3].expression, o); Object.assign(s.entities[0].fields[3], extra); s.views[0].blocks[1].supporting.pop(); });
  expectIssue(chk(set({ field: "day" })), `${E}/field`, /count takes no field/);
  expectIssue(chk(set({ agg: "sum" })), E, /sum needs a "field" of entry/);
  expectIssue(chk(set({ agg: "sum", field: "day" })), `${E}/field`, /number or decimal Field/);
  expectIssue(chk(set({ agg: "max", field: "zzz" })), `${E}/field`, /not a Field of entry/);
  expect(chk(set({ agg: "max", field: "day" }, { resultType: "date" }))).toEqual([]);
  expectIssue(chk(set({ agg: "max", field: "day" })), `${HABIT}/fields/3`, /resultType number but its expression produces date/);
});

test("streak: dateField is a date or dateTime Field of from", () => {
  expectIssue(chk(mut((s) => { s.entities[0].fields[4].expression.streak.dateField = "habit"; })), `${HABIT}/fields/4/expression/streak/dateField`);
});

test("var: view.* only inside a View that declares it; never in a derived Field or a Record's detail", () => {
  const rollup = mut((s) => { s.entities[0].fields[3].expression.where.and[0].value = { var: "view.day" }; });
  expectIssue(chk(rollup), `${HABIT}/fields/3/expression/where/and/0/value`, /Rollup Field cannot read the View Variable "day".*outside any View/);
  const computed = mut((s) => { s.entities[0].fields.push({ key: "c", label: "C", type: "computed", resultType: "date", expression: { var: "view.day" } }); });
  expectIssue(chk(computed), `${HABIT}/fields/5/expression`, /Computed Field cannot read/);
  expect(chk(mut((s) => { s.entities[0].fields.push({ key: "c", label: "C", type: "computed", resultType: "date", expression: { var: "today" } }); }))).toEqual([]);
  const block = mut((s) => { s.views[0].blocks[0].filter.and[0].value = { var: "view.nope" }; });
  expectIssue(chk(block), `${TODAY}/blocks/0/filter/and/0/value`, /not declared in View "today" \(declared: day\)/);
  const detail = mut((s) => { s.entities[0].detail = { fields: [{ field: "name", visibleWhen: { fn: "eq", args: [{ var: "view.day" }, { var: "today" }] } }] }; });
  expectIssue(chk(detail), `${HABIT}/detail/fields/0/visibleWhen/args/0`, /detail cannot read/);
});

test("var: a period variable is a range, usable as a filter value only", () => {
  const s = recipe(5).spec;
  expect(chk(s)).toEqual([]);
  s.views[0].blocks[3].rowEmphasis = [{ when: { fn: "eq", args: [{ field: "date" }, { var: "view.month" }] }, use: "success" }];
  expectIssue(chk(s), "/views/0/blocks/3/rowEmphasis/0/when/args/1", /period variable/);
});

test("where an aggregate may stand: Rollup Fields and per-row parts, not Computed Fields, Actions or Blocks", () => {
  const computed = mut((s) => { s.entities[0].fields.push({ key: "c", label: "C", type: "computed", resultType: "number", expression: count() }); });
  expectIssue(chk(computed), `${HABIT}/fields/5/expression`, /make this a Rollup Field/);
  expectIssue(chk(withAction([{ update: "habit", values: { target: count() } }])), `${STEP}/values/target`, /Action step cannot aggregate/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].visibleWhen = { fn: "gt", args: [count(), { value: 0 }] }; })), `${LIST}/visibleWhen/args/0`, /row part or rowEmphasis/);
  expect(chk(mut((s) => { s.views[0].blocks[1].rowEmphasis = [{ when: { fn: "gt", args: [count(), { value: 3 }] }, use: "success" }]; }))).toEqual([]);
});

test("a Block has no Record: field and this belong in row parts", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].visibleWhen = { field: "active" }; })), `${LIST}/visibleWhen`, /needs a Record/);
  expect(chk(mut((s) => { s.views[0].blocks[1].visibleWhen = { fn: "eq", args: [{ var: "view.day" }, { var: "today" }] }; }))).toEqual([]);
});

test("Rollup Field: needs an aggregate, a matching resultType, and scale when decimal", () => {
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].expression = { field: "target" }; })), `${HABIT}/fields/3/expression`, /no aggregate or streak/);
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].resultType = "boolean"; s.views[0].blocks[1].supporting.pop(); })), `${HABIT}/fields/3`, /resultType boolean but its expression produces number/);
  expectIssue(chk(mut((s) => { s.entities[0].fields[3].resultType = "decimal"; })), `${HABIT}/fields/3/scale`);
  const ratio = { fn: "gt", args: [count(), { field: "target" }] };
  expect(chk(mut((s) => { s.entities[0].fields[3] = { key: "over", label: "Over", type: "rollup", resultType: "boolean", expression: ratio }; s.views[0].blocks[1].supporting.pop(); }))).toEqual([]);
});

test("derived Fields must not depend on themselves, also through a where", () => {
  const direct = mut((s) => { s.entities[0].fields.push(
    { key: "a", label: "A", type: "computed", resultType: "number", expression: { field: "b" } },
    { key: "b", label: "B", type: "computed", resultType: "number", expression: { field: "a" } }); });
  expectIssue(chk(direct), `${HABIT}/fields/5`, /depends on itself through a cycle/);
  const through = mut((s) => { s.entities[0].fields.push(
    { key: "c", label: "C", type: "computed", resultType: "date", expression: { fn: "if", args: [{ fn: "gt", args: [{ field: "r" }, { value: 0 }] }, { fn: "today" }, { fn: "today" }] } },
    { key: "r", label: "R", type: "rollup", resultType: "number", expression: count({ where: { field: "day", op: "eq", value: { this: "c" } } }) }); });
  expect(chk(through)).toEqual(expect.arrayContaining([expect.objectContaining({ path: `${HABIT}/fields/5`, message: expect.stringMatching(/cycle/) }), expect.objectContaining({ message: expect.stringContaining('Rollup Field "r" cannot be read') })]));
});

/** e0 <- e1 <- ... <- en by a Relation `up`; each but the last sums the `r` (or, at the end, `x`) of the next. */
const chain = (n: number) => ({
  dslVersion: "2", name: "Chain",
  entities: Array.from({ length: n + 1 }, (_, i) => ({
    key: `e${i}`, label: `E${i}`, titleField: "title",
    fields: [
      { key: "title", label: "Title", type: "text" },
      { key: "x", label: "X", type: "number" },
      ...(i > 0 ? [{ key: "up", label: "Up", type: "relation", target: `e${i - 1}` }] : []),
      ...(i < n ? [{ key: "r", label: "R", type: "rollup", resultType: "number", expression: { agg: "sum", from: `e${i + 1}`, via: "up", field: i + 1 < n ? "r" : "x" } }] : []),
    ],
  })),
});

test("budget: a Rollup chain crosses at most 3 aggregates", () => {
  expect(BUDGETS.rollupChainDepth).toBe(3);
  expect(chk(chain(3))).toEqual([]);
  expectIssue(chk(chain(4)), "/entities/0/fields/2", /chain of 4 aggregates; at most 3/);
});

test("budget: at most 8 aggregates and streaks in the Rollup Fields of one Entity", () => {
  const sum = (n: number): any => (n === 1 ? count() : { fn: "add", args: [count(), sum(n - 1)] });
  const more = (n: number) => mut((s) => { s.entities[0].fields.push({ key: "more", label: "More", type: "rollup", resultType: "number", expression: sum(n) }); });
  expect(chk(more(6))).toEqual([]); // 2 + 6
  expectIssue(chk(more(7)), `${HABIT}/fields`, /9 aggregates and streaks; at most 8/);
});

test("budget: at most 4 aggregates and streaks per Block row", () => {
  const rules = (n: number) => mut((s) => { s.views[0].blocks[1].rowEmphasis = Array.from({ length: n }, (_, i) => ({ when: { fn: "gt", args: [count(), { value: i }] }, use: "success" })); });
  expect(chk(rules(3))).toEqual([]); // the check's count + 3
  expectIssue(chk(rules(4)), LIST, /5 aggregates and streaks per row; at most 4/);
});

// ---- §7 Filters ----

test("filter: Block Rollup predicates use result types; where predicates stay restricted", () => {
  expect(chk(mut((s) => { s.views[0].blocks[1].filter = { field: "streak", op: "gt", value: 0 }; }))).toEqual([]);
  expectIssue(chk(mut((s) => { s.entities[0].actions[1].steps[0].where = { field: "week_count", op: "gt", value: 0 }; s.entities[0].actions[1].steps[0].trash = "habit"; delete s.entities[0].actions[1].needs; })), `${HABIT}/actions/1/steps/0/where/field`, /cannot be used in a where filter/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].filter = { field: "active", op: "contains", value: "x" }; })), `${LIST}/filter/op`);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].filter = { field: "active", op: "eq", value: 7 }; })), `${LIST}/filter`);
});

test("filter value var: must fit the Field it is compared with", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].filter = { field: "name", op: "eq", value: { var: "view.day" } }; })), `${LIST}/filter/value`, /is a day, which cannot be compared with the text Field "name"/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].leading.state.args[0].where.and[0].op = "in"; })), `${CHECK}/state/args/0/where/and/0/op`, /use eq/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].leading.state.args[0].where.and[1].value = { var: "today" }; })), `${CHECK}/state/args/0/where/and/1/value`);
  // today and me are the var forms of {"relative": "today"} and {"currentPerson": true}.
  expect(chk(mut((s) => { const w = s.entities[0].fields[4].expression.streak; w.where = { and: [{ field: "$createdBy", op: "eq", value: { var: "me" } }, { field: "day", op: "lte", value: { var: "today" } }, { field: "$createdAt", op: "lte", value: { var: "today" } }] }; }))).toEqual([]);
});

test("filter value var: option, text and person variables", () => {
  const withVar = (variable: object, filter: object) => mut((s) => { s.views[0].variables = [variable]; s.views[0].blocks[0].filter = filter; }, tasks);
  const st = { name: "st", type: "option", entity: "task", field: "status" };
  expect(chk(withVar(st, { field: "status", op: "eq", value: { var: "view.st" } }))).toEqual([]);
  expectIssue(chk(withVar(st, { field: "title", op: "eq", value: { var: "view.st" } })), "/views/0/blocks/0/filter/value", /option of task\.status/);
  expect(chk(withVar({ name: "q", type: "text" }, { field: "title", op: "contains", value: { var: "view.q" } }))).toEqual([]);
  expect(chk(withVar({ name: "who", type: "person" }, { or: [{ field: "assignee", op: "eq", value: { var: "view.who" } }, { field: "$createdBy", op: "eq", value: { var: "view.who" } }] }))).toEqual([]);
  expectIssue(chk(withVar({ name: "who", type: "person" }, { field: "status", op: "eq", value: { var: "view.who" } })), "/views/0/blocks/0/filter/value");
});

test("filter value this: needs a Record, and must fit the Field", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].filter = { field: "name", op: "eq", value: { this: "name" } }; })), `${LIST}/filter/value`, /needs a Record/);
  // In an Action of entry, this is an entry, which a Relation to habit cannot hold.
  const own = mut((s) => { s.entities[1].actions = [{ key: "clear", label: "Clear", steps: [{ trash: "entry", where: { field: "habit", op: "eq", value: { this: "$id" } } }] }]; });
  expectIssue(chk(own), `${ENTRY}/actions/0/steps/0/where/value`, /a Record of entry/);
  const sameDay = mut((s) => { s.entities[1].actions = [{ key: "clear", label: "Clear", steps: [{ trash: "entry", where: { and: [{ field: "day", op: "eq", value: { this: "day" } }, { field: "habit", op: "eq", value: { this: "habit" } }] } }] }]; });
  expect(chk(sameDay)).toEqual([]);
  const rollup = mut((s) => { s.entities[0].actions[1].steps[0].where.and[0].value = { this: "week_count" }; });
  expectIssue(chk(rollup), `${HABIT}/actions/1/steps/0/where/and/0/value`, /a rollup Field cannot be used as a filter value/);
  const unknown = mut((s) => { s.entities[0].actions[1].steps[0].where.and[0].value = { this: "zzz" }; });
  expectIssue(chk(unknown), `${HABIT}/actions/1/steps/0/where/and/0/value`, /unknown Field "zzz" of habit/);
});

// ---- §8 Actions ----

test("action needs: exactly the View Variables its steps read, each well-formed", () => {
  expectIssue(chk(withAction([{ open: "form" }], [{ name: "x", type: "text" }])), `${HABIT}/actions/2/needs/0`, /no step reads view\.x/);
  expectIssue(chk(withAction([{ create: "entry", values: { habit: { this: "$id" }, day: { var: "view.day" } } }])), `${STEP}/values/day`, /does not list it in "needs"/);
  expectIssue(chk(withAction([{ trash: "entry", where: { field: "day", op: "eq", value: { var: "view.day" } } }])), `${STEP}/where/value`, /"needs"/);
  const need = (n: object) => chk(withAction([{ trash: "entry", where: { field: "day", op: "eq", value: { var: "view.d" } } }], [{ name: "d", ...n }]));
  expect(need({ type: "day" })).toEqual([]);
  expect(need({ type: "period" })).toEqual([]);
  expectIssue(need({ type: "day", entity: "habit" }), `${HABIT}/actions/2/needs/0`, /takes no "entity"/);
  expectIssues(need({ type: "record" }), [`${HABIT}/actions/2/needs/0`, `${STEP}/where/value`]);
  expectIssues(need({ type: "option", entity: "habit", field: "name" }), [`${HABIT}/actions/2/needs/0`, `${STEP}/where/value`]);
  const dup = withAction([{ trash: "entry", where: { field: "day", op: "eq", value: { var: "view.d" } } }], [{ name: "d", type: "day" }, { name: "d", type: "day" }]);
  expectIssue(chk(dup), `${HABIT}/actions/2/needs/1`, /Duplicate/);
});

test("action steps: open and navigate only last; navigate names a View", () => {
  expectIssue(chk(withAction([{ open: "form" }, { trash: "habit" }])), STEP, /only be the last step/);
  expectIssue(chk(withAction([{ navigate: "habits" }, { trash: "habit" }])), STEP, /only be the last step/);
  expectIssue(chk(withAction([{ navigate: "nope" }])), `${STEP}/navigate`, /not a View of this App \(Views: today, habits\)/);
  expect(chk(withAction([{ update: "habit", values: { active: { value: false } } }, { navigate: "habits" }]))).toEqual([]);
});

test("action targets: without where a step changes this Record, so it names the Action's own Entity", () => {
  expectIssue(chk(withAction([{ update: "entry", values: { day: { var: "today" } } }])), STEP, /add a "where"/);
  expectIssue(chk(withAction([{ trash: "entry" }])), STEP, /add a "where"/);
  expectIssue(chk(withAction([{ trash: "nope" }])), `${STEP}/trash`, /not an Entity/);
  expect(chk(withAction([{ trash: "habit" }]))).toEqual([]);
  expect(chk(withAction([{ update: "entry", where: { field: "habit", op: "eq", value: { this: "$id" } }, values: { day: { var: "today" } } }]))).toEqual([]);
});

test("action values: writable Fields of the target, required ones given on create, null only to clear", () => {
  expectIssue(chk(withAction([{ create: "entry", values: { day: { var: "today" } } }])), `${STEP}/values`, /must set the required Field "habit"/);
  expectIssue(chk(withAction([{ create: "entry", values: { habit: { this: "$id" }, nope: { value: 1 } } }])), `${STEP}/values/nope`, /not a Field of entry/);
  expectIssue(chk(withAction([{ update: "habit", values: { streak: { value: 1 } } }])), `${STEP}/values/streak`, /rollup Field and cannot be set/);
  expectIssue(chk(withAction([{ create: "entry", values: { habit: { this: "$id" }, day: null } }])), `${STEP}/values/day`, /only allowed in "update"/);
  expectIssue(chk(withAction([{ update: "habit", values: { name: null } }])), `${STEP}/values/name`, /required and cannot be cleared/);
  expect(chk(withAction([{ update: "habit", values: { target: null } }]))).toEqual([]);
  // day has defaultToday, so a create may leave it out.
  expect(chk(withAction([{ create: "entry", values: { habit: { this: "$id" } } }]))).toEqual([]);
});

test("action values: the expression must fit the Field", () => {
  expectIssue(chk(withAction([{ update: "habit", values: { name: { var: "today" } } }])), `${STEP}/values/name`, /text Field, but this expression produces date/);
  expectIssue(chk(withAction([{ update: "habit", values: { target: { field: "week_count" } } }])), `${STEP}/values/target`, /Rollup Field "week_count" cannot be read here/);
  expectIssue(chk(withAction([{ create: "entry", values: { habit: { this: "$id" }, day: { value: "2026-13-01" } } }])), `${STEP}/values/day`, /not a valid date/);
  expect(chk(withAction([{ create: "entry", values: { habit: { this: "$id" }, day: { value: "2026-11-12" } } }]))).toEqual([]);
  expectIssue(chk(withAction([{ update: "habit", values: { target: { value: 9 } } }])), `${STEP}/values/target`, /above the maximum 7/);
  // this is an entry here; the Relation wants a habit.
  const own = mut((s) => { s.entities[1].actions = [{ key: "copy", label: "Copy", steps: [{ create: "entry", values: { habit: { this: "$id" } } }] }]; });
  expectIssue(chk(own), `${ENTRY}/actions/0/steps/0/values/habit`, /pointing to habit, but this expression produces a Record of entry/);
  expect(chk(mut((s) => { s.entities[1].actions = [{ key: "copy", label: "Copy", steps: [{ create: "entry", values: { habit: { field: "habit" } } }] }]; }))).toEqual([]);
});

test("action values: a person Field takes me or a person, never a literal", () => {
  const owner = (value: unknown) => mut((s) => { s.entities[0].fields.push({ key: "owner", label: "Owner", type: "person" }); s.entities[0].actions.push({ key: "claim", label: "Claim", steps: [{ update: "habit", values: { owner: value } }] }); });
  expect(chk(owner({ var: "me" }))).toEqual([]);
  expectIssue(chk(owner({ value: "u_1" })), `${STEP}/values/owner`, /cannot be set to a literal/);
});

test("action values: a choice Field takes only values that are provably its options", () => {
  const V = "/entities/0/actions/0/steps/0/values/status";
  const status = (v: unknown) => mut((s) => { s.entities[0].actions[0].steps[0].values.status = v; }, tasks);
  expectIssue(chk(status({ value: "nope" })), V, /not an option of "status" \(todo, doing, done\)/);
  expectIssue(chk(mut((s) => { s.entities[0].actions[0].steps[0].values.status.args[1] = { value: "nope" }; }, tasks)), `${V}/args/1`);
  expectIssue(chk(status({ fn: "lower", args: [{ field: "title" }] })), V, /cannot be proven to be an option/);
  expect(chk(status({ fn: "coalesce", args: [{ field: "status" }, { value: "todo" }] }))).toEqual([]);
});

// ---- §9 Controls ----

const habitsLeading = (control: object, variables?: object[]) => mut((s) => { s.views[1].blocks[0].leading = control; if (variables) s.views[1].variables = variables; });
const TRAILING = `${HABITS}/blocks/0/trailing`;
const trailing = (fn: (c: any) => void) => mut((s) => { fn(s.views[1].blocks[0].trailing); });

test("control events: each names an Action of the Block's Entity", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].leading.on.check = "nope"; })), `${CHECK}/on/check`, /not an Action of habit \(Actions: log_day, unlog_day\)/);
});

test("control events: the View declares every variable the Action needs, with the same type", () => {
  const c = { control: "check", state: { field: "active" }, on: { check: "log_day" } };
  expectIssue(chk(habitsLeading(c)), `${HABITS}/blocks/0/leading/on/check`, /needs the View Variable "day" \(day\), which View "habits" does not declare/);
  expectIssue(chk(habitsLeading(c, [{ name: "day", type: "text" }])), `${HABITS}/blocks/0/leading/on/check`, /needs "day" as day, but View "habits" declares it as text/);
  expect(chk(habitsLeading(c, [{ name: "day", type: "day" }]))).toEqual([]);
});

test("control binding: either state with on, or the Field shorthand, never both", () => {
  expectIssue(chk(trailing((c) => { c.state = { field: "active" }; })), `${TRAILING}/state`, /either "state" or "field"/);
  expectIssue(chk(trailing((c) => { c.on = { on: "log_day" }; })), `${TRAILING}/on`, /needs no Actions/);
  expectIssue(chk(trailing((c) => { delete c.field; })), TRAILING, /needs "state" .* or "field"/);
  expectIssue(chk(mut((s) => { delete s.views[0].blocks[1].leading.on; })), CHECK, /needs "on"/);
});

test("control binding: the shorthand needs a yes/no Field (check, switch) or a number Field (counter)", () => {
  expectIssue(chk(trailing((c) => { c.field = "name"; })), `${TRAILING}/field`, /"name" is a text Field/);
  expectIssue(chk(trailing((c) => { c.field = "zzz"; })), `${TRAILING}/field`, /not a Field of habit/);
  expectIssue(chk(trailing((c) => { c.field = "week_count"; })), `${TRAILING}/field`, /rollup Field/);
  expect(chk(trailing((c) => { c.control = "counter"; c.field = "target"; c.target = { value: 7 }; }))).toEqual([]);
  expectIssue(chk(trailing((c) => { c.control = "counter"; })), `${TRAILING}/field`, /number Field/);
});

test("control state: boolean for check and switch, a number for counter and progress", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].leading.state = { field: "target" }; })), `${CHECK}/state`, /check state must be a boolean expression, but this one produces number/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].target = { field: "name" }; })), `${PROGRESS}/target`, /progress target must be a number/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].state = { field: "active" }; })), `${PROGRESS}/state`);
  const counter = mut((s) => { s.views[0].blocks[0].trailing.state = { fn: "isEmpty", args: [{ field: "name" }] }; }, () => recipe(3).spec);
  expectIssue(chk(counter), "/views/0/blocks/0/trailing/state", /counter state must be a number/);
});

test("a stand-alone Control has no Record unless it names a record variable", () => {
  const block = (control: object, action?: object) => mut((s) => {
    if (action) s.entities[0].actions.push({ key: "extra", label: "Extra", ...action });
    s.views[1].blocks.push({ type: "control", entity: "habit", ...control });
  });
  const B = `${HABITS}/blocks/1`;
  expect(chk(block({ control: "button", on: { press: "extra" } }, { steps: [{ navigate: "today" }] }))).toEqual([]);
  expectIssue(chk(block({ control: "button", on: { press: "extra" } }, { steps: [{ open: "form" }] })), `${B}/on/press`, /works on a Record, but this Control has none/);
  expectIssue(chk(block({ control: "button", on: { press: "extra" } }, { steps: [{ update: "habit", values: { active: { value: false } } }] })), `${B}/on/press`);
  expectIssue(chk(block({ control: "switch", field: "active" })), `${B}/field`, /needs a Record/);
  expectIssue(chk(block({ control: "progress", state: { field: "week_count" }, target: { value: 7 } })), `${B}/state`, /needs a Record/);
  const selected = mut((s) => {
    s.views[1].variables = [{ name: "sel", type: "record", entity: "habit" }];
    s.views[1].blocks[0].select = "sel";
    s.views[1].blocks.push({ type: "control", entity: "habit", record: "sel", control: "progress", state: { field: "week_count" }, target: { field: "target" } });
  });
  expect(chk(selected)).toEqual([]);
});

test("a View Variable nothing reads is an issue", () => {
  expectIssue(chk(mut((s) => { s.views[1].variables = [{ name: "q", type: "text" }]; })), `${HABITS}/variables/0`, /nothing in this View reads it/);
  expect(chk(mut((s) => { s.views[1].variables = [{ name: "q", type: "text" }]; s.views[1].blocks[0].filter = { field: "name", op: "contains", value: { var: "view.q" } }; }))).toEqual([]);
});

// ---- §5.3 Conditional presentation ----

test("visibleWhen and emphasis rules are boolean expressions", () => {
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[1].visibleWhen = { field: "target" }; })), `${PROGRESS}/visibleWhen`, /visibleWhen must be a boolean/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].rowEmphasis = [{ when: { field: "name" }, use: "danger" }]; })), `${LIST}/rowEmphasis/0/when`, /emphasis when must be a boolean/);
  expectIssue(chk(mut((s) => { s.views[0].blocks[1].supporting[0] = { field: "streak", emphasis: [{ when: { field: "streak" }, use: "success" }] }; })), `${LIST}/supporting/0/emphasis/0/when`);
  expect(chk(mut((s) => { s.views[0].blocks[1].supporting[0] = { field: "streak", visibleWhen: { fn: "gt", args: [{ field: "streak" }, { value: 1 }] }, emphasis: "success" }; }))).toEqual([]);
});

test("overdue is conditional presentation: rows past their date are danger", () => {
  const s = recipe(1).spec;
  s.entities[0].fields.push({ key: "due", label: "Due", type: "date" });
  s.views[0].blocks[0].rowEmphasis = [
    { when: { field: "bought" }, use: "subdued" },
    { when: { fn: "lt", args: [{ field: "due" }, { var: "today" }] }, use: "danger" },
  ];
  expect(chk(s)).toEqual([]);
});
