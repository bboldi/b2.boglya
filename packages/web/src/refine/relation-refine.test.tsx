import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useSearchParams } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TableBlock } from '@boglya/app-spec/types';
import { ApiError } from '../api';
import { RelationCreationContext } from '../fields/RelationInput';
import { testApp, testRecord } from '../test-app';
import { setLocale } from '../i18n';
import { readRefine, refineRequest, refineTarget, writeRefine } from '../views/refine';
import type { RecordOut, Role } from '../runtime';
import { RefineBar } from './RefineBar';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../router', () => ({ useMe: () => ({ data: { personId: 'me' } }) }));
const first = 'r_0000000000000001', second = 'r_0000000000000002', searched = 'r_0000000000000003';
const record = (id: string) => testRecord(id, 'client', { name: id === first ? 'First client' : id === second ? 'Second client' : 'Search result' });
beforeEach(() => {
  vi.resetAllMocks(); setLocale('en');
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (!url.endsWith('/query')) return record(url.split('/').at(-1)!);
    const body = JSON.parse(opts!.body as string);
    return body.filter ? { records: [record(searched)], nextCursor: null }
      : body.cursor ? { records: [record(second)], nextCursor: null } : { records: [record(first)], nextCursor: 'page-2' };
  });
});

function show({ initial = '', defaultId, required = false, role = 'viewer', queries = new QueryClient({ defaultOptions: { queries: { retry: false } } }) }: { initial?: string; defaultId?: string; required?: boolean; role?: Role; queries?: QueryClient } = {}) {
  const block: TableBlock = { type: 'table', entity: 'invoice', refine: true, ...(defaultId && { filter: { field: 'client', op: 'eq', value: defaultId } }) };
  const app = testApp({ dslVersion: '2', name: 'Invoices', entities: [
    { key: 'client', label: 'Client', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    { key: 'invoice', label: 'Invoice', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'client', label: 'Client', type: 'relation', target: 'client', required }] },
  ], views: [{ key: 'invoices', label: 'Invoices', blocks: [block] }] }, { role });
  const target = refineTarget(app.expanded.spec.entities[1]!, block, 'invoices-0');
  function Harness() {
    const [params, setParams] = useSearchParams(), value = readRefine(target, params, '/blocks/0');
    return <><RefineBar app={app} target={target} value={value} onChange={next => setParams(writeRefine(params, '/blocks/0', next), { replace: true })} /><output>{JSON.stringify({ url: params.toString(), request: refineRequest(target, value) })}</output></>;
  }
  render(<QueryClientProvider client={queries}><MemoryRouter initialEntries={[`/?${initial}`]}><RelationCreationContext.Provider value={true}><Harness /></RelationCreationContext.Provider></MemoryRouter></QueryClientProvider>);
  return { queries };
}
const stored = () => JSON.parse(document.querySelector('output')!.textContent!);
const open = async () => {
  await userEvent.click(screen.getByRole('button', { name: /^Filter and sort/ }));
  return screen.getByRole('dialog', { name: 'Filter and sort' });
};

it('pages and searches authorized options; Cancel discards drafts and Apply stores only the selected ID', async () => {
  show({ initial: 'day=2026-11-15' });
  let sheet = await open();
  await within(sheet).findByRole('option', { name: 'First client' });
  expect(within(sheet).queryByRole('link')).toBeNull();
  expect(within(sheet).getByRole('option', { name: 'Any' })).toBeDefined();
  expect(within(sheet).getByRole('option', { name: 'Empty' })).toBeDefined();
  expect(within(sheet).getByLabelText('Sort by').textContent).not.toContain('Client');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Load more' }));
  await within(sheet).findByRole('option', { name: 'Second client' });
  expect(api.mock.calls.some(([, opts]) => opts && JSON.parse(opts.body).cursor === 'page-2')).toBe(true);
  await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Client' }), second);
  expect(stored()).toEqual({ url: 'day=2026-11-15', request: {} });
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  sheet = await open();
  expect((within(sheet).getByRole('combobox', { name: 'Client' }) as HTMLSelectElement).value).toBe('');
  await userEvent.type(within(sheet).getByRole('searchbox', { name: 'Search Client' }), 'Search');
  await within(sheet).findByRole('option', { name: 'Search result' });
  const body = JSON.parse(api.mock.calls.filter(([url]) => url.endsWith('/query')).at(-1)![1].body);
  expect(body.filter).toEqual({ field: 'name', op: 'contains', value: 'Search' });
  expect(body.fields).toEqual([]);
  expect(api.mock.calls.filter(([url]) => url.endsWith('/query')).every(([, opts]) => JSON.parse(opts.body).fields?.length === 0)).toBe(true);
  expect(body.cursor).toBeUndefined();
  await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Client' }), searched);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  expect(stored()).toEqual({ url: `day=2026-11-15&refine.0=client-${searched}`, request: { filter: { and: [{ field: 'client', op: 'eq', value: searched }] } } });
  await screen.findByRole('button', { name: 'Client: Search result. Remove filter: Client' });
});

