import { expect, test } from "vitest";
import { ALL_FEATURES, DEFAULT_LIMITS, expandDefaults, validateSpec, type AppSpec, type Field } from "../src/index.ts";
import { expressionDisplay, fieldDisplay } from "../src/display.ts";

const spec = (): AppSpec => ({ dslVersion: "2", name: "Amounts", entities: [
  { key: "account", label: "Account", titleField: "name", fields: [
    { key: "name", label: "Name", type: "text" },
    { key: "total", label: "Total", type: "rollup", resultType: "decimal", scale: 2, expression: { agg: "sum", from: "entry", via: "account", field: "amount" } },
    { key: "copy", label: "Copy", type: "computed", resultType: "decimal", scale: 3, expression: { field: "balance" } },
    { key: "balance", label: "Balance", type: "decimal", scale: 2, currency: "EUR" },
  ] },
  { key: "entry", label: "Entry", titleField: "name", fields: [
    { key: "name", label: "Name", type: "text" },
    { key: "account", label: "Account", type: "relation", target: "account" },
    { key: "amount", label: "Amount", type: "decimal", scale: 2, currency: "EUR" },
  ] },
], views: [{ key: "all", label: "All", variables: [{ name: "search", label: "Find an account", type: "text" }], blocks: [{ type: "list", entity: "account", filter: { field: "name", op: "contains", value: { var: "view.search" } } }] }] });
const validate = (s: AppSpec) => validateSpec(s, { features: ALL_FEATURES, limits: DEFAULT_LIMITS });

test("decimal units and variable labels validate; direct aggregates and references inherit metadata", () => {
  const s = spec(), e = s.entities[0]!;
  expect(validate(s).ok).toBe(true);
  expect(fieldDisplay(e.fields[1]!, e, s)).toMatchObject({ currency: "EUR", scale: 2 });
  expect(fieldDisplay(e.fields[2]!, e, s)).toMatchObject({ currency: "EUR", scale: 3 });
  const expanded = expandDefaults(s);
  expect(expanded.spec.entities[0]!.fields[1]).toMatchObject({ currency: "EUR" });
  expect(expanded.spec.entities[0]!.fields[2]).toMatchObject({ currency: "EUR" });
  expect(expanded.derived).toContain("/entities/0/fields/1/currency");
  expect(e.fields[1]).not.toHaveProperty("currency");
  s.entities[1]!.fields[2] = { key: "amount", label: "Weight", type: "decimal", scale: 3, unit: "kg" };
  expect(validate(s).ok).toBe(true);
  for (const agg of ["sum", "avg", "min", "max"] as const)
    expect(expressionDisplay({ agg, from: "entry", via: "account", field: "amount" }, e, s)).toMatchObject({ unit: "kg", scale: 3 });
  expect(expressionDisplay({ agg: "count", from: "entry", via: "account" }, e, s)).toEqual({});
  const total = e.fields[1]!;
  if (total.type !== "rollup") throw new Error("fixture");
  total.unit = "g";
  expect(fieldDisplay(total, e, s)).toEqual({ currency: undefined, unit: "g", scale: 2 });
  total.expression = { fn: "mul", args: [total.expression, { value: 1000 }] };
  delete total.unit;
  expect(fieldDisplay(total, e, s)).toEqual({ scale: 2 });
});

test("rejects ambiguous, nonnumeric and count metadata and invalid labels", () => {
  const cases: Partial<Field>[] = [
    { type: "decimal", currency: "EUR", unit: "kg" },
    { type: "decimal", unit: " " },
    { type: "decimal", currency: "eur" },
    { type: "rollup", resultType: "boolean", expression: { fn: "gt", args: [{ agg: "count", from: "entry", via: "account" }, { value: 0 }] }, unit: "kg" },
    { type: "rollup", resultType: "number", expression: { agg: "count", from: "entry", via: "account" }, currency: "EUR" },
  ];
  for (const properties of cases) {
    const s = spec();
    s.entities[0]!.fields[1] = { key: "total", label: "Total", ...properties } as Field;
    expect(validate(s).ok, JSON.stringify(properties)).toBe(false);
  }
  const s = spec(); s.views![0]!.variables![0]!.label = "";
  expect(validate(s).ok).toBe(false);
});
