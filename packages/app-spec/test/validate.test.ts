import { test, expect } from "vitest";
import { ALL_FEATURES, DEFAULT_LIMITS, SLICE2_FEATURES, adviceFor, openQuestions, queryIssues, reconcile, validateSpec, type Brief, type Feature } from "../src/index.ts";
import { CHECK, ENTRY, HABIT, HABITS, LIST, TODAY, expectIssue, expectIssues, habit, mut, recipe } from "./helpers.ts";

const all = (s: unknown, o: { brief?: Brief; features?: ReadonlySet<Feature>; limits?: typeof DEFAULT_LIMITS } = {}) =>
  validateSpec(s, { features: o.features ?? ALL_FEATURES, limits: o.limits ?? DEFAULT_LIMITS, brief: o.brief });

const expenses = () => recipe(5).spec;
const tasks = () => recipe(6).spec;
const workouts = () => recipe(4).spec;
const clone = <T>(v: T): T => structuredClone(v);

// ---- Limits, dslVersion, schema ----

test("limits: Entities, Fields per Entity, Spec size; the Operator can lower them", () => {
  const e = habit().entities[1];
  expectIssue(all({ dslVersion: "2", name: "Big", entities: Array.from({ length: 21 }, (_, i) => ({ ...clone(e), key: `e${i}` })) }), "/entities", /At most 20 Entities/);
  expectIssue(all(habit(), { limits: { ...DEFAULT_LIMITS, fieldsPerEntity: 4 } }), `${HABIT}/fields`);
  expectIssue(all(habit(), { limits: { ...DEFAULT_LIMITS, views: 1 } }), "/views");
  expectIssue(all(mut((s) => { s.description = "x".repeat(257 * 1024); })), "/", /bytes/);
});

test("any other dslVersion is rejected with one plain message, whatever else the Spec holds", () => {
  for (const version of ["1", "3", 2, null])
    expectIssue(all({ ...habit(), dslVersion: version, views: [{ key: "l", label: "L", type: "list", entity: "habit" }] }), "/dslVersion", /^dslVersion must be "2", and this App Spec says .*the only App Spec version Boglya accepts/);
  expectIssue(all(mut((s) => { delete s.dslVersion; })), "/", /missing required property "dslVersion"/);
});

test("input that is not a Spec, or is nested too deeply, is an issue and never a throw", () => {
  expect(all(42).ok).toBe(false);
  expect(all(null).ok).toBe(false);
  let f: any = { field: "active", op: "isEmpty" };
  for (let i = 0; i < 30000; i++) f = { not: f };
  expect(all(mut((s) => { s.views[0].blocks[1].filter = f; }))).toEqual({ ok: false, issues: [{ path: "/", message: "App Spec is nested too deeply" }] });
});

test("views may be left out, but not given empty", () => {
  expect(all(mut((s) => { delete s.views; })).ok).toBe(true);
  expectIssue(all(mut((s) => { s.views = []; })), "/views", /at least 1 item/);
});

test("navigation is checked by the validator and raises no Brief question", () => {
  const input = habit(); delete input.navigation;
  const original = all(input);
  for (const navigation of [undefined, "menu", "tabs"]) {
    const result = all({ ...input, ...(navigation && { navigation }) });
    expect(result.ok).toBe(true);
    if (result.ok && original.ok) expect(result.questions).toEqual(original.questions);
  }
  expectIssue(all({ ...input, navigation: "auto" }), "/navigation", /must be one of: "menu", "tabs"/);
});