it('replaces a literal default with Any or Empty and reset restores its authorized caption', async () => {
  show({ defaultId: second });
  await screen.findByRole('button', { name: 'Client: Second client. Remove filter: Client' });
  let sheet = await open();
  expect((within(sheet).getByRole('combobox', { name: 'Client' }) as HTMLSelectElement).value).toBe(second);
  await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Client' }), 'Any');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  expect(stored()).toEqual({ url: 'refine.0=client-*', request: { drop: ['client'] } });
  sheet = await open();
  await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Client' }), 'Empty');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  expect(stored().request).toEqual({ drop: ['client'], filter: { and: [{ field: 'client', op: 'isEmpty' }] } });
  await userEvent.click(screen.getByRole('button', { name: 'Reset filter and sort' }));
  expect(stored()).toEqual({ url: '', request: {} });
  await screen.findByRole('button', { name: 'Client: Second client. Remove filter: Client' });
});

it('does not auto-select a required Relation in refinement, even inside a creation context', async () => {
  api.mockResolvedValue({ records: [record(first)], nextCursor: null });
  show({ required: true, role: 'owner' });
  const sheet = await open();
  await within(sheet).findByRole('option', { name: 'First client' });
  expect((within(sheet).getByRole('combobox', { name: 'Client' }) as HTMLSelectElement).value).toBe('');
  expect(within(sheet).queryByRole('option', { name: 'Empty' })).toBeNull();
  expect(within(sheet).queryByRole('link', { name: 'Add Client' })).toBeNull();
  expect(within(sheet).getByRole('combobox', { name: 'Client' }).getAttribute('aria-required')).toBeNull();
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  expect(stored().request).toEqual({});
});

it('loads copied selections through an authorized read and hides on-page cached captions during revocation', async () => {
  const { queries } = show({ initial: `refine.0=client-${first}` });
  await screen.findByRole('button', { name: 'Client: First client. Remove filter: Client' });
  const sheet = await open();
  await within(sheet).findByRole('option', { name: 'First client' });
  let reject!: (error: Error) => void;
  api.mockImplementation((url: string) => url.endsWith('/query') ? Promise.resolve({ records: [record(first)], nextCursor: null }) : new Promise((_resolve, fail) => { reject = fail; }));
  let refreshing!: Promise<void>;
  act(() => { refreshing = queries.invalidateQueries({ queryKey: ['record'] }); });
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: /Client: First client/ })).toBeNull();
    expect(within(sheet).queryByRole('option', { name: 'First client' })).toBeNull();
  });
  await act(async () => { reject(new ApiError('NOT_FOUND', 'Not found')); await refreshing; });
  await screen.findByRole('button', { name: 'Client: Unavailable selection. Remove filter: Client' });
  expect(within(sheet).getByRole('option', { name: 'Unavailable selection' })).toBeDefined();
  expect((within(sheet).getByRole('combobox', { name: 'Client' }) as HTMLSelectElement).value).toBe(first);
  expect(stored().request.filter.and).toEqual([{ field: 'client', op: 'eq', value: first }]);
});

it.each(['NOT_FOUND', 'NETWORK_ERROR', 'wrong-entity', 'private'])('retains an unavailable copied selection on %s without trusting cached titles', async failure => {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queries.setQueryData(['record', second, 'app'], record(second));
  api.mockImplementation(async (url: string) => {
    if (url.endsWith('/query')) return { records: [], nextCursor: null };
    if (failure === 'wrong-entity') return { ...record(second), entity: 'invoice' };
    if (failure === 'private') return { ...record(second), visibility: 'private', createdBy: 'other' } satisfies RecordOut;
    throw new ApiError(failure, 'Unavailable');
  });
  show({ initial: `refine.0=client-${second}`, queries });
  expect(screen.queryByRole('button', { name: /Client: Second client/ })).toBeNull();
  await screen.findByRole('button', { name: 'Client: Unavailable selection. Remove filter: Client' });
  expect(stored().url).toBe(`refine.0=client-${second}`);
  expect(stored().request.filter.and).toEqual([{ field: 'client', op: 'eq', value: second }]);
});
