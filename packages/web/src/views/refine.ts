// "Filter and sort" of a data Block with `refine: true` (README.md §5.2 rule 7): what the Block offers, the refinement in the
// URL, and what the Block query is sent. The sheet, the chips and the rules are in ../refine. The browser evaluates nothing: it reads the
// Block's own filter only to show it, and names the conditions the person turned off; the server applies the filter.
import type { Action, Block, CardsBlock, DataBlock, Filter, ListBlock, Sort, StoredSpec, TableBlock } from '@boglya/app-spec/types';
import { expressionFields } from '@boglya/app-spec/record-expressions';
import { ALL, EMPTY_REFINE, PRESETS, filterOf, filterable, isRecordId, isRefined, mentions, ownDefaults, sortable, topLevel, validSearch, withoutFields, type Refine, type RefineField, type Target } from '../refine/model';
import type { StoredEntity, StoredView } from '../runtime';
import type { BlockOut } from './model';

export type Refinable = ListBlock | CardsBlock | TableBlock;
export const refines = (block: Block): block is Refinable => (block.type === 'list' || block.type === 'cards' || block.type === 'table') && block.refine === true;

/** The Block's own conditions the person turned off, by Field Key: those the sheet shows as chosen and the person changed or set to "All". */
const dropped = (target: Target, r: Refine): string[] => { const defaults = ownDefaults(target); return Object.keys(r.values).filter(key => r.values[key] && defaults[key]); };
/** A condition whose value is a View Variable with no value: the server drops it (README.md §7 rule 6), so it is not listed as applying. */
const unset = (condition: Filter, variables: BlockOut['variables'] | undefined) => {
  if (!variables) return false;
  const value = 'field' in condition ? condition.value as unknown : undefined, name = typeof value === 'object' && value !== null && 'var' in value && typeof value.var === 'string' && value.var.startsWith('view.') ? value.var.slice(5) : undefined;
  return name !== undefined && (variables[name] === null || variables[name] === undefined || variables[name] === '');
};
/**
 * What a Block offers to refine: choice, yes/no, person, date and stored Relation Fields, and an order by sortable
 * stored, Computed and Rollup results. Relation sorting is unavailable. A choice replaces
 * only the Block's single top-level `eq` condition on that Field; every other condition of the Block stays.
 */
export function refineTarget(entity: StoredEntity, block: DataBlock, id: string, variables?: BlockOut['variables']): Target {
  const all: RefineField[] = entity.fields.map(f => f.type === 'computed' || f.type === 'rollup' ? { ...f, type: f.resultType } : f), own = block.filter;
  const target: Target = { id, all, fields: all.filter(filterable), sortable: all.filter(sortable), titleFields: expressionFields({ field: entity.titleField }, entity), filter: own, applied: r => {
    const rest = topLevel(withoutFields(own, new Set(dropped(target, r)))).filter(condition => !unset(condition, variables));
    return rest.length > 1 ? { and: rest } : rest[0];
  } };
  return target;
}
/** The person's refinement as the Block query takes it: their further filter, their order, and the Block conditions to drop. Never a copy of the Block's own filter. */
export function refineRequest(target: Target, r: Refine): { filter?: Filter; sort?: Sort; drop?: string[]; search?: string } {
  const filter = filterOf(target, r), drop = dropped(target, r), search = validSearch(r.search);
  return { ...(filter && { filter }), ...(r.sort?.length && { sort: r.sort }), ...(drop.length && { drop }), ...(search && { search }) };
}
/** True when a change of one of these Fields can take a Record out of the Block: the filter that applies now names it. */
export function canLeave(block: DataBlock, target: Target | undefined, r: Refine, further: Filter | undefined, fields: string[]): boolean {
  const own = target ? withoutFields(target.filter, new Set(dropped(target, r))) : block.filter, mine = target ? filterOf(target, r) : undefined;
  return fields.some(key => !!validSearch(r.search) && !!target?.titleFields?.includes(key) || mentions(own, key) || mentions(mine, key) || mentions(further, key));
}
/** The Fields of its own Record an Action writes: the values of its `update` steps without `where`. Read from the App Spec, nothing is evaluated. */
export const writtenFields = (action: Action, entityKey: string): string[] => action.steps.flatMap(step => 'update' in step && step.update === entityKey && !('where' in step && step.where) ? Object.keys(step.values) : []);