test("closed set: schema errors read as plain English and name what is allowed", () => {
  const cases: [string, (s: any) => void, string, RegExp][] = [
    ["unknown Field property", (s) => { s.entities[0].fields[2].quickToggle = true; }, `${HABIT}/fields/2`, /unknown property "quickToggle"/],
    ["unknown Entity property", (s) => { s.entities[0].deadline = { field: "x", doneWhen: { field: "active", op: "eq", value: true } }; }, HABIT, /unknown property "deadline"/],
    ["unknown Field type", (s) => { s.entities[0].fields[0].type = "script"; }, `${HABIT}/fields/0`, /unknown or invalid Field type "script"/],
    ["unknown Block type", (s) => { s.views[0].blocks[1].type = "iframe"; }, LIST, /unknown or invalid Block type "iframe"/],
    ["HTML on a Block", (s) => { s.views[0].blocks[1].html = "<b>x</b>"; }, LIST, /unknown property "html"/],
    ["CSS on a Control", (s) => { s.views[0].blocks[1].leading.style = "color: red"; }, CHECK, /unknown property "style"/],
    ["free-form width", (s) => { s.views[0].blocks[0].width = "120px"; }, `${TODAY}/blocks/0/width`, /must be one of: "full", "half", "third"/],
    ["free-form emphasis", (s) => { s.views[0].blocks[1].rowEmphasis = "red"; }, `${LIST}/rowEmphasis`, /must be one of: "neutral", "emphasised", "success", "warning", "danger", "subdued"/],
    ["free-form emphasis in a rule", (s) => { s.views[0].blocks[1].rowEmphasis = [{ when: { field: "active" }, use: "#f00" }]; }, `${LIST}/rowEmphasis/0/use`, /must be one of/],
    ["unknown Control kind", (s) => { s.views[0].blocks[1].leading.control = "slider"; }, CHECK, /is not a valid Control \(check, switch, counter, rating, button or progress\)/],
    ["unknown Control event", (s) => { s.views[0].blocks[1].leading.on.hover = "log_day"; }, `${CHECK}/on`, /unknown property "hover"/],
    ["button without an Action", (s) => { s.views[0].blocks[1].leading = { control: "button" }; }, CHECK, /missing required property "on"/],
    ["progress without a target", (s) => { delete s.views[0].blocks[1].supporting[1].target; }, `${LIST}/supporting/1`, /missing required property "target"/],
    ["counter without increment", (s) => { s.views[0].blocks[1].leading = { control: "counter", state: { value: 1 }, on: { decrement: "unlog_day" } }; }, `${CHECK}/on`, /missing required property "increment"/],
    ["unknown step verb", (s) => { s.entities[0].actions[0].steps[0] = { run: "rm -rf" }; }, `${HABIT}/actions/0/steps/0`, /is not a valid Action step \(create, update, trash, open or navigate\)/],
    ["a branch in a step", (s) => { s.entities[0].actions[0].steps[0].if = { field: "active" }; }, `${HABIT}/actions/0/steps/0`, /unknown property "if"/],
    ["six steps", (s) => { s.entities[0].actions[0].steps = Array(6).fill(s.entities[0].actions[0].steps[0]); }, `${HABIT}/actions/0/steps`, /at most 5 items/],
    ["code as an expression", (s) => { s.views[0].blocks[1].leading.state = { js: "1+1" }; }, `${CHECK}/state`, /is not a valid expression/],
    ["unknown function", (s) => { s.views[0].blocks[1].leading.state = { fn: "eval", args: [{ value: "1" }] }; }, `${CHECK}/state/fn`, /must be one of/],
    ["unknown aggregate", (s) => { s.entities[0].fields[3].expression.agg = "median"; }, `${HABIT}/fields/3/expression/agg`, /must be one of: "count", "sum", "avg", "min", "max"/],
    ["streak period", (s) => { s.entities[0].fields[4].expression.streak.period = "hour"; }, `${HABIT}/fields/4/expression/streak/period`, /must be one of: "day", "week", "month"/],
    ["streak atLeast 0", (s) => { s.entities[0].fields[4].expression.streak.atLeast = 0; }, `${HABIT}/fields/4/expression/streak/atLeast`, /at least 1/],
    ["this with a Field in an expression", (s) => { s.entities[0].actions[0].steps[0].values.habit = { this: "name" }; }, `${HABIT}/actions/0/steps/0/values/habit/this`, /must be "\$id"/],
    ["a step value that is not an expression", (s) => { s.entities[0].actions[0].steps[0].values.day = "2026-11-12"; }, `${HABIT}/actions/0/steps/0/values/day`, /must be an object or a null/],
    ["unknown variable type", (s) => { s.views[0].variables[0].type = "color"; }, `${TODAY}/variables/0`, /unknown or invalid View Variable type "color"/],
    ["selector on a non-day variable", (s) => { s.views[0].variables[0] = { name: "day", type: "text", selector: "strip" }; }, `${TODAY}/variables/0`, /unknown property "selector"/],
    ["five variables", (s) => { s.views[0].variables = Array.from({ length: 5 }, (_, i) => ({ name: `v${i}`, type: "text" })); }, `${TODAY}/variables`, /at most 4 items/],
    ["a section inside a section", (s) => { s.views[1].blocks.push({ type: "section", label: "A", blocks: [{ type: "section", label: "B", blocks: [{ type: "heading", text: "C" }] }] }); }, `${HABITS}/blocks/1/blocks/0`, /a section cannot contain another section/],
    ["theme token", (s) => { s.theme.shape = "blob"; }, "/theme/shape", /must be one of: "round", "soft", "square"/],
    ["theme property", (s) => { s.theme.font = "Comic Sans"; }, "/theme", /unknown property "font"/],
    ["server id", (s) => { s.entities[0].actions[0].id = "log-1"; }, `${HABIT}/actions/0/id`, /server-issued id/],
    ["filter value", (s) => { s.views[0].blocks[1].filter.value = { sql: "1=1" }; }, `${LIST}/filter/value`, /is not a valid filter value/],
    ["need type", (s) => { s.entities[0].actions[0].needs[0].type = "date"; }, `${HABIT}/actions/0/needs/0/type`, /must be one of: "day", "period", "person", "option", "record", "text"/],
  ];
  for (const [name, fn, path, re] of cases) {
    const r = all(mut(fn));
    expect(r.ok, name).toBe(false);
    if (r.ok) continue;
    const text = r.issues.map((i) => `${i.path}: ${i.message}`).join(" | ");
    expect(r.issues.some((i) => i.path === path && re.test(i.message)), `${name}: ${text}`).toBe(true);
    expect(r.issues.length, `${name}: ${text}`).toBeLessThanOrEqual(2);
    expect(text, name).not.toMatch(/must NOT|must match|must be equal|boolean schema/);
  }
});

test("schema: stored elements carry server ids, Actions included", () => {
  const s = mut((x) => { x.entities[0].id = "e_a1b2c3d4"; x.entities[0].fields[0].id = "f_9x8y7z6w"; x.entities[0].actions[0].id = "a_0123456789"; x.views[0].id = "v_abcdefghij"; });
  expect(all(s).ok).toBe(true);
  expectIssue(all(mut((x) => { x.views[0].blocks[0].id = "b_0123456789"; })), `${TODAY}/blocks/0`, /unknown property "id"/);
});

test("validation and reconciliation report duplicate IDs for every identified App Spec element", () => {
  const s = mut((s) => {
    s.entities[0].id = s.entities[1].id = "e_duplicate";
    s.entities[0].fields[0].id = s.entities[0].fields[1].id = "f_duplicate";
    s.entities[0].actions[0].id = s.entities[0].actions[1].id = "a_duplicate";
    s.views[0].id = s.views[1].id = "v_duplicate";
    const options = (id: string) => [{ id, key: "one", label: "One" }, { id, key: "two", label: "Two" }];
    s.entities[1].fields.push({ key: "tags", label: "Tags", type: "multiChoice", options: options("o_duplicate") });
    s.settings = [
      { id: "s_duplicate", key: "plain", label: "Plain", type: "text" },
      { id: "s_duplicate", key: "pick", label: "Pick", type: "choice", options: options("o_setting") },
    ];
  });
  const paths = [
    `${HABIT}/fields/1`, `${HABIT}/actions/1`, ENTRY,
    `${ENTRY}/fields/${s.entities[1].fields.length - 1}/options/1`, HABITS, "/settings/1", "/settings/1/options/1",
  ];
  const checked = all(s);
  expectIssues(checked, paths, /uses the same id .* as another sibling/);
  expect(reconcile(null, s, new Set())).toEqual({ ok: false, issues: checked.ok ? [] : checked.issues });
});

