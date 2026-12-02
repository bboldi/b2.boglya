import { test, expect } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  ALL_FEATURES, BLOCK_CATALOG, DEFAULT_LIMITS, checkExpressions, defaultBlockFields, defaultViews, describeControls, expandDefaults,
  validateSpec, viewsOf,
} from "../src/index.ts";
import { HABIT, expectIssue, habit, mut, read, recipe } from "./helpers.ts";

const all = (s: unknown) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
const chk = (s: any) => checkExpressions(s).issues;

// ---- Ruling 4: default Views have predictable Keys ----

test("defaultViews: one list View per Entity that is not a log of another, keyed by the Entity Key", () => {
  const s = mut((x) => { delete x.views; });
  expect(defaultViews(s)).toEqual([{ key: "habit", label: "Habit", blocks: [{ type: "list", entity: "habit", create: true, refine: true }] }]);
  // A Spec that declares views has no default Views.
  expect(defaultViews(habit())).toEqual([]);
  expect(viewsOf(habit()).map((v) => v.key)).toEqual(["today", "habits"]);
  // An optional Relation does not make an Entity a log.
  const loose = mut((x) => { delete x.views; x.entities[1].fields[0].required = false; });
  expect(defaultViews(loose).map((v) => v.key)).toEqual(["habit", "entry"]);
  // When every Entity is a log of another, each gets a View.
  const ring = mut((x) => { delete x.views; x.entities[0].fields.push({ key: "last", label: "Last", type: "relation", target: "entry", required: true }); });
  expect(defaultViews(ring).map((v) => v.key)).toEqual(["habit", "entry"]);
});

test("a Spec with its default Views written out is valid", () => {
  const s = mut((x) => { delete x.views; });
  expect(all(s).ok).toBe(true);
  expect(all({ ...s, views: defaultViews(s) }).ok).toBe(true);
});

test("expandDefaults fills views, block fields, detail and form, and says which parts are derived", () => {
  const s = mut((x) => { delete x.views; });
  const { spec, derived } = expandDefaults(s);
  expect(derived).toEqual(["/views", "/entities/0/detail", "/entities/1/detail", "/entities/1/form", "/views/0/blocks/0/fields"]);
  expect(spec.views![0]!.blocks[0]).toMatchObject({ type: "list", entity: "habit", fields: ["target", "active", "week_count"] });
  expect(spec.entities[0]!.detail).toEqual({ fields: ["name", "target", "active", "week_count", "streak"] });
  // Recipe 2 declares the habit form itself; that one is kept. Derived Fields are never in a default form.
  expect(spec.entities[0]!.form).toEqual({ fields: ["name", "target", "active"] });
  expect(spec.entities[1]!.form).toEqual({ fields: ["habit", "day"] });
  expect(s.views).toBeUndefined(); // the input is not changed
  expect(all(spec).ok).toBe(true);
  // A Block with row parts shows the title and the row parts only: nothing is derived for it.
  expect(expandDefaults(habit()).derived).toEqual(["/entities/0/detail", "/entities/1/detail", "/entities/1/form"]);
});

test("defaultBlockFields: up to three next to the title, choice and date Fields first", () => {
  const tasks = recipe(6).spec.entities[0];
  const keys = defaultBlockFields(tasks);
  expect(keys.length).toBeLessThanOrEqual(3);
  expect(keys).not.toContain(tasks.titleField);
  const kinds = keys.map((k) => tasks.fields.find((f: any) => f.key === k).type);
  const firstOther = kinds.findIndex((t: string) => !["choice", "date", "dateTime"].includes(t));
  if (firstOther >= 0) expect(kinds.slice(firstOther).every((t: string) => !["choice", "date", "dateTime"].includes(t))).toBe(true);
});

// ---- Ruling 9: pick latest ----

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const schema = ajv.compile(read("schema/app-spec.schema.json"));
const WHERE = { field: "habit", op: "eq", value: { this: "$id" } };
const withStep = (step: unknown) => mut((s) => { s.entities[0].actions.push({ key: "extra", label: "Extra", steps: [step] }); });

