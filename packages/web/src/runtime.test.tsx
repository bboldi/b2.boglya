import { TestRouter } from './test-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppSpec } from '@boglya/app-spec/types';
import { clearDrafts } from './drafts';
import { AppRoutes } from './router';
import { setLocale } from './i18n';
import type { App, RecordOut } from './runtime';
import { testApp, testBlock, testRecord } from './test-app';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
import { ApiError } from './api';
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
vi.mock('./auth', () => ({ authClient: {} }));
class Events extends EventTarget { static current: Events; close = vi.fn(); constructor() { super(); Events.current = this; } }
const me = { personId: 'me', name: 'Ada', locale: 'en' };
const BASE = { slug: 'notes', members: [{ personId: 'me', name: 'Ada', role: 'owner' as const }] };
/** One Entity with every kind of stored Field, and one View with one list: a check bound to "done", quick add, the create control and "Filter and sort". */
const notes = (): AppSpec => ({ dslVersion: '2', name: 'Notes', entities: [{ key: 'note', label: 'Note', titleField: 'name', allowPrivate: true, fields: [
  { key: 'name', label: 'Name', type: 'text', required: true },
  { key: 'done', label: 'Done', type: 'boolean', default: false },
  { key: 'state', label: 'State', type: 'choice', options: [{ key: 'open', label: 'Open' }, { key: 'closed', label: 'Closed' }] },
  { key: 'price', label: 'Price', type: 'decimal', scale: 2 },
  { key: 'body', label: 'Body', type: 'longText' },
  { key: 'quantity', label: 'Quantity', type: 'number', default: 1 },
  { key: 'day', label: 'Day', type: 'date' },
  { key: 'when', label: 'When', type: 'dateTime' },
  { key: 'tags', label: 'Tags', type: 'multiChoice', options: [{ key: 'red', label: 'Red' }] },
  { key: 'assignee', label: 'Assignee', type: 'person' },
] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'note', filter: { field: 'done', op: 'eq', value: false }, sort: [{ field: 'name' }], leading: { control: 'check', field: 'done' }, fields: ['state', 'price'], create: true, quickAdd: true, refine: true }] }] });
let app: App, record: RecordOut, records: RecordOut[];
/** The App again after a change to its App Spec, as the server would return it. */
const respec = (change: (spec: AppSpec) => void, base: Partial<App> = {}) => { const spec = notes(); change(spec); return testApp(spec, { ...BASE, role: app.role, ...base }); };
const blockBodies = () => api.mock.calls.filter(([url]) => String(url).endsWith('/blocks/query')).map(([, options]) => JSON.parse(String((options as RequestInit).body)));
beforeEach(() => {
  clearDrafts(); vi.clearAllMocks(); vi.stubGlobal('EventSource', Events); setLocale('en');
  app = testApp(notes(), BASE);
  record = testRecord('r1', 'note', { name: 'Milk', done: false, state: 'open', price: '999999999999999.99' }); records = [record];
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url === '/api/me') return me;
    if (url === '/api/apps') return [app];
    if (url === '/api/apps/app?expand=true') return app;
    if (url.endsWith('/blocks/query')) return testBlock(app, JSON.parse(String(options?.body)), records);
    if (url.endsWith('/detail')) return { seq: app.seq, fields: {} };
    if (url.endsWith('/query')) return { records, nextCursor: null };
    if (url.endsWith('/trash')) return records;
    if (options?.method === 'POST') return [record];
    return record;
  });
});
function show(path = '/a/notes') {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const rendered = render(<QueryClientProvider client={queries}><TestRouter initialEntries={[path]}><AppRoutes /></TestRouter></QueryClientProvider>);
  return { queries, ...rendered };
}
it('asks the server for a Block by its place in the View, never sends the filter the App Spec holds, and displays hostile text literally', async () => {
  record.values.name = '<img src=x onerror=alert(1)>'; show();
  expect(await screen.findByRole('link', { name: String(record.values.name) })).toBeDefined(); expect(document.querySelector('img[src="x"]')).toBeNull();
  expect(blockBodies()[0]).toEqual({ view: 'all', block: '/blocks/0', variables: {} });
  expect(screen.getByText('Open')).toBeDefined(); expect(screen.getByText('999,999,999,999,999.99')).toBeDefined();
});
it('a table Block has one column per row part and Field, headed by their labels', async () => {
  app = respec(spec => { spec.views![0]!.blocks[0] = { ...spec.views![0]!.blocks[0]!, type: 'table' } as never; }); show();
  expect(await screen.findByRole('table')).toBeDefined();
  expect(screen.getAllByRole('columnheader').map(x => x.textContent)).toEqual(['Done', 'Name', 'State', 'Price']);
  const checkbox = screen.getByRole('checkbox', { name: 'Done: Milk' });
  expect(checkbox.closest('a')).toBeNull(); expect(screen.getByRole('link', { name: 'Milk' }).getAttribute('href')).toBe('/a/notes/r/r1?from=all');
});
it('an empty creatable Block offers the same labeled create link in its empty state', async () => {
  app = respec(spec => {
    spec.views![0]!.blocks = [{ type: 'list', entity: 'note', create: { label: 'Write a note', values: {} } }];
  });
  records = [];
  const { container } = show();
  await screen.findByText('Nothing here yet.');
  const empty = container.querySelector<HTMLElement>('.empty-state')!;
  const link = within(empty).getByRole('link', { name: 'Write a note' });
  expect(link.getAttribute('href')).toBe(container.querySelector('a.fab')?.getAttribute('href'));
  expect(link.getAttribute('href')).toMatch(/^\/a\/notes\/new\/note\?/);
  expect(link.querySelector('.lucide-plus')?.getAttribute('aria-hidden')).toBe('true');
  expect(empty.querySelector('.empty-state-icon')).toBeNull();
  await userEvent.click(link);
  await screen.findByRole('heading', { name: 'New Note' });
});
it.each([
  { create: false, role: 'owner' },
  { create: true, role: 'viewer' },
] as const)('an empty Block shows a neutral icon with no create link or plus (create: $create, role: $role)', async ({ create, role }) => {
  app = respec(spec => { spec.views![0]!.blocks = [{ type: 'list', entity: 'note', create }]; }, { role });
  records = [];
  show();
  const block = await screen.findByRole('region', { name: 'Note' });
  await within(block).findByText('Nothing here yet.');
  expect(block.querySelector('[aria-hidden="true"] .lucide-inbox')).toBeTruthy();
  expect(block.querySelector('.lucide-plus')).toBeNull();
  expect(within(block).queryByRole('link')).toBeNull();
});
it('a check bound to a Field writes exactly that Field', async () => {
  show(); await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Milk' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { done: true } }) })));
});
it('loads subsequent pages without discarding earlier records', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, opts?: RequestInit) => { const body = JSON.parse(String(opts?.body ?? '{}')); return url.endsWith('/blocks/query') ? body.cursor ? testBlock(app, body, [{ ...record, id: 'r2', values: { name: 'Bread' } }]) : testBlock(app, body, records, 'me', 'page2') : original(url, opts); });
  show(); await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('link', { name: 'Bread' })).toBeDefined(); expect(screen.getByRole('link', { name: 'Milk' })).toBeDefined();
  expect(blockBodies().at(-1)).toMatchObject({ cursor: 'page2' });
});
it('live invalidation queries the visible Blocks again and closes on unmount', async () => {
  const rendered = show(); await screen.findByRole('link', { name: 'Milk' });
  records = [{ ...record, values: { name: 'Bread' } }];
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{"recordId":"r1","accessChanged":false}' })));
  expect(await screen.findByRole('link', { name: 'Bread' })).toBeDefined(); expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
  rendered.unmount(); expect(Events.current.close).toHaveBeenCalled();
});
it('a compact ordinary burst refreshes the visible Blocks once without reloading the App description', async () => {
  show(); await screen.findByRole('link', { name: 'Milk' });
  api.mockClear(); records = [{ ...record, values: { name: 'Bread' } }];
  act(() => {
    for (let n = 0; n < 100; n++) Events.current.dispatchEvent(new MessageEvent('record', { data: JSON.stringify({ recordId: `r${n}`, accessChanged: false }) }));
  });
  await screen.findByRole('link', { name: 'Bread' });
  expect(blockBodies()).toHaveLength(1);
  expect(api.mock.calls.some(([url]) => url === '/api/apps/app?expand=true')).toBe(false);
});
it('an access change cancels an ordinary in-flight detail read immediately and stale data cannot return', async () => {
  show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  const original = api.getMockImplementation()!;
  let staleSignal: AbortSignal | undefined, finish!: (value: RecordOut) => void;
  const held = new Promise<RecordOut>(resolve => { finish = resolve; });
  api.mockImplementation((url: string, options?: RequestInit) => {
    if (!url.endsWith('/records/r1')) return original(url, options);
    if (!staleSignal) { staleSignal = options?.signal as AbortSignal; return held; }
    return Promise.reject({ code: 'NOT_FOUND' });
  });
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{"recordId":"r1","accessChanged":false}' })));
  await waitFor(() => expect(staleSignal).toBeDefined());
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{"recordId":"r1","accessChanged":true}' })));
  expect(staleSignal!.aborted).toBe(true);
  await screen.findByRole('heading', { name: 'This page could not be found.' });
  await act(async () => { finish(record); });
  expect(screen.queryByText('Milk')).toBeNull();
});
it('does not leave stale record contents after a refetch becomes not found', async () => {
  show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith('/records/r1') ? Promise.reject({ code: 'NOT_FOUND' }) : original(url, opts));
  act(() => Events.current.dispatchEvent(new Event('reload')));
  await screen.findByRole('heading', { name: 'This page could not be found.' }); expect(screen.queryByText('Milk')).toBeNull();
});
it('the detail lists the Fields of the Entity in order, hides what the server hides, and a yes/no Field is a switch there', async () => {
  app = respec(spec => { spec.entities[0]!.detail = { groups: [{ label: 'Basics', fields: ['name', 'done'] }, { label: 'More', fields: ['price', { field: 'body', visibleWhen: { fn: 'not', args: [{ field: 'done' }] } }] }] }; });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith('/detail') ? Promise.resolve({ seq: 1, fields: { body: { visible: false, emphasis: 'neutral' } } }) : original(url, opts));
  record.values.body = 'Hidden body'; show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  expect(screen.getAllByRole('term').map(x => x.textContent)).toEqual(['Name', 'Done', 'Price']);
  expect(screen.getByRole('region', { name: 'Basics' })).toBeDefined(); expect(screen.queryByText('Hidden body')).toBeNull();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Done' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { done: true } }) })));
});
it('editing one field preserves grandfathered values and removed choices; clearing sends null', async () => {
  record.values.state = { removedOption: 'Old state' }; record.values.body = 'Old body'; record.flags.grandfathered = ['price']; show('/a/notes/r/r1');
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(screen.getByText('Old state')).toBeDefined(); expect(screen.getAllByText(/no longer meets/).length).toBeGreaterThan(0);
  await userEvent.clear(screen.getByLabelText('Name', { exact: true })); await userEvent.type(screen.getByLabelText('Name', { exact: true }), 'Bread');
  await userEvent.click(screen.getByRole('button', { name: 'Clear Body' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { name: 'Bread', body: null }, ifValues: { name: 'Milk', body: 'Old body' } }) })));
});
it('a form holds the Fields of the Entity\'s form in order, with a label above each group', async () => {
  app = respec(spec => { spec.entities[0]!.form = { groups: [{ label: 'Basics', fields: ['name', 'quantity'] }, { label: 'Notes', fields: ['body'] }] }; });
  show('/a/notes/new/note'); await screen.findByLabelText('Name', { exact: true });
  expect(screen.getAllByRole('heading', { level: 3 }).map(x => x.textContent)).toEqual(['Basics', 'Notes']);
  expect(screen.queryByLabelText('Price')).toBeNull(); expect(screen.getByLabelText('Body')).toBeDefined();
});
it('omits untouched creation fields so the server applies defaults', async () => {
  show('/a/notes/new/note'); await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'Bread'); await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records', expect.objectContaining({ method: 'POST', body: JSON.stringify({ entity: 'note', items: [{ values: { name: 'Bread' }, visibility: 'shared' }] }) })));
});
it('converts form inputs without rounding decimal strings and interprets dateTime controls in the App timezone', async () => {
  app = respec(spec => { spec.timezone = 'Europe/Budapest'; });
  show('/a/notes/new/note'); await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'Bread');
  await userEvent.type(screen.getByLabelText('Price'), '999999999999999.99'); await userEvent.clear(screen.getByLabelText('Quantity')); await userEvent.type(screen.getByLabelText('Quantity'), '3');
  await userEvent.type(screen.getByLabelText('Body'), 'Long note');
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2026-11-05' } });
  fireEvent.change(screen.getByLabelText('When date'), { target: { value: '2026-11-05' } });
  fireEvent.change(screen.getByLabelText('When time (Europe/Budapest)'), { target: { value: '12:30' } });
  await userEvent.click(within(screen.getByRole('group', { name: 'Tags' })).getByRole('checkbox', { name: 'Red' })); await userEvent.selectOptions(screen.getByLabelText('Assignee'), 'me');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records', expect.objectContaining({ body: JSON.stringify({ entity: 'note', items: [{ values: { name: 'Bread', price: '999999999999999.99', quantity: 3, body: 'Long note', day: '2026-11-05', when: '2026-11-05T11:30:00.000Z', tags: ['red'], assignee: 'me' }, visibility: 'shared' }] }) })));
});
it('a yes/no Field is a switch in a form; only a required one without a default asks for a deliberate answer', async () => {
  app = respec(spec => { spec.entities[0]!.fields.push({ key: 'agreed', label: 'Agreed', type: 'boolean', required: true }, { key: 'urgent', label: 'Urgent', type: 'boolean' }); });
  show('/a/notes/new/note'); await screen.findByLabelText('Name', { exact: true });
  expect(screen.getByRole('checkbox', { name: 'Done' })).toBeDefined(); expect(screen.getByRole('checkbox', { name: 'Urgent' })).toBeDefined();
  expect(screen.getByRole('combobox', { name: 'Agreed' })).toBeDefined();
});
it.each(['owner', 'viewer'] as const)('does not let %s edit or change visibility of another creator’s private record', async role => {
  app.role = role; record.visibility = 'private'; record.createdBy = 'other'; show('/a/notes/r/r1');
  await screen.findByRole('heading', { name: role === 'owner' ? 'Milk' : 'This page could not be found.' }); expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull(); expect(screen.queryByLabelText('Visibility')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
});
it('creator can share an existing private record even after private creation is disabled', async () => {
  app = respec(spec => { spec.entities[0]!.allowPrivate = false; }); record.visibility = 'private'; show('/a/notes/r/r1');
  await userEvent.selectOptions(await screen.findByLabelText('Visibility'), 'shared');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/visibility', expect.objectContaining({ method: 'POST', body: JSON.stringify({ visibility: 'shared' }) })));
  expect(screen.getByText(/technical access/)).toBeDefined();
});
it('viewers see the state of a Control but cannot operate it, and have no creation, edit or restore controls', async () => {
  app.role = 'viewer'; show(); await screen.findByRole('link', { name: 'Milk' });
  expect(screen.getByRole('img', { name: 'Done: Milk: No' })).toBeDefined(); expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Add Note' })).toBeNull(); expect(screen.queryByLabelText('Quick add')).toBeNull();
});
it('a viewer who opens a form directly is told the App is read-only', async () => {
  app.role = 'viewer'; show('/a/notes/new/note');
  expect(await screen.findByText('You have read-only access to this App.')).toBeDefined(); expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});
it('shows authorized trash and restores through the existing endpoint', async () => {
  show('/a/notes/trash'); await userEvent.click(await screen.findByRole('button', { name: 'Restore Milk' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/restore', expect.objectContaining({ method: 'POST' })));
});

it('Empty Trash: owner only, confirm first, purges exactly the listed Records, hidden when empty', async () => {
  app.role = 'editor'; const { unmount } = show('/a/notes/trash'); await screen.findByText('Milk');
  expect(screen.queryByRole('button', { name: 'Empty Trash' })).toBeNull(); unmount();
  app.role = 'owner'; show('/a/notes/trash');
  await userEvent.click(await screen.findByRole('button', { name: 'Empty Trash' }));
  expect(screen.getByText('Permanently delete 1 from trash? This cannot be undone.')).toBeDefined();
  expect(api).not.toHaveBeenCalledWith('/api/apps/app/trash/purge', expect.anything());
  records = [];
  await userEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/trash/purge', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['r1'] }) })));
  expect(await screen.findByText('Trash is empty.')).toBeDefined();
  expect(screen.getAllByText('Permanently deleted: 1.')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Empty Trash' })).toBeNull();
});

it('App settings: Viewers see JSON and Hide only; edits send the stored Spec with baseSeq, never the expanded one; CONFLICT keeps the draft', async () => {
  app = respec(spec => { delete spec.entities[0]!.form; }, { role: 'viewer' });
  expect(app.expanded.spec.entities[0]!.form).toBeDefined(); expect(app.spec.entities[0]!.form).toBeUndefined();
  const { unmount } = show('/a/notes/settings');
  await screen.findByRole('heading', { name: 'App Spec (JSON)' });
  expect(screen.queryByLabelText('Name')).toBeNull();
  expect(screen.getByRole('button', { name: 'Hide from Home' })).toBeDefined();
  expect(screen.getByText(/"dslVersion": "2"/)).toBeDefined(); expect(screen.queryByText(/"form"/)).toBeNull(); unmount();
  app.role = 'editor'; show('/a/notes/settings');
  const name = await screen.findByLabelText('Name');
  await userEvent.clear(name); await userEvent.type(name, 'Groceries');
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url === '/api/apps/app' && opts?.method === 'PUT' ? Promise.reject(new ApiError('CONFLICT', 'stale')) : original(url, opts));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  const sent = JSON.parse((api.mock.calls.find(([url, opts]) => url === '/api/apps/app' && opts?.method === 'PUT')![1] as RequestInit).body as string);
  expect(sent).toEqual({ baseSeq: 1, spec: { ...app.spec, name: 'Groceries' } });
  await screen.findByText(/Someone changed this App in the meantime/);
  app = { ...app, seq: 2 };
  await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Groceries');
  api.mockImplementation(original);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Saved.');
  expect(JSON.parse((api.mock.calls.filter(([url, opts]) => url === '/api/apps/app' && opts?.method === 'PUT').at(-1)![1] as RequestInit).body as string).baseSeq).toBe(2);
});
it('Home lists hidden Apps separately and can show them again', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url === '/api/apps' ? Promise.resolve([{ ...app, hidden: true }]) : original(url, opts));
  show('/');
  await userEvent.click(await screen.findByText('Hidden Apps (1)'));
  expect(screen.queryByRole('link', { name: 'Notes, Owner' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show on Home: Notes' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/hidden', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ hidden: false }) })));
});
it('"Filter and sort" sends the person\'s own choice and names the Block condition it replaces; the Block\'s own filter is never sent', async () => {
  show(); await screen.findByRole('link', { name: 'Milk' });
  await userEvent.click(screen.getByText('Filter and sort'));
  await userEvent.selectOptions(screen.getByLabelText('Done'), 'yes');
  await userEvent.selectOptions(screen.getByLabelText('Sort by'), '$updatedAt');
  await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(blockBodies().at(-1)).toEqual({ view: 'all', block: '/blocks/0', variables: {}, filter: { and: [{ field: 'done', op: 'eq', value: true }] }, sort: [{ field: '$updatedAt' }], drop: ['done'] }));
  expect(screen.getByText('Filter and sort (1 filters, 1 sorts)')).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Reset filter and sort' }));
  await waitFor(() => expect(blockBodies().at(-1)).toEqual({ view: 'all', block: '/blocks/0', variables: {} }));
});
it('says when a check leaves the Block and Undo uses the server edit token', async () => {
  const original = api.getMockImplementation()!, patches: string[] = [];
  api.mockImplementation((url: string, options?: RequestInit) => {
    if (url.endsWith('/records/r1/undo')) { records = [record]; return Promise.resolve(record); }
    if (options?.method !== 'PATCH') return original(url, options);
    patches.push(String(options.body)); records = JSON.parse(String(options.body)).values.done ? [] : [record];
    return Promise.resolve({ ...record, undo: { revision: 7, specSeq: 1 } });
  });
  show(); await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Milk' }));
  await waitFor(() => expect(screen.getByTestId('announcer').textContent).toBe('Milk no longer matches this view'));
  expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
  await userEvent.click(within(screen.getByRole('region', { name: 'Action feedback' })).getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('link', { name: 'Milk' })).toBeDefined();
  expect(patches).toEqual([JSON.stringify({ values: { done: true } })]);
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/undo', expect.objectContaining({ method: 'POST', body: JSON.stringify({ revision: 7, specSeq: 1 }) }));
  expect(screen.getByTestId('announcer').textContent).toBe('Undone');
});
it.each(['field', 'action'] as const)('waits for its own Block to refresh after a %s write even when live updates cancel the refetch', async kind => {
  if (kind === 'action') app = respec(spec => {
    spec.entities[0]!.actions = [{ key: 'finish', label: 'Finish', steps: [{ update: 'note', values: { done: { value: true } } }] }];
    const block = spec.views![0]!.blocks[0]!;
    if ('leading' in block) block.leading = { control: 'button', on: { press: 'finish' } };
  });
  const original = api.getMockImplementation()!;
  let written = false, reads = 0, finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (options?.method === 'PATCH' || url.endsWith('/actions/run')) {
      written = true; records = [];
      return kind === 'field' ? record : { created: [], updated: [record], trashed: [], receipt: null, instruction: null };
    }
    if (url.endsWith('/blocks/query') && written) {
      reads++; await held;
    }
    return original(url, options);
  });
  const { queries } = show();
  await userEvent.click(await screen.findByRole(kind === 'field' ? 'checkbox' : 'button', { name: kind === 'field' ? 'Done: Milk' : 'Finish: Milk' }));
  await waitFor(() => expect(reads).toBe(1));
  // Live updates cancel before invalidating. Cancellation may resolve the Control's refresh while the cache still holds the old rows.
  await act(async () => { await queries.cancelQueries({ queryKey: ['records', app.appId] }); });
  expect(screen.getByTestId('announcer').textContent).toBe('');
  expect(screen.getByRole('link', { name: 'Milk' })).toBeDefined();
  let refreshed!: Promise<void>;
  act(() => { refreshed = queries.invalidateQueries({ queryKey: ['records', app.appId] }); });
  await act(async () => { finish(); await refreshed; });
  await waitFor(() => expect(screen.getByTestId('announcer').textContent).toBe('Milk no longer matches this view'));
  expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
});
it('hides stale private data after role loss and closes live on membership loss', async () => {
  show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  const original = api.getMockImplementation()!;
  app = { ...app, role: 'viewer' };
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith('/records/r1') ? Promise.reject({ code: 'NOT_FOUND' }) : original(url, opts));
  act(() => Events.current.dispatchEvent(new Event('reload')));
  await screen.findByRole('heading', { name: 'This page could not be found.' }); expect(screen.queryByText('Milk')).toBeNull();
  api.mockImplementation((url: string, opts?: RequestInit) => url === '/api/apps' ? Promise.resolve([]) : original(url, opts));
  act(() => Events.current.dispatchEvent(new Event('error')));
  await waitFor(() => expect(Events.current.close).toHaveBeenCalled()); expect(screen.queryByText('Milk')).toBeNull();
});
it('auth loss unmounts private content and the live connection', async () => {
  show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url === '/api/me' ? Promise.reject({ code: 'UNAUTHORIZED' }) : original(url, opts));
  act(() => Events.current.dispatchEvent(new Event('error')));
  await screen.findByRole('heading', { name: 'Welcome back' }); expect(screen.queryByText('Milk')).toBeNull(); expect(Events.current.close).toHaveBeenCalled();
});
it('reconnect rechecks authorization even if no replay event arrives', async () => {
  show(); await screen.findByRole('link', { name: 'Milk' }); records = [];
  act(() => Events.current.dispatchEvent(new Event('open')));
  await screen.findByText('Nothing here yet.'); expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
});
it('visibility changes are reserved for the creator of shared records too', async () => {
  record.createdBy = 'other'; show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  expect(screen.getByRole('button', { name: 'Edit' })).toBeDefined(); expect(screen.queryByLabelText('Visibility')).toBeNull();
});
it('an Owner reads another creator\'s Private Record but gets no Edit, no Move to trash, no switch and no check for it', async () => {
  record.createdBy = 'other'; record.visibility = 'private';
  const { unmount } = show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull(); expect(screen.queryByRole('button', { name: 'Move to trash' })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: 'Done' })).toBeNull(); expect(screen.queryByLabelText('Visibility')).toBeNull();
  unmount(); show('/a/notes'); await screen.findByRole('link', { name: 'Milk' });
  expect(screen.getByRole('img', { name: 'Done: Milk: No' })).toBeDefined(); expect(screen.queryByRole('checkbox', { name: 'Done: Milk' })).toBeNull();
});
it('viewer cannot restore a private record even when they created it', async () => {
  app.role = 'viewer'; record.visibility = 'private'; show('/a/notes/trash'); await screen.findByText('Milk'); expect(screen.queryByRole('button', { name: 'Restore Milk' })).toBeNull();
});
it('removed multi-choice labels and person names remain readable in detail', async () => {
  record.values.tags = ['red', { removedOption: 'Blue (retired)' }]; record.values.assignee = 'me';
  show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  expect(screen.getByText('Blue (retired)').className).toBe('muted'); expect(screen.getByText('Ada')).toBeDefined(); expect(screen.getByText('Red')).toBeDefined();
});
it('removed choice titles stay readable in lists, detail headings and trash controls', async () => {
  app = respec(spec => { spec.entities[0]!.titleField = 'state'; spec.views![0]!.blocks[0] = { type: 'list', entity: 'note', fields: ['price'] }; });
  record.values.state = { removedOption: 'Retired title' };
  const rendered = show(); const link = await screen.findByRole('link', { name: 'Retired title' });
  expect(link.querySelector('.muted')).not.toBeNull(); await userEvent.click(link);
  expect(await screen.findByRole('heading', { name: 'Retired title' })).toBeDefined(); rendered.unmount();
  show('/a/notes/trash'); expect(await screen.findByRole('button', { name: 'Restore Retired title' })).toBeDefined(); expect(screen.getByText('Retired title').className).toBe('muted');
});
it('displays field currency and units while preserving the exact decimal string', async () => {
  app = respec(spec => { spec.entities[0]!.fields = spec.entities[0]!.fields.map(field => field.type === 'decimal' ? { ...field, currency: 'EUR' } : field.type === 'number' ? { ...field, unit: 'kg' } : field); });
  record.values.quantity = 3; show('/a/notes/r/r1');
  expect(await screen.findByText('€999,999,999,999,999.99')).toBeDefined(); expect(screen.getByText('3 kg')).toBeDefined();
});
it('a derived Field is read-only: shown in the detail as the type of its result, and absent from the form', async () => {
  app = respec(spec => { spec.entities[0]!.fields.push({ key: 'late', label: 'Late', type: 'computed', resultType: 'boolean', expression: { fn: 'lt', args: [{ field: 'day' }, { var: 'today' }] } }); });
  record.values.late = true; show('/a/notes/r/r1'); await screen.findByRole('heading', { name: 'Milk' });
  expect(within(screen.getByText('Late').closest('.detail-row') as HTMLElement).getByText('Yes')).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Quantity')).toBeDefined(); expect(screen.queryByLabelText('Late')).toBeNull();
});
it('rejects an invalid numeric draft instead of clearing the stored number', async () => {
  record.values.quantity = 4; show('/a/notes/r/r1'); await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: 'not-a-number' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toBeDefined();
  expect(api.mock.calls.some(([, opts]) => opts?.method === 'PATCH')).toBe(false);
});
it('converts number drafts before dirty comparison and keeps explicit number clearing', async () => {
  record.values.quantity = 1.05; show('/a/notes/r/r1'); await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '1.050' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  // 1.050 is the stored 1.05: nothing changed, so nothing is written.
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(api.mock.calls.some(([, opts]) => opts?.method === 'PATCH')).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Clear Quantity' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { quantity: null }, ifValues: { quantity: 1.05 } }) })));
});
it('reload cancels a pending private read and starts a fresh authorized read', async () => {
  record.visibility = 'private'; record.createdBy = 'other'; record.values.name = 'Pending private content';
  let release!: (value: RecordOut) => void, reads = 0;
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => {
    if (url.endsWith('/records/r1')) { if (++reads === 1) return new Promise(resolve => { release = resolve; }); return Promise.reject({ code: 'NOT_FOUND' }); }
    return original(url, opts);
  });
  show('/a/notes/r/r1'); await waitFor(() => expect(reads).toBe(1));
  app = { ...app, role: 'viewer' };
  await act(async () => { Events.current.dispatchEvent(new Event('reload')); release(record); });
  await waitFor(() => expect(reads).toBe(2));
  await screen.findByRole('heading', { name: 'This page could not be found.' });
  expect(screen.queryByText('Pending private content')).toBeNull();
});
it('keeps a private draft recoverable after a live spec disables private creation', async () => {
  show('/a/notes/new/note'); await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'Private draft');
  await userEvent.selectOptions(screen.getByLabelText('Visibility'), 'private');
  app = respec(spec => { spec.entities[0]!.allowPrivate = false; });
  act(() => Events.current.dispatchEvent(new Event('spec')));
  await screen.findByText('Private creation is no longer allowed. Choose Shared to save this draft.');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Name', { exact: true }) as HTMLInputElement).value).toBe('Private draft');
  expect((screen.getByLabelText('Visibility') as HTMLSelectElement).value).toBe('private');
  await userEvent.selectOptions(screen.getByLabelText('Visibility'), 'shared');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records', expect.objectContaining({ method: 'POST', body: JSON.stringify({ entity: 'note', items: [{ values: { name: 'Private draft' }, visibility: 'shared' }] }) })));
});
it.each(['', '/r/r1', '/trash'])('hides cached private content on role loss at %s while record refresh is pending', async path => {
  record.visibility = 'private'; record.createdBy = 'other';
  show(`/a/notes${path}`); await screen.findAllByText('Milk');
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.includes('/records/') || url.endsWith('/blocks/query') || url.endsWith('/trash') ? new Promise(() => {}) : original(url, opts));
  app = { ...app, role: 'viewer' };
  act(() => Events.current.dispatchEvent(new Event('spec')));
  await waitFor(() => expect(screen.queryAllByText('Milk')).toHaveLength(0));
});
it('creation forms show defaults without sending them, name the invalid Field and focus it', async () => {
  show('/a/notes/new/note');
  const quantity = await screen.findByLabelText('Quantity');
  expect(quantity).toHaveProperty('value', '1');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Name is required.')).toBeDefined();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name', { exact: true })));
  expect(screen.getByLabelText('Name', { exact: true }).getAttribute('aria-invalid')).toBe('true');
  expect(api.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
});
it('restores an unsaved creation draft after in-app navigation and returns to the originating view', async () => {
  const first = show('/a/notes/new/note?from=all');
  await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'Half typed');
  first.unmount();
  show('/a/notes/new/note?from=all');
  expect(await screen.findByText('Unsaved draft restored.')).toBeDefined();
  expect(screen.getByLabelText('Name', { exact: true })).toHaveProperty('value', 'Half typed');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { name: 'All' })).toBeDefined();
});
it('the create control opens the form and Save returns to the View it came from', async () => {
  app = respec(spec => { spec.views!.unshift({ key: 'first', label: 'First', blocks: [{ type: 'heading', text: 'Welcome' }] }); });
  show('/a/notes/v/all'); await userEvent.click(await screen.findByRole('link', { name: 'Add Note' }));
  await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'New');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getAllByRole('link', { name: 'All' })[0]!.getAttribute('aria-current')).toBe('page'));
});

