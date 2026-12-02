// Browser-safe Recurrence rules and calendar arithmetic. The caller pins the clock and App timezone.
import { tzOffset } from '@date-fns/tz';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = typeof WEEKDAYS[number];
export interface RecurrenceRule {
  every: number;
  unit: 'day' | 'week' | 'month' | 'year';
  weekdays?: Weekday[];
  monthDay?: number | 'last';
  basis: 'due' | 'completion';
  until?: string;
  /** Server-maintained original date and nominal local time; absent while the rule is dormant. */
  anchor?: string;
}
type Result = { ok: true; value: RecurrenceRule } | { ok: false; message: string };
const DAY = 86400_000;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');
// UTC here is only a calendar coordinate system, never elapsed-time arithmetic on zoned instants.
function calendar(y: number, m: number, d: number): Date {
  const value = new Date(0); value.setUTCFullYear(y, m - 1, d); return value;
}
function validDate(value: unknown): value is `${number}-${number}-${number}` {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number), c = calendar(y!, m!, d!);
  return c.getUTCFullYear() === y && c.getUTCMonth() + 1 === m && c.getUTCDate() === d;
}
function validInstant(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
    && validDate(value.slice(0, 10)) && +value.slice(11, 13) < 24 && +value.slice(14, 16) < 60 && +value.slice(17, 19) < 60 && Number.isFinite(Date.parse(value));
}
const dayString = (d: Date) => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function ordinal(value: string): number {
  if (!validDate(value)) throw new Error('Recurrence needs a valid linked date');
  const [y, m, d] = value.split('-').map(Number); return calendar(y!, m!, d!).getTime() / DAY;
}
function atDay(n: number): string {
  const value = new Date(n * DAY), year = value.getUTCFullYear();
  if (!Number.isInteger(n) || !Number.isFinite(year) || year < 0 || year > 9999) throw new Error('Recurrence year is outside the supported range 0000–9999');
  return dayString(value);
}
export function normalizeRecurrence(input: unknown): Result {
  const bad = (message: string): Result => ({ ok: false, message: `Recurrence: ${message}` });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('supply a structured rule, or null to clear it');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).some(k => !['every', 'unit', 'weekdays', 'monthDay', 'basis', 'until', 'anchor'].includes(k))) return bad('unknown rule property');
  if (!Number.isInteger(r.every) || (r.every as number) < 1 || (r.every as number) > 999) return bad('every must be an integer from 1 to 999');
  if (!['day', 'week', 'month', 'year'].includes(r.unit as string)) return bad('unit must be day, week, month or year');
  if (r.basis !== undefined && r.basis !== 'due' && r.basis !== 'completion') return bad('basis must be due or completion');
  const value: RecurrenceRule = { every: r.every as number, unit: r.unit as RecurrenceRule['unit'] } as RecurrenceRule;
  if (r.unit === 'week') {
    if (!Array.isArray(r.weekdays) || !r.weekdays.length || r.weekdays.length > 7 || r.weekdays.some(x => !WEEKDAYS.includes(x)) || new Set(r.weekdays).size !== r.weekdays.length) return bad('weeks need 1–7 distinct weekdays (mon…sun)');
    value.weekdays = WEEKDAYS.filter(x => (r.weekdays as unknown[]).includes(x));
  } else if (r.weekdays !== undefined) return bad('weekdays are only allowed for weeks');
  if (r.unit === 'month') {
    if (r.monthDay !== 'last' && (!Number.isInteger(r.monthDay) || (r.monthDay as number) < 1 || (r.monthDay as number) > 31)) return bad('months need monthDay 1–31 or last');
    value.monthDay = r.monthDay as number | 'last';
  } else if (r.monthDay !== undefined) return bad('monthDay is only allowed for months');
  value.basis = (r.basis ?? 'due') as RecurrenceRule['basis'];
  if (r.until !== undefined) { if (!validDate(r.until)) return bad('until must be a valid YYYY-MM-DD'); value.until = r.until; }
  if (r.anchor !== undefined) {
    if (!validDate(r.anchor) && !validInstant(r.anchor)) return bad('anchor must be a normalized date or UTC instant');
    value.anchor = r.anchor;
  }
  return { ok: true, value };
}
function local(value: string | Date, timezone: string): { day: string; time: string } {
  if (typeof value === 'string' && validDate(value)) return { day: value, time: '' };
  if (typeof value === 'string' && !validInstant(value)) throw new Error('Recurrence needs a valid linked date or normalized UTC instant');
  const date = typeof value === 'string' ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) throw new Error('Recurrence needs a valid linked date');
  const offset = tzOffset(timezone, date);
  if (!Number.isFinite(offset)) throw new Error('Invalid App timezone');
  const wall = new Date(date.getTime() + offset * 60_000);
  const fraction = typeof value === 'string' ? /\.(\d+)Z$/.exec(value)?.[1] : undefined;
  return { day: dayString(wall), time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())}${fraction ? `.${fraction}` : ''}` };
}
/** Earlier instant in a fold; forward by the gap; a wholly missing calendar date has no Occurrence. */
function resolve(day: string, time: string, timezone: string): string | null {
  const wall = Date.parse(`${day}T${time || '12:00:00'}Z`);
  const offsets = new Set([-2, -1, 0, 1, 2].map(n => tzOffset(timezone, new Date(wall + n * DAY))));
  const choices = [...offsets].map(offset => wall - offset * 60_000).sort((a, b) => a - b);
  const exact = choices.find(ms => ms + tzOffset(timezone, new Date(ms)) * 60_000 === wall);
  // No exact match: choose the smallest positive wall-time displacement (the gap).
  const forward = choices.map(ms => ({ ms, shift: ms + tzOffset(timezone, new Date(ms)) * 60_000 - wall })).filter(x => x.shift > 0).sort((a, b) => a.shift - b.shift)[0]?.ms;
  const ms = exact ?? forward;
  if (ms === undefined) return null;
  if (local(new Date(ms), timezone).day !== day) {
    // A late gap may legitimately shift the clock into tomorrow. Skip only a wholly missing date.
    const exists = ['00:00:00', '12:00:00', '23:59:59'].some(time => {
      const sample = Date.parse(`${day}T${time}Z`);
      return [...offsets].some(offset => local(new Date(sample - offset * 60_000), timezone).day === day);
    });
    if (!exists) return null;
  }
  if (!time) return day;
  const fraction = time.split('.')[1];
  const result = new Date(Math.floor(ms / 1000) * 1000).toISOString();
  if (!/^\d{4}-/.test(result)) throw new Error('Recurrence year is outside the supported range');
  return result.replace('.000Z', fraction ? `.${fraction}Z` : 'Z');
}
const weekday = (day: number) => ((day + 3) % 7 + 7) % 7;
function monthDate(month: number, wanted: number | 'last'): number {
  const y = Math.floor(month / 12), m = month - y * 12 + 1;
  if (y < 0 || y > 9999) throw new Error('Recurrence year is outside the supported range 0000–9999');
  const last = calendar(y, m + 1, 0).getUTCDate();
  return calendar(y, m, wanted === 'last' ? last : Math.min(last, wanted)).getTime() / DAY;
}
/** First eligible Occurrence; null means the inclusive end date is exhausted. Throws on invalid input/overflow. */
export function nextOccurrence({ rule: input, date, now, timezone }: { rule: RecurrenceRule; date: string; now: Date; timezone: string }): string | null {
  const normalized = normalizeRecurrence(input);
  if (!normalized.ok) throw new Error(normalized.message);
  const rule = normalized.value, anchor = local(rule.anchor ?? date, timezone), due = local(date, timezone), today = local(now, timezone);
  const start = ordinal(anchor.day), cutoff = Math.max(ordinal(today.day), ordinal(due.day));
  const parts = (value: string) => value.split('-').map(Number) as [number, number, number];
  const [ay, am, ad] = parts(anchor.day), [cy, cm] = parts(atDay(cutoff)), [ty, tm, td] = parts(today.day);
  const completion = rule.basis === 'completion', n = rule.every;
  let k = 0;
  if (!completion) {
    if (rule.unit === 'day') k = Math.max(0, Math.floor((cutoff - start) / n));
    if (rule.unit === 'week') k = Math.max(0, Math.floor((cutoff - (start - weekday(start))) / (7 * n)));
    if (rule.unit === 'month') k = Math.max(0, Math.floor(((cy - ay) * 12 + cm - am) / n));
    if (rule.unit === 'year') k = Math.max(0, Math.floor((cy - ay) / n));
  }
  // Arithmetic jumping above bounds the search even for ancient anchors. Missing local dates inspect the next slot.
  for (let attempts = 0; attempts < 400; attempts++, k++) {
    let days: number[];
    switch (rule.unit) {
      case 'day': days = [completion ? ordinal(today.day) + n + k * n : start + k * n]; break;
      case 'week': {
        if (completion) {
          const from = ordinal(today.day) + n * 7 + k * 7;
          days = rule.weekdays!.map(w => from + (WEEKDAYS.indexOf(w) - weekday(from) + 7) % 7).sort((a, b) => a - b);
        } else days = rule.weekdays!.map(w => start - weekday(start) + k * n * 7 + WEEKDAYS.indexOf(w));
        break;
      }
      case 'month': days = [monthDate((completion ? ty * 12 + tm - 1 + n : ay * 12 + am - 1) + k * n, rule.monthDay!)]; break;
      case 'year': days = [monthDate(((completion ? ty + n : ay) + k * n) * 12 + (completion ? tm : am) - 1, completion ? td : ad)]; break;
    }
    for (const day of days) {
      if (!completion && day <= cutoff) continue;
      const candidate = resolve(atDay(day), anchor.time, timezone);
      if (candidate === null) continue;
      if (rule.until && local(candidate, timezone).day > rule.until) return null;
      return candidate;
    }
  }
  throw new Error('Cannot find a valid Recurrence date in the supported range');
}