test("pick: \"latest\" is accepted on a where target of trash and update, and nowhere else", () => {
  for (const step of [{ trash: "entry", where: WHERE, pick: "latest" }, { update: "entry", where: WHERE, pick: "latest", values: { day: { var: "today" } } }]) {
    expect(schema(withStep(step)), JSON.stringify(schema.errors)).toBe(true);
    expect(all(withStep(step)).ok).toBe(true);
  }
  expect(schema(withStep({ trash: "entry", where: WHERE, pick: "oldest" }))).toBe(false);
  expect(schema(withStep({ create: "entry", pick: "latest", values: { habit: { this: "$id" } } }))).toBe(false);
  // Without a where the step already acts on one Record.
  expectIssue(chk(withStep({ trash: "habit", pick: "latest" })), `${HABIT}/actions/2/steps/0/pick`, /has no "where"/);
  expectIssue(chk(withStep({ update: "habit", pick: "latest", values: { active: { value: false } } })), `${HABIT}/actions/2/steps/0/pick`, /has no "where"/);
});

test("Recipe 3 takes one back by trashing the latest log Record", () => {
  const step = recipe(3).spec.entities[0].actions[1].steps[0];
  expect(step).toMatchObject({ trash: "intake", pick: "latest" });
  expect(JSON.stringify(recipe(3).spec)).not.toContain("-1");
});

// ---- What each Control does, in words ----

test("describeControls: one line per Control with what its events do", () => {
  const lines = describeControls(habit());
  expect(lines.map((l) => [l.view, l.path])).toEqual([
    ["today", "/views/0/blocks/1/leading"], ["today", "/views/0/blocks/1/supporting/1"], ["habits", "/views/1/blocks/0/trailing"],
  ]);
  expect(lines[0]!.line).toBe('Check on Habit in View "Today": check runs "Done" (log_day), which creates a Completion with "Habit" = this Habit, "Day" = the View Variable "day"; '
    + 'uncheck runs "Not done" (unlog_day), which moves every Completion where "Habit" is this Habit and "Day" is the View Variable "day" and the creator is the current person to Trash.');
  expect(lines[1]!.line).toBe('Progress on Habit in View "Today": shows this Habit\'s "This week" against this Habit\'s "Weekly target"; it cannot be operated.');
  expect(lines[2]!.line).toBe('Switch on Habit in View "Habits": reads and writes the Field "Active" of the Habit.');
  expect(describeControls(recipe(3).spec)[0]!.line).toContain('decrement runs "One less" (remove_one), which moves the most recently created Intake where');
  // A Spec with no views has only default Views, which hold no Control.
  expect(describeControls(mut((s) => { delete s.views; }))).toEqual([]);
});

// ---- The Block catalog ----

test("every catalog example is a valid Block or Control of an App with the example Entities", () => {
  const entities = structuredClone(BLOCK_CATALOG.exampleEntities);
  const views = [
    ...BLOCK_CATALOG.blocks.map((b, i) => ({ key: `block_${i}`, label: b.name, blocks: [b.example] })),
    ...BLOCK_CATALOG.controls.map((c, i) => ({ key: `control_${i}`, label: c.name, blocks: [{ type: "list", entity: "task", trailing: c.example }] })),
  ];
  const r = all({ dslVersion: "2", name: "Catalog", entities, views });
  expect(r, JSON.stringify(r, null, 1)).toMatchObject({ ok: true });
  const types = read("schema/app-spec.schema.json").$defs.block.oneOf.length;
  expect(BLOCK_CATALOG.blocks.map((b) => b.name)).toEqual(["list", "cards", "table", "board", "calendar", "heading", "text", "section", "control", "metric", "chart", "heatmap"]);
  expect(types).toBeGreaterThan(0);
  expect(BLOCK_CATALOG.controls.map((c) => c.name)).toEqual(["check", "switch", "counter", "rating", "button", "progress"]);
  for (const e of [...BLOCK_CATALOG.blocks, ...BLOCK_CATALOG.controls]) { expect(e.purpose).not.toBe(""); expect(e.whenToUse).not.toBe(""); }
});