it('calendar creation prefills an omitted date Field and saves an edit to another day', async () => {
  app = respec(spec => {
    spec.entities[0]!.form = { fields: ['name'] };
    spec.views = [{ key: 'cal', label: 'Calendar', blocks: [{ type: 'calendar', entity: 'note', dateField: 'day', create: true }] }];
  });
  records = [];
  const { container } = show('/a/notes/v/cal');
  await screen.findByRole('group', { name: 'Day navigation' });
  fireEvent.change(container.querySelector('input.var-day-input')!, { target: { value: '2031-05-14' } });
  await screen.findByText('Nothing on this day.');
  const empty = container.querySelector<HTMLElement>('.empty-state')!;
  const create = within(empty).getByRole('link', { name: 'Add Note' });
  await waitFor(() => expect(create.getAttribute('href')).toContain('day=day%3A2031-05-14'));
  expect(empty.querySelector('.lucide-calendar')).toBeTruthy();
  await userEvent.click(create);
  const day = await screen.findByLabelText('Day', { exact: true });
  expect(day).toHaveProperty('value', '2031-05-14');
  fireEvent.change(day, { target: { value: '2031-05-15' } });
  await userEvent.type(screen.getByLabelText('Name', { exact: true }), 'Dentist');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records', expect.objectContaining({ method: 'POST' })));
  const sent = api.mock.calls.find(([url, options]) => url === '/api/apps/app/records' && (options as RequestInit).method === 'POST')!;
  expect(JSON.parse(String((sent[1] as RequestInit).body)).items[0].values).toEqual({ name: 'Dentist', day: '2031-05-15' });
});