test("an ID is unique across the App Spec even when the elements have different parents", () => {
  const s = mut((s) => { s.entities[0].fields[0].id = s.entities[1].fields[0].id = "f_duplicate"; });
  expectIssue(all(s), `${ENTRY}/fields/0`, /uses the same id .* as another element/);
});

// ---- Features ----

test("features: slice 3 parts are gated; an inline count and a Rollup Field that only counts are in slice 2", () => {
  const r = all(habit(), { features: SLICE2_FEATURES });
  // week_count (a count Rollup Field) passes; the streak Rollup Field and the metric do not.
  expectIssues(r, [`${HABIT}/fields/4/expression`, `${TODAY}/blocks/0`], /is not available in this version/);
  const slice2 = mut((s) => { s.entities[0].fields.splice(4, 1); s.views[0].blocks.shift(); s.views[0].blocks[0].supporting.shift(); });
  expect(all(slice2, { features: SLICE2_FEATURES }).ok).toBe(true);
  // The Field type and what it aggregates are gated apart: without `rollup` no Rollup Field, with it only count.
  const noRollup = new Set([...SLICE2_FEATURES].filter((f) => f !== "rollup"));
  expectIssue(all(clone(slice2), { features: noRollup }), `${HABIT}/fields/3`, /rollup is not available/);
  const summed = mut((s) => { s.entities[1].fields.push({ key: "n", label: "N", type: "number" }); s.entities[0].fields[3].expression = { agg: "sum", from: "entry", via: "habit", field: "n" }; }, () => clone(slice2));
  expectIssue(all(clone(summed), { features: SLICE2_FEATURES }), `${HABIT}/fields/3/expression`, /aggregate "sum" is not available in this version; only "count" is/);
  expectIssue(all(recipe(3).spec, { features: SLICE2_FEATURES }), "/views/0/blocks/0/trailing/state", /aggregate "sum" is not available/);
  const inline = mut((s) => { s.views[0].blocks[0].supporting = [{ control: "progress", state: { streak: { from: "entry", via: "habit", dateField: "day", period: "day", atLeast: 1 } }, target: { value: 7 } }]; }, () => slice2);
  expectIssue(all(clone(inline), { features: SLICE2_FEATURES }), "/views/0/blocks/0/supporting/0/state", /streak is not available/);
  expectIssue(all(tasks(), { features: new Set() }), "/views/0/blocks/0", /board is not available/);
});

// ---- §3 Keys and Entities ----

test("Keys are unique among siblings: Entities, Fields, options, Views, Actions, View Variables", () => {
  expectIssue(all(mut((s) => { s.entities.push(clone(s.entities[1])); })), "/entities/2", /Duplicate Entity key "entry"/);
  expectIssue(all(mut((s) => { s.entities[0].fields.push(clone(s.entities[0].fields[0])); })), `${HABIT}/fields/5`, /Duplicate Field key "name"/);
  expectIssue(all(mut((s) => { s.entities[0].fields[2].options[1].key = "food"; }, expenses)), "/entities/0/fields/2/options/1", /Duplicate option key/);
  expectIssue(all(mut((s) => { s.views.push({ ...clone(s.views[1]) }); })), "/views/2", /Duplicate View key "habits"/);
  expectIssue(all(mut((s) => { s.entities[0].actions.push(clone(s.entities[0].actions[0])); })), `${HABIT}/actions/2`, /Duplicate Action key "log_day"/);
  expectIssue(all(mut((s) => { s.views[0].variables.push(clone(s.views[0].variables[0])); })), `${TODAY}/variables/1`, /Duplicate View Variable "day"/);
});

test("titleField, assigneeField, Relation target and defaults", () => {
  expectIssue(all(mut((s) => { s.entities[0].titleField = "target"; })), `${HABIT}/titleField`, /text, choice, date or text computed/);
  expectIssue(all(mut((s) => { s.entities[0].titleField = "zzz"; })), `${HABIT}/titleField`);
  expect(habit().entities[1].titleField).toBe("day"); // a date title is accepted (a log Entity needs no dummy text Field)
  expectIssue(all(mut((s) => { s.entities[0].assigneeField = "name"; })), `${HABIT}/assigneeField`);
  expectIssue(all(mut((s) => { s.entities[0].fields.push({ key: "parent", label: "Parent", type: "relation", target: "nope" }); })), `${HABIT}/fields/5/target`);
  expectIssue(all(mut((s) => { s.entities[0].fields[1].default = 9; })), `${HABIT}/fields/1/default`, /above the maximum 7/);
  expectIssue(all(mut((s) => { s.entities[0].fields[2].default = "nope"; }, expenses)), "/entities/0/fields/2/default", /not an option/);
});

test("detail and form: one flat list or groups; known Fields, each once", () => {
  const form = (f: unknown) => mut((s) => { s.entities[0].form = f; });
  expectIssue(all(form({ fields: ["name"], groups: [{ label: "A", fields: ["target"] }] })), `${HABIT}/form`, /not both/);
  expectIssue(all(form({})), `${HABIT}/form`, /not neither/);
  expectIssue(all(form({ fields: ["name", "zzz"] })), `${HABIT}/form/fields/1`, /not a Field of habit/);
  expectIssue(all(form({ groups: [{ label: "A", fields: ["name", "target"] }, { label: "B", fields: ["target"] }] })), `${HABIT}/form/groups/1/fields/0`, /appears twice/);
  expect(all(form({ groups: [{ label: "Basics", fields: ["name"] }, { label: "More", fields: ["target", "active"] }] })).ok).toBe(true);
  const detail = (d: unknown) => mut((s) => { s.entities[0].detail = d; });
  expect(all(detail({ groups: [{ label: "Now", fields: ["name", { field: "streak", emphasis: "success" }, "week_count"] }] })).ok).toBe(true);
  expectIssue(all(detail({ fields: ["name", { field: "name" }] })), `${HABIT}/detail/fields/1`, /appears twice/);
});

