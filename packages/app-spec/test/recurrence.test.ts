import { describe, expect, it } from 'vitest';
import { nextOccurrence, normalizeRecurrence, type RecurrenceRule } from '../src/recurrence.ts';

const daily: RecurrenceRule = { every: 1, unit: 'day', basis: 'due' };
const weekly: RecurrenceRule = { every: 2, unit: 'week', weekdays: ['mon', 'thu'], basis: 'due' };
const monthly: RecurrenceRule = { every: 1, unit: 'month', monthDay: 31, basis: 'due' };
const next = (rule: RecurrenceRule, due: string, today: string, anchor = due, timezone = 'Europe/Belgrade') => nextOccurrence({ rule: { ...rule, anchor }, date: due, now: new Date(today.includes('T') ? today : `${today}T12:00:00Z`), timezone });
describe('next Occurrence', () => {
  it.each([
    ['daily', daily, '2026-11-15', '2026-11-15', '2026-11-15', '2026-11-16'],
    ['late daily', { ...daily, every: 2 }, '2026-11-10', '2026-11-15', '2026-11-10', '2026-11-16'],
    ['early', daily, '2026-11-20', '2026-11-15', '2026-11-20', '2026-11-21'],
    ['weekday within active week', weekly, '2026-11-02', '2026-11-03', '2026-11-02', '2026-11-05'],
    ['next active week', weekly, '2026-11-05', '2026-11-06', '2026-11-02', '2026-11-16'],
    ['late week', weekly, '2026-11-05', '2026-11-15', '2026-11-02', '2026-11-16'],
    ['completion days', { ...daily, every: 3, basis: 'completion' }, '2026-12-01', '2026-11-15', '2026-11-01', '2026-11-18'],
    ['completion weeks', { ...weekly, basis: 'completion' }, '2026-11-01', '2026-11-10', '2026-11-01', '2026-11-26'],
    ['completion months', { ...monthly, every: 2, basis: 'completion' }, '2026-11-01', '2026-11-15', '2026-11-01', '2027-01-31'],
    ['clamp', monthly, '2027-01-31', '2027-01-31', '2027-01-31', '2027-02-28'],
    ['recover day', monthly, '2027-02-28', '2027-02-28', '2027-01-31', '2027-03-31'],
    ['last', { ...monthly, monthDay: 'last' }, '2027-02-28', '2027-02-28', '2027-02-28', '2027-03-31'],
    ['last April', { ...monthly, monthDay: 'last' }, '2027-03-31', '2027-03-31', '2027-02-28', '2027-04-30'],
    ['phase', { ...monthly, every: 2 }, '2027-03-31', '2027-04-01', '2027-01-31', '2027-05-31'],
    ['leap anniversary', { every: 1, unit: 'year', basis: 'due' }, '2027-02-28', '2027-02-28', '2024-02-29', '2028-02-29'],
    ['inclusive end', { ...daily, until: '2026-11-16' }, '2026-11-15', '2026-11-15', '2026-11-15', '2026-11-16'],
    ['ended', { ...daily, until: '2026-11-15' }, '2026-11-15', '2026-11-15', '2026-11-15', null],
    ['optional time', daily, '2026-11-15', '2026-11-15', '2026-11-15', '2026-11-16'],
    ['leap last February', { ...monthly, monthDay: 'last' }, '2028-01-31', '2028-01-31', '2028-01-31', '2028-02-29'],
  ] as [string, RecurrenceRule, string, string, string, string | null][])('%s', (_, rule, due, today, anchor, expected) => expect(next(rule, due, today, anchor)).toBe(expected));
  it.each([
    ['offset', '2026-03-28T08:00:00Z', '2026-03-28', '2026-03-28T08:00:00Z', '2026-03-29T07:00:00Z'],
    ['gap', '2026-03-28T01:30:00Z', '2026-03-28', '2026-03-28T01:30:00Z', '2026-03-29T01:30:00Z'],
    ['after gap', '2026-03-29T01:30:00Z', '2026-03-29', '2026-03-28T01:30:00Z', '2026-03-30T00:30:00Z'],
    ['fold', '2026-10-24T00:30:00Z', '2026-10-24', '2026-10-24T00:30:00Z', '2026-10-25T00:30:00Z'],
    ['seconds/fractions', '2026-03-28T08:00:15.123456Z', '2026-03-28', '2026-03-28T08:00:15.123456Z', '2026-03-29T07:00:15.123456Z'],
    ['App-local cutoff', '2026-11-14T08:00:00Z', '2026-11-15T23:30:00Z', '2026-11-14T08:00:00Z', '2026-11-17T08:00:00Z'],
  ])('%s', (_, due, today, anchor, expected) => expect(next(daily, due!, today!, anchor)).toBe(expected));
  it('allows a late DST gap to shift into tomorrow and checks until against the resolved day', () => {
    expect(next(daily, '2026-03-28T01:30:00Z', '2026-03-27T12:00:00Z', '2026-03-28T01:30:00Z', 'America/Nuuk')).toBe('2026-03-29T01:30:00Z');
    expect(next({ ...daily, until: '2026-03-28' }, '2026-03-28T01:30:00Z', '2026-03-27T12:00:00Z', '2026-03-28T01:30:00Z', 'America/Nuuk')).toBeNull();
  });
  it('skips a wholly nonexistent local date', () => expect(next(daily, '2011-12-29', '2011-12-29T12:00:00Z', '2011-12-29', 'Pacific/Apia')).toBe('2011-12-31'));
  it('skips a later timed slot today', () => expect(next(weekly, '2026-11-02T08:00:00Z', '2026-11-05T00:00:00Z', '2026-11-02T08:00:00Z')).toBe('2026-11-16T08:00:00Z'));
  it('rejects missing date and overflow', () => {
    expect(() => next(daily, '', '2026-11-15')).toThrow();
    expect(() => next(daily, '2026-02-30', '2026-11-15', '2026-02-01')).toThrow();
    expect(() => next(daily, '9999-12-31', '9999-12-31')).toThrow(/year|range/i);
  });
  it('does not depend on the host timezone', () => {
    const previous = process.env.TZ;
    try { for (const tz of ['UTC', 'America/New_York', 'Asia/Tokyo']) { process.env.TZ = tz; expect(next(daily, '2026-10-24T00:30:00Z', '2026-10-24')).toBe('2026-10-25T00:30:00Z'); } }
    finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
  });
});
describe('Recurrence normalization', () => {
  it('orders properties and weekdays and supplies basis', () => expect(normalizeRecurrence({ weekdays: ['thu', 'mon'], unit: 'week', every: 2 })).toEqual({ ok: true, value: weekly }));
  it.each([{}, 'every day', { ...daily, every: 0 }, { ...daily, unknown: true }, { ...daily, weekdays: ['mon'] }, { ...weekly, weekdays: ['mon', 'mon'] }, { ...monthly, monthDay: 32 }, { ...daily, until: '2027-02-29' }, { ...daily, anchor: 'oops' }])('rejects %j', value => expect(normalizeRecurrence(value).ok).toBe(false));
});
