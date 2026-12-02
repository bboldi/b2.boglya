import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import {
  ALL_FEATURES, DEFAULT_LIMITS, RECIPES, SLICE2_FEATURES, openQuestions, reconcile, validateBrief, validateSpec,
  type AppSpec, type Brief,
} from "../src/index.ts";

const dir = new URL("../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, dir), "utf8"));
const files = readdirSync(new URL("recipes/", dir)).sort();

// The Recipes are checked by the validator here so they cannot rot. Their fit to the JSON Schemas is in schema.test.ts.
test("every Recipe file is exported", () => expect(RECIPES).toEqual(files.map((f) => read(`recipes/${f}`))));

for (const f of files) {
  const recipe = read(`recipes/${f}`);
  test(`recipe ${f}: validates with no issues and no advice`, () => {
    const r = validateSpec(recipe.spec, { features: ALL_FEATURES, limits: DEFAULT_LIMITS, brief: recipe.brief });
    expect(r, JSON.stringify(r, null, 2)).toMatchObject({ ok: true, advice: [] });
  });

  test(`recipe ${f}: its Brief is complete and answers every open question`, () => {
    const spec: AppSpec = recipe.spec, brief: Brief = recipe.brief;
    const r = validateBrief(brief, spec);
    expect(r, JSON.stringify(r, null, 2)).toEqual({ ok: true, brief });
    const decided = new Set((brief.decisions ?? []).map((d) => d.question));
    const open = openQuestions(spec, brief);
    expect(open.filter((q) => !decided.has(q.key))).toEqual([]);
    // No stale decisions either: a Recipe records only what its Spec really leaves open.
    expect([...decided].sort()).toEqual([...new Set(open.map((q) => q.key))].sort());
  });

  test(`recipe ${f}: reconciles, and a second submission changes nothing`, () => {
    const first = reconcile(null, recipe.spec, new Set());
    if (!first.ok) throw new Error(JSON.stringify(first.issues));
    const again = reconcile(first.next, recipe.spec, new Set());
    expect(again).toMatchObject({ ok: true, next: first.next, summary: { added: [], removed: [], renamed: [], typeChanged: [] } });
  });
}

const slice2 = (spec: unknown) => validateSpec(spec, { features: SLICE2_FEATURES, limits: DEFAULT_LIMITS });
const gated = (spec: unknown) => { const r = slice2(spec); return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message.split(" is not available")[0]}`); };

test("which Recipes validate under slice 2 features, and what holds the others back", () => {
  expect(files.filter((f) => slice2(read(`recipes/${f}`).spec).ok)).toEqual(["1-done-once.json", "6-status-flow.json", "8-recurring-task.json"]);
  // Recipe 2: the check, the uncheck and the weekly count (a count Rollup Field) are slice 2; streak and metric are not.
  expect(gated(read("recipes/2-tracked-daily.json").spec)).toEqual(["/entities/0/fields/4/expression: streak", "/views/0/blocks/0: metric"]);
  expect(gated(read("recipes/3-counted-daily.json").spec)).toEqual(['/views/0/blocks/0/trailing/state: aggregate "sum"']);
  expect(gated(read("recipes/4-n-times-a-period.json").spec).map((m) => m.split(": ")[1]).sort()).toEqual(["metric", "streak"]);
  expect([...new Set(gated(read("recipes/5-amounts-by-period.json").spec).map((m) => m.split(": ")[1]))].sort()).toEqual(['aggregate "sum"', "chart", "metric"]);
});

test("the slice 2 habit tracker: Recipe 2 without its streak Field and its metric validates under slice 2 features", () => {
  const { spec, brief } = read("recipes/2-tracked-daily.json");
  spec.entities[0].fields = spec.entities[0].fields.filter((f: { key: string }) => f.key !== "streak");
  spec.views[0].blocks = spec.views[0].blocks.filter((b: { type: string }) => b.type !== "metric");
  spec.views[0].blocks[0].supporting = spec.views[0].blocks[0].supporting.filter((p: unknown) => p !== "streak");
  expect(slice2(spec)).toMatchObject({ ok: true, advice: [] });
  expect(validateBrief(brief, spec).ok).toBe(true);
});
