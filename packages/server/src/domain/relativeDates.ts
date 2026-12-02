import { TZDate } from '@date-fns/tz';
import type { RelativeDate } from '@boglya/app-spec';

// Open ends of `past` and `future`; they compare correctly as strings against stored dates and instants.
export const MIN_INSTANT = '0000-01-01T00:00:00.000Z';
export const MAX_INSTANT = '9999-12-31T23:59:59.999Z';

/**
 * Half-open range [start, end) of UTC instants (ISO strings) for a relative date in the App timezone.
 * Every bound is a local midnight. Weeks start on Monday. `next7Days` starts today; `last7Days`/`last30Days` end
 * with today. `past` is before today and `future` is after today.
 */
export function relativeRange(name: RelativeDate, tz: string, now: Date): { start: string; end: string } {
  const l = new TZDate(now.getTime(), tz);
  const [y, m, d] = [l.getFullYear(), l.getMonth(), l.getDate()];
  const day = (offset: number, yy = y, mm = m, dd = d) => new Date(new TZDate(yy, mm, dd + offset, tz).getTime()).toISOString();
  const mon = d - ((l.getDay() + 6) % 7);
  const r = (start: string, end: string) => ({ start, end });
  switch (name) {
    case 'today': return r(day(0), day(1));
    case 'yesterday': return r(day(-1), day(0));
    case 'tomorrow': return r(day(1), day(2));
    case 'thisWeek': return r(day(0, y, m, mon), day(7, y, m, mon));
    case 'lastWeek': return r(day(-7, y, m, mon), day(0, y, m, mon));
    case 'nextWeek': return r(day(7, y, m, mon), day(14, y, m, mon));
    case 'thisMonth': return r(day(0, y, m, 1), day(0, y, m + 1, 1));
    case 'lastMonth': return r(day(0, y, m - 1, 1), day(0, y, m, 1));
    case 'thisYear': return r(day(0, y, 0, 1), day(0, y + 1, 0, 1));
    case 'next7Days': return r(day(0), day(7));
    case 'last7Days': return r(day(-6), day(1));
    case 'last30Days': return r(day(-29), day(1));
    case 'past': return r(MIN_INSTANT, day(0));
    case 'future': return r(day(1), MAX_INSTANT);
  }
}

/** The UTC instant (ISO) at which the local day `YYYY-MM-DD` starts in `tz`. */
export function localMidnight(day: string, tz: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new TZDate(y!, m! - 1, d!, tz);
  if (y! < 100) t.setFullYear(y!);
  return new Date(t.getTime()).toISOString();
}

/** The calendar day after `YYYY-MM-DD`. */
export function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number), t = new Date(0);
  t.setUTCFullYear(y!, m! - 1, d! + 1);
  return t.toISOString().slice(0, 10);
}

/** True for a real calendar day written `YYYY-MM-DD`. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number), t = new Date(0);
  t.setUTCFullYear(y!, m! - 1, d!);
  return t.getUTCMonth() === m! - 1 && t.getUTCDate() === d;
}

/** The App-local `YYYY-MM-DD` of a range bound (bounds are local midnights). */
export const localDate = (iso: string, tz: string) =>
  iso === MIN_INSTANT || iso === MAX_INSTANT ? iso.slice(0, 10) : new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