test("form: only what a person can type in, and every required Field without a default", () => {
  expectIssue(all(mut((s) => { s.entities[0].form.fields.push("streak"); })), `${HABIT}/form/fields/3`, /rollup Field: read-only/);
  expectIssue(all(mut((s) => { s.entities[0].form.fields = ["target", "active"]; })), `${HABIT}/form`, /leaves out the required Field "name"/);
  // entry.day is required but has defaultToday, so a form may leave it out.
  expect(all(mut((s) => { s.entities[1].form = { fields: ["habit"] }; })).ok).toBe(true);
  expectIssue(all(mut((s) => { s.entities[1].form = { fields: ["day"] }; })), `${ENTRY}/form`, /"habit"/);
});

// ---- §4 Views and View Variables ----

test("View Variables: option names a choice Field, record names an Entity and is set by a Block", () => {
  const st = (field: string) => mut((s) => { s.views[0].variables = [{ name: "st", type: "option", entity: "task", field }]; s.views[0].blocks[0].filter = { field: "status", op: "eq", value: { var: "view.st" } }; }, tasks);
  expect(all(st("status")).ok).toBe(true);
  expectIssues(all(st("title")), ["/views/0/variables/0/field", "/views/0/blocks/0/filter/value"]);
  const sel = (entity: string, select: boolean) => mut((s) => {
    s.views[1].variables = [{ name: "sel", type: "record", entity }];
    if (select) s.views[1].blocks[0].select = "sel";
    s.views[1].blocks.push({ type: "list", entity: "entry", filter: { field: "habit", op: "eq", value: { var: "view.sel" } } });
  });
  expect(all(sel("habit", true)).ok).toBe(true); // master-detail: pick a habit, see its completions
  expectIssue(all(sel("habit", false)), `${HABITS}/variables/0`, /Nothing sets the record variable "sel"/);
  expectIssues(all(sel("nope", false)), [`${HABITS}/variables/0/entity`, `${HABITS}/blocks/1/filter/value`]);
});

test("select and record name a record variable of this View with the Block's Entity", () => {
  expectIssue(all(mut((s) => { s.views[1].blocks[0].select = "nope"; })), `${HABITS}/blocks/0/select`, /must name a record View Variable/);
  expectIssue(all(mut((s) => { s.views[0].blocks[1].select = "day"; })), `${LIST}/select`, /must name a record View Variable/);
  const wrong = mut((s) => { s.views[1].variables = [{ name: "sel", type: "record", entity: "entry" }]; s.views[1].blocks[0].select = "sel"; s.views[1].blocks.push({ type: "list", entity: "entry", filter: { field: "habit", op: "eq", value: { var: "view.sel" } } }); });
  expectIssues(all(wrong), [`${HABITS}/blocks/0/select`, `${HABITS}/blocks/1/filter/value`]);
  const button = { type: "control", entity: "habit", record: "day", control: "button", on: { press: "log_day" } };
  expectIssue(all(mut((s) => { s.views[0].blocks.push(button); })), `${TODAY}/blocks/2/record`, /must name a record View Variable/);
});

// ---- §5 Blocks ----

test("Blocks: the Entity exists, and a View holds at most 24 Blocks counting those in sections", () => {
  expectIssue(all(mut((s) => { s.views[1].blocks[0].entity = "nope"; })), `${HABITS}/blocks/0/entity`);
  const section = (n: number) => ({ type: "section", label: "S", blocks: Array.from({ length: n }, () => ({ type: "text", text: "Hello" })) });
  expect(all(mut((s) => { s.views[1].blocks.push(section(11), section(10)); })).ok).toBe(true); // 1 + 12 + 11
  expectIssue(all(mut((s) => { s.views[1].blocks.push(section(11), section(11)); })), `${HABITS}/blocks`, /25 Blocks counting those inside sections; at most 24/);
});

test("structure Blocks: heading, text and section with width", () => {
  const s = mut((x) => { x.views[1].blocks.unshift({ type: "heading", text: "Your habits", width: "half" }, { type: "text", text: "<b>Plain text, never markup</b>", width: "half" },
    { type: "section", label: "All", blocks: [{ type: "cards", entity: "habit", width: "third", fields: ["target"] }] }); });
  expect(all(s).ok).toBe(true);
});

test("data Blocks: row Fields exist and appear once; sort allows Rollups and avoids Relations", () => {
  expectIssue(all(mut((s) => { s.views[1].blocks[0].fields = ["zzz"]; })), `${HABITS}/blocks/0/fields/0`, /not a Field of habit/);
  expectIssue(all(mut((s) => { s.views[1].blocks[0].supporting = [{ field: "target" }]; })), `${HABITS}/blocks/0/supporting/0`, /shown twice/);
  expectIssue(all(mut((s) => { s.views[1].blocks[0].leading = "zzz"; })), `${HABITS}/blocks/0/leading`);
  expect(all(mut((s) => { s.views[1].blocks[0].sort = [{ field: "streak" }]; })).ok).toBe(true);
  expectIssue(all(mut((s) => { s.views[1].blocks[0].sort = [{ field: "activity" }]; }, workouts)), "/views/1/blocks/0/sort/0/field", /wrong type \(relation\)/);
  expectIssue(all(mut((s) => { s.views[1].blocks[0].sort = [{ field: "zzz" }]; })), `${HABITS}/blocks/0/sort/0/field`);
  expect(all(mut((s) => { s.views[1].blocks[0].sort = [{ field: "$updatedAt", direction: "desc" }]; })).ok).toBe(true);
});

test("board groupBy is a choice Field; calendar and heatmap dateField a date or dateTime Field", () => {
  expectIssue(all(mut((s) => { s.views[0].blocks[0].groupBy = "title"; }, tasks)), "/views/0/blocks/0/groupBy", /wrong type \(text\)/);
  const push = (b: object) => mut((s) => { s.views[1].blocks.push(b); });
  expect(all(push({ type: "calendar", entity: "entry", dateField: "day", create: true })).ok).toBe(true);
  expectIssue(all(push({ type: "calendar", entity: "entry", dateField: "habit" })), `${HABITS}/blocks/1/dateField`);
  expect(all(push({ type: "heatmap", entity: "entry", dateField: "day", weeks: 12, filter: { field: "$createdBy", op: "eq", value: { var: "me" } } })).ok).toBe(true);
  expectIssue(all(push({ type: "heatmap", entity: "entry", dateField: "zzz" })), `${HABITS}/blocks/1/dateField`);
});