it('a calendar with a day variable shows that variable: one selector, and every Block of the View gets the chosen day', async () => {
  app = respec(spec => { spec.views = [{ key: 'cal', label: 'Calendar', variables: [{ name: 'on', type: 'day', max: 'today' }], blocks: [
    { type: 'calendar', entity: 'note', dateField: 'day', day: 'on' },
    { type: 'list', entity: 'note', label: 'Same day', filter: { field: 'day', op: 'eq', value: { var: 'view.on' } } },
  ] }]; });
  const { container } = show('/a/notes/v/cal?on=2024-02-29');
  expect(await screen.findAllByRole('group', { name: 'Day' })).toHaveLength(1);
  await waitFor(() => expect(blockBodies().find(body => body.block === '/blocks/0')).toMatchObject({ variables: { on: '2024-02-29' }, calendar: expect.objectContaining({ day: '2024-02-29' }) }));
  fireEvent.change(container.querySelector('input.var-day-input')!, { target: { value: '2024-03-01' } });
  await waitFor(() => expect(blockBodies().at(-1)!.variables).toEqual({ on: '2024-03-01' }));
  expect(blockBodies().filter(body => body.variables?.on === '2024-03-01').map(body => body.block).sort()).toEqual(['/blocks/0', '/blocks/1']);
});

