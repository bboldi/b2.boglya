// Calendar periods are local days. Convert their bounds to instants only in the query engine, in the App timezone.
import type { PeriodUnit } from "./types.ts";

/** The value of a period View Variable: local days, `end` excluded. */
export interface PeriodRange { start: string; end: string }

/** The server translates this input error into VALIDATION_ERROR. */
export class PeriodRangeError extends Error {
  constructor(message: string) { super(message); this.name = "PeriodRangeError"; }
}

const date = (day: string): Date => {
  const [y, m, d] = day.split("-").map(Number), t = new Date(0);
  t.setUTCFullYear(y!, m! - 1, d!);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || t.getUTCMonth() !== m! - 1 || t.getUTCDate() !== d)
    throw new PeriodRangeError("A period bound must be a valid day written YYYY-MM-DD");
  return t;
};
const day = (t: Date): string => {
  if (t.getUTCFullYear() < 0 || t.getUTCFullYear() > 9999)
    throw new PeriodRangeError("The calendar period falls outside years 0000 to 9999");
  return t.toISOString().slice(0, 10);
};
const move = (t: Date, unit: PeriodUnit, n: number): void => {
  if (unit === "week") t.setUTCDate(t.getUTCDate() + 7 * n);
  else if (unit === "month") t.setUTCMonth(t.getUTCMonth() + n);
  else t.setUTCFullYear(t.getUTCFullYear() + n);
};

/** The whole calendar week (Monday start), month or year containing `value`, optionally shifted back once. */
export function periodRange(value: string, unit: PeriodUnit, offset: -1 | 0 = 0): PeriodRange {
  const t = date(value);
  if (unit === "week") t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  else { t.setUTCDate(1); if (unit === "year") t.setUTCMonth(0); }
  move(t, unit, offset);
  const start = day(t);
  move(t, unit, 1);
  return { start, end: day(t) };
}

/** Shift only a complete declared calendar period; never infer its unit from its duration. */
export function previousPeriodRange(range: PeriodRange, unit: PeriodUnit): PeriodRange {
  const current = periodRange(range.start, unit);
  if (range.start !== current.start || range.end !== current.end)
    throw new PeriodRangeError(`A period View Variable used with offset: -1 must be one complete calendar ${unit}, with its end day excluded`);
  return periodRange(range.start, unit, -1);
}