test("calendar day names a day View Variable of its View, and the calendar counts as reading it", () => {
  const calendar = (variable: object, day: string) => mut((s) => { s.views[1].variables = [variable]; s.views[1].blocks.push({ type: "calendar", entity: "entry", dateField: "day", day }); });
  expect(all(calendar({ name: "on", type: "day" }, "on")).ok).toBe(true);
  // A day naming no variable leaves the declared one unread too.
  expectIssues(all(calendar({ name: "on", type: "day" }, "zzz")), [`${HABITS}/blocks/1/day`, `${HABITS}/variables/0`]);
  expectIssue(all(calendar({ name: "q", type: "text" }, "q")), `${HABITS}/blocks/1/day`, /must name a day View Variable/);
});

test("quickAdd: the title is a text Field and nothing else is required without a default", () => {
  expect(all(mut((s) => { s.views[1].blocks[0].quickAdd = true; })).ok).toBe(true);
  const entries = mut((s) => { s.views[1].blocks.push({ type: "list", entity: "entry", quickAdd: true }); });
  expectIssues(all(entries), [`${HABITS}/blocks/1/quickAdd`, `${HABITS}/blocks/1/quickAdd`]);
});

test("metric and chart: the aggregate fits its Field", () => {
  const metric = (value: object, extra: object = {}) => mut((s) => { Object.assign(s.views[0].blocks[0], { value }, extra); });
  const M = `${TODAY}/blocks/0`;
  expectIssue(all(metric({ agg: "count", field: "day" })), `${M}/value/field`, /count takes no field/);
  expectIssue(all(metric({ agg: "sum" })), `${M}/value`, /sum needs a "field" of entry/);
  expectIssue(all(metric({ agg: "avg", field: "day" })), `${M}/value/field`, /number or decimal Field/);
  expect(all(metric({ agg: "max", field: "day" })).ok).toBe(true);
  expect(all(metric({ agg: "sum", field: "week_count" }, { entity: "habit", filter: { field: "active", op: "eq", value: true } })).ok).toBe(true);
  expect(all(metric({ agg: "sum", field: "target" }, { entity: "habit", filter: { field: "active", op: "eq", value: true }, compare: { label: "All", filter: { field: "active", op: "isNotEmpty" } } })).ok).toBe(true);
});

test("chart groupBy: a groupable Field; bucket exactly on date and dateTime Fields", () => {
  const group = (groupBy: object) => mut((s) => { s.views[0].blocks[2].groupBy = groupBy; }, expenses);
  const C = "/views/0/blocks/2";
  expectIssue(all(group({ field: "category", bucket: "month" })), `${C}/groupBy/bucket`, /only allowed on date/);
  expectIssue(all(group({ field: "date" })), `${C}/groupBy`, /needs a "bucket"/);
  expect(all(group({ field: "date", bucket: "week" })).ok).toBe(true);
  expectIssue(all(group({ field: "title" })), `${C}/groupBy/field`, /wrong type \(text\)/);
  expectIssue(all(group({ field: "zzz" })), `${C}/groupBy/field`);
});

// ---- §13 Advice ----

test("advice: more than six Fields in one row", () => {
  const wide = (n: number) => mut((s) => {
    for (let i = 0; i < 6; i++) s.entities[0].fields.push({ key: `x${i}`, label: `X${i}`, type: "text" });
    s.views[1].blocks[0].fields = ["target", ...Array.from({ length: n - 1 }, (_, i) => `x${i}`)];
  });
  const six = all(wide(6)), seven = all(wide(7));
  expect(six).toMatchObject({ ok: true, advice: [] });
  expect(seven.ok && seven.advice).toEqual([{ path: `${HABITS}/blocks/0`, message: expect.stringMatching(/7 Fields in one row.*phone/) }]);
});

test("advice: an Action no Control triggers", () => {
  const r = all(mut((s) => { s.entities[0].actions.push({ key: "archive", label: "Archive", steps: [{ update: "habit", values: { active: { value: false } } }] }); }));
  expect(r.ok && r.advice).toEqual([{ path: `${HABIT}/actions/2`, message: expect.stringMatching(/No Control triggers the Action "archive"/) }]);
  expect(adviceFor(habit())).toEqual([]);
});

test("advice: an Entity nobody can reach", () => {
  const r = all(mut((s) => { s.entities.push({ key: "note", label: "Note", titleField: "text", allowPrivate: false, fields: [{ key: "text", label: "Text", type: "text" }] }); }));
  expect(r.ok && r.advice).toEqual([{ path: "/entities/2", message: expect.stringMatching(/No Block shows the Records of "note"/) }]);
  // entry has no Block either, but its Relation makes it reachable from a habit's detail.
  expect(adviceFor(habit())).toEqual([]);
  // With no views the Runtime derives them, so nothing is unreachable.
  expect(adviceFor(mut((s) => { delete s.views; }))).toEqual([]);
});

// ---- §5.2 rule 7: refine ----

test("refine: a boolean on list, cards and table; not on board or calendar", () => {
  const block = (b: object) => mut((s) => { s.views[1].blocks = [b]; });
  for (const type of ["list", "cards", "table"]) for (const refine of [true, false])
    expect(all(block({ type, entity: "habit", refine })), `${type} ${refine}`).toMatchObject({ ok: true });
  expectIssue(all(block({ type: "list", entity: "habit", refine: "yes" })), `${HABITS}/blocks/0/refine`);
  expectIssue(all(block({ type: "board", entity: "habit", groupBy: "kind", refine: true })), `${HABITS}/blocks/0`);
  expectIssue(all(block({ type: "calendar", entity: "entry", dateField: "day", refine: true })), `${HABITS}/blocks/0`);
});