it('ignores invalid calendar prefills, including duplicate day parameters', async () => {
  for (const days of [['name:2031-05-14'], ['day:2031-02-30'], ['nope:2031-05-14'], ['day:2031-05-14', 'day:2031-05-15']]) {
    const params = new URLSearchParams();
    for (const day of days) params.append('day', day);
    const { unmount } = show(`/a/notes/new/note?${params}`);
    expect(await screen.findByLabelText('Day', { exact: true })).toHaveProperty('value', '');
    expect(screen.getByLabelText('Name', { exact: true })).toHaveProperty('value', '');
    unmount();
  }
});

it('quick add omits untouched defaults and transfers its text and privacy to the full form', async () => {
  show(); const input = await screen.findByRole('textbox', { name: 'Quick add' });
  await userEvent.type(input, 'Bread');
  await userEvent.selectOptions(screen.getByLabelText('Visibility'), 'private');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records', expect.objectContaining({ body: JSON.stringify({ entity: 'note', source: { view: 'all', block: '/blocks/0', seq: app.seq, variables: {} }, items: [{ values: { name: 'Bread' }, visibility: 'private' }] }) })));
  expect(input).toHaveProperty('value', '');
  expect(await screen.findByRole('link', { name: 'Open item' })).toBeDefined();
  await userEvent.type(input, 'Eggs');
  await userEvent.click(screen.getByRole('button', { name: 'More details' }));
  expect(await screen.findByLabelText('Name *')).toHaveProperty('value', 'Eggs');
  expect(screen.getByLabelText('Visibility')).toHaveProperty('value', 'private');
});

