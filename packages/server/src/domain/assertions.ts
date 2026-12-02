import { evaluateExpression, expressionFields, storedExpressionValues, type EvalContext, type Stored, type StoredEntity } from '@boglya/app-spec';
import { BoglyaError } from '../errors.ts';
import type { Ctx } from './records.ts';
import { localDate } from './relativeDates.ts';

export function sameRecordContext(c: Ctx, entity: StoredEntity, data: Record<string, Stored>, now = c.now): EvalContext {
  return { entity, timezone: c.tz, record: { values: storedExpressionValues(entity, data) }, today: localDate(now.toISOString(), c.tz), now: now.toISOString(),
    settings: c.spec.settings, appValues: c.appValues, check: () => c.budget.check() };
}

/** Unrelated edits preserve old violations; touching a dependency requires the resulting Record to satisfy it. */
export function assertRecord(c: Ctx, entity: StoredEntity, data: Record<string, Stored>, touched?: ReadonlySet<string>): void {
  if (!entity.assert?.length) return;
  const ctx = sameRecordContext(c, entity, data);
  const assertions = entity.assert.flatMap((a, index) => {
    const fields = expressionFields(a.when, entity);
    if (touched && fields.length && !fields.some(k => touched.has(k))) return [];
    return evaluateExpression(a.when, ctx) === true ? [] : [{ index, fields, message: a.message }];
  });
  if (assertions.length) throw new BoglyaError('VALIDATION_ERROR', assertions.map(a => a.message).join('; '), { assertions });
}
