import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { useLocation, useNavigate } from 'react-router';
import type { DataBlock } from '@boglya/app-spec/types';
import { AnnouncerProvider } from '../announce';
import { setLocale } from '../i18n';
import { RuntimeContext } from '../runtime';
import { testApp, testBlock, testRecord } from '../test-app';
import { TestRouter } from '../test-router';
import { DataBlockView } from './DataBlock';
import type { BlockOut } from './model';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
const app = testApp({ dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'active', label: 'Active', type: 'boolean' },
] }], views: [{ key: 'tasks', label: 'Tasks', variables: [{ name: 'q', type: 'text' }], blocks: [{ type: 'list', entity: 'task', label: 'Tasks', refine: true }] }] });
const view = app.expanded.spec.views![0]!, block = view.blocks[0] as DataBlock;
const resolved = vi.fn(), selected = vi.fn();
const response = (body: any) => testBlock(app, body, [testRecord(`r_${body.search ?? 'all'}`, 'task', { title: `${body.search ?? 'All'} result` })], 'me', body.cursor ? null : 'page2');
beforeEach(() => { setLocale('en'); api.mockReset(); api.mockImplementation(async (_url: string, opts: RequestInit) => response(JSON.parse(String(opts.body)))); });
const bodies = () => api.mock.calls.map(([, opts]) => JSON.parse(String(opts.body)));
function Location() { const loc = useLocation(), navigate = useNavigate(); return <><output aria-label="Location">{loc.search}</output><button onClick={() => navigate(-1)}>Back</button></>; }
function show(initialEntries = ['/a/app/v/tasks?q=declared']) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(<QueryClientProvider client={queries}><TestRouter initialEntries={initialEntries}><AnnouncerProvider><RuntimeContext.Provider value={{ app, personId: 'me' }}>
    <DataBlockView view={view} block={block} path="/blocks/0" values={{ q: 'declared' }} fab={false} onResolved={resolved} onSelect={selected} /><Location />
  </RuntimeContext.Provider></AnnouncerProvider></TestRouter></QueryClientProvider>);
  return { ...rendered, queries };
}
const input = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search titles: Tasks' });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const enter = () => fireEvent.keyDown(input(), { key: 'Enter' });

it('debounces rapid typing into one settled query, preserves declared variables and restarts pagination', async () => {
  show(); await screen.findByRole('link', { name: 'All result' });
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(bodies().at(-1).cursor).toBe('page2'));
  const before = api.mock.calls.length;
  type('a'); type('al'); type('alma');
  expect(api.mock.calls).toHaveLength(before);
  await screen.findByRole('link', { name: 'alma result' });
  expect(api.mock.calls).toHaveLength(before + 1);
  expect(bodies().at(-1)).toMatchObject({ search: 'alma', variables: { q: 'declared' } });
  expect(bodies().at(-1).cursor).toBeUndefined();
  expect(screen.queryByRole('link', { name: 'All result' })).toBeNull();
  expect(screen.getByLabelText('Location').textContent).toBe('?q=declared&search.0=alma');
});

it('Enter flushes, cancels old requests, and prevents old results from flashing during a new search', async () => {
  show(); await screen.findByRole('link', { name: 'All result' });
  const pending: { search: string; signal: AbortSignal; resolve(out: BlockOut): void; body: any }[] = [];
  api.mockImplementation((_url: string, opts: RequestInit) => new Promise<BlockOut>(resolve => {
    const body = JSON.parse(String(opts.body)); pending.push({ search: body.search, signal: opts.signal as AbortSignal, resolve, body });
  }));
  type('old'); enter();
  await waitFor(() => expect(pending).toHaveLength(1));
  expect(screen.queryByRole('link', { name: 'All result' })).toBeNull();
  type('new'); enter();
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0]!.signal.aborted).toBe(true);
  await act(async () => pending[0]!.resolve(response(pending[0]!.body)));
  expect(screen.queryByRole('link', { name: 'old result' })).toBeNull();
  await act(async () => pending[1]!.resolve(response(pending[1]!.body)));
  await screen.findByRole('link', { name: 'new result' });
  expect(input().value).toBe('new');
});

