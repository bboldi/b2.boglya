import { test, expect } from "vitest";
import { readdirSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { RECIPES } from "../src/index.ts";
import { habit, mut, read, recipe } from "./helpers.ts";

// Structure only: what schema/app-spec.schema.json and schema/brief.schema.json accept and reject on their own.
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const spec = ajv.compile(read("schema/app-spec.schema.json"));
const brief = ajv.compile(read("schema/brief.schema.json"));
const files = readdirSync(new URL("../recipes/", import.meta.url)).sort();

test("the eight Recipes are exported in order, each with a when-to-use note", () => {
  expect(files).toHaveLength(8);
  expect(RECIPES.map((r) => r.recipe)).toEqual(["done-once", "tracked-daily", "counted-daily", "n-times-a-period", "amounts-by-period", "status-flow", "copy-setting-on-create", "recurring-task"]);
  for (const r of RECIPES) { expect(r.title).not.toBe(""); expect(r.whenToUse.length).toBeGreaterThan(80); }
});

for (const f of files) {
  test(`recipe ${f} fits the App Spec schema and the Brief schema`, () => {
    const r = read(`recipes/${f}`);
    expect(spec(r.spec), JSON.stringify(spec.errors, null, 2)).toBe(true);
    expect(brief(r.brief), JSON.stringify(brief.errors, null, 2)).toBe(true);
  });
}

test("dslVersion is exactly \"2\"", () => {
  for (const v of ["1", "3", 2, undefined]) expect(spec({ ...habit(), dslVersion: v })).toBe(false);
});

test("navigation is optional and accepts only menu or tabs", () => {
  const input = habit(); delete input.navigation;
  expect(spec(input)).toBe(true);
  for (const navigation of ["menu", "tabs"]) expect(spec({ ...input, navigation })).toBe(true);
  for (const navigation of ["auto", "sidebar", "", true, null]) expect(spec({ ...input, navigation })).toBe(false);
});

test("the smallest App Spec: one Entity, no views", () => {
  expect(spec({ dslVersion: "2", name: "A", entities: [{ key: "e", label: "E", titleField: "t", fields: [{ key: "t", label: "T", type: "text" }] }] })).toBe(true);
});

const rejects: Record<string, (s: any) => void> = {
  "an unknown Field property": (s) => { s.entities[0].fields[2].quickToggle = true; },
  "an unknown Entity property": (s) => { s.entities[0].deadline = { field: "day", doneWhen: { field: "active", op: "eq", value: true } }; },
  "a View type": (s) => { s.views[1] = { key: "l", label: "L", type: "list", entity: "habit" }; },
  "a View without Blocks": (s) => { s.views[1].blocks = []; },
  "unknown Block type": (s) => { s.views[0].blocks[1].type = "iframe"; },
  "extra Block property (raw HTML)": (s) => { s.views[0].blocks[1].html = "<b>x</b>"; },
  "extra Control property (CSS)": (s) => { s.views[0].blocks[1].leading.style = "color:red"; },
  "width outside the closed set": (s) => { s.views[0].blocks[0].width = "quarter"; },
  "emphasis outside the closed set": (s) => { s.views[0].blocks[1].rowEmphasis = "blink"; },
  "unknown Control kind": (s) => { s.views[0].blocks[1].leading.control = "slider"; },
  "unknown Control event": (s) => { s.views[0].blocks[1].leading.on = { hover: "log_day" }; },
  "check with an empty on": (s) => { s.views[0].blocks[1].leading.on = {}; },
  "progress with events": (s) => { s.views[0].blocks[1].supporting[1].on = { press: "log_day" }; },
  "five supporting parts": (s) => { s.views[0].blocks[1].supporting = ["name", "target", "active", "streak", "week_count"]; },
  "two leading parts": (s) => { s.views[0].blocks[1].leading = ["name", "target"]; },
  "section in a section": (s) => { s.views[1].blocks.push({ type: "section", label: "A", blocks: [{ type: "section", label: "B", blocks: [{ type: "heading", text: "C" }] }] }); },
  "unknown expression form": (s) => { s.views[0].blocks[1].leading.state = { js: "true" }; },
  "unknown expression function": (s) => { s.views[0].blocks[1].leading.state = { fn: "eval", args: [{ value: "1" }] }; },
  "two expression forms at once": (s) => { s.views[0].blocks[1].leading.state = { field: "active", value: true }; },
  "unknown aggregate": (s) => { s.entities[0].fields[3].expression.agg = "median"; },
  "aggregate without via": (s) => { delete s.entities[0].fields[3].expression.via; },
  "streak without atLeast": (s) => { delete s.entities[0].fields[4].expression.streak.atLeast; },
  "var outside today, me, view.*": (s) => { s.entities[0].actions[0].steps[0].values.day = { var: "env.HOME" }; },
  "this with a Field in an expression": (s) => { s.entities[0].actions[0].steps[0].values.habit = { this: "name" }; },
  "unknown filter value form": (s) => { s.views[0].blocks[1].filter.value = { sql: "1=1" }; },
  "unknown step verb": (s) => { s.entities[0].actions[0].steps[0] = { run: "x" }; },
  "two verbs in one step": (s) => { s.entities[0].actions[0].steps[0].trash = "entry"; },
  "a step with a condition": (s) => { s.entities[0].actions[0].steps[0].when = { field: "active" }; },
  "six steps": (s) => { s.entities[0].actions[0].steps = Array(6).fill(s.entities[0].actions[0].steps[0]); },
  "an Action without steps": (s) => { s.entities[0].actions[0].steps = []; },
  "create without values": (s) => { delete s.entities[0].actions[0].steps[0].values; },
  "needs as bare names": (s) => { s.entities[0].actions[0].needs = ["day"]; },
  "open something else": (s) => { s.entities[0].actions[0].steps = [{ open: "https://example.com" }]; },
  "five View Variables": (s) => { s.views[0].variables = Array.from({ length: 5 }, (_, i) => ({ name: `v${i}`, type: "text" })); },
  "unknown variable type": (s) => { s.views[0].variables[0].type = "color"; },
  "period variable without unit": (s) => { s.views[0].variables[0] = { name: "day", type: "period" }; },
  "day variable bounded by past": (s) => { s.views[0].variables[0].max = "past"; },
  "option variable without field": (s) => { s.views[0].variables[0] = { name: "day", type: "option", entity: "habit" }; },
  "orEmpty on a variable that is not an option": (s) => { s.views[0].variables[0].orEmpty = true; },
  "orEmpty that is not a boolean": (s) => { s.views[0].variables[0] = { name: "day", type: "option", entity: "habit", field: "name", orEmpty: "yes" }; },
  "rollup resultType text": (s) => { s.entities[0].fields[3].resultType = "text"; },
  "required rollup Field": (s) => { s.entities[0].fields[3].required = true; },
  "form with Field references": (s) => { s.entities[0].form = { fields: [{ field: "name" }] }; },
  "nine detail groups": (s) => { s.entities[0].detail = { groups: Array.from({ length: 9 }, (_, i) => ({ label: `G${i}`, fields: ["name"] })) }; },
  "theme token outside the closed set": (s) => { s.theme.rows = "zebra"; },
  "theme with a colour value": (s) => { s.theme.background = "#fff"; },
  "metric without a value": (s) => { delete s.views[0].blocks[0].value; },
  "heading with markup properties": (s) => { s.views[1].blocks.push({ type: "heading", text: "x", level: 1 }); },
  "text Block over 1000 characters": (s) => { s.views[1].blocks.push({ type: "text", text: "x".repeat(1001) }); },
  "heatmap over 53 weeks": (s) => { s.views[1].blocks.push({ type: "heatmap", entity: "entry", dateField: "day", weeks: 60 }); },
  "chart of an unknown kind": (s) => { s.views[1].blocks.push({ type: "chart", chart: "radar", entity: "entry", value: { agg: "count" }, groupBy: { field: "day", bucket: "week" } }); },
  "control Block without an Entity": (s) => { s.views[1].blocks.push({ type: "control", control: "button", on: { press: "log_day" } }); },
  "an id on a Block": (s) => { s.views[0].blocks[0].id = "b_0123456789"; },
  "malformed server id on an Action": (s) => { s.entities[0].actions[0].id = "log-1"; },
  "invalid Action key": (s) => { s.entities[0].actions[0].key = "Log Day"; },
  "21 Actions": (s) => { s.entities[0].actions = Array.from({ length: 21 }, (_, i) => ({ key: `a${i}`, label: "A", steps: [{ open: "form" }] })); },
};
for (const [name, fn] of Object.entries(rejects)) {
  test(`rejects: ${name}`, () => expect(spec(mut(fn))).toBe(false));
}

test("accepts the catalog shapes the Recipes do not use", () => {
  const s = mut((x) => {
    x.entities[0].fields.push({ key: "kind", label: "Kind", type: "choice", options: [{ key: "a", label: "A" }] });
    x.entities[0].detail = { groups: [{ label: "Now", fields: ["name", { field: "streak", visibleWhen: { fn: "gt", args: [{ field: "streak" }, { value: 0 }] }, emphasis: "success" }] }] };
    x.entities[0].actions.push({ key: "more", label: "More", description: "Clears the target and opens the detail", steps: [
      { update: "habit", values: { target: null } },
      { update: "entry", where: { field: "habit", op: "eq", value: { this: "$id" } }, values: { day: { fn: "addDays", args: [{ var: "today" }, { value: 1 }] } } },
      { trash: "habit" }, { open: "detail" }] });
    x.views[1].variables = [
      { name: "who", type: "person" }, { name: "kind", type: "option", entity: "habit", field: "kind", orEmpty: true },
      { name: "sel", type: "record", entity: "habit" }, { name: "q", type: "text" }];
    x.views[1].blocks.push(
      { type: "cards", entity: "habit", width: "half", select: "sel", quickAdd: true, emphasis: "emphasised" },
      { type: "table", entity: "entry", width: "half", label: "Completions", fields: ["day", { field: "habit", emphasis: "subdued" }], visibleWhen: { fn: "not", args: [{ fn: "isEmpty", args: [{ var: "view.sel" }] }] } },
      { type: "board", entity: "habit", groupBy: "kind" },
      { type: "calendar", entity: "entry", dateField: "day" },
      { type: "control", entity: "habit", record: "sel", control: "counter", field: "target", target: { value: 7 }, width: "third" },
      { type: "control", entity: "habit", control: "button", icon: "flag", label: "Go", on: { press: "more" } },
      { type: "chart", chart: "line", entity: "entry", value: { agg: "count" }, groupBy: { field: "day", bucket: "week" } },
      { type: "heatmap", entity: "entry", dateField: "day" },
      { type: "metric", label: "All", entity: "entry", value: { agg: "count" }, compare: { label: "Last week", filter: { field: "day", op: "eq", value: { relative: "lastWeek" } } } });
  });
  expect(spec(s), JSON.stringify(spec.errors, null, 1)).toBe(true);
});

test("Brief schema: rejects what is outside the closed set", () => {
  const b = (fn: (x: any) => void) => { const x = recipe(2).brief; fn(x); return brief(x); };
  expect(b(() => {})).toBe(true);
  expect(b((x) => { delete x.answers.elsewhere; })).toBe(false);
  expect(b((x) => { x.answers.extra = { text: "x", by: "agent" }; })).toBe(false);
  expect(b((x) => { x.answers.people.text = "x".repeat(501); })).toBe(false);
  expect(b((x) => { x.answers.people.by = "system"; })).toBe(false);
  expect(b((x) => { x.mode = "none"; })).toBe(false);
  expect(b((x) => { x.activities = []; })).toBe(false);
  expect(b((x) => { x.activities[0].url = "https://example.com"; })).toBe(false);
  expect(b((x) => { x.activities = Array(13).fill(x.activities[0]); })).toBe(false);
  expect(b((x) => { x.decisions = [{ question: "anything", answer: "x", by: "agent" }]; })).toBe(false);
  expect(b((x) => { x.decisions = [{ question: "backfill", answer: "x".repeat(201), by: "agent" }]; })).toBe(false);
  expect(b((x) => { x.decisions = [{ question: "backfill", answer: "today-only", by: "person" }]; })).toBe(true);
});
