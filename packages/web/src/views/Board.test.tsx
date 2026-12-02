import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import type { BoardBlock } from '@boglya/app-spec/types';
import { TestRouter } from '../test-router';
import { AnnouncerProvider } from '../announce';
import { RuntimeContext, type App, type RecordOut } from '../runtime';
import { setLocale } from '../i18n';
import { testApp, testBlock, testRecord } from '../test-app';
import { DataBlockView } from './DataBlock';
import type { BlockOut } from './model';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
let app: App, records: RecordOut[], phone: boolean;
const listeners = new Set<() => void>();
const bodies = () => api.mock.calls.filter(([url]) => String(url).endsWith('/blocks/query')).map(([, options]) => JSON.parse(String(options.body)));
const resolve = vi.fn(), select = vi.fn();
const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'State column' });
const cards = () => document.querySelectorAll('.board-cards > li');
const resize = (narrow: boolean) => act(() => { phone = narrow; for (const listener of listeners) listener(); });
beforeEach(() => {
  vi.clearAllMocks(); listeners.clear(); phone = true; setLocale('en');
  vi.stubGlobal('matchMedia', vi.fn(() => ({ get matches() { return phone; },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  })));
  app = testApp({ dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text', required: true },
    { key: 'state', label: 'State', type: 'choice', options: [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing' }, { key: 'done', label: 'Done' }] },
    { key: 'amount', label: 'Amount', type: 'number' },
  ] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [{ type: 'board', entity: 'task', groupBy: 'state', sum: 'amount', create: true }] }] });
  records = [
    ...Array.from({ length: 61 }, (_, i) => testRecord(`todo${i}`, 'task', { title: `To do ${i}`, state: 'todo', amount: 1 })),
    ...Array.from({ length: 53 }, (_, i) => testRecord(`doing${i}`, 'task', { title: `Doing ${i}`, state: 'doing', amount: 2 })),
    testRecord('empty', 'task', { title: 'Missing state' }), testRecord('old', 'task', { title: 'Removed option', state: { removedOption: 'Old option' } }),
  ];
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/blocks/query')) throw new Error(`Unexpected request: ${url}`);
    const body = JSON.parse(String(options?.body)), field = app.expanded.spec.entities[0]!.fields.find(field => field.key === 'state');
    if (field?.type !== 'choice') throw new Error('Missing choice Field');
    const keyOf = (record: RecordOut) => field.options.find(option => option.key === record.values.state)?.key ?? null;
    const matches = records.filter(record => body.board === undefined || keyOf(record) === body.board.column);
    const offset = Number(body.cursor ?? 0), page = matches.slice(offset, offset + 50);
    const out = testBlock(app, body, page, 'me', offset + 50 < matches.length ? String(offset + 50) : null);
    out.board = { groups: [...field.options.map(option => option.key), null].flatMap(key => {
      const group = records.filter(record => keyOf(record) === key);
      return group.length ? [{ key, label: key ?? '', records: group.length, value: group.reduce((sum, record) => sum + Number(record.values.amount ?? 0), 0) }] : [];
    }) };
    return out;
  });
});
afterEach(() => vi.unstubAllGlobals());

function show(personId = 'me', currentApp = app) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let update!: (nextApp: App, person: string) => void;
  function Subject() {
    const [{ app: nextApp, person }, setCurrent] = useState({ app: currentApp, person: personId });
    update = (app, person) => setCurrent({ app, person });
    const view = nextApp.expanded.spec.views![0]!, block = view.blocks[0] as BoardBlock;
    return <RuntimeContext.Provider value={{ app: nextApp, personId: person }}>
      <DataBlockView view={view} block={block} path="/blocks/0" values={{}} fab onResolved={resolve} onSelect={select} />
    </RuntimeContext.Provider>;
  }
  const rendered = render(<QueryClientProvider client={queries}><TestRouter initialEntries={['/a/app/v/tasks']}><AnnouncerProvider><Subject /></AnnouncerProvider></TestRouter></QueryClientProvider>);
  return { ...rendered, queries, update: (nextApp: App, person = personId) => act(() => update(nextApp, person)) };
}

