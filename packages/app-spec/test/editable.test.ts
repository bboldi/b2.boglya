import { expect, test } from "vitest";
import { ALL_FEATURES, DEFAULT_LIMITS, expandDefaults, validateBrief, validateSpec, type AppSpec } from "../src/index.ts";
import { recipe } from "./helpers.ts";

const base = (): AppSpec => ({ dslVersion: "2", name: "Tasks", entities: [{ key: "task", label: "Task", titleField: "title", allowPrivate: false, fields: [
  { key: "title", label: "Title", type: "text" }, { key: "number", label: "Number", type: "number" },
  { key: "amount", label: "Amount", type: "decimal" }, { key: "status", label: "Status", type: "choice", options: [{ key: "open", label: "Open" }] },
  { key: "date", label: "Date", type: "date" }, { key: "at", label: "At", type: "dateTime", time: "optional" },
  { key: "done", label: "Done", type: "boolean" }, { key: "note", label: "Note", type: "longText" },
  { key: "person", label: "Person", type: "person" }, { key: "parent", label: "Parent", type: "relation", target: "task" },
  { key: "tags", label: "Tags", type: "multiChoice", options: [{ key: "a", label: "A" }] },
  { key: "computed", label: "Computed", type: "computed", resultType: "number", expression: { value: 1 } },
  { key: "rollup", label: "Rollup", type: "rollup", resultType: "number", expression: { agg: "count", from: "task", via: "parent" } },
  { key: "file", label: "File", type: "file" },
] }], views: [{ key: "tasks", label: "Tasks", blocks: [{ type: "table", entity: "task" }] }] });
const validate = (spec: unknown) => validateSpec(spec, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });
const block = (spec: AppSpec) => spec.views![0]!.blocks[0] as any;

test.each(["list", "table", "cards", "board", "calendar"])("%s: editing type and location matrix", type => {
  for (const location of ["fields", "leading", "supporting", "trailing"]) for (const [i, field] of base().entities[0]!.fields.entries()) {
    const spec = base(), b = block(spec); b.type = type;
    if (type === "board") b.groupBy = "status";
    if (type === "calendar") b.dateField = "at";
    const ref = { field: field.key, editable: true };
    b[location] = location === "fields" || location === "supporting" ? [ref] : ref;
    const result = validate(spec), supported = i < 6;
    expect(result.ok, `${type} ${location} ${field.key}: ${JSON.stringify(result)}`).toBe(supported);
    if (!supported) expect(result).toMatchObject({ issues: [{ path: `/views/0/blocks/0/${location}${Array.isArray(b[location]) ? "/0" : ""}/editable` }] });
    ref.editable = false;
    expect(validate(spec).ok, JSON.stringify(validate(spec))).toBe(true);
  }
});

test("detail layouts explicitly reject editable: true, including groups, but accept false", () => {
  for (const grouped of [false, true]) {
    const spec = base(), refs = [{ field: "title", editable: true }];
    spec.entities[0]!.detail = grouped ? { groups: [{ label: "Main", fields: refs }] } : { fields: refs };
    expect(validate(spec)).toMatchObject({ ok: false, issues: [{ path: `/entities/0/detail/${grouped ? "groups/0/" : ""}fields/0/editable` }] });
    refs[0]!.editable = false; expect(validate(spec).ok).toBe(true);
  }
});

test("bare tables alone derive stored number/decimal/choice editing; authored references and default lists remain read-only", () => {
  const spec = base();
  spec.entities[0]!.fields = spec.entities[0]!.fields.filter(f => ["title", "number", "amount", "status"].includes(f.key));
  expect(block(expandDefaults(spec).spec).fields).toEqual([{ field: "status", editable: true }, { field: "number", editable: true }, { field: "amount", editable: true }]);
  for (const type of ["list", "cards", "board", "calendar"]) { block(spec).type = type; expect(block(expandDefaults(spec).spec).fields).toEqual(["status", "number", "amount"]); }
  block(spec).type = "table"; block(spec).fields = ["status", "number", "amount"];
  expect(block(expandDefaults(spec).spec).fields).toEqual(["status", "number", "amount"]);
  delete block(spec).fields; block(spec).supporting = ["number"];
  expect(block(expandDefaults(spec).spec).fields).toBeUndefined();
  delete spec.views;
  expect(expandDefaults(spec).spec.views![0]!.blocks[0]).toMatchObject({ type: "list", fields: ["status", "number", "amount"] });
  const dates = base();
  expect(block(expandDefaults(dates).spec).fields).toEqual([{ field: "status", editable: true }, "date", "at"]);
  expect(block(dates).fields).toBeUndefined();
});

test("editable references, including derived table fields, are reachable Brief activities and View operations", () => {
  const { brief } = recipe(5);
  brief.decisions = [{ question: "empty-numbers", answer: "none", by: "agent" }];
  for (const location of ["fields", "leading", "supporting", "trailing", "default"]) {
    const spec = base(), b = block(spec);
    const ref = { field: "number", editable: true };
    if (location !== "default") b[location] = location === "fields" || location === "supporting" ? [ref] : ref;
    else spec.entities[0]!.fields = spec.entities[0]!.fields.filter(f => ["title", "number"].includes(f.key));
    const result = validate(spec);
    expect(result.questions?.some(q => q.key === "no-primary-activity")).toBe(false);
    brief.activities = [{ text: "Change the number", view: "tasks", field: "number" }];
    expect(validateBrief(brief, spec), JSON.stringify(validateBrief(brief, spec))).toMatchObject({ ok: true });
    if (location !== "default") { ref.editable = false; expect(validateBrief(brief, spec).ok).toBe(false); }
  }
});
