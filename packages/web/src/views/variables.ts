import type { ViewVariable } from '@boglya/app-spec/types';
import { addDays } from './days';
import type { App, StoredView } from '../runtime';
import { refineQuery } from './refine';

/** View Variable values as the Block query and Action routes take them: a day, a person id, an option key, a Record id or text as a string; a period as a range. */
export type Period = { start: string; end: string };
export type Values = Record<string, string | Period>;
type Unit = 'week' | 'month' | 'year';

export function validDay(text: unknown): text is string {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
}
const utc = (year: number, month: number, day: number) => { const date = new Date(0); date.setUTCFullYear(year, month, day); return date.toISOString().slice(0, 10); };
/** The period of `unit` that holds `day`: its first day and the day after its last (weeks start on Monday). */
export function periodOf(unit: Unit, day: string): Period {
  const [y, m] = day.split('-').map(Number) as [number, number];
  if (unit === 'year') return { start: utc(y, 0, 1), end: utc(y + 1, 0, 1) };
  if (unit === 'month') return { start: utc(y, m - 1, 1), end: utc(y, m, 1) };
  const start = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  return { start, end: addDays(start, 7) };
}
/** The period `steps` periods after (or before) the one that starts on `start`. */
export function shiftPeriod(unit: Unit, start: string, steps: number): Period {
  const [y, m] = start.split('-').map(Number) as [number, number];
  return periodOf(unit, unit === 'week' ? addDays(start, 7 * steps) : unit === 'month' ? utc(y, m - 1 + steps, 1) : utc(y + steps, 0, 1));
}