it('does not offer quick add when another required field has no default', async () => {
  app = respec(spec => { spec.entities[0]!.fields.find(field => field.key === 'price')!.required = true; });
  show(); await screen.findByRole('link', { name: 'Milk' });
  expect(screen.queryByLabelText('Quick add')).toBeNull();
  expect(screen.getByRole('link', { name: 'Add Note' })).toBeDefined();
});

it('returns from a record to the View it came from, with the person\'s "Filter and sort" intact', async () => {
  show('/a/notes/v/all?refine.0=state-open');
  await userEvent.click(await screen.findByRole('link', { name: 'Milk' }));
  await userEvent.click(await screen.findByRole('link', { name: /Back to App/ }));
  expect(await screen.findByRole('button', { name: /State: Open/ })).toBeDefined();
  expect(blockBodies().at(-1)).toMatchObject({ filter: { and: [{ field: 'state', op: 'eq', value: 'open' }] } });
});

it('offers a single-record restore only after a confirmed Trash mutation', async () => {
  show('/a/notes/r/r1');
  await userEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/restore', { method: 'POST' });
});

it('metric, chart and heatmap show what the server computed, with the numbers in text as well as drawn', async () => {
  app = respec(spec => { spec.views = [{ key: 'nums', label: 'Numbers', blocks: [
    { type: 'metric', label: 'Total', entity: 'note', value: { agg: 'sum', field: 'price' }, compare: { label: 'Last month', filter: { field: 'day', op: 'eq', value: { relative: 'lastMonth' } } } },
    { type: 'chart', chart: 'bar', label: 'By state', entity: 'note', value: { agg: 'count' }, groupBy: { field: 'state' } },
    { type: 'heatmap', label: 'Days', entity: 'note', dateField: 'day', weeks: 4 },
  ] }]; });
  const base = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/blocks/query')) return base(url, options);
    const { block } = JSON.parse(String(options?.body)), out = testBlock(app, JSON.parse(String(options?.body)), []);
    if (block === '/blocks/0') return { ...out, metric: { value: '35.15', records: 3, compare: { label: 'Last month', value: '7.50' } } };
    if (block === '/blocks/1') return { ...out, chart: { truncated: false, groups: [{ key: 'open', label: 'Open', value: 2, records: 2 }, { key: null, label: '', value: 1, records: 1 }] } };
    return { ...out, heatmap: { from: '2026-10-19', to: '2026-11-13', days: [{ day: '2026-11-12', count: 2 }, { day: '2026-11-13', count: 1 }] } };
  });
  show('/a/notes/v/nums');
  const total = await screen.findByRole('region', { name: 'Total' });
  expect(await within(total).findByText('35.15')).toBeDefined();
  expect(within(total).getByText(/Last month/).textContent).toBe('Last month: 7.50');
  const chart = screen.getByRole('region', { name: 'By state' });
  const rows = await within(chart).findAllByRole('row');
  expect(rows.map(row => row.textContent)).toEqual(['StateItems', 'Open2', 'Not set1']);
  const days = screen.getByRole('region', { name: 'Days' });
  expect((await within(days).findByText(/entries logged on/)).textContent).toBe('3 entries logged on 2 days in the last 4 weeks');
  expect(days.querySelectorAll('.heatmap-cell')).toHaveLength(26);
  expect(days.querySelectorAll('.heatmap-cell.level-4')).toHaveLength(1);
});