it('requests only the selected phone column, with global counts and sums, and pages a late column directly', async () => {
  show(); await screen.findByRole('link', { name: 'To do 0' });
  expect(bodies()[0]).toMatchObject({ board: { column: 'todo' } });
  expect(within(picker()).getAllByRole('option').map(option => option.textContent)).toEqual(['To do (61)', 'Doing (53)', 'Done (0)', 'Not set (2)']);
  expect(document.querySelectorAll('.board-column')).toHaveLength(1); expect(cards()).toHaveLength(50);
  expect(document.querySelector('.board-sum')?.textContent).toBe('61');
  await userEvent.selectOptions(picker(), 'doing');
  await screen.findByRole('link', { name: 'Doing 0' });
  expect(document.activeElement).toBe(picker());
  expect(screen.queryByRole('link', { name: 'To do 0' })).toBeNull();
  expect(bodies().at(-1)).toMatchObject({ board: { column: 'doing' } }); expect(bodies().at(-1).cursor).toBeUndefined();
  expect(document.querySelector('.board-sum')?.textContent).toBe('106');
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByRole('link', { name: 'Doing 52' });
  expect(cards()).toHaveLength(53); expect(bodies().at(-1)).toMatchObject({ board: { column: 'doing' }, cursor: '50' });
  expect(within(picker()).getByRole('option', { name: 'To do (61)' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Add Task' }).classList.contains('fab')).toBe(true);
});

it('renders missing and removed options in Not set, and retains empty selections across refresh and remount', async () => {
  const first = show(); await screen.findByRole('link', { name: 'To do 0' });
  await userEvent.selectOptions(picker(), '');
  await screen.findByRole('link', { name: 'Removed option' });
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'State: Removed option' }).value).toBe('');
  expect(cards()).toHaveLength(2); expect(bodies().at(-1).board).toEqual({ column: null });
  // Not set stays selectable when its last Record leaves, just like an empty declared column.
  records = records.filter(record => record.values.state === 'todo' || record.values.state === 'doing');
  await act(async () => { await first.queries.invalidateQueries({ queryKey: ['records'] }); });
  expect(picker().value).toBe(''); await waitFor(() => expect(within(picker()).getByRole('option', { name: 'Not set (0)' })).toBeDefined());
  expect(document.querySelectorAll('.board-column')).toHaveLength(1); expect(screen.getByText('Nothing here.')).toBeDefined();
  first.unmount(); const second = show();
  await screen.findByText('Nothing here.'); expect(picker().value).toBe(''); expect(bodies().at(-1).board).toEqual({ column: null });
  await userEvent.selectOptions(picker(), 'done'); await screen.findByText('Nothing here.');
  second.unmount(); show(); await screen.findByText('Nothing here.'); expect(picker().value).toBe('done');
});

it('uses all-column requests at wider widths and restarts paging on each responsive-mode switch', async () => {
  const rendered = show(); await screen.findByRole('link', { name: 'To do 0' });
  await userEvent.selectOptions(picker(), 'doing'); await screen.findByRole('link', { name: 'Doing 0' });
  await userEvent.click(screen.getByRole('button', { name: 'Load more' })); await screen.findByRole('link', { name: 'Doing 52' });
  resize(false); await screen.findByRole('link', { name: 'To do 0' });
  expect(screen.queryByRole('combobox', { name: 'State column' })).toBeNull();
  expect(bodies().at(-1).board).toBeUndefined(); expect(bodies().at(-1).cursor).toBeUndefined();
  expect(document.querySelectorAll('.board-column')).toHaveLength(4); expect(cards()).toHaveLength(50);
  resize(true); await screen.findByRole('link', { name: 'Doing 0' });
  expect(picker().value).toBe('doing'); expect(cards()).toHaveLength(50);
  expect(screen.queryByRole('link', { name: 'Doing 52' })).toBeNull();
  expect(bodies().at(-1)).toMatchObject({ board: { column: 'doing' } }); expect(bodies().at(-1).cursor).toBeUndefined();
  rendered.unmount(); expect(listeners.size).toBe(0);
});

it('cancels obsolete reads without displaying old cards or stealing selector focus', async () => {
  show(); await screen.findByRole('link', { name: 'To do 0' });
  const original = api.getMockImplementation()!;
  let finish!: (out: BlockOut) => void, signal: AbortSignal | undefined;
  api.mockImplementation((url: string, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    if (body.board?.column === 'doing') { signal = options?.signal ?? undefined; return new Promise<BlockOut>(resolve => { finish = resolve; }); }
    return original(url, options);
  });
  await userEvent.selectOptions(picker(), 'doing');
  expect(screen.queryByRole('link', { name: 'To do 0' })).toBeNull(); expect(document.activeElement).toBe(picker());
  await userEvent.selectOptions(picker(), 'done'); await screen.findByText('Nothing here.');
  expect(signal?.aborted).toBe(true);
  await act(async () => finish(testBlock(app, { view: 'tasks', block: '/blocks/0' }, [records[61]!])));
  expect(picker().value).toBe('done'); expect(cards()).toHaveLength(0);
  expect(screen.queryByRole('link', { name: 'Doing 0' })).toBeNull();
});

