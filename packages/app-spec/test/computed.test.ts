import { expect, it } from "vitest";
import { computedValue, DEFAULT_LIMITS, decimalOrder, evaluateExpression, expressionFields, SLICE3_FEATURES, SLICE4_FEATURES, validateSpec, type AppSpec, type ComputedField } from "../src/index.ts";

const field = (expression: ComputedField["expression"], resultType: ComputedField["resultType"] = "boolean"): ComputedField => ({ key: "derived", label: "Derived", type: "computed", resultType, expression, ...(resultType === "decimal" ? { scale: 2 } : {}) });
const spec = (f: ComputedField): AppSpec => ({ dslVersion: "2", name: "Stock", entities: [{ key: "item", label: "Item", titleField: "name", fields: [
  { key: "name", label: "Name", type: "text" }, { key: "quantity", label: "Quantity", type: "number", integer: true },
  { key: "price", label: "Price", type: "decimal", scale: 6 }, { key: "day", label: "Day", type: "date" },
  { key: "parent", label: "Parent", type: "relation", target: "item" }, f,
] }] });
const issues = (s: AppSpec) => { const result = validateSpec(s, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS }); return result.ok ? [] : result.issues; };

it('enables same-record Computed Fields with exact declared result types, integer results and display metadata', () => {
  const s = spec({ ...field({ fn: "mul", args: [{ field: "price" }, { field: "quantity" }] }, "decimal"), currency: "EUR" });
  expect(validateSpec(s, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS }).ok).toBe(true);
  expect(validateSpec(s, { features: SLICE3_FEATURES, limits: DEFAULT_LIMITS }).ok).toBe(false);
  expect(issues(spec(field({ field: "price" }, "number")))).toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('produces decimal') })]));
  const int = { ...field({ fn: "div", args: [{ field: "quantity" }, { value: 2 }] }, "number"), integer: true };
  const ctx = { entity: spec(int).entities[0], record: { values: { quantity: 3 } }, today: "2026-03-29" };
  expect(computedValue(int, ctx)).toBeUndefined();
  expect(computedValue(int, { ...ctx, record: { values: { quantity: 4 } } })).toBe(2);
});

it('rejects cross-record, reader and View dependencies, aggregates, streaks and cycles', () => {
  for (const expression of [{ var: "me" }, { var: "view.day" }, { field: "parent" }, { agg: "count", from: "item", via: "parent" }, { streak: { from: "item", via: "parent", dateField: "day", period: "day", atLeast: 1 } }] as ComputedField["expression"][]) {
    expect(validateSpec(spec(field({ fn: "isEmpty", args: [expression] })), { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS }).ok, JSON.stringify(expression)).toBe(false);
  }
  const s = spec(field({ field: "other" }, "number"));
  s.entities[0]!.fields.push({ key: "other", label: "Other", type: "computed", resultType: "number", expression: { field: "derived" } });
  expect(issues(s).some(i => i.message.includes('cycle'))).toBe(true);
  s.entities[0]!.fields[6] = { key: "other", label: "Other", type: "rollup", resultType: "number", expression: { agg: "count", from: "item", via: "parent" } };
  expect(issues(s).some(i => i.message.includes('Rollup Field "other" cannot be read'))).toBe(true);
});

it('supports explicitly typed decimal/date literals without inferring types from text', () => {
  const f = field({ fn: "add", args: [{ field: "price" }, { value: "0.000001", type: "decimal" }] }, "decimal");
  const s = spec(f);
  expect(issues(s)).toEqual([]);
  expect(computedValue(f, { entity: s.entities[0], record: { values: { price: "999999999999998.999999" } }, today: "2026-03-29" })).toBe("999999999999999.00");
  const date = { fn: "addDays", args: [{ value: "2026-03-29", type: "date" }, { value: 1 }] } as const;
  expect(issues(spec(field(structuredClone(date) as never, "date")))).toEqual([]);
  expect(evaluateExpression(structuredClone(date) as never, { today: "2026-03-29" })).toBe("2026-03-30");
  expect(issues(spec(field({ value: "2026-02-30", type: "date" }, "date"))).length).toBeGreaterThan(0);
  expect(issues(spec(field({ value: "1.5" }, "decimal"))).length).toBeGreaterThan(0);
  expect(evaluateExpression({ value: "001.00" }, { today: "2026-03-29" })).toBe("001.00");
});

it('types assertions as bounded same-record booleans and expands stored dependencies', () => {
  const s = spec(field({ fn: "gt", args: [{ field: "quantity" }, { value: 0 }] }));
  const entity = s.entities[0]!;
  entity.assert = [{ when: { field: "derived" }, message: "Adj meg pozitív mennyiséget." }];
  expect(issues(s)).toEqual([]);
  expect(expressionFields(entity.assert[0]!.when, entity)).toEqual(["quantity"]);
  entity.assert[0]!.when = { field: "name" };
  expect(issues(s).some(i => i.path === "/entities/0/assert/0/when")).toBe(true);
  entity.assert[0]!.when = { fn: "eq", args: [{ var: "me" }, { var: "me" }] };
  expect(issues(s).some(i => i.message.includes('reader'))).toBe(true);
});

it('orders exact decimal millionths, negative values and zero without floats', () => {
  const values = ["-999999999999999.999999", "-1.000001", "-1", "-0.000001", "-0", "0", "0.000001", "1", "1.000001", "999999999999999.999998", "999999999999999.999999"];
  const keys = values.map(decimalOrder);
  expect([...keys].sort()).toEqual(keys);
  expect(decimalOrder('-0')).toBe(decimalOrder('0'));
});

it('promotes mixed numeric branches to decimal and evaluates every permitted acyclic Field chain', () => {
  const s = spec(field({ fn: "coalesce", args: [{ field: "quantity" }, { field: "price" }] }, "decimal"));
  expect(issues(s)).toEqual([]);
  const f = s.entities[0]!.fields[5] as ComputedField;
  expect(computedValue(f, { entity: s.entities[0], record: { values: { quantity: 2 } }, today: "2026-03-29" })).toBe("2.00");
  f.resultType = "number"; delete f.scale;
  expect(issues(s).some(i => i.message.includes('produces decimal'))).toBe(true);
  f.expression = { fn: "if", args: [{ value: true }, { field: "quantity" }, { field: "price" }] };
  expect(issues(s).some(i => i.message.includes('produces decimal'))).toBe(true);
  const chain: ComputedField[] = Array.from({ length: 58 }, (_, i) => ({ key: `c${i}`, label: `C${i}`, type: "computed", resultType: "number", expression: i ? { field: `c${i - 1}` } : { value: 1 } }));
  const entity = { key: "item", label: "Item", titleField: "name", fields: [{ key: "name", label: "Name", type: "text" as const }, ...chain] };
  expect(issues({ dslVersion: "2", name: "Chain", entities: [entity] })).toEqual([]);
  expect(computedValue(chain[57]!, { entity, record: { values: {} }, today: "2026-03-29" })).toBe(1);
});