it('says an Action was saved when its refreshed presentation is unavailable and keeps Undo without retrying the write', async () => {
  app = respec(spec => {
    spec.entities[0]!.actions = [{ key: 'finish', label: 'Finish', steps: [{ update: 'note', values: { done: { value: true } } }] }];
    const list = spec.views![0]!.blocks[0]!;
    if (list.type === 'list') list.leading = { control: 'button', label: 'Finish', on: { press: 'finish' } };
  });
  const base = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.endsWith('/actions/run')) return { created: [], updated: [], trashed: [], changes: { created: [], updated: ['r1'], trashed: [] }, instruction: null,
      receipt: { id: 'u1', expiresAt: new Date(Date.now() + 60000).toISOString() }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED', message: 'Too much work' } };
    if (url.endsWith('/actions/undo')) return { recordIds: ['r1'] };
    return base(url, opts);
  });
  show();
  await userEvent.click(await screen.findByRole('button', { name: 'Finish: Milk' }));
  const feedback = await screen.findByRole('region', { name: 'Action feedback' });
  expect(feedback.textContent).toContain('Saved. Updated values could not be shown because there is too much data. Narrow the filter to see them.');
  expect(screen.queryByRole('alert')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/actions/undo', expect.objectContaining({ method: 'POST', body: JSON.stringify({ receipt: 'u1' }) })));
  expect(api.mock.calls.filter(([url]) => String(url).endsWith('/actions/run'))).toHaveLength(1);
});
it.each(['owner', 'viewer'] as const)('shows short row switch and counter captions for %s', async role => {
  app = respec(spec => {
    spec.views![0]!.blocks[0] = { type: 'list', entity: 'note', leading: { control: 'switch', field: 'done', label: 'In stock' }, trailing: { control: 'counter', field: 'quantity', label: 'Portions' } };
  }, { role });
  const { container } = show();
  await screen.findByRole('link', { name: 'Milk' });
  expect([...container.querySelectorAll('.control-caption')].map(node => node.textContent)).toEqual(['In stock', 'Portions']);
  expect(screen.getByRole('group', { name: 'Portions: Milk' })).toBeTruthy();
});
it('caches an Action subject with its refreshed Rollups for the open App, and unsubscribes on exit', async () => {
  const { actionSubject } = await import('./action-subject');
  const { queries, unmount } = show();
  await screen.findByRole('link', { name: 'Milk' });
  const subject = { ...record, values: { ...record.values, total: '9700.00' } };
  act(() => actionSubject('/api/apps/app/actions/run', { subject }));
  expect(queries.getQueryData(['record', 'r1', 'app'])).toEqual(subject);
  act(() => actionSubject('/api/apps/other/actions/run', { subject }));
  expect(queries.getQueryData(['record', 'r1', 'other'])).toBeUndefined();
  unmount();
  act(() => actionSubject('/api/apps/app/actions/run', { subject: { ...subject, values: { total: '0.00' } } }));
  expect(queries.getQueryData(['record', 'r1', 'app'])).toEqual(subject);
});

it('a bound counter sends one delta per confirmed tap and uses the server token for Undo', async () => {
  app = respec(spec => { (spec.views![0]!.blocks[0] as any).supporting = [{ control: 'counter', field: 'quantity' }]; });
  record.values.quantity = 3;
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      record = { ...record, values: { ...record.values, quantity: Number(record.values.quantity) + 1 } }; records = [record];
      return { ...record, undo: { revision: 8, specSeq: 1 } };
    }
    return original(url, init);
  });
  show();
  await userEvent.click(await screen.findByRole('button', { name: 'One more: Quantity: Milk' }));
  await screen.findByRole('button', { name: 'Undo' });
  await userEvent.click(screen.getByRole('button', { name: 'One more: Quantity: Milk' }));
  await waitFor(() => expect(api.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2));
  const writes = api.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  expect(writes.map(([, init]) => JSON.parse(String(init.body)))).toEqual([{ op: 'increment', field: 'quantity', by: 1 }, { op: 'increment', field: 'quantity', by: 1 }]);
  expect(new Headers(writes[0]![1].headers).get('Idempotency-Key')).not.toBe(new Headers(writes[1]![1].headers).get('Idempotency-Key'));
  await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/undo', expect.objectContaining({ body: JSON.stringify({ revision: 8, specSeq: 1 }) }));
});

