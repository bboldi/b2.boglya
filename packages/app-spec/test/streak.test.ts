import { test, expect } from "vitest";
import { BUDGETS, localDay, periodStart, previousPeriod, streakLength, type PeriodCount } from "../src/index.ts";

// README.md §6.3. Thursday 2026-11-12 is "today" throughout.
const TODAY = "2026-11-12";
const days = (...d: string[]): PeriodCount[] => d.map((period) => ({ period, count: 1 }));
const daily = (counts: PeriodCount[], atLeast = 1, today = TODAY) => streakLength(counts, { today, period: "day", atLeast });

test("no matching Records: no streak", () => {
  expect(daily([])).toBe(0);
  expect(daily(days("2026-11-01"))).toBe(0);
});

test("a run that includes today counts today", () => {
  expect(daily(days("2026-11-12", "2026-11-11", "2026-11-10"))).toBe(3);
  expect(daily(days("2026-11-12"))).toBe(1);
});

test("an unfinished current period does not break the streak: the run that ended yesterday still stands", () => {
  expect(daily(days("2026-11-11", "2026-11-10", "2026-11-09"))).toBe(3);
  // The day before yesterday is not excused: a gap yesterday ends the streak.
  expect(daily(days("2026-11-10", "2026-11-09"))).toBe(0);
});

test("a gap ends the run", () => {
  expect(daily(days("2026-11-12", "2026-11-11", "2026-11-09", "2026-11-08"))).toBe(2);
});

test("atLeast: a period counts only when it reaches the number", () => {
  const counts = [{ period: "2026-11-12", count: 1 }, { period: "2026-11-11", count: 2 }, { period: "2026-11-10", count: 3 }, { period: "2026-11-09", count: 1 }];
  expect(daily(counts, 2)).toBe(2); // today (1 so far) is unfinished; the 11th and 10th reach 2; the 9th does not
  expect(daily(counts, 1)).toBe(4);
  expect(daily(counts, 4)).toBe(0);
  expect(daily(counts, 0)).toBe(0);
});

test("the order of the list does not matter, and counts of one period add up", () => {
  expect(daily(days("2026-11-10", "2026-11-12", "2026-11-11"))).toBe(3);
  expect(daily([{ period: "2026-11-11", count: 1 }, { period: "2026-11-11", count: 1 }], 2)).toBe(1);
});

test("weeks start on Monday", () => {
  expect(periodStart("2026-11-12", "week")).toBe("2026-11-09"); // Thursday -> Monday
  expect(periodStart("2026-11-15", "week")).toBe("2026-11-09"); // Sunday belongs to the week that began on Monday
  expect(periodStart("2026-11-16", "week")).toBe("2026-11-16"); // Monday starts a new one
  expect(periodStart("2027-01-01", "week")).toBe("2026-12-28"); // across a year boundary
  expect(previousPeriod("2026-11-09", "week")).toBe("2026-11-02");
});

test("week streak: three times a week, counted from daily counts", () => {
  const week = (monday: string, n: number): PeriodCount[] => Array.from({ length: n }, (_, i) => ({ period: addDays(monday, i), count: 1 }));
  const counts = [...week("2026-11-09", 2), ...week("2026-11-02", 3), ...week("2026-10-26", 4), ...week("2026-10-19", 2), ...week("2026-10-12", 5)];
  const weekly = (today: string, c = counts) => streakLength(c, { today, period: "week", atLeast: 3 });
  // This week has 2 so far: unfinished, so the two full weeks before it stand. The week of 10-19 (2) ends the run.
  expect(weekly("2026-11-12")).toBe(2);
  // Sunday is still the same week.
  expect(weekly("2026-11-15")).toBe(2);
  // On Monday the week with 2 is finished and failed: it breaks the streak.
  expect(weekly("2026-11-16")).toBe(0);
  // A third session this week makes it count at once.
  expect(weekly("2026-11-12", [...counts, { period: "2026-11-12", count: 1 }])).toBe(3);
});

test("month streak: periods are calendar months", () => {
  expect(periodStart("2026-03-31", "month")).toBe("2026-03-01");
  expect(previousPeriod("2026-03-01", "month")).toBe("2026-02-01");
  expect(previousPeriod("2026-01-01", "month")).toBe("2025-12-01");
  const counts = days("2026-11-03", "2026-10-31", "2026-09-01", "2026-07-15");
  expect(streakLength(counts, { today: TODAY, period: "month", atLeast: 1 })).toBe(3);
  expect(streakLength(counts, { today: "2026-12-05", period: "month", atLeast: 1 })).toBe(3); // December unfinished
  expect(streakLength(counts, { today: "2027-01-05", period: "month", atLeast: 1 })).toBe(0); // December missed
});

test("look-back limit: at most 400 periods are examined, the current one included", () => {
  expect(BUDGETS.streakLookBack).toBe(400);
  const run = (n: number, from = TODAY) => { const out: PeriodCount[] = []; let d = from; for (let i = 0; i < n; i++) { out.push({ period: d, count: 1 }); d = previousPeriod(d, "day"); } return out; };
  expect(daily(run(399))).toBe(399);
  expect(daily(run(400))).toBe(400);
  expect(daily(run(500))).toBe(400);
  // With today still open, today uses one of the 400.
  expect(daily(run(500, "2026-11-11"))).toBe(399);
  expect(streakLength(run(500), { today: TODAY, period: "day", atLeast: 1, lookBack: 7 })).toBe(7);
});

test("App timezone day boundaries: an instant belongs to the local day", () => {
  // 23:30 UTC on the 11th is already 00:30 on the 12th in Budapest (UTC+1 in November).
  expect(localDay("2026-11-11T23:30:00Z", "Europe/Budapest")).toBe("2026-11-12");
  expect(localDay("2026-11-11T22:59:59Z", "Europe/Budapest")).toBe("2026-11-11");
  expect(localDay(new Date("2026-11-12T04:30:00Z"), "America/New_York")).toBe("2026-11-11");
  // Summer time: UTC+2, so the day turns at 22:00 UTC.
  expect(localDay("2026-07-01T22:00:00Z", "Europe/Budapest")).toBe("2026-07-02");
  // The day a clock change happens is still one day.
  expect(localDay("2026-03-29T00:30:00Z", "Europe/Budapest")).toBe("2026-03-29");
  expect(localDay("2026-03-29T21:59:59Z", "Europe/Budapest")).toBe("2026-03-29");
  expect(localDay("2026-03-29T22:00:00Z", "Europe/Budapest")).toBe("2026-03-30");
});

test("a late-evening completion keeps the streak in the App timezone, where UTC days would break it", () => {
  // Done at 00:30 local on the 11th and 23:30 local on the 12th: in UTC those are the 10th and the 12th.
  const instants = ["2026-11-10T23:30:00Z", "2026-11-12T22:30:00Z"];
  const local = instants.map((i) => ({ period: localDay(i, "Europe/Budapest"), count: 1 }));
  const now = "2026-11-12T22:45:00Z";
  expect(streakLength(local, { today: localDay(now, "Europe/Budapest"), period: "day", atLeast: 1 })).toBe(2);
  const utc = instants.map((i) => ({ period: i.slice(0, 10), count: 1 }));
  expect(streakLength(utc, { today: now.slice(0, 10), period: "day", atLeast: 1 })).toBe(1);
});

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
