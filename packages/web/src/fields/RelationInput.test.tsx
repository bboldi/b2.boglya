import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RelationCreationContext, RelationInput } from './RelationInput';
import type { App, RecordOut, StoredField } from '../runtime';
import { testApp } from '../test-app';
import { setLocale } from '../i18n';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../router', () => ({ useMe: () => ({ data: { personId: 'me' } }) }));
const record = (id: string, name: string): RecordOut => ({ id, entity: 'target', values: { name }, visibility: 'shared', createdBy: 'me', createdAt: '', updatedAt: '', flags: { grandfathered: [] } });
const field: Extract<StoredField, { type: 'relation' }> = { id: 'r', key: 'target', label: 'Target', type: 'relation', target: 'target', required: true };
let app: App;
beforeEach(() => {
  vi.clearAllMocks(); setLocale('en');
  app = testApp({ dslVersion: '2', name: 'App', entities: [{ key: 'target', label: 'Target', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] }] });
  api.mockResolvedValue({ records: [record('one', 'Only')], nextCursor: null });
});
function show({ value, creating = true }: { value?: unknown; creating?: boolean } = {}) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } }), onChange = vi.fn();
  const ui = (next: unknown) => <QueryClientProvider client={queries}><MemoryRouter><RelationCreationContext.Provider value={creating}><RelationInput app={app} field={field} value={next} onChange={onChange} id="target" /></RelationCreationContext.Provider></MemoryRouter></QueryClientProvider>;
  const rendered = render(ui(value));
  return { queries, onChange, rerender: (next: unknown) => rendered.rerender(ui(next)) };
}
it('preselects only an untouched creation field after a successful complete unfiltered result', async () => {
  const { onChange } = show();
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ id: 'one', title: 'Only' }));
  expect(screen.getByRole('option', { name: 'Choose Target…' })).toBeDefined();
});
it.each([{ value: null, creating: true }, { value: undefined, creating: false }])('does not overwrite clears or empty edit fields: %j', async props => {
  const { onChange } = show(props);
  await screen.findByRole('option', { name: 'Only' });
  expect(onChange).not.toHaveBeenCalled();
});
it('never preselects a lone loaded option when further pages exist or a search is active', async () => {
  api.mockImplementation(async (_url, opts) => ({ records: [record('one', 'Only')], nextCursor: JSON.parse(opts.body).filter ? null : 'next' }));
  const { onChange } = show();
  await screen.findByRole('option', { name: 'Only' });
  expect(onChange).not.toHaveBeenCalled();
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search Target' }), 'Only');
  await waitFor(() => expect(api.mock.calls.some(([, opts]) => JSON.parse(opts.body).filter?.value === 'Only')).toBe(true));
  expect(onChange).not.toHaveBeenCalled();
});
it('keeps current selection during server search, resets the cursor, and discards revoked current titles', async () => {
  let hidden = false;
  api.mockImplementation(async (url, opts) => {
    if (!url.endsWith('/query')) { if (hidden) throw new Error('not found'); return record('selected', 'Selected'); }
    const body = JSON.parse(opts.body);
    return { records: body.filter ? [] : [record('one', 'Only')], nextCursor: body.filter ? null : 'next' };
  });
  const { queries, onChange } = show({ value: { id: 'selected', title: 'Stale secret' } });
  await screen.findByRole('option', { name: 'Selected' });
  expect(screen.queryByRole('option', { name: 'Stale secret' })).toBeNull();
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search Target' }), 'missing');
  await screen.findByText('No matches.');
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('selected');
  expect(api.mock.calls.filter(([url]) => url.endsWith('/query')).at(-1)?.[1].body).not.toContain('cursor');
  expect(onChange).not.toHaveBeenCalled();
  hidden = true; await queries.invalidateQueries({ queryKey: ['record'] });
  await waitFor(() => expect(screen.queryByRole('option', { name: 'Selected' })).toBeNull());
});
it('distinguishes an empty entity from search misses and hides Add without permission', async () => {
  api.mockResolvedValue({ records: [], nextCursor: null });
  const { rerender } = show();
  await screen.findByText('No Target yet.');
  expect(screen.getByRole('link', { name: 'Add Target' }).getAttribute('href')).toBe('/a/app/new/target');
  app.role = 'viewer'; rerender(undefined);
  expect(screen.queryByRole('link', { name: 'Add Target' })).toBeNull();
});
