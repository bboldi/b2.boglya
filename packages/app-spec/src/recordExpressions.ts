// Same-record expressions share their input and output rules in presentation, assertions and SQLite.
import { evaluateExpression, type EvalContext, type EvalValue } from "./evaluate.ts";
import { walkExpr } from "./model.ts";
import { toOutput, type Stored } from "./values.ts";
import type { ComputedField, Entity, Expression, StoredEntity } from "./types.ts";

export function storedExpressionValues(entity: StoredEntity, data: Record<string, Stored>): Record<string, EvalValue> {
  const values: Record<string, EvalValue> = {};
  for (const f of entity.fields) {
    if (f.type === "computed" || f.type === "rollup" || f.type === "relation" || f.type === "file" || data[f.id] === undefined) continue;
    const v = toOutput(f, data[f.id]!);
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") values[f.key] = v;
    else if (Array.isArray(v)) values[f.key] = v.filter((x): x is string => typeof x === "string");
  }
  return values;
}

/** Scale pads for display; it never discards significant digits used by filters or aggregates. */
export function computedValue(field: ComputedField, ctx: EvalContext): EvalValue | undefined {
  const value = evaluateExpression({ field: field.key }, ctx);
  if (value === undefined || field.resultType !== "decimal" || typeof value !== "string") return value;
  const [i, f = ""] = value.split("."), scale = field.scale ?? 2;
  return scale || f ? `${i}.${f.padEnd(scale, "0")}` : i;
}

/** Stored dependencies, expanding Computed Fields, used for assertion grandfathering and error placement. */
export function expressionFields(expr: Expression, entity: Entity): string[] {
  const keys = new Set<string>(), seen = new Set<string>();
  const visit = (e: Expression) => walkExpr(e, n => {
    if (!("field" in n) || !n.field || seen.has(n.field)) return;
    seen.add(n.field);
    const field = entity.fields.find(f => f.key === n.field);
    if (field?.type === "computed") visit(field.expression);
    else keys.add(n.field);
  });
  visit(expr);
  return [...keys];
}

/** Exact lexicographic order for decimal millionths; SQLite must never cast these to REAL. */
export function decimalOrder(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const m = /^(-?)(\d{1,15})(?:\.(\d{1,6}))?$/.exec(String(value));
  if (!m) return null;
  const n = BigInt(m[2]! + (m[3] ?? "").padEnd(6, "0"));
  return (m[1] && n !== 0n ? (10n ** 21n - n) : (10n ** 21n + n)).toString().padStart(22, "0");
}
