import { present, type Ctx, type Row } from '../domain/records.ts';
import { visibleSql } from '../domain/policy.ts';
import { BoglyaError, notFound } from '../errors.ts';

/** Only presentation after a committed write may degrade; validation and write failures still fail. */
export function committedPresentation<T, R>(read: () => T, unavailable: () => R): T | (R & { presentation: { available: false; code: 'EVALUATION_BUDGET_EXCEEDED'; message: string } }) {
  try { return read(); }
  catch (err) {
    if (!(err instanceof BoglyaError) || err.code !== 'EVALUATION_BUDGET_EXCEEDED') throw err;
    return { ...unavailable(), presentation: { available: false, code: err.code, message: err.message } };
  }
}

/** Reauthorize the bounded write receipt before returning IDs, even if presentation has no budget left. */
export function presentCreated(c: Ctx, ids: string[]) {
  const rows = ids.flatMap(id => {
    const row = c.db.prepare(`SELECT r.* FROM record r WHERE r.id = ? AND r.app_id = ? AND r.deleted_at IS NULL AND ${visibleSql('r')}`).get({ me: c.actor.personId, role: c.role }, id, c.appId) as Row | undefined;
    if (!row || !c.spec.entities.some(entity => entity.id === row.entity_id)) throw notFound();
    return [row];
  });
  return committedPresentation(() => { c.budget.consume(rows.length); return present(c, rows); }, () => ({ records: [], changes: { created: rows.map(row => row.id) } }));
}
