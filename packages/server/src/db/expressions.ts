// SQL evaluates same-record expressions with the very same decimal/date semantics as presentation.
import { dateTimeKey, computedValue, decimalOrder, storedExpressionValues, type EvalContext, type StoredEntity } from '@boglya/app-spec';
import type { DatabaseSync } from 'node:sqlite';
import type { EvaluationBudget } from '../domain/evaluationBudget.ts';

export type DerivedValues = Map<string, Record<string, unknown>>;
type State = { budget: EvaluationBudget; seen: Set<string>; contexts: Map<string, EvalContext>; derived?: DerivedValues };
const active = new WeakMap<DatabaseSync, State>();

export function registerExpressions(db: DatabaseSync): void {
  db.function('datetime_key', { deterministic: true }, (value, tz) => dateTimeKey(value, String(tz)));
  db.function('decimal_order', { deterministic: true }, decimalOrder);
  db.function('record_expression', { deterministic: true }, (id, data, key, encoded) => {
    const state = active.get(db);
    if (!state) throw new Error('Record expressions require an evaluation budget');
    state.budget.check();
    if (!state.seen.has(String(id))) { state.budget.consume(1); state.seen.add(String(id)); }
    const json = String(encoded);
    let ctx = state.contexts.get(json);
    if (!ctx) { ctx = JSON.parse(json) as EvalContext; state.contexts.set(json, ctx); }
    const entity = ctx.entity as StoredEntity, field = entity.fields.find(f => f.key === key);
    if (field?.type !== 'computed' && field?.type !== 'rollup') return null;
    const value = field.type === 'rollup' ? state.derived?.get(String(id))?.[field.key]
      : computedValue(field, { ...ctx, check: () => state.budget.check(), record: { values: storedExpressionValues(entity, JSON.parse(String(data))) } });
    return typeof value === 'boolean' ? Number(value) : typeof value === 'number' || typeof value === 'string' ? value : null;
  });
}

/** Scope the callback budget and context cache to one synchronous SQL statement, including nested queries. */
export function expressionQuery<T>(db: DatabaseSync, budget: EvaluationBudget, run: () => T, derived?: DerivedValues): T {
  const before = active.get(db);
  active.set(db, { budget, seen: new Set(), contexts: new Map(), derived });
  try { return run(); } finally { if (before) active.set(db, before); else active.delete(db); }
}

/** Hex keeps Spec text out of SQL syntax and avoids placeholder order coupling between filters and sort keys. */
export function expressionSql(key: string, ctx: EvalContext, alias = 'r'): string {
  const encoded = Buffer.from(JSON.stringify(ctx)).toString('hex');
  return `record_expression(${alias}.id, ${alias}.data, '${key.replaceAll("'", "''")}', CAST(X'${encoded}' AS TEXT))`;
}
