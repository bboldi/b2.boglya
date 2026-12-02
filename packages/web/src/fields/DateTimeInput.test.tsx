import { useState } from 'react';
import { beforeEach, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { testApp } from '../test-app';
import { setLocale } from '../i18n';
import { FieldInput } from './FieldInput';
import { FieldValue } from './FieldValue';
import { parseDraft } from './parse';
import type { StoredField } from '../runtime';

const app = testApp({ dslVersion: '2', name: 'Tasks', timezone: 'Europe/Budapest', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'at', label: 'Due', type: 'dateTime', time: 'optional' },
] }] });
const optional = app.expanded.spec.entities[0]!.fields[1]!;
function Form({ field = optional, initial = null }: { field?: StoredField; initial?: string | null }) {
  const [value, setValue] = useState<unknown>(initial), parsed = parseDraft(field, value);
  return <><FieldInput app={app} field={field} value={value} onChange={setValue} /><output aria-label="Parsed">{JSON.stringify(parsed)}</output></>;
}
beforeEach(() => setLocale('en'));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const parsed = () => JSON.parse(screen.getByLabelText('Parsed').textContent!);
it('saves optional date-only values, adds an App-local time and clears both controls', () => {
  render(<Form />);
  change('Due date', '2026-03-29');
  expect(parsed()).toEqual({ ok: true, value: '2026-03-29' });
  change('Due time (Europe/Budapest)', '10:30');
  expect(parsed()).toEqual({ ok: true, value: '2026-03-29T08:30:00.000Z' });
  change('Due time (Europe/Budapest)', '');
  expect(parsed()).toEqual({ ok: true, value: '2026-03-29' });
  fireEvent.click(screen.getByRole('button', { name: 'Clear Due' }));
  expect((screen.getByLabelText('Due date') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Due time (Europe/Budapest)') as HTMLInputElement).value).toBe('');
  expect(parsed()).toEqual({ ok: true, value: null });
});
it('requires a time without the option, while the entire Field can remain empty', () => {
  render(<Form field={{ ...optional, time: undefined } as StoredField} />);
  expect(parsed()).toEqual({ ok: true, value: null });
  change('Due date', '2026-03-29'); expect(parsed().ok).toBe(false);
  expect((screen.getByLabelText('Due time (Europe/Budapest)') as HTMLInputElement).required).toBe(true);
  change('Due time (Europe/Budapest)', '10:30'); expect(parsed().value).toBe('2026-03-29T08:30:00.000Z');
});
it('keeps a DST gap unsaveable and requires an explicit choice of a repeated hour', () => {
  render(<Form />);
  change('Due date', '2026-03-29'); change('Due time (Europe/Budapest)', '02:30');
  expect(screen.getByRole('alert').textContent).toContain('does not exist'); expect(parsed().ok).toBe(false);
  change('Due date', '2026-10-25'); expect(parsed().ok).toBe(false);
  expect(screen.getByText(/occurs twice/)).toBeTruthy();
  change('Which occurrence?', '2026-10-25T01:30:00.000Z');
  expect(parsed()).toEqual({ ok: true, value: '2026-10-25T01:30:00.000Z' });
  change('Due time (Europe/Budapest)', ''); expect(parsed().value).toBe('2026-10-25');
});
it('shows a stored instant in App timezone and renders a plain date without a time or shifted day', () => {
  const { rerender } = render(<Form initial="2026-03-28T23:30:00Z" />);
  expect((screen.getByLabelText('Due date') as HTMLInputElement).value).toBe('2026-03-29');
  expect((screen.getByLabelText('Due time (Europe/Budapest)') as HTMLInputElement).value).toBe('00:30');
  rerender(<FieldValue app={{ ...app, expanded: { ...app.expanded, spec: { ...app.expanded.spec, timezone: 'America/Los_Angeles' } } }} field={optional} value="2026-03-29" />);
  expect(screen.getByText('Mar 29, 2026').tagName).toBe('TIME');
});
it('labels date and time in Hungarian too', () => {
  setLocale('hu'); render(<Form />);
  expect(screen.getByLabelText('Due – dátum')).toBeTruthy();
  expect(screen.getByLabelText('Due – idő (Europe/Budapest)')).toBeTruthy();
});
