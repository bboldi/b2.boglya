import { useState } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { testApp } from '../test-app';
import { setLocale } from '../i18n';
import { FieldInput } from './FieldInput';
import { FieldValue } from './FieldValue';
import { parseDraft, sameValue } from './parse';
const app = testApp({ dslVersion: '2', name: 'Tasks', timezone: 'Europe/Belgrade', entities: [{ key: 'task', label: 'Task', titleField: 'name', completedBy: 'done', fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'due', label: 'Due', type: 'date' }, { key: 'done', label: 'Done', type: 'boolean' }, { key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'due' }] }] });
const field = app.expanded.spec.entities[0]!.fields[3]!;
function Form() { const [value, setValue] = useState<unknown>(null); return <><FieldInput app={app} field={field} value={value} onChange={setValue} /><output aria-label="Parsed">{JSON.stringify(parseDraft(field, value))}</output></>; }
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const parsed = () => JSON.parse(screen.getByLabelText('Parsed').textContent!);
beforeEach(() => setLocale('en')); afterEach(() => setLocale('en'));
it('edits every selector, discards irrelevant selectors when switching units, and clears the rule', () => {
  render(<Form />); expect(parsed().value).toBeNull(); change('Recurrence', 'yes');
  change('Interval', '2'); change('Unit', 'week');
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) { const input = screen.getByLabelText(day) as HTMLInputElement; if (input.checked) fireEvent.click(input); }
  fireEvent.click(screen.getByLabelText('Thursday')); fireEvent.click(screen.getByLabelText('Monday'));
  change('Starting point', 'completion'); change('End date (inclusive)', '2027-12-31');
  expect(parsed().value).toEqual({ every: 2, unit: 'week', weekdays: ['mon', 'thu'], basis: 'completion', until: '2027-12-31' });
  change('Unit', 'month'); change('Day of month', 'last'); expect(parsed().value).toEqual({ every: 2, unit: 'month', monthDay: 'last', basis: 'completion', until: '2027-12-31' });
  change('Unit', 'year'); expect(parsed().value).not.toHaveProperty('monthDay'); expect(parsed().value).not.toHaveProperty('weekdays');
  change('Interval', '0'); expect(parsed().ok).toBe(false);
  change('Recurrence', ''); expect(parsed().value).toBeNull(); expect(screen.queryByLabelText('Interval')).toBeNull();
});
it.each(['en', 'hu'] as const)('labels and displays complete summaries in %s without exposing anchor', locale => {
  setLocale(locale);
  const { rerender } = render(<Form />);
  change('Recurrence', 'yes');
  expect(screen.getByRole('option', { name: locale === 'en' ? 'From planned date' : 'A tervezett dátumtól' })).toBeTruthy();
  expect(screen.getByRole('option', { name: locale === 'en' ? 'From completion' : 'A teljesítéstől' })).toBeTruthy();
  const rule = { every: 1, unit: 'week', weekdays: ['mon', 'thu'], basis: 'completion', until: '2027-12-31', anchor: '2026-11-02' };
  rerender(<FieldValue app={app} field={field} value={rule} compact />);
  expect(screen.getByText(locale === 'en' ? 'Every Mon, Thu' : 'Minden hétfőn és csütörtökön', { exact: false })).toBeTruthy();
  expect(document.body.textContent).toContain('2027-12-31'); expect(document.body.textContent).not.toContain('2026-11-02');
  rerender(<FieldValue app={app} field={field} value={{ ...rule, every: 2 }} />);
  expect(document.body.textContent).toContain(locale === 'en' ? 'Every 2 weeks: Mon, Thu' : '2 hetente: hétfő, csütörtök');
});
it('compares canonical rule objects independently of input property/weekday order', () => {
  expect(sameValue({ weekdays: ['thu', 'mon'], unit: 'week', every: 2 }, { every: 2, unit: 'week', weekdays: ['mon', 'thu'], basis: 'due' })).toBe(true);
});
