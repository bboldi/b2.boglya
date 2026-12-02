// A person's own "Filter and sort" over the Records of one Entity: the choices, and how they meet the filter the App Spec declares.
// What a data Block offers and how its choice travels is in views/refine.ts; the sheet and the chips are RefineBar.tsx.
import type { Condition, Filter, RelativeDate, Sort } from '@boglya/app-spec/types';
import { t, type TranslationKey } from '../i18n';

/** Never saved to the App Spec. An empty value keeps the Spec's own condition on that Field; ALL turns it off. */
export type Refine = { values: Record<string, string>; sort?: Sort; search?: string };
export const EMPTY_REFINE: Refine = { values: {} };
/** The explicit "All" choice. Field and option keys cannot start with "$". */
export const ALL = '$all';
export const PRESETS: RelativeDate[] = ['today', 'tomorrow', 'thisWeek', 'next7Days', 'past', 'future'];
export const SYSTEM = ['$createdAt', '$updatedAt'] as const;

/** A Field as the sheet reads it. */
export type RefineField = { id: string; key: string; label: string; type: string; required?: boolean; target?: string; options?: { id: string; key: string; label: string }[] };
/** What is refined: one data Block. */
export type Target = {
  /** Unique on the screen; the ids of the sheet's controls start with it. */
  id: string;
  /** Every Field of the Entity, for the labels of conditions. */
  all: RefineField[];
  /** The Fields the sheet offers a filter for, in order. */
  fields: RefineField[];
  /** The Fields the sheet offers to sort by, next to creation and update time. */
  sortable: RefineField[];
  /** Stored Fields whose edits can change the searched title, including Computed dependencies. */
  titleFields?: string[];
  /** The Spec's own filter. */
  filter?: Filter;
  /** The part of the Spec's own filter that still applies under a refinement. */
  applied(r: Refine): Filter | undefined;
};

/** The Field types the sheet has a control for. */
export const filterable = (field: { type: string }) => ['choice', 'boolean', 'person', 'date', 'dateTime', 'relation'].includes(field.type);
/** Relation refinements carry only a platform Record ID, never a caption supplied by a URL. */
export const isRecordId = (value: unknown): value is string => typeof value === 'string' && /^r_[0-9a-z]{16}$/.test(value);
/** The Field types a person may sort by; decimals use exact server ordering. */
export const sortable = (field: { type: string }) => ['text', 'number', 'decimal', 'date', 'dateTime', 'choice', 'boolean'].includes(field.type);

