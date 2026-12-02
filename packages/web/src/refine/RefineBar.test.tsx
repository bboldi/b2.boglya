import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DataBlock } from '@boglya/app-spec/types';
import { setLocale } from '../i18n';
import type { StoredEntity } from '../runtime';
import { encodeRefine, refineRequest, refineTarget } from '../views/refine';
import { EMPTY_REFINE, type Refine } from './model';
import { RefineBar } from './RefineBar';
import { testApp } from '../test-app';

// "Filter and sort" over a Block: the sheet, the chips and the Block's own conditions.
const entity = { id: 'e', key: 'task', label: 'Task', titleField: 'title', fields: [
  { id: 'f1', key: 'title', label: 'Title', type: 'text', required: true }, { id: 'f2', key: 'done', label: 'Done', type: 'boolean' }, { id: 'f3', key: 'paused', label: 'Paused', type: 'boolean' },
  { id: 'f4', key: 'stage', label: 'Stage', type: 'choice', options: [{ id: 'o1', key: 'todo', label: 'To do' }, { id: 'o2', key: 'doing', label: 'Doing' }] },
  { id: 'f5', key: 'hours', label: 'Hours', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'task', via: 'parent' } },
] } as unknown as StoredEntity;
const block = { type: 'table', entity: 'task', label: 'Mine', refine: true, filter: { and: [{ field: 'done', op: 'eq', value: false }, { field: 'paused', op: 'ne', value: true }] } } as unknown as DataBlock;
const target = refineTarget(entity, block, 'v-blocks-0');
const app = testApp({ dslVersion: '2', name: 'App', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }] }] });
function Harness({ name }: { name?: string }) { const [value, setValue] = useState<Refine>(EMPTY_REFINE); return <><RefineBar app={app} target={target} value={value} name={name} onChange={setValue} /><output>{JSON.stringify({ url: encodeRefine(value), request: refineRequest(target, value) })}</output></>; }
const stored = () => JSON.parse(document.querySelector('output')!.textContent!) as { url: string; request: object };
beforeEach(() => setLocale('en'));
afterEach(() => vi.useRealTimers());

it('names the bar after its Block, preselects the Block condition, and keeps the condition it cannot show while the person filters by that Field', async () => {
  render(<Harness name="Mine" />);
  const chips = screen.getByRole('group', { name: 'Active filters and sorting: Mine' });
  expect(within(chips).getByRole('button', { name: 'Done: No. Remove filter: Done' })).toBeDefined();
  expect(chips.querySelectorAll('.saved-filter')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Filter and sort: Mine' }));
  const sheet = screen.getByRole('dialog', { name: 'Filter and sort: Mine' });
  expect((within(sheet).getByLabelText('Done') as HTMLSelectElement).value).toBe('no');
  expect([...(within(sheet).getByLabelText('Done') as HTMLSelectElement).options].map(option => option.text)).toEqual(['All', 'Yes', 'No']);
  expect((within(sheet).getByLabelText('Paused') as HTMLSelectElement).options[0]!.text).toBe('View default');
  // Numeric Rollups can be sorted; the sheet has no numeric range filter.
  expect(within(sheet).queryByLabelText('Hours')).toBeNull();
  expect([...(within(sheet).getByLabelText('Sort by') as HTMLSelectElement).options].map(option => option.text)).toEqual(['View order', 'Title', 'Done', 'Paused', 'Stage', 'Hours', 'Created', 'Last changed']);
  await userEvent.selectOptions(within(sheet).getByLabelText('Done'), 'All');
  await userEvent.selectOptions(within(sheet).getByLabelText('Paused'), 'Yes');
  await userEvent.selectOptions(within(sheet).getByLabelText('Sort by'), 'Last changed');
  expect(within(within(sheet).getByRole('note')).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Saved View conditions']);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  // Only the single `eq` condition is dropped; `paused != true` stays, so the person's "Paused: Yes" is ANDed with it.
  expect(stored()).toEqual({ url: 'done-*.paused-yes.*-updatedAt', request: { drop: ['done'], filter: { and: [{ field: 'paused', op: 'eq', value: true }] }, sort: [{ field: '$updatedAt' }] } });
  expect(chips.querySelectorAll('.saved-filter')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Filter and sort (1 filters, 1 sorts): Mine' })).toBeDefined();
  await userEvent.click(within(chips).getByRole('button', { name: 'Reset filter and sort' }));
  expect(stored()).toEqual({ url: '', request: {} });
});
it('has the plain names for a Block without a label', async () => {
  render(<Harness />);
  expect(screen.getByRole('group', { name: 'Active filters and sorting' })).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
  expect(screen.getByRole('dialog', { name: 'Filter and sort' })).toBeDefined();
});

it('keeps relative date filters on optional-time dateTime Fields', async () => {
  const dated = { ...entity, fields: [...entity.fields, { id: 'f_at', key: 'at', label: 'At', type: 'dateTime' as const, time: 'optional' as const }] };
  const datedTarget = refineTarget(dated, block, 'dates');
  function Dates() { const [value, setValue] = useState<Refine>(EMPTY_REFINE); return <><RefineBar app={app} target={datedTarget} value={value} onChange={setValue} /><output>{JSON.stringify(refineRequest(datedTarget, value))}</output></>; }
  render(<Dates />);
  await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
  await userEvent.selectOptions(screen.getByLabelText('At'), 'today');
  await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(JSON.parse(document.querySelector('output')!.textContent!)).toMatchObject({ filter: { and: [{ field: 'at', op: 'eq', value: { relative: 'today' } }] } });
});

it('waits exactly 250 ms, flushes on Enter and accepts 100 Unicode code points', () => {
  vi.useFakeTimers(); render(<Harness name="Mine" />);
  const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search titles: Mine' });
  fireEvent.change(input, { target: { value: 'a' } });
  act(() => vi.advanceTimersByTime(200));
  fireEvent.change(input, { target: { value: '  alma  ' } });
  act(() => vi.advanceTimersByTime(249)); expect(stored().request).toEqual({});
  act(() => vi.advanceTimersByTime(1)); expect(stored().request).toEqual({ search: 'alma' });
  fireEvent.change(input, { target: { value: '🙂'.repeat(100) } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(stored().request).toEqual({ search: '🙂'.repeat(100) });
  fireEvent.change(input, { target: { value: '🙂'.repeat(101) } });
  expect(input.value).toBe('🙂'.repeat(100));
  act(() => vi.advanceTimersByTime(250)); expect(stored().request).toEqual({ search: '🙂'.repeat(100) });
});

it('labels title search and its clear button in Hungarian', () => {
  setLocale('hu'); render(<Harness />);
  const input = screen.getByRole('searchbox', { name: 'Keresés a címekben' });
  fireEvent.change(input, { target: { value: 'Őr' } }); fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('button', { name: 'Címkeresés törlése' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Címkeresés törlése' }));
  expect(stored().request).toEqual({});
});
