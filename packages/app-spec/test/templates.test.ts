import { test, expect } from "vitest";
import { readdirSync } from "node:fs";
import {
  BUILTIN_TEMPLATES, DEFAULT_LIMITS, PLATFORM_ICONS, RECIPES, SLICE3_FEATURES, blocksOf, controlsOf, isDataBlock,
  reconcile, validateBrief, validateSpec,
  type AppSpec, type Brief,
} from "../src/index.ts";
import { read } from "./helpers.ts";

const byKey = (key: string) => BUILTIN_TEMPLATES.find((t) => t.key === key)!;
const specOf = (key: string) => byKey(key).spec as AppSpec;

test("the built-in Templates, in the order they are listed", () => {
  expect(BUILTIN_TEMPLATES.map((t) => [t.key, (t.spec as AppSpec).name])).toEqual([
    ["shopping-list", "Shopping List"], ["family-todo", "Family Todo"], ["habit-tracker", "Habit Tracker"], ["chore-calendar", "Chore Calendar"],
  ]);
});

test("multi-View everyday Templates use tabs; the single-View Shopping List keeps menu", () => {
  expect(specOf("shopping-list").navigation ?? "menu").toBe("menu");
  for (const key of ["family-todo", "habit-tracker", "chore-calendar"]) expect(specOf(key).navigation).toBe("tabs");
});

test("every Template file is listed, under the key it carries", () => {
  const files = readdirSync(new URL("../templates/", import.meta.url)).sort();
  const standalone = BUILTIN_TEMPLATES.filter((t) => t.recipe === undefined);
  expect(files).toEqual(standalone.map((t) => `${t.key}.json`).sort());
  for (const f of files) expect(byKey(f.replace(".json", ""))).toEqual(read(`templates/${f}`));
});

for (const t of BUILTIN_TEMPLATES) {
  const spec = t.spec as AppSpec, brief = t.brief as Brief;

  test(`template ${t.key}: validates under slice 2 features with no issues, no advice and no open question`, () => {
    const r = validateSpec(spec, { features: SLICE3_FEATURES, limits: DEFAULT_LIMITS, brief });
    expect(r, JSON.stringify(r, null, 2)).toMatchObject({ ok: true, advice: [], questions: [] });
  });

  test(`template ${t.key}: its Brief is complete, in auto mode, and passes the Brief gate as it is`, () => {
    expect(validateBrief(brief, spec)).toEqual({ ok: true, brief });
    expect(brief.mode).toBe("auto");
    expect(Object.values(brief.answers).every((a) => a.by === "agent")).toBe(true);
    // No decision is needed, because no open question is left; a stale one would be noise for the next Agent.
    expect(brief.decisions ?? []).toEqual([]);
    // Every View is named by an activity, so the Brief says what each View is for.
    expect([...new Set(brief.activities.map((a) => a.view))].sort()).toEqual(spec.views!.map((v) => v.key).sort());
  });

  test(`template ${t.key}: reconciles, and a second submission changes nothing`, () => {
    const first = reconcile(null, spec, new Set());
    if (!first.ok) throw new Error(JSON.stringify(first.issues));
    expect(reconcile(first.next, spec, new Set())).toMatchObject({ ok: true, next: first.next, summary: { added: [], removed: [], renamed: [], typeChanged: [] } });
  });

  test(`template ${t.key}: is a usable App, not only a valid one`, () => {
    expect(PLATFORM_ICONS).toContain(spec.icon);
    // A Template names no timezone: the new App takes the one of its deployment.
    expect(spec.timezone).toBeUndefined();
    for (const e of spec.entities) {
      expect(typeof e.allowPrivate, e.key).toBe("boolean");
      // Every Entity a person fills in says what its form holds; a log Entity is written by Actions only.
      if (spec.views!.some((v, i) => blocksOf(v, `/views/${i}`).some(({ block: b }) => isDataBlock(b) && b.entity === e.key))) expect(e.form, e.key).toBeDefined();
    }
    // The everyday View comes first, and the main thing a person does there is one tap on a check.
    const first = spec.views![0]!;
    expect(controlsOf(first, "/views/0").some((c) => c.control.control === "check")).toBe(true);
    // Wherever something is ticked off, the finished rows recede.
    spec.views!.forEach((v, i) => {
      for (const { block: b, path } of blocksOf(v, `/views/${i}`)) {
        if (!isDataBlock(b) || typeof b.leading !== "object" || !("control" in b.leading) || b.leading.control !== "check") continue;
        expect(JSON.stringify(b.rowEmphasis), path).toContain('"use":"subdued"');
      }
    });
  });
}

