import { expect, it } from 'vitest';
import { addDays, dayStart, localDay } from './days';

const tz = 'Europe/Budapest';
it('computes App-local days and midnights across both DST transitions', () => {
  expect(localDay(tz, Date.parse('2026-03-28T23:30:00Z'))).toBe('2026-03-29');
  expect(dayStart('2026-03-29', tz)).toBe('2026-03-28T23:00:00.000Z');
  expect(dayStart('2026-03-30', tz)).toBe('2026-03-29T22:00:00.000Z');
  expect(dayStart('2026-10-25', tz)).toBe('2026-10-24T22:00:00.000Z');
  expect(dayStart('2026-10-26', tz)).toBe('2026-10-25T23:00:00.000Z');
  expect(dayStart('2026-11-06', 'America/New_York')).toBe('2026-11-06T05:00:00.000Z');
  expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
  expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});