it.each(['board', 'switch', 'form'] as const)('%s edits offer conditional Undo and show a conflict without PATCHing old values', async mode => {
  if (mode === 'board') app = respec(spec => { spec.views![0]!.blocks[0] = { type: 'board', entity: 'note', groupBy: 'state' }; });
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') return { ...record, undo: { revision: 9, specSeq: 1 } };
    if (url.endsWith('/records/r1/undo')) throw new ApiError('CONFLICT', 'changed');
    return original(url, init);
  });
  show(mode === 'board' ? '/a/notes' : '/a/notes/r/r1');
  if (mode === 'board') await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'State: Milk' }), 'closed');
  else if (mode === 'switch') await userEvent.click(await screen.findByRole('checkbox', { name: 'Done' }));
  else {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await userEvent.clear(screen.getByLabelText('Name')); await userEvent.type(screen.getByLabelText('Name'), 'Bread');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  }
  await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Changed by someone else since; not undone.');
  expect(api.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/undo', expect.objectContaining({ body: JSON.stringify({ revision: 9, specSeq: 1 }) }));
});

it.each(['quick add', 'creation form', 'Action'] as const)('%s retries an uncertain write with the same Idempotency-Key', async mode => {
  if (mode === 'Action') app = respec(spec => {
    spec.entities[0]!.actions = [{ key: 'copy', label: 'Copy', steps: [{ create: 'note', values: { name: { field: 'name' } } }] }];
    (spec.views![0]!.blocks[0] as any).trailing = { control: 'button', on: { press: 'copy' } };
  });
  const original = api.getMockImplementation()!, writes: RequestInit[] = [];
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && (url.endsWith('/records') || url.endsWith('/actions/run'))) {
      writes.push(init);
      if (writes.length === 1) throw new ApiError('NETWORK_ERROR', 'response lost');
      return mode === 'Action' ? { created: [], updated: [], trashed: [], instruction: null, receipt: null } : [record];
    }
    return original(url, init);
  });
  show(mode === 'creation form' ? '/a/notes/new/note' : '/a/notes');
  if (mode === 'quick add') await userEvent.type(await screen.findByRole('textbox', { name: 'Quick add' }), 'Bread');
  if (mode === 'creation form') await userEvent.type(await screen.findByLabelText('Name'), 'Bread');
  const name = mode === 'quick add' ? 'Add' : mode === 'creation form' ? 'Save' : 'Copy: Milk';
  await userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(new Headers(writes[0]!.headers).get('Idempotency-Key')).toBeTruthy();
  expect(new Headers(writes[1]!.headers).get('Idempotency-Key')).toBe(new Headers(writes[0]!.headers).get('Idempotency-Key'));
});

it('an empty bound counter starts from zero and sends a delta', async () => {
  const original = api.getMockImplementation()!, writes: RequestInit[] = [];
  api.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.method === 'PATCH') writes.push(init); return original(url, init); });
  app = respec(spec => { (spec.views![0]!.blocks[0] as any).supporting = [{ control: 'counter', field: 'quantity' }]; });
  show();
  const group = await screen.findByRole('group', { name: 'Quantity: Milk' });
  expect(group.querySelector('.counter-value')!.textContent).toBe('0');
  await userEvent.click(within(group).getByRole('button', { name: 'One more: Quantity: Milk' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.parse(String(writes[0]!.body))).toEqual({ op: 'increment', field: 'quantity', by: 1 });
});

it.each(['expand', 'discard'] as const)('an uncertain quick-add key follows expansion and ends on explicit discard (%s)', async mode => {
  const original = api.getMockImplementation()!, writes: RequestInit[] = [];
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/records') && init?.method === 'POST') { writes.push(init); throw new ApiError('NETWORK_ERROR', 'lost'); }
    return original(url, init);
  });
  show();
  await userEvent.type(await screen.findByRole('textbox', { name: 'Quick add' }), 'Bread');
  await userEvent.click(screen.getByRole('button', { name: 'Add' })); await screen.findByRole('alert');
  if (mode === 'expand') {
    await userEvent.click(screen.getByRole('button', { name: 'More details' }));
    await screen.findByLabelText('Name');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  } else {
    await userEvent.click(screen.getByRole('link', { name: 'Milk' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard and leave' }));
    await screen.findByRole('heading', { name: 'Milk' });
    await userEvent.click(screen.getByRole('link', { name: /Back to App/ }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Quick add' }), 'Bread');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  }
  await waitFor(() => expect(writes).toHaveLength(2));
  const first = new Headers(writes[0]!.headers).get('Idempotency-Key'), second = new Headers(writes[1]!.headers).get('Idempotency-Key');
  if (mode === 'expand') expect(second).toBe(first); else expect(second).not.toBe(first);
});

it.each([
  { edit: false, expected: '2026-10-25T08:00:00.000Z' },
  { edit: true, expected: '2026-10-24T07:00:00.000Z' },
])('calendar dateTime creation starts at 09:00 App-local and saves the date (edited: $edit)', async ({ edit, expected }) => {
  app = respec(spec => {
    spec.timezone = 'Europe/Budapest';
    const field = spec.entities[0]!.fields.find(field => field.key === 'when');
    if (field?.type === 'dateTime') field.defaultNow = true;
    spec.views = [{ key: 'cal', label: 'Calendar', blocks: [{ type: 'calendar', entity: 'note', dateField: 'when', create: true }] }];
  });
  show('/a/notes/new/note?day=when%3A2026-10-25');
  const date = await screen.findByLabelText('When date');
  expect(date).toHaveProperty('value', '2026-10-25');
  expect(screen.getByLabelText('When time (Europe/Budapest)')).toHaveProperty('value', '09:00');
  if (edit) fireEvent.change(date, { target: { value: '2026-10-24' } });
  await userEvent.type(screen.getByLabelText('Name', { exact: true }), 'Dentist');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.mock.calls.some(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')).toBe(true));
  const sent = api.mock.calls.find(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')!;
  expect(JSON.parse(sent[1].body).items[0].values).toEqual({ name: 'Dentist', when: expected });
});

it('quick add treats a committed creation with unavailable presentation as saved', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, options?: RequestInit) => url === '/api/apps/app/records' && options?.method === 'POST'
    ? Promise.resolve({ records: [], changes: { created: ['r_committed'] }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED' } })
    : original(url, options));
  show();
  await userEvent.type(await screen.findByRole('textbox', { name: 'Quick add' }), 'Bread');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  const link = await screen.findByRole('link', { name: 'Open item' });
  expect(link.getAttribute('href')).toContain('/r/r_committed');
  expect((screen.getByRole('textbox', { name: 'Quick add' }) as HTMLInputElement).value).toBe('');
});

it('a malformed or outdated captured context cannot fall back to unscoped creation', async () => {
  show('/a/notes/new/note?source=invalid');
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'This selection is no longer available. Go back and choose again.');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

it('right-aligns stored and derived numeric table columns, including row parts', async () => {
  app = respec(spec => {
    spec.entities[0]!.fields.push(
      { key: 'count', label: 'Count', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'note', via: 'parent' } },
      { key: 'double', label: 'Double', type: 'computed', resultType: 'decimal', scale: 2, expression: { field: 'price' } },
    );
    spec.views![0]!.blocks[0] = { type: 'table', entity: 'note', leading: 'count', fields: ['price', 'double', 'done'] };
  });
  record.values.count = 3; record.values.double = '4.00';
  show(); await screen.findByRole('table');
  const headers = screen.getAllByRole('columnheader'), cells = screen.getAllByRole('cell');
  expect(headers.map(h => h.textContent)).toEqual(['Count', 'Name', 'Price', 'Double', 'Done']);
  expect(headers.map(h => h.classList.contains('numeric'))).toEqual([true, false, true, true, false]);
  expect(cells.map(c => c.classList.contains('numeric'))).toEqual([true, false, true, true, false]);
});

it.each(['list', 'board'] as const)('replaces a %s result with translated guidance when a derived query exceeds the bound', async type => {
  app = respec(spec => { spec.views![0]!.blocks[0] = type === 'board' ? { type, entity: 'note', groupBy: 'state' } : { type, entity: 'note' }; });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith('/blocks/query')
    ? Promise.reject(new ApiError('DERIVED_QUERY_LIMIT_EXCEEDED', 'Too many items', { label: 'Need water' })) : original(url, opts));
  show();
  expect((await screen.findByRole('alert')).textContent).toContain('Too many items to calculate “Need water”. Narrow the filter');
  expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
});

it('shows a stale-cursor message after a changed page and retries from the first page', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (!url.endsWith('/blocks/query')) return original(url, opts);
    const body = JSON.parse(String(opts?.body));
    if (body.cursor) throw new ApiError('INVALID_CURSOR', 'Reload to start again');
    return testBlock(app, body, records, 'me', 'page2');
  });
  show(); await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect((await screen.findByRole('alert')).textContent).toContain('The items or your access changed');
  expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('link', { name: 'Milk' })).toBeTruthy();
  expect(blockBodies().at(-1)?.cursor).toBeUndefined();
});

