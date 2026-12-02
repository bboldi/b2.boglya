import { expect, it } from 'vitest';
import { formatNumber, relativeDate } from './format';

const spaces = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');
it('uses the UI locale for grouping, decimals and currency placement', () => {
  expect(formatNumber('9700.00', 'en', { scale: 2, currency: 'EUR' })).toBe('€9,700.00');
  expect(spaces(formatNumber('9700.00', 'hu', { scale: 2, currency: 'EUR' }))).toBe('9 700,00 €');
  expect(spaces(formatNumber('9700.125', 'hu', { scale: 3, unit: 'kg' }))).toBe('9 700,125 kg');
  expect(formatNumber(9700, 'en', { unit: 'km' })).toBe('9,700 km');
});
it('never converts exact decimals through a float, including negative values smaller than one', () => {
  expect(formatNumber('999999999999999.123456', 'en', { scale: 2, currency: 'EUR' })).toBe('€999,999,999,999,999.123456');
  expect(spaces(formatNumber('-999999999999999.999999', 'hu', { scale: 6 }))).toBe('-999 999 999 999 999,999999');
  expect(formatNumber('-0.001', 'en', { scale: 2, currency: 'EUR' })).toBe('-€0.001');
  expect(formatNumber('0', 'en', { scale: 2 })).toBe('0.00');
  expect(formatNumber('12.5000', 'en')).toBe('12.5000');
  expect(formatNumber(1e-30, 'en')).toBe('0.000000000000000000000000000001');
  expect(formatNumber(null, 'en')).toBe('—');
});

it('expresses relative dates and explicit deadlines in English and Hungarian', () => {
  expect(relativeDate('2026-11-13', '2026-11-13', 'en')).toBe('today');
  expect(relativeDate('2026-11-12', '2026-11-13', 'en')).toBe('yesterday');
  expect(relativeDate('2026-11-16', '2026-11-13', 'en')).toBe('in 3 days');
  expect(relativeDate('2026-11-10', '2026-11-13', 'en', true)).toBe('3 days late');
  expect(relativeDate('2026-11-10', '2026-11-13', 'en')).toBe('3 days ago');
  expect(relativeDate('2026-11-13', '2026-11-13', 'hu')).toBe('ma');
  expect(relativeDate('2026-11-12', '2026-11-13', 'hu')).toBe('tegnap');
  expect(relativeDate('2026-11-16', '2026-11-13', 'hu')).toBe('3 nap múlva');
  expect(relativeDate('2026-11-10', '2026-11-13', 'hu', true)).toBe('3 napja késik');
  expect(relativeDate('2026-03-30', '2026-03-29', 'en')).toBe('tomorrow');
});

it('resolves numeric currency/unit Setting references without rounding, and tolerates empty or invalid labels', () => {
  expect(formatNumber('12.50', 'en', { currency: { var: 'app.currency' } }, { currency: 'EUR' })).toBe('€12.50');
  expect(spaces(formatNumber('12.50', 'hu', { unit: { var: 'app.unit' } }, { unit: 'kg' }))).toBe('12,50 kg');
  expect(formatNumber('12.50', 'en', { currency: { var: 'app.currency' } })).toBe('12.50');
  expect(formatNumber('12.50', 'en', { currency: { var: 'app.currency' } }, { currency: 'invalid' })).toBe('12.50');
});

it('formats all-day dateTime values as a date in every App timezone', async () => {
  const { formatDate } = await import('./format');
  for (const timezone of ['Europe/Budapest', 'America/Los_Angeles', 'Pacific/Auckland']) {
    expect(formatDate('2026-03-29', 'dateTime', 'en', timezone)).toBe('Mar 29, 2026');
    expect(formatDate('2026-03-29', 'dateTime', 'hu', timezone)).toBe(formatDate('2026-03-29', 'date', 'hu'));
  }
});
