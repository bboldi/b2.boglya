// Streak semantics (README.md §6.3) as pure functions, so the server and the Runtime count the same way.

import { isDateOnly } from "./values.ts";
import { TZDate } from "@date-fns/tz";
import type { StreakPeriod } from "./types.ts";
import { BUDGETS } from "./check.ts";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const fmt = (d: Date) => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
/** A calendar day as a UTC date, so day arithmetic never meets a daylight-saving change. */
const utc = (day: string) => { const [y, m, d] = day.split("-").map(Number); const t = new Date(0); t.setUTCFullYear(y!, m! - 1, d!); return t; };

/** The calendar day (`YYYY-MM-DD`) of an instant in the App timezone. */
export function localDay(instant: Date | string, tz: string): string {
  if (isDateOnly(instant)) return instant;
  const l = new TZDate(typeof instant === "string" ? Date.parse(instant) : instant.getTime(), tz);
  return `${pad(l.getFullYear(), 4)}-${pad(l.getMonth() + 1)}-${pad(l.getDate())}`;
}

/** The first day of the period that contains `day`: the day itself, its Monday, or the first of its month. */
export function periodStart(day: string, period: StreakPeriod): string {
  const d = utc(day);
  if (period === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (period === "month") d.setUTCDate(1);
  return fmt(d);
}

/** The first day of the period before the one that starts on `start`. */
export function previousPeriod(start: string, period: StreakPeriod): string {
  const d = utc(start);
  if (period === "month") d.setUTCMonth(d.getUTCMonth() - 1, 1);
  else d.setUTCDate(d.getUTCDate() - (period === "week" ? 7 : 1));
  return fmt(d);
}

export interface PeriodCount {
  /** Any day (`YYYY-MM-DD`, App timezone) inside the period; counts of the same period are added up. */
  period: string;
  count: number;
}

/**
 * Number of consecutive periods, counting back from the current one, whose count is at least `atLeast`.
 * The current period does not break a streak while it is unfinished: if it has not reached `atLeast` yet, the
 * streak is the run that ended with the previous period. At most `lookBack` periods are examined, the current
 * one included, so the result never exceeds it. `counts` is the sorted list a grouped query returns; periods
 * with no Records may be left out.
 */
export function streakLength(
  counts: readonly PeriodCount[],
  opts: { today: string; period: StreakPeriod; atLeast: number; lookBack?: number },
): number {
  const { period, atLeast, lookBack = BUDGETS.streakLookBack } = opts;
  if (!(atLeast >= 1)) return 0;
  const by = new Map<string, number>();
  for (const c of counts) { const k = periodStart(c.period, period); by.set(k, (by.get(k) ?? 0) + c.count); }
  const reached = (p: string) => (by.get(p) ?? 0) >= atLeast;
  let p = periodStart(opts.today, period), seen = 0, n = 0;
  if (!reached(p)) { p = previousPeriod(p, period); seen = 1; }
  while (seen < lookBack && reached(p)) { n++; seen++; p = previousPeriod(p, period); }
  return n;
}
