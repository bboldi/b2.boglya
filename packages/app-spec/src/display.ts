import type { AppSpec, DisplayLabel, Entity, Expression, Field } from "./types.ts";

export interface NumberDisplay { scale?: number; currency?: DisplayLabel; unit?: DisplayLabel }

/** Only a direct reference or aggregate preserves a Field's unit. Arithmetic needs explicit metadata. */
export function expressionDisplay(expression: Expression, entity: Entity, spec: AppSpec, seen = new Set<Field>()): NumberDisplay {
  if ("var" in expression && expression.var.startsWith("app.")) {
    const setting = spec.settings?.find(s => s.key === expression.var.slice(4));
    if (setting?.type === "decimal") return { scale: setting.scale ?? 2, currency: setting.currency, unit: setting.unit };
    if (setting?.type === "integer") return { unit: setting.unit };
  }
  if ("field" in expression && !("agg" in expression)) {
    const field = entity.fields.find((f) => f.key === expression.field);
    return field ? fieldDisplay(field, entity, spec, seen) : {};
  }
  if ("agg" in expression && expression.agg !== "count") {
    const source = spec.entities.find((e) => e.key === expression.from);
    const field = source?.fields.find((f) => f.key === expression.field);
    return source && field ? fieldDisplay(field, source, spec, seen) : {};
  }
  return {};
}

/** Display metadata, without changing the stored Spec or the exact value. Cycles are invalid Specs. */
export function fieldDisplay(field: Field, entity: Entity, spec: AppSpec, seen = new Set<Field>()): NumberDisplay {
  if (seen.has(field)) return {};
  if (field.type === "number") return { unit: field.unit };
  if (field.type === "decimal") return { scale: field.scale ?? 2, currency: field.currency, unit: field.unit };
  if (field.type !== "computed" && field.type !== "rollup") return {};
  if (field.resultType !== "number" && field.resultType !== "decimal") return {};
  seen.add(field);
  const inherited = expressionDisplay(field.expression, entity, spec, seen);
  const metadata = field.currency !== undefined || field.unit !== undefined ? { currency: field.currency, unit: field.unit } : inherited;
  return { ...metadata, scale: field.resultType === "decimal" ? field.scale : undefined };
}