it('search changes independently of the filter Sheet draft; clearing keeps filters and Reset clears both', async () => {
  show(); await screen.findByRole('link', { name: 'All result' });
  type('alma'); enter(); await screen.findByRole('link', { name: 'alma result' });
  await userEvent.click(screen.getByRole('button', { name: 'Filter and sort: Tasks' }));
  let sheet = screen.getByRole('dialog', { name: 'Filter and sort: Tasks' });
  await userEvent.selectOptions(within(sheet).getByLabelText('Active'), 'Yes');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  expect(bodies().at(-1).search).toBe('alma'); expect(bodies().at(-1).filter).toBeUndefined();
  await userEvent.click(screen.getByRole('button', { name: 'Filter and sort: Tasks' }));
  sheet = screen.getByRole('dialog', { name: 'Filter and sort: Tasks' });
  await userEvent.selectOptions(within(sheet).getByLabelText('Active'), 'Yes');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(bodies().at(-1).filter).toEqual({ and: [{ field: 'active', op: 'eq', value: true }] }));
  expect(bodies().at(-1).search).toBe('alma');
  await userEvent.click(screen.getByRole('button', { name: 'Clear title search: Tasks' }));
  await waitFor(() => expect(bodies().at(-1).search).toBeUndefined());
  expect(bodies().at(-1).filter).toBeDefined();
  type('Őr'); enter(); await waitFor(() => expect(bodies().at(-1).search).toBe('Őr'));
  await userEvent.click(screen.getByRole('button', { name: 'Reset filter and sort' }));
  await waitFor(() => expect(bodies().at(-1).search).toBeUndefined());
  expect(bodies().at(-1).filter).toBeUndefined(); expect(input().value).toBe('');
});

it('reload and Back restore search; typing replaces the URL and pending input is cancelled on Back', async () => {
  show(['/a/app/v/tasks?search.0=alma', '/a/app/v/tasks?search.0=or']);
  await screen.findByRole('link', { name: 'or result' }); expect(input().value).toBe('or');
  type('new'); enter(); await screen.findByRole('link', { name: 'new result' });
  type('pending'); await userEvent.click(screen.getByRole('button', { name: 'Back' }));
  await screen.findByRole('link', { name: 'alma result' }); expect(input().value).toBe('alma');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 280)); });
  expect(bodies().at(-1).search).toBe('alma');
});

it('Reset in the filter Sheet clears search with the draft on Apply, while Cancel keeps both', async () => {
  show(['/a/app/v/tasks?refine.0=active-yes&search.0=alma']);
  await screen.findByRole('link', { name: 'alma result' });
  const open = () => userEvent.click(screen.getByRole('button', { name: /^Filter and sort/ }));
  await open();
  let sheet = screen.getByRole('dialog', { name: 'Filter and sort: Tasks' });
  await userEvent.click(within(sheet).getByRole('button', { name: 'Reset filter and sort' }));
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  expect(input().value).toBe('alma'); expect(bodies().at(-1).filter).toBeDefined();
  await open(); sheet = screen.getByRole('dialog', { name: 'Filter and sort: Tasks' });
  await userEvent.click(within(sheet).getByRole('button', { name: 'Reset filter and sort' }));
  await userEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(bodies().at(-1).search).toBeUndefined());
  expect(bodies().at(-1).filter).toBeUndefined(); expect(input().value).toBe('');
});

it('Back cancels pending input when history entries have the same committed search', async () => {
  show(['/a/app/v/tasks?search.0=alma', '/a/app/v/tasks?search.0=alma&refine.0=active-yes']);
  await screen.findByRole('link', { name: 'alma result' });
  type('pending'); await userEvent.click(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() => expect(input().value).toBe('alma'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 280)); });
  expect(bodies().at(-1).search).toBe('alma'); expect(bodies().at(-1).filter).toBeUndefined();
});

it('restarts page one when returning to a previously paged search', async () => {
  const { queries } = show(['/a/app/v/tasks?search.0=alma']);
  await screen.findByRole('link', { name: 'alma result' });
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(bodies().at(-1).cursor).toBe('page2'));
  type('or'); enter(); await screen.findByRole('link', { name: 'or result' });
  type('alma'); enter(); await screen.findByRole('link', { name: 'alma result' });
  await waitFor(() => expect(bodies()).toHaveLength(4));
  expect(bodies().at(-1)).toMatchObject({ search: 'alma' }); expect(bodies().at(-1).cursor).toBeUndefined();
  const cached = queries.getQueriesData<InfiniteData<BlockOut>>({ queryKey: ['records'] });
  expect(cached.find(([key]) => (key[7] as { search?: string }).search === 'alma')?.[1]?.pages).toHaveLength(1);
});