/** The refinement as a Filter over the offered Fields; undefined when nothing is chosen. */
export function filterOf(target: Target, r: Refine): Filter | undefined {
  const parts: Filter[] = [];
  for (const f of target.fields) {
    const v = r.values[f.key];
    if (!v || v === ALL) continue;
    if (v === 'empty') parts.push({ field: f.key, op: 'isEmpty' });
    else if (f.type === 'boolean') parts.push(v === 'yes' ? { field: f.key, op: 'eq', value: true } : { field: f.key, op: 'ne', value: true });
    else if (f.type === 'person') parts.push({ field: f.key, op: 'eq', value: { currentPerson: true } });
    else if (f.type === 'date' || f.type === 'dateTime') parts.push({ field: f.key, op: 'eq', value: { relative: v as RelativeDate } });
    else parts.push({ field: f.key, op: 'eq', value: v });
  }
  return parts.length ? { and: parts } : undefined;
}
export const topLevel = (filter: Filter | undefined): Filter[] => !filter ? [] : 'and' in filter ? filter.and : [filter];
/** The sheet value that says the same as a condition; undefined when the Field's control cannot show it. */
function sheetValue(f: RefineField, c: Condition): string | undefined {
  const v = c.value;
  if (c.op !== 'eq') return undefined;
  if (f.type === 'boolean') return v === true ? 'yes' : v === false ? 'no' : undefined;
  if (f.type === 'choice') return typeof v === 'string' && v !== 'empty' && f.options?.some(o => o.key === v) ? v : undefined;
  if (f.type === 'relation') return isRecordId(v) ? v : undefined;
  if (typeof v !== 'object' || Array.isArray(v)) return undefined;
  if (f.type === 'person') return 'currentPerson' in v ? 'me' : undefined;
  return 'relative' in v && PRESETS.includes(v.relative) ? v.relative : undefined;
}
/** The Spec's own conditions the sheet can show and change: Field key to sheet value. Only a single top-level `eq` condition on a Field the sheet offers qualifies. */
export function ownDefaults(target: Target): Record<string, string> {
  const top = topLevel(target.filter), defaults: Record<string, string> = {};
  for (const f of target.fields) {
    const own = top.filter((c): c is Condition => 'field' in c && c.field === f.key), v = own.length === 1 ? sheetValue(f, own[0]!) : undefined;
    if (v) defaults[f.key] = v;
  }
  return defaults;
}
/** What the sheet control of each Field shows: the person's choice, else the Spec's own condition. */
export function shownValues(target: Target, r: Refine): Record<string, string> {
  const defaults = ownDefaults(target), shown: Record<string, string> = {};
  for (const f of target.fields) { const v = r.values[f.key] || defaults[f.key]; if (v) shown[f.key] = v; }
  return shown;
}
/** Records a choice. Choosing the Spec's own value again stores nothing, so the Spec's condition applies exactly as written. */
export function choose<R extends Refine>(target: Target, r: R, key: string, v: string): R {
  return { ...r, values: { ...r.values, [key]: v === ownDefaults(target)[key] ? '' : v } };
}
/** Removes the filter on a Field: "All" when the Spec has its own condition there, else nothing chosen. */
export const clearField = <R extends Refine>(target: Target, r: R, key: string): R => ({ ...r, values: { ...r.values, [key]: ownDefaults(target)[key] ? ALL : '' } });
/** The Spec's conditions that still apply and that the sheet cannot change. */
export function fixedConditions(target: Target, r: Refine): Filter[] {
  const defaults = ownDefaults(target);
  return topLevel(target.applied(r)).filter(c => !('field' in c && defaults[c.field]));
}
/** A filter without its top-level conditions on the given Fields. The same object when nothing is removed. */
export function withoutFields(filter: Filter | undefined, keys: ReadonlySet<string>): Filter | undefined {
  const keep = (f: Filter) => !('field' in f && keys.has(f.field));
  if (!filter || !keys.size) return filter;
  if ('field' in filter) return keep(filter) ? filter : undefined;
  if ('and' in filter) { const rest = filter.and.filter(keep); return rest.length ? rest.length === 1 ? rest[0] : { and: rest } : undefined; }
  return filter;
}
/** True when the person changed a filter or the order. */
export const isRefined = (r: Refine) => Object.values(r.values).some(Boolean) || !!r.sort?.length || !!validSearch(r.search);
/** URL and input limits count Unicode code points, rather than UTF-16 code units. */
export const validSearch = (value: unknown): string | undefined => typeof value === 'string' && [...value].length <= 100 ? value.trim() || undefined : undefined;
/** True when a filter condition names the Field at any depth. */
export const mentions = (filter: Filter | undefined, key: string): boolean => !!filter && ('field' in filter ? filter.field === key : 'not' in filter ? mentions(filter.not, key) : ('and' in filter ? filter.and : filter.or).some(f => mentions(f, key)));

export function display(target: Target, defaults: Record<string, string>, key: string, raw: unknown): string {
  const field = target.all.find(item => item.key === key);
  if (raw === true || raw === 'yes') return t('yes');
  if (raw === false || (raw === 'no' && defaults[key] === 'no')) return t('no'); // the Spec's own `= false`
  if (raw === 'no') return t('refine.noOrUnset');
  if (raw === 'empty') return t('refine.empty');
  // Relation captions require an authorized read in the UI; never fall back to a supplied caption or ID here.
  if (field?.type === 'relation') return t(typeof raw === 'object' ? 'refine.saved' : 'refine.unavailable');
  if (field?.type === 'choice') return field.options?.find(option => option.key === raw)?.label ?? String(raw);
  if (field?.type === 'person' && raw === 'me') return t('refine.me');
  if (typeof raw === 'string' && PRESETS.includes(raw as RelativeDate)) return t(`refine.${raw}` as TranslationKey);
  return typeof raw === 'object' ? t('refine.saved') : String(raw);
}
export const describe = (target: Target, condition: Filter) => 'field' in condition && condition.op === 'eq' ? `${target.all.find(field => field.key === condition.field)?.label ?? condition.field}: ${'value' in condition ? display(target, {}, condition.field, condition.value) : t('refine.saved')}` : t('refine.savedComplex');
export const sortLabel = (target: Target, key: string) => key === '$createdAt' ? t('refine.created') : key === '$updatedAt' ? t('refine.updated') : target.all.find(f => f.key === key)?.label ?? key;