/** The first and last day a relative date covers, counted from `today` (README.md §4 rule 2: `min` is the first day, `max` the last). */
export function boundDays(bound: string | undefined, today: string): { first: string; last: string } | undefined {
  const span = (period: Period) => ({ first: period.start, last: addDays(period.end, -1) }), days = (first: number, last: number) => ({ first: addDays(today, first), last: addDays(today, last) });
  switch (bound) {
    case 'today': return days(0, 0);
    case 'yesterday': return days(-1, -1);
    case 'tomorrow': return days(1, 1);
    case 'thisWeek': return span(periodOf('week', today));
    case 'lastWeek': return span(shiftPeriod('week', periodOf('week', today).start, -1));
    case 'nextWeek': return span(shiftPeriod('week', periodOf('week', today).start, 1));
    case 'thisMonth': return span(periodOf('month', today));
    case 'lastMonth': return span(shiftPeriod('month', periodOf('month', today).start, -1));
    case 'thisYear': return span(periodOf('year', today));
    case 'next7Days': return days(0, 6);
    case 'last7Days': return days(-6, 0);
    case 'last30Days': return days(-29, 0);
    default: return undefined;
  }
}
/** The seven days a day strip shows: the chosen day in the middle where the bounds allow, never past `last`, never before `first`. */
export function stripDays(day: string, first?: string, last?: string): string[] {
  let end = addDays(day, 3);
  if (last && end > last) end = last < day ? day : last;
  let start = addDays(end, -6);
  if (first && start < first && first <= day) start = first;
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** What a value may be, beyond its form: the people and options of this App. Without it only the form is checked. */
export type Known = { members: string[]; options(entity: string, field: string): string[];
  /** The valid "Filter and sort" parameters of a View's Blocks among `params` (refine.ts). */
  refine?(view: StoredView, params: URLSearchParams): [string, string][] };
export function knownOf(app: App): Known {
  return { members: app.members.map(member => member.personId), refine: (view, params) => refineQuery(app.expanded.spec, view, params), options: (entity, field) => { const found = app.expanded.spec.entities.find(e => e.key === entity)?.fields.find(f => f.key === field); return found?.type === 'choice' ? found.options.map(option => option.key) : []; } };
}
function parse(variable: ViewVariable, raw: string, known?: Known): string | Period | undefined {
  switch (variable.type) {
    case 'day': return validDay(raw) ? raw : undefined;
    case 'period': return validDay(raw) ? periodOf(variable.unit, raw) : undefined;
    case 'person': return /^[\w-]{1,64}$/.test(raw) && (!known || known.members.includes(raw)) ? raw : undefined;
    case 'option': return /^[a-z][a-z0-9_]{0,39}$/.test(raw) && (!known || known.options(variable.entity, variable.field).includes(raw)) ? raw : undefined;
    case 'record': return raw === '' ? '' : /^r_[0-9a-z]{16}$/.test(raw) ? raw : undefined;
    case 'text': return raw ? [...raw].slice(0, 200).join('') : undefined;
  }
}
/** The values the URL holds for the declared variables. A missing, repeated or malformed parameter is no value: the server then supplies the start value. */
export function readVariables(declared: ViewVariable[], params: URLSearchParams, known?: Known): Values {
  const values: Values = {};
  for (const variable of declared) {
    const all = params.getAll(variable.name), value = all.length === 1 ? parse(variable, all[0]!, known) : undefined;
    if (value !== undefined) values[variable.name] = value;
  }
  return values;
}
const encode = (value: string | Period) => typeof value === 'string' ? value : value.start;
/** A copy of `params` with one variable set, or removed when `value` is undefined. Other parameters stay. */
export function writeVariable(params: URLSearchParams, name: string, value: string | Period | undefined): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value === undefined || value === '') next.delete(name); else next.set(name, encode(value));
  return next;
}
/** Only the valid variable values, in declaration order: the query string of a link to the View. */
export function variableQuery(declared: ViewVariable[], values: Values): string {
  const params = new URLSearchParams();
  for (const variable of declared) { const value = values[variable.name]; if (value !== undefined) params.set(variable.name, encode(value)); }
  return params.toString();
}
/** The query string of a link to the View: its variable values, then the refinements of its Blocks (already parsed, as `Known.refine` returns them). */
function stateQuery(view: { variables?: ViewVariable[] }, values: Values, refine: [string, string][]): string {
  const params = new URLSearchParams(variableQuery(view.variables ?? [], values));
  for (const [name, value] of refine) params.set(name, value);
  return params.toString();
}
export function viewPath(slug: string, view: { key: string; variables?: ViewVariable[] }, values: Values = {}, refine: [string, string][] = []): string {
  const query = stateQuery(view, values, refine);
  return `/a/${slug}/v/${view.key}${query ? `?${query}` : ''}`;
}
/** The parameters a Record link carries so that "back" returns to the View it came from with the same variable values and the same refinements. */
export function originParams(view: { key: string; variables?: ViewVariable[] }, values: Values, refine: [string, string][] = []): Record<string, string> {
  const query = stateQuery(view, values, refine);
  return { from: view.key, ...(query && { fv: query }) };
}
/** The origin a Record screen passes on: an existing View and only its valid View Variables and refinements. */
export function passOrigin(params: URLSearchParams, views: StoredView[], known?: Known): Record<string, string> {
  const one = (name: string) => { const all = params.getAll(name); return all.length === 1 && all[0]!.length <= 2000 ? all[0] : undefined; };
  const from = one('from'), view = views.find(candidate => candidate.key === from);
  if (!view) return {};
  const origin = new URLSearchParams(one('fv') ?? '');
  return originParams(view, readVariables(view.variables ?? [], origin, known), known?.refine?.(view, origin) ?? []);
}
/** Where a Record screen returns to. The origin is never echoed: the View must exist and every value is parsed again. */
export function returnPath(slug: string, views: StoredView[], params: URLSearchParams, known?: Known): string {
  const { from, fv } = passOrigin(params, views, known), view = views.find(candidate => candidate.key === from);
  if (!view) return `/a/${slug}/`;
  return `/a/${slug}/v/${view.key}${fv ? `?${fv}` : ''}`;
}
