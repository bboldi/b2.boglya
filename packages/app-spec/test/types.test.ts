import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Action, AppSpec, Block, Brief, Control, Expression, Field, Filter, StoredSpec, View, ViewVariable } from "../src/index.ts";

// Checked by `tsc --noEmit` (pnpm typecheck): literal dslVersion 2 specs must satisfy the hand-written types,
// and the same literals must fit the JSON Schemas, so types and schemas cannot drift apart unnoticed.
const mine = { field: "$createdBy", op: "eq", value: { currentPerson: true } } satisfies Filter;
const onDay = { and: [{ field: "day", op: "eq", value: { var: "view.day" } }, { field: "habit", op: "eq", value: { this: "$id" } }, mine] } satisfies Filter;
const done = { fn: "gt", args: [{ agg: "count", from: "entry", via: "habit", where: { and: [{ field: "day", op: "eq", value: { var: "view.day" } }, mine] } }, { value: 0 }] } satisfies Expression;
const fields = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "target", label: "Target", type: "number", default: 7 },
  { key: "active", label: "Active", type: "boolean", default: true },
  { key: "streak", label: "Streak", type: "rollup", resultType: "number", expression: { streak: { from: "entry", via: "habit", dateField: "day", period: "day", atLeast: 1, where: mine } } },
  { key: "left", label: "Left", type: "computed", resultType: "number", expression: { fn: "sub", args: [{ field: "target" }, { value: 1 }] } },
] satisfies Field[];
const actions = [
  { key: "log", label: "Done", needs: [{ name: "day", type: "day" }], steps: [{ create: "entry", values: { habit: { this: "$id" }, day: { var: "view.day" } } }] },
  { key: "unlog", label: "Not done", needs: [{ name: "day", type: "day" }], steps: [{ trash: "entry", where: onDay }] },
  { key: "pause", label: "Pause", steps: [{ update: "habit", values: { active: { value: false }, target: null } }, { open: "detail" }] },
] satisfies Action[];
const variables = [{ name: "day", type: "day", default: "today", selector: "strip", max: "today" }] satisfies ViewVariable[];
const check = { control: "check", state: done, on: { check: "log", uncheck: "unlog" } } satisfies Control;
const blocks = [
  { type: "heading", text: "Today", width: "half" },
  { type: "metric", label: "Done", width: "half", entity: "entry", filter: { field: "day", op: "eq", value: { var: "view.day" } }, value: { agg: "count" } },
  { type: "list", entity: "habit", filter: { field: "active", op: "eq", value: true }, leading: check,
    supporting: ["streak", { field: "left", emphasis: [{ when: { fn: "lte", args: [{ field: "left" }, { value: 0 }] }, use: "success" }] },
      { control: "progress", shape: "ring", state: { field: "streak" }, target: { field: "target" } }],
    trailing: { control: "button", label: "Pause", on: { press: "pause" } }, rowEmphasis: "neutral", create: true },
  { type: "section", label: "More", blocks: [{ type: "text", text: "Tick what you did." }, { type: "heatmap", entity: "entry", dateField: "day", weeks: 12 }] },
] satisfies Block[];
const views = [{ key: "today", label: "Today", variables, blocks }] satisfies View[];
const spec = {
  dslVersion: "2", name: "Habits", navigation: "tabs", theme: { density: "compact", shape: "soft", mode: "dark", rows: "divided" },
  entities: [
    { key: "habit", label: "Habit", titleField: "name", allowPrivate: false, fields, actions, form: { fields: ["name", "target", "active"] },
      detail: { groups: [{ label: "Now", fields: ["name", { field: "streak", emphasis: "emphasised" }] }] } },
    { key: "entry", label: "Entry", titleField: "day", allowPrivate: false, fields: [
      { key: "habit", label: "Habit", type: "relation", target: "habit", required: true },
      { key: "day", label: "Day", type: "date", required: true },
    ] },
  ],
  views,
} satisfies AppSpec;
const brief = {
  mode: "grill",
  answers: {
    people: { text: "Two of us.", by: "person" }, daily: { text: "Tick habits.", by: "person" }, done: { text: "An entry exists.", by: "person" },
    numbers: { text: "The streak.", by: "agent" }, sharing: { text: "Habits shared.", by: "person" }, elsewhere: { text: "Phone.", by: "agent" },
  },
  activities: [{ text: "Tick a habit", view: "today", action: "log" }],
  decisions: [{ question: "tracked-per-person", answer: "per-person", by: "person" }],
} satisfies Brief;

// @ts-expect-error a yes/no Field has no quickToggle: a check is a Control
const toggle: Field = { key: "t", label: "T", type: "boolean", quickToggle: true };
// @ts-expect-error unknown Block type
const iframe: Block = { type: "iframe", src: "https://example.com" };
// @ts-expect-error a View is a list of Blocks, not a typed listing
const typed: View = { key: "l", label: "L", type: "list", entity: "habit" };
// @ts-expect-error in an expression, this is only the Record itself
const self: Expression = { this: "name" };
// @ts-expect-error unknown emphasis
const loud: Block = { type: "heading", text: "x", emphasis: "red" };
// @ts-expect-error stored specs require ids
const noId: StoredSpec = spec;

test("the typed literals fit the App Spec schema and the Brief schema", () => {
  const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  const specSchema = ajv.compile(read("../schema/app-spec.schema.json")), briefSchema = ajv.compile(read("../schema/brief.schema.json"));
  expect(specSchema(spec), JSON.stringify(specSchema.errors)).toBe(true);
  expect(briefSchema(brief), JSON.stringify(briefSchema.errors)).toBe(true);
  void toggle; void iframe; void typed; void self; void loud; void noId;
});