// ---- URL: one parameter per Block, next to the View Variables. `refine.1` is the Block at /blocks/1, `refine.1.0` the first Block of that section. ----
// A View Variable name is a Key, and a Key holds no dot, so the two never meet. The value is a list of segments joined by ".":
// `field-value` for a filter ("*" is "All") and `*field` or `*field-desc` for a sort key, in order (`*-createdAt`, `*-updatedAt` for the two times).
// Only characters a query string keeps as they are, so a link stays readable: `?refine.0=active-*.stage-doing.*title.*-updatedAt-desc`.
export const refineParam = (path: string) => `refine.${path.split('/').filter(part => /^\d+$/.test(part)).join('.')}`;
export const searchParam = (path: string) => refineParam(path).replace(/^refine\./, 'search.');
export function encodeRefine(r: Refine): string {
  const filters = Object.entries(r.values).filter(([, value]) => value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => `${key}-${value === ALL ? '*' : value}`);
  const sorts = (r.sort ?? []).map(sort => `*${sort.field.startsWith('$') ? `-${sort.field.slice(1)}` : sort.field}${sort.direction === 'desc' ? '-desc' : ''}`);
  return [...filters, ...sorts].join('.');
}
/** The refinement a parameter value holds for this Block. Anything the sheet could not have produced makes the whole value no refinement. */
export function decodeRefine(target: Target, raw: string): Refine {
  const defaults = ownDefaults(target), values: Record<string, string> = {}, sort: NonNullable<Sort> = [];
  for (const segment of raw.split('.')) {
    if (segment.startsWith('*')) {
      const [, system, key, desc] = /^\*(-?)([A-Za-z][A-Za-z0-9_]*)(-desc)?$/.exec(segment) ?? [];
      const field = system ? `$${key}` : key;
      if (!field || !(system ? field === '$createdAt' || field === '$updatedAt' : target.sortable.some(candidate => candidate.key === field)) || sort.some(item => item.field === field) || sort.length === 3) return EMPTY_REFINE;
      sort.push({ field, ...(desc && { direction: 'desc' as const }) });
      continue;
    }
    const at = segment.indexOf('-'), key = segment.slice(0, at), value = segment.slice(at + 1), field = at > 0 ? target.fields.find(candidate => candidate.key === key) : undefined;
    if (!field || key in values) return EMPTY_REFINE;
    const allowed = value === '*' ? !!defaults[key] : value === 'empty' ? !field.required && field.type !== 'boolean'
      : field.type === 'relation' ? isRecordId(value) : field.type === 'choice' ? !!field.options?.some(option => option.key === value) : field.type === 'boolean' ? value === 'yes' || value === 'no' : field.type === 'person' ? value === 'me' : (PRESETS as string[]).includes(value);
    if (!allowed) return EMPTY_REFINE;
    values[key] = value === '*' ? ALL : value === defaults[key] ? '' : value; // the Block's own value again is no choice
  }
  const refine: Refine = { values, ...(sort.length && { sort }) };
  return isRefined(refine) ? refine : EMPTY_REFINE;
}
/** The refinement the URL holds for the Block at `path`. A missing, repeated or malformed parameter is no refinement: the Block as the App Spec declares it. */
export function readRefine(target: Target, params: URLSearchParams, path: string): Refine {
  const all = params.getAll(refineParam(path)), searches = params.getAll(searchParam(path));
  const refine = all.length === 1 && all[0] ? decodeRefine(target, all[0]) : EMPTY_REFINE;
  const search = searches.length === 1 ? validSearch(searches[0]) : undefined;
  return search ? { ...refine, search } : refine;
}
/** A copy of `params` with the Block's refinement set, or removed when nothing is chosen. Other parameters stay. */
export function writeRefine(params: URLSearchParams, path: string, r: Refine): URLSearchParams {
  const next = new URLSearchParams(params), text = encodeRefine(r), search = validSearch(r.search);
  if (text) next.set(refineParam(path), text); else next.delete(refineParam(path));
  if (search) next.set(searchParam(path), search); else next.delete(searchParam(path));
  return next;
}
/** The valid refinements of a View's Blocks as query parameters, each parsed and written again: what a link back to the View carries. */
export function refineQuery(spec: StoredSpec, view: StoredView, params: URLSearchParams): [string, string][] {
  const out: [string, string][] = [];
  const visit = (blocks: Block[], base: string) => blocks.forEach((block, index) => {
    const path = `${base}/blocks/${index}`, entity = refines(block) ? spec.entities.find(candidate => candidate.key === block.entity) : undefined;
    if (block.type === 'section') visit(block.blocks as Block[], path);
    if (!entity || !refines(block)) return;
    const refine = readRefine(refineTarget(entity, block, path), params, path), text = encodeRefine(refine);
    if (text) out.push([refineParam(path), text]);
    if (refine.search) out.push([searchParam(path), refine.search]);
  });
  visit(view.blocks, '');
  return out;
}
