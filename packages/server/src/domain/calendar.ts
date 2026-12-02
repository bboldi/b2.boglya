import { isDateOnly, type Filter, type StoredField } from '@boglya/app-spec';
import { validation } from '../errors.ts';
import { isDay, localMidnight } from './relativeDates.ts';

export const calendarAllDay = (value: unknown) => isDateOnly(value);

export type CalendarInput = { day?: string; start?: string; month?: string };
export const addDays = (day: string, n: number) => { const t = new Date(`${day}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export function calendarDays(input: CalendarInput | undefined, selected: string, today: string, agenda: boolean, length: number, boundDay = false) {
  if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) throw validation('calendar must be an object');
  if (Object.keys(input ?? {}).some(key => !['day', 'start', 'month'].includes(key))) throw validation('calendar takes only day, start and month');
  for (const value of Object.values(input ?? {})) if (value !== undefined && !isDay(value)) throw validation('calendar day, start and month must be calendar days (YYYY-MM-DD)');
  const day = boundDay ? selected : input?.day ?? selected, from = agenda ? input?.start ?? today : day, to = addDays(from, agenda ? length : 1);
  const month = `${(input?.month ?? day).slice(0, 7)}-01`, next = new Date(`${month}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const nextMonth = next.toISOString().slice(0, 10);
  if (!isDay(nextMonth)) throw validation('calendar range must stay within years 0001 to 9999');
  const markersFrom = addDays(month, -7), markersTo = addDays(nextMonth, 7);
  if (![to, markersFrom, markersTo].every(isDay)) throw validation('calendar range must stay within years 0001 to 9999');
  return { day, from, to, markersFrom, markersTo };
}
/** Half-open local calendar days, converted at each boundary (23/25-hour DST days). */
export function calendarWindow(field: StoredField, from: string, to: string, tz: string): Filter {
  return { and: [
    { field: field.key, op: 'gte', value: field.type === 'dateTime' ? localMidnight(from, tz) : from },
    { field: field.key, op: 'lt', value: field.type === 'dateTime' ? localMidnight(to, tz) : to },
  ] };
}