test("the habit tracker Template is the tracked-daily Recipe as written, with its streak and metric, not a second copy of it", () => {
  const t = byKey("habit-tracker"), recipe = RECIPES.find((r) => r.recipe === t.recipe)!;
  expect(t.spec).toEqual(recipe.spec);
  expect(t.brief).toEqual(recipe.brief);
  expect(JSON.stringify(t)).toMatch(/streak/);
  expect(t.spec).not.toBe(recipe.spec);
  // Only this Template is a Recipe's App. The others stand alone, although they use a Recipe's pattern.
  expect(BUILTIN_TEMPLATES.filter((x) => x.recipe !== undefined).map((x) => x.key)).toEqual(["habit-tracker"]);
});

test("the habit tracker keeps an earlier day reachable: a day View Variable that both Actions need", () => {
  const spec = specOf("habit-tracker");
  expect(spec.views![0]!.variables).toEqual([{ name: "day", label: "Day", type: "day", default: "today", selector: "strip", max: "today" }]);
  expect(spec.entities[0]!.actions!.map((a) => [a.key, a.needs])).toEqual([["log_day", [{ name: "day", type: "day" }]], ["unlog_day", [{ name: "day", type: "day" }]]]);
});

test("tasks and chores: an unfinished row past its day is shown as danger and a finished one never is", () => {
  const overdue = (field: string) => [
    { when: { field: "done" }, use: "subdued" },
    { when: { fn: "lt", args: [{ field }, { var: "today" }] }, use: "danger" },
  ];
  for (const [key, field] of [["family-todo", "due"], ["chore-calendar", "on"]] as const) {
    const spec = specOf(key);
    const data = spec.views!.flatMap((v, i) => blocksOf(v, `/views/${i}`)).map(({ block }) => block).filter(isDataBlock);
    expect(data.length).toBe(3);
    for (const b of data) expect(b.rowEmphasis, `${key} ${b.type}`).toEqual(overdue(field));
    // The detail says it too, on the date itself.
    expect(JSON.stringify(spec.entities[0]!.detail)).toContain('"use":"danger"');
    expect(data.map((b) => b.type).sort()).toEqual(["calendar", "list", "table"]);
  }
});

test("the shopping list: store chips, quick add, and one button that clears what was bought", () => {
  const spec = specOf("shopping-list"), view = spec.views![0]!;
  // A store chip also shows the items for any store: those with no store set.
  expect(view.variables).toEqual([{ name: "store", label: "Store", type: "option", entity: "item", field: "store", orEmpty: true }]);
  const store = spec.entities[0]!.fields.find((f) => f.key === "store")!;
  expect(store).not.toHaveProperty("default");
  expect(store.type === "choice" && store.options.map((o) => o.key)).toEqual(["lidl", "aldi"]);
  expect(view.blocks[0]).toMatchObject({ type: "list", quickAdd: true, create: true, leading: { control: "check", field: "bought" } });
  expect(view.blocks[1]).toMatchObject({ type: "control", control: "button", on: { press: "clear_bought" } });
  expect(spec.entities[0]!.actions).toMatchObject([{ key: "clear_bought", steps: [{ trash: "item", where: { field: "bought", op: "eq", value: true } }] }]);
});

test("tasks and chores remind their Assignee, and never about a finished one (PRD §13.1)", () => {
  for (const [key, field, before] of [["family-todo", "due", "P1D"], ["chore-calendar", "on", "P0D"]] as const) {
    const e = specOf(key).entities[0]!;
    expect(e.fields.find((f) => f.key === field), key).toMatchObject({ type: "date", remind: { before, unless: { field: "done", op: "eq", value: true } } });
    expect(e.fields.find((f) => f.key === e.assigneeField)?.type, key).toBe("person");
  }
  // Nothing to be reminded of in the other two.
  for (const key of ["shopping-list", "habit-tracker"]) expect(JSON.stringify(specOf(key)), key).not.toContain("remind");
});