test("advice: a table that does not say whether a person may filter and sort it", () => {
  const table = (extra: object) => all(mut((s) => { s.views[1].blocks = [{ type: "table", entity: "habit", ...extra }]; }));
  const silent = table({});
  expect(silent.ok && silent.advice).toEqual([{ path: `${HABITS}/blocks/0`, message: expect.stringMatching(/no "refine".*"refine": true.*"refine": false/) }]);
  expect(table({ refine: true })).toMatchObject({ ok: true, advice: [] });
  expect(table({ refine: false })).toMatchObject({ ok: true, advice: [] });
  // A list or cards Block is often meant to stay focused, so its silence is not remarked on.
  expect(all(mut((s) => { s.views[1].blocks = [{ type: "cards", entity: "habit" }]; }))).toMatchObject({ ok: true, advice: [] });
});

// ---- §12 Open questions: each rule fires, and does not fire on the negative case ----

const keys = (s: any, brief?: any) => openQuestions(s, brief).map((q) => `${q.key} ${q.path}`);

test("open questions: well-formed, deterministic, and returned by validateSpec", () => {
  const s = mut((x) => { delete x.entities[0].allowPrivate; delete x.views[0].blocks[1].leading.on.uncheck; });
  const r = all(s);
  expect(r.ok && r.questions).toEqual(openQuestions(s));
  expect(openQuestions(s)).toEqual(openQuestions(clone(s)));
  for (const q of openQuestions(s)) {
    expect(q.path).toMatch(/^\//);
    expect(q.question).toMatch(/\?$/);
    expect(q.suggestions.length).toBeGreaterThanOrEqual(2);
    for (const a of q.suggestions) { expect(a.answer).toMatch(/^[a-z-]+$/); expect(a.text).not.toBe(""); }
  }
  for (let n = 1; n <= 6; n++) expect(keys(recipe(n).spec).filter((k) => !k.startsWith("backfill")), `recipe ${n}`).toEqual([]);
});

test("tracked-per-person: a count or streak with no person condition", () => {
  expect(keys(habit())).toEqual([]);
  const shared = mut((s) => { s.views[0].blocks[1].leading.state.args[0].where.and.pop(); });
  expect(keys(shared)).toEqual([`tracked-per-person ${CHECK}/state/args/0`]);
  const streak = mut((s) => { delete s.entities[0].fields[4].expression.streak.where; });
  expect(keys(streak)).toEqual([`tracked-per-person ${HABIT}/fields/4/expression`]);
  // A person Field of the log Entity is a person condition too.
  const who = mut((s) => { s.entities[1].fields.push({ key: "who", label: "Who", type: "person", defaultCurrentPerson: true }); s.entities[0].fields[4].expression.streak.where = { field: "who", op: "eq", value: { var: "me" } }; });
  expect(keys(who)).toEqual([]);
  // A sum is an amount, not a tick: the rule is about counting.
  const sum = mut((s) => { s.views[0].blocks[0].trailing.state.where.and.pop(); }, () => recipe(3).spec);
  expect(keys(sum)).toEqual([]);
});

test("undo-missing: a check with state and no uncheck", () => {
  expect(keys(mut((s) => { delete s.views[0].blocks[1].leading.on.uncheck; }))).toEqual([`undo-missing ${CHECK}`]);
  expect(keys(recipe(1).spec)).toEqual([]); // a check bound to a Field works both ways
  expect(keys(recipe(6).spec)).toEqual([]); // a button is not a check
});

test("backfill: a Control whose Actions use today and need no day variable", () => {
  expect(keys(workouts())).toEqual(["backfill /views/0/blocks/0/trailing"]);
  expect(keys(habit())).toEqual([]); // log_day uses view.day
  const where = mut((s) => { s.entities[0].actions[0] = { key: "did_it", label: "Did it", steps: [{ trash: "session", where: { and: [{ field: "activity", op: "eq", value: { this: "$id" } }, { field: "day", op: "eq", value: { relative: "today" } }] } }] }; }, workouts);
  expect(keys(where)).toEqual(["backfill /views/0/blocks/0/trailing"]);
  const noDay = mut((s) => { delete s.entities[0].actions[0].steps[0].values.day; }, workouts);
  expect(keys(noDay)).toEqual([]);
});

test("yes-no-meaning: a yes/no Field shown plainly, with no Control or conditional presentation using it", () => {
  const plain = (extra: object = {}) => mut((s) => { const b = s.views[1].blocks[0]; delete b.trailing; b.fields = ["target", "active"]; Object.assign(b, extra); });
  expect(keys(plain())).toEqual([`yes-no-meaning ${HABITS}/blocks/0/fields/1`]);
  expect(keys(plain({ rowEmphasis: [{ when: { fn: "not", args: [{ field: "active" }] }, use: "subdued" }] }))).toEqual([]);
  expect(keys(plain({ trailing: { control: "button", on: { press: "log_day" }, visibleWhen: { field: "active" } } }))).toEqual([]);
  expect(keys(mut((s) => { s.views[1].blocks[0].leading = "active"; delete s.views[1].blocks[0].trailing; }))).toEqual([`yes-no-meaning ${HABITS}/blocks/0/leading`]);
  expect(keys(habit())).toEqual([]); // shown through a switch
});

test("no-primary-activity: a View with no Control, no create and no activity pointing to it", () => {
  const readOnly = mut((s) => { delete s.views[1].blocks[0].create; }, workouts);
  expect(keys(readOnly).filter((k) => !k.startsWith("backfill"))).toEqual(["no-primary-activity /views/1"]);
  const brief = recipe(4).brief;
  brief.activities = [{ text: "Look back at past sessions", view: "history" }];
  expect(keys(readOnly, brief).filter((k) => !k.startsWith("backfill"))).toEqual([]);
  expect(keys(workouts()).filter((k) => !k.startsWith("backfill"))).toEqual([]);
  // Dragging a card on a board is something a person does.
  expect(keys(mut((s) => { delete s.views[0].blocks[0].trailing; delete s.views[0].blocks[0].create; }, tasks))).toEqual([]);
});

test("private-option: allowPrivate left unset, once the sharing answer exists", () => {
  const unset = mut((s) => { delete s.entities[1].allowPrivate; });
  expect(keys(unset)).toEqual([`private-option /entities`]);
  const brief = recipe(2).brief;
  expect(keys(unset, brief)).toEqual([`private-option /entities`]);
  brief.answers.sharing.text = "  ";
  expect(keys(unset, brief)).toEqual([]);
  expect(keys(mut((s) => { s.entities[1].allowPrivate = true; }))).toEqual([]);
});

test("empty-numbers: the Brief names numbers and the Spec shows none", () => {
  const { spec, brief } = recipe(3);
  expect(keys(spec, brief)).toEqual(["empty-numbers /"]);
  expect(keys(spec)).toEqual([]); // no Brief yet, nothing to compare with
  expect(keys(spec, { ...brief, answers: { ...brief.answers, numbers: { text: "None.", by: "agent" } } })).toEqual([]);
  expect(keys(spec, { ...brief, answers: { ...brief.answers, numbers: { text: "- - nincs", by: "agent" } } })).toEqual([]);
  const withMetric = mut((s) => { s.views[0].blocks.unshift({ type: "metric", label: "Logged", entity: "intake", value: { agg: "count" } }); }, () => spec);
  expect(keys(withMetric, brief)).toEqual([]);
  expect(keys(recipe(2).spec, recipe(2).brief)).toEqual([]); // Rollup Fields are numbers
});

// ---- §3.4 Reminders ----

const remindable = (unless: unknown, at = "day") => mut((s) => {
  s.entities[1].fields.push(
    { key: "done", label: "Done", type: "boolean" }, { key: "stage", label: "Stage", type: "choice", options: [{ key: "open", label: "Open" }, { key: "closed", label: "Closed" }] },
    { key: "late", label: "Late", type: "computed", resultType: "boolean", expression: { fn: "lt", args: [{ field: "day" }, { var: "today" }] } });
  s.entities[1].fields.find((f: any) => f.key === at).remind = { before: "P1D", ...(unless === undefined ? {} : { unless }) };
});
const UNLESS = `${ENTRY}/fields/1/remind/unless`;

test("remind.unless: a filter over stored Fields of the same Record with literal values", () => {
  expect(all(remindable(undefined)).ok).toBe(true);
  expect(all(remindable({ field: "done", op: "eq", value: true })).ok).toBe(true);
  expect(all(remindable({ or: [{ field: "done", op: "eq", value: true }, { field: "stage", op: "in", value: ["closed"] }] })).ok).toBe(true);
  expect(all(remindable({ not: { field: "stage", op: "isEmpty" } })).ok).toBe(true);
  expectIssue(all(remindable({ field: "done", op: "eq", value: true }), { features: new Set([...ALL_FEATURES].filter((f) => f !== "remind")) }), `${ENTRY}/fields/1/remind`, /remind is not available/);
});

test("remind.unless: nothing that changes with the day or the reader, and nothing outside the Record", () => {
  expectIssue(all(remindable({ field: "nope", op: "eq", value: true })), `${UNLESS}/field`, /unknown Field "nope"/);
  expectIssue(all(remindable({ field: "stage", op: "eq", value: "gone" })), UNLESS, /not an option/);
  expectIssue(all(remindable({ field: "done", op: "contains", value: "x" })), `${UNLESS}/op`);
  expectIssue(all(remindable({ field: "day", op: "lt", value: { relative: "today" } })), `${UNLESS}/value`, /literal values only/);
  expectIssue(all(remindable({ field: "day", op: "lt", value: { var: "today" } })), `${UNLESS}/value`, /literal values only/);
  expectIssue(all(remindable({ and: [{ field: "$createdBy", op: "eq", value: { currentPerson: true } }] })), `${UNLESS}/and/0/field`, /is not a Field/);
  expectIssue(all(remindable({ field: "$updatedAt", op: "lt", value: "2026-01-01T00:00:00Z" })), `${UNLESS}/field`, /is not a Field/);
  expectIssue(all(remindable({ field: "late", op: "eq", value: true })), `${UNLESS}/field`, /cannot read the computed Field "late"/);
  expectIssue(all(remindable({ field: "habit", op: "isEmpty" })), `${UNLESS}/field`, /cannot read the relation Field "habit"/);
  // A Rollup Field is derived too: its value differs per reader, and a Reminder has no reader.
  const rolled = mut((s) => { s.entities[0].fields.push({ key: "start", label: "Start", type: "date", remind: { before: "P0D", unless: { field: "week_count", op: "gt", value: 0 } } }); });
  expectIssue(all(rolled), `${HABIT}/fields/5/remind/unless/field`, /cannot read the rollup Field "week_count"/);
  // The schema keeps remind closed: an aggregate or an expression is not a filter.
  expect(all(remindable({ agg: "count", from: "entry", via: "habit" }))).toMatchObject({ ok: false, issues: expect.arrayContaining([{ path: UNLESS, message: 'unknown property "agg"' }]) });
  expectIssue(all(remindable({ field: "done", op: "eq", value: true }, "habit")), `${ENTRY}/fields/0`, /unknown property "remind"/);
});

// ---- §7 Filters with literal values, and records_query ----

const item = () => recipe(1).spec.entities[0];
const filtered = (filter: unknown) => all(mut((s) => { s.views[0].blocks[0].filter = filter; }, () => recipe(1).spec));
const FILTER = "/views/0/blocks/0/filter";

test("filter: depth, number of conditions, operators per Field type", () => {
  let deep: any = { field: "name", op: "isEmpty" };
  for (let i = 0; i < 5; i++) deep = { not: deep };
  expectIssue(filtered(deep), FILTER, /6 levels deep; at most 5/);
  const c = { field: "name", op: "isEmpty" };
  expectIssue(filtered({ and: [0, 1, 2].map(() => ({ or: Array(17).fill(c) })) }), FILTER, /51 conditions; at most 50/);
  expectIssue(filtered({ field: "bought", op: "contains", value: "1" }), `${FILTER}/op`, /not allowed on boolean Field/);
  expectIssue(filtered({ field: "zzz", op: "eq", value: "a" }), `${FILTER}/field`, /unknown Field "zzz"/);
  expectIssue(all(mut((s) => { s.views[0].blocks[0].filter = { field: "status", op: "contains", value: "todo" }; }, tasks)), `${FILTER}/op`);
});

test("filter: a Field named like a prototype key is an issue, not a throw", () => {
  for (const k of ["constructor", "__proto__", "toString"]) expectIssue(filtered({ field: k, op: "eq", value: "a" }), `${FILTER}/field`);
});

test("filter: literal values are checked against the Field", () => {
  const e = (field: string, op: string, value: unknown) => all(mut((s) => { s.views[0].blocks[3].filter = { field, op, value }; }, expenses));
  for (const [field, op, value] of [["category", "eq", "nosuch"], ["category", "in", ["food", "zzz"]], ["amount", "gt", 5], ["amount", "gt", "1.234"], ["date", "eq", "2026-13-01"]] as const)
    expectIssue(e(field, op, value), "/views/0/blocks/3/filter");
  expect(e("category", "in", ["food"]).ok).toBe(true);
  expect(e("amount", "gt", "1.50").ok).toBe(true);
  expect(e("date", "eq", { relative: "thisMonth" }).ok).toBe(true);
  expectIssue(filtered({ field: "bought", op: "eq", value: 7 }), FILTER);
  expect(filtered({ field: "bought", op: "eq", value: true }).ok).toBe(true);
});

test("defaults follow the rules of writing a Record", () => {
  const add = (f: object) => mut((s) => { s.entities[0].fields.push({ key: "x", label: "X", ...f }); });
  const at = `${HABIT}/fields/5/default`;
  expectIssue(all(add({ type: "decimal", default: "1.234" })), at);
  expectIssue(all(add({ type: "text", default: "x".repeat(250) })), at);
  expectIssue(all(add({ type: "decimal", scale: 2, min: "1.10", default: "1.099" })), at);
  expect(all(add({ type: "text", default: "😀".repeat(200) })).ok).toBe(true);
  // Number() cannot tell these apart; exact comparison can.
  const big = (def: string) => add({ type: "decimal", scale: 6, min: "100000000000000.000001", default: def });
  expectIssue(all(big("100000000000000.000000")), at);
  expect(all(big("100000000000000.000002")).ok).toBe(true);
});

test("queryIssues: the filter and sort of records_query against one Entity", () => {
  expect(queryIssues(item(), { filter: { field: "bought", op: "eq", value: false }, sort: [{ field: "name", direction: "desc" }, { field: "$createdAt" }] })).toEqual([]);
  expect(queryIssues(item(), {})).toEqual([]);
  expectIssue(queryIssues(item(), { filter: { field: "bought", op: "regex", value: "x" } }), "/filter/op", /must be one of/);
  expectIssue(queryIssues(item(), { filter: { field: "zzz", op: "eq", value: 1 } }), "/filter/field");
  expectIssue(queryIssues(item(), { sort: [{ field: "zzz" }] }), "/sort/0/field", /unknown Field/);
  expectIssue(queryIssues(item(), { sort: Array(4).fill({ field: "name" }) }), "/sort", /at most 3 items/);
  const rel = { ...item(), fields: [...item().fields, { key: "shop", label: "Shop", type: "relation", target: "item" }] };
  expectIssue(queryIssues(rel, { sort: [{ field: "shop" }] }), "/sort/0/field", /Sorting by the Relation/);
  let deep: any = { field: "name", op: "isEmpty" };
  for (let i = 0; i < 30000; i++) deep = { not: deep };
  expect(queryIssues(item(), { filter: deep })).toEqual([{ path: "/", message: "Query is nested too deeply" }]);
});

test("queryIssues: a caller's filter takes literal values; var and this belong to an App Spec", () => {
  expect(queryIssues(item(), { filter: { field: "$createdBy", op: "eq", value: { currentPerson: true } } })).toEqual([]);
  expect(queryIssues(item(), { filter: { field: "$createdAt", op: "gte", value: { relative: "thisWeek" } } })).toEqual([]);
  expectIssue(queryIssues(item(), { filter: { field: "$createdAt", op: "eq", value: { var: "today" } } }), "/filter", /is not allowed here/);
  expectIssue(queryIssues(item(), { filter: { field: "name", op: "eq", value: { this: "name" } } }), "/filter", /is not allowed here/);
});

test("queryIssues: multiChoice contains takes exactly one option key", () => {
  const e: any = { key: "t", label: "T", titleField: "tags", fields: [{ key: "tags", label: "Tags", type: "multiChoice", options: [{ key: "red", label: "Red" }, { key: "blue", label: "Blue" }] }] };
  expect(queryIssues(e, { filter: { field: "tags", op: "contains", value: "red" } })).toEqual([]);
  expectIssue(queryIssues(e, { filter: { field: "tags", op: "contains", value: ["red", "blue"] } }), "/filter");
  expect(queryIssues(e, { filter: { field: "tags", op: "in", value: ["red", "blue"] } })).toEqual([]);
});

test.each(["$createdAt", "$updatedAt"])("query and Block filters reject empty %s literals", (field) => {
  for (const filter of [{ field, op: "eq", value: "" }, { field, op: "in", value: ["2026-11-04T10:00:00Z", ""] }]) {
    expectIssue(queryIssues(item(), { filter }), "/filter");
    expectIssue(filtered(filter), FILTER);
  }
  expect(queryIssues(item(), { filter: { field, op: "isEmpty" } })).toEqual([]);
  expect(queryIssues(item(), { filter: { field, op: "eq", value: "2026-11-04T10:00:00Z" } })).toEqual([]);
});

test("queryIssues checks Rollup result types, literal values and operators without guessing Entity size", () => {
  const entity = habit().entities[0]!;
  expect(queryIssues(entity, { filter: { field: "week_count", op: "gt", value: 0 }, sort: [{ field: "streak", direction: "desc" }] })).toEqual([]);
  expectIssue(queryIssues(entity, { filter: { field: "week_count", op: "eq", value: "many" } }), "/filter", /number/);
  expectIssue(queryIssues(entity, { filter: { field: "week_count", op: "contains", value: "1" } }), "/filter/op");
  expectIssue(queryIssues(entity, { filter: { field: "week_count", op: "eq", value: { var: "view.day" } } }), "/filter", /not allowed/);
});