it('a list form saves a date-only dateTime', async () => {
  app = respec(spec => {
    spec.timezone = 'Europe/Budapest';
    const field = spec.entities[0]!.fields.find(f => f.key === 'when');
    if (field?.type === 'dateTime') field.time = 'optional';
  });
  show('/a/notes/new/note');
  await userEvent.type(await screen.findByLabelText('Name', { exact: true }), 'All day task');
  fireEvent.change(screen.getByLabelText('When date'), { target: { value: '2026-03-29' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.mock.calls.some(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')).toBe(true));
  const sent = api.mock.calls.find(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')!;
  expect(JSON.parse(sent[1].body).items[0].values).toEqual({ name: 'All day task', when: '2026-03-29' });
});

it('calendar creation on an optional dateTime saves the chosen day without asking for a time', async () => {
  app = respec(spec => {
    spec.timezone = 'Europe/Budapest';
    const field = spec.entities[0]!.fields.find(f => f.key === 'when');
    if (field?.type === 'dateTime') { field.time = 'optional'; field.defaultNow = true; }
    spec.views = [{ key: 'cal', label: 'Calendar', blocks: [{ type: 'calendar', entity: 'note', dateField: 'when', create: true }] }];
  });
  show('/a/notes/new/note?day=when%3A2026-10-25');
  expect(await screen.findByLabelText('When date')).toHaveProperty('value', '2026-10-25');
  expect(screen.getByLabelText('When time (Europe/Budapest)')).toHaveProperty('value', '');
  await userEvent.type(screen.getByLabelText('Name', { exact: true }), 'All day');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.mock.calls.some(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')).toBe(true));
  const sent = api.mock.calls.find(([url, opts]) => url === '/api/apps/app/records' && opts?.method === 'POST')!;
  expect(JSON.parse(sent[1].body).items[0].values).toEqual({ when: '2026-10-25', name: 'All day' });
});

it('keeps calendar drafts scoped to the chosen day and restores the prefill on discard', async () => {
  const first = show('/a/notes/new/note?day=when%3A2026-10-25');
  fireEvent.change(await screen.findByLabelText('When date'), { target: { value: '2026-10-26' } });
  await userEvent.type(screen.getByLabelText('Name', { exact: true }), 'Dentist');
  first.unmount();

  const second = show('/a/notes/new/note?day=when%3A2026-10-27');
  expect(await screen.findByLabelText('When date')).toHaveProperty('value', '2026-10-27');
  expect(screen.getByLabelText('Name', { exact: true })).toHaveProperty('value', '');
  expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull();
  second.unmount();

  show('/a/notes/new/note?day=when%3A2026-10-25');
  expect(await screen.findByLabelText('When date')).toHaveProperty('value', '2026-10-26');
  expect(screen.getByLabelText('Name', { exact: true })).toHaveProperty('value', 'Dentist');
  await userEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  expect(screen.getByLabelText('When date')).toHaveProperty('value', '2026-10-25');
  expect(screen.getByLabelText('When time (UTC)')).toHaveProperty('value', '09:00');
  expect(screen.getByLabelText('Name', { exact: true })).toHaveProperty('value', '');
});

it.each([false, true])('a recurring check sends its displayed date, announces the move and restores with Undo (filtered removal: %s)', async removed => {
  app = respec(spec => {
    spec.entities[0]!.completedBy = 'done';
    spec.entities[0]!.fields.push({ key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'day' });
    if (removed) (spec.views![0]!.blocks[0] as any).filter = { field: 'day', op: 'eq', value: '2090-01-31' };
  });
  record = { ...record, values: { ...record.values, day: '2090-01-31', recurrence: { every: 1, unit: 'day', basis: 'due', anchor: '2090-01-31' } } }; records = [record];
  const before = structuredClone(record), original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (opts?.method === 'PATCH') { record = { ...record, values: { ...record.values, day: '2090-02-01', done: false } }; records = removed ? [] : [record]; return { ...record, undo: { revision: 2, specSeq: 1 }, recurrence: { field: 'day', previousDate: '2090-01-31', nextDate: '2090-02-01' } }; }
    if (url.endsWith('/undo')) { record = before; records = [record]; return record; }
    return original(url, opts);
  });
  show(); await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Milk' }));
  await screen.findByRole('button', { name: 'Undo' });
  expect(api.mock.calls.find(([, opts]) => opts?.method === 'PATCH')?.[1].body).toBe(JSON.stringify({ values: { done: true }, ifValues: { done: false, day: '2090-01-31' } }));
  expect(screen.getByTestId('announcer').textContent).toBe('Moved to Feb 1, 2090');
  if (removed) expect(screen.queryByRole('link', { name: 'Milk' })).toBeNull();
  else expect(screen.getByRole('checkbox', { name: 'Done: Milk' }).getAttribute('aria-checked')).toBe('false');
  await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('link', { name: 'Milk' })).toBeTruthy();
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1/undo', expect.objectContaining({ body: JSON.stringify({ revision: 2, specSeq: 1 }) }));
});

it('the recurring edit form sends the linked date even when only completion was edited', async () => {
  app = respec(spec => { spec.entities[0]!.completedBy = 'done'; spec.entities[0]!.fields.push({ key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'day' }); });
  record.values.day = '2090-01-31'; record.values.recurrence = { every: 1, unit: 'day', basis: 'due', anchor: '2090-01-31' };
  show('/a/notes/r/r1?edit=1');
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Done' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/apps/app/records/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { done: true }, ifValues: { done: false, day: '2090-01-31' } }) })));
});
