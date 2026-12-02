import type { StoredEntity } from '@boglya/app-spec';
import { validation } from '../errors.ts';
import { fieldSql, filterCtx, type Sql } from './query.ts';
import { removedLabels, type Ctx } from './records.ts';
import { foldTitle } from '../db/title-fold.ts';

export function readTitleSearch(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || [...value].length > 100) throw validation('search must be a string of at most 100 Unicode code points');
  return value.trim() || undefined;
}

/** One internal predicate for paging, totals and safe candidate narrowing. Never an App Spec filter. */
export type TitleSearch = (now: Date) => Sql;
export function titleSearch(c: Ctx, entity: StoredEntity, search: string | undefined): TitleSearch | undefined {
  if (!search) return undefined;
  const field = entity.fields.find(f => f.key === entity.titleField);
  const folded = foldTitle(search);
  let labels: string | undefined;
  if (field?.type === 'choice') {
    const known = new Map(removedLabels(c));
    for (const option of field.options) known.set(option.id, option.label);
    labels = JSON.stringify(Object.fromEntries(known));
  }
  return now => {
    const value = field ? fieldSql(field, filterCtx(c, entity, now)) : 'NULL';
    const text = labels === undefined ? value : `json_extract(?, '$."' || ${value} || '"')`;
    return { sql: `instr(title_fold(COALESCE(CAST(${text} AS TEXT), r.id)), ?) > 0`, params: [...(labels === undefined ? [] : [labels]), folded] };
  };
}