it('announces a moved card’s destination and lets Undo restore it to the selected column', async () => {
  records = [records[0]!];
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (options?.method === 'PATCH') { records[0] = { ...records[0]!, values: { ...records[0]!.values, state: 'doing' } }; return { ...records[0], undo: { revision: 1, specSeq: app.seq } }; }
    if (url.endsWith('/undo')) { records[0] = { ...records[0]!, values: { ...records[0]!.values, state: 'todo' } }; return records[0]; }
    return original(url, options);
  });
  show(); await screen.findByRole('link', { name: 'To do 0' });
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'State: To do 0' }), 'doing');
  await waitFor(() => expect(screen.getByTestId('announcer').textContent).toBe('To do 0 moved to Doing'));
  expect(cards()).toHaveLength(0); expect(picker().value).toBe('todo');
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/todo0', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ values: { state: 'doing' } }) }));
  await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByRole('link', { name: 'To do 0' }); expect(picker().value).toBe('todo');
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/todo0/undo', expect.objectContaining({ body: JSON.stringify({ revision: 1, specSeq: app.seq }) }));
});

it('keeps selection per person/App/View/Block and discards an obsolete option after an App Spec change', async () => {
  const first = show(); await screen.findByRole('link', { name: 'To do 0' });
  await userEvent.selectOptions(picker(), 'doing'); await screen.findByRole('link', { name: 'Doing 0' });
  first.unmount(); const other = show('someone'); await screen.findByRole('link', { name: 'To do 0' }); expect(picker().value).toBe('todo'); other.unmount();
  for (const kind of ['app', 'view', 'block'] as const) {
    const changed = structuredClone(app);
    if (kind === 'app') changed.appId = 'another';
    if (kind === 'view') changed.expanded.spec.views![0]!.id = 'v_other';
    if (kind === 'block') changed.expanded.spec.views![0]!.blocks.unshift({ type: 'heading', text: 'Before' });
    if (kind === 'block') {
      // A second Block uses a different JSON Pointer within the same View.
      const view = changed.expanded.spec.views![0]!;
      const mounted = render(<QueryClientProvider client={new QueryClient()}><TestRouter><RuntimeContext.Provider value={{ app: changed, personId: 'me' }}><DataBlockView view={view} block={view.blocks[1] as BoardBlock} path="/blocks/1" values={{}} fab={false} onResolved={resolve} onSelect={select} /></RuntimeContext.Provider></TestRouter></QueryClientProvider>);
      await waitFor(() => expect(bodies().at(-1)).toMatchObject({ block: '/blocks/1', board: { column: 'todo' } })); mounted.unmount();
    } else {
      const mounted = show('me', changed); await screen.findByRole('link', { name: 'To do 0' }); expect(picker().value).toBe('todo'); mounted.unmount();
    }
  }
  const mounted = show(); await screen.findByRole('link', { name: 'Doing 0' });
  app = structuredClone(app); app.seq++;
  for (const spec of [app.spec, app.expanded.spec]) {
    const field = spec.entities[0]!.fields.find(field => field.key === 'state');
    if (field?.type === 'choice') field.options = field.options.filter(option => option.key !== 'doing');
  }
  api.mockClear(); mounted.update(app);
  await screen.findByRole('link', { name: 'To do 0' }); expect(picker().value).toBe('todo');
  expect(bodies().every(body => body.board.column === 'todo')).toBe(true);
});

it('opens wide boards without a column restriction and translates the phone selector into Hungarian', async () => {
  phone = false; const wide = show(); await screen.findByRole('link', { name: 'To do 0' });
  expect(bodies()[0].board).toBeUndefined(); expect(document.querySelectorAll('.board-column')).toHaveLength(4); wide.unmount();
  setLocale('hu'); resize(true); show();
  expect(await screen.findByRole('combobox', { name: 'State oszlop' })).toBeDefined();
  await waitFor(() => expect(screen.getByRole('option', { name: 'Nincs megadva (2)' })).toBeDefined());
});

it('lets Viewers change the displayed column while keeping cards read-only', async () => {
  app.role = 'viewer'; show(); await screen.findByRole('link', { name: 'To do 0' });
  expect(screen.queryByRole('combobox', { name: 'State: To do 0' })).toBeNull();
  expect(document.querySelector('[draggable="true"]')).toBeNull();
  await userEvent.selectOptions(picker(), 'doing'); await screen.findByRole('link', { name: 'Doing 0' });
  expect(api.mock.calls.every(([, options]) => options.method === 'POST')).toBe(true);
});
