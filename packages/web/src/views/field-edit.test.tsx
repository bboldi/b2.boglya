import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DataBlock } from '@boglya/app-spec/types';
import { ApiError } from '../api';
import { AnnouncerProvider } from '../announce';
import { setLocale } from '../i18n';
import { RuntimeContext, type App, type RecordOut } from '../runtime';
import { testApp, testBlock, testRecord } from '../test-app';
import { TestRouter } from '../test-router';
import { DataBlockView } from './DataBlock';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const spec = (block: DataBlock) => testApp({ dslVersion: '2', name: 'Tasks', timezone: 'Europe/Budapest', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'estimate', label: 'Estimate', type: 'number' },
  { key: 'amount', label: 'Amount', type: 'decimal', scale: 2, currency: 'EUR' },
  { key: 'status', label: 'Status', type: 'choice', options: [{ key: 'open', label: 'Open' }, { key: 'done', label: 'Done' }] },
  { key: 'due', label: 'Due', type: 'date' }, { key: 'at', label: 'Appointment', type: 'dateTime', time: 'optional' },
] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [block] }] });
const first = () => testRecord('r_aaaaaaaaaaaaaaaa', 'task', { title: 'Milk', estimate: 2, amount: '1.20', status: 'open', due: '2026-11-15', at: '2026-03-29' });
let current: RecordOut, app: App, queries: QueryClient, hidden: string | undefined, removed: boolean, fail: unknown, leftOnSave: boolean;
const selected = vi.fn(), resolved = vi.fn();
beforeEach(() => {
  setLocale('en'); api.mockReset(); selected.mockReset(); resolved.mockReset();
  current = first(); hidden = undefined; removed = false; fail = undefined; leftOnSave = false;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.endsWith('/blocks/query')) {
      const out = testBlock(app, JSON.parse(String(opts?.body)), removed ? [] : [current]);
      if (hidden && out.rows?.[0]) out.rows[0].fields = { [hidden]: { visible: false, emphasis: 'neutral' } };
      return out;
    }
    if (url.endsWith('/undo')) { current = first(); removed = false; return {}; }
    if (opts?.method === 'PATCH') {
      if (fail) { const cause = fail; fail = undefined; throw cause; }
      const { values } = JSON.parse(String(opts.body));
      current = { ...current, values: { ...current.values, ...values } }; removed = leftOnSave;
      return { ...current, undo: { revision: 2, specSeq: 1 } };
    }
    return current;
  });
});
function mount(block: DataBlock, role: App['role'] = 'owner') {
  app = spec(block); app.role = role;
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = app.expanded.spec.views![0]!, expanded = view.blocks[0] as DataBlock;
  return render(<QueryClientProvider client={queries}><TestRouter initialEntries={['/a/app/v/tasks']}><AnnouncerProvider><RuntimeContext.Provider value={{ app, personId: 'me' }}><h2 tabIndex={-1} data-view-heading>Tasks</h2><DataBlockView view={view} block={expanded} path="/blocks/0" values={{}} fab={false} onResolved={resolved} onSelect={selected} /></RuntimeContext.Provider></AnnouncerProvider></TestRouter></QueryClientProvider>);
}
const patches = () => api.mock.calls.filter(([, opts]) => opts?.method === 'PATCH').map(([, opts]) => JSON.parse(String(opts.body)));
const open = async (field = 'Amount') => { const button = await screen.findByRole('button', { name: `Edit ${field}: Milk` }); await userEvent.click(button); return button; };
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const elsewhere = (value: unknown) => act(() => { current = { ...current, values: { ...current.values, amount: value } }; queries.setQueryData(['record', current.id, app.appId], current); });

it.each(['list', 'table', 'cards', 'board', 'calendar'] as const)('%s supports Field references in fields and every row part, including the title', async type => {
  mount({ type, entity: 'task', fields: [{ field: 'title', editable: true }, { field: 'amount', editable: true }], leading: { field: 'estimate', editable: true }, supporting: [{ field: 'due', editable: true }], trailing: { field: 'status', editable: true }, ...(type === 'board' && { groupBy: 'status' }), ...(type === 'calendar' && { dateField: 'at' }) } as DataBlock);
  for (const field of ['Title', 'Amount', 'Estimate', 'Due', 'Status']) {
    await open(field);
    expect(screen.getByRole('dialog', { name: `Edit ${field}` })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }
  expect(patches()).toEqual([]); expect(selected).not.toHaveBeenCalled();
});

it('authored strings remain read-only; only bare-table numeric and choice defaults gain editing', async () => {
  const rendered = mount({ type: 'table', entity: 'task', fields: ['amount', 'estimate', 'status'] });
  await screen.findByText('Open'); expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
  rendered.unmount();
  mount({ type: 'table', entity: 'task' });
  await screen.findByRole('button', { name: 'Edit Status: Milk' });
  expect(screen.queryByRole('button', { name: 'Edit Due: Milk' })).toBeNull();
});

it('empty card values offer Set, save exact decimals and clear without navigating or selecting', async () => {
  current.values.amount = null;
  mount({ type: 'cards', entity: 'task', fields: [{ field: 'amount', editable: true }], select: 'selected' });
  await userEvent.click(await screen.findByRole('button', { name: 'Set Amount' }));
  change('Amount', '9007199254740993,25'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([{ values: { amount: '9007199254740993.25' }, ifValues: { amount: null } }]);
  expect(selected).not.toHaveBeenCalled();
  await open(); await userEvent.click(screen.getByRole('button', { name: 'Clear Amount' })); await save();
  await screen.findByRole('button', { name: 'Set Amount' });
  expect(patches()[1]).toEqual({ values: { amount: null }, ifValues: { amount: '9007199254740993.25' } });
});

it.each(['viewer', 'hidden', 'private'] as const)('%s Records or references have no edit affordance', async reason => {
  if (reason === 'hidden') hidden = 'amount';
  if (reason === 'private') current = { ...current, visibility: 'private', createdBy: 'other' };
  mount({ type: 'list', entity: 'task', fields: [{ field: 'amount', editable: true }] }, reason === 'viewer' ? 'viewer' : 'owner');
  await screen.findByRole('link', { name: 'Milk' });
  expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
});

it('hidden title references retain navigation without offering title editing', async () => {
  hidden = 'title'; mount({ type: 'list', entity: 'task', fields: [{ field: 'title', editable: true }] });
  await screen.findByRole('link', { name: 'Milk' }); expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
});

it('edit buttons cannot start a board drag or select a Record, and Cancel restores focus', async () => {
  mount({ type: 'board', entity: 'task', groupBy: 'status', select: 'selected', fields: [{ field: 'title', editable: true }] });
  const button = await screen.findByRole('button', { name: 'Edit Title: Milk' }), dragged = vi.fn();
  expect(fireEvent.dragStart(button, { dataTransfer: { setData: dragged } })).toBe(false); expect(dragged).not.toHaveBeenCalled();
  await userEvent.click(button); change('Title', 'Oat milk');
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(button); expect(selected).not.toHaveBeenCalled(); expect(patches()).toEqual([]);
});

it('unchanged and equivalent decimal drafts write nothing', async () => {
  mount({ type: 'list', entity: 'task', fields: [{ field: 'amount', editable: true }] });
  await open(); await save(); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await open(); change('Amount', '1.2'); await save(); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([]);
});

it('retains the opened baseline and draft across refreshes, then Keep mine guards the resolved value', async () => {
  mount({ type: 'table', entity: 'task', fields: [{ field: 'amount', editable: true }] });
  await open(); change('Amount', '7.25'); elsewhere('3.00');
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('7.25');
  await screen.findByText(/Amount was changed elsewhere/); await save(); expect(patches()).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' })); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([{ values: { amount: '7.25' }, ifValues: { amount: '3.00' } }]);
});

it('a save-time conflict refetches without retrying; Use theirs sends no second mutation', async () => {
  mount({ type: 'list', entity: 'task', fields: [{ field: 'amount', editable: true }] });
  await open(); change('Amount', '7.25');
  current = { ...current, values: { ...current.values, amount: '4.00' } }; fail = new ApiError('CONFLICT', 'Changed', { fields: ['amount'] });
  await save(); await screen.findByText(/Amount was changed elsewhere/);
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('7.25'); expect(patches()).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Use theirs' })); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(patches()).toHaveLength(1);
});

it('renders grandfathering and assertion feedback, then saves with Undo and announces a Record leaving the View', async () => {
  current.flags.grandfathered = ['amount'];
  mount({ type: 'table', entity: 'task', fields: [{ field: 'amount', editable: true }], totals: { amount: 'sum' }, filter: { field: 'amount', op: 'lt', value: '5.00' } });
  const trigger = await open(); expect(screen.getByText(/no longer meets the current rules/i)).toBeTruthy();
  change('Amount', '8.00'); fail = new ApiError('VALIDATION_ERROR', 'Failed', { assertions: [{ fields: ['amount'], message: 'Amount must fit the budget' }] });
  await save(); expect(await screen.findByText('Amount must fit the budget')).toBeTruthy(); expect(screen.getByLabelText('Amount').getAttribute('aria-invalid')).toBe('true');
  leftOnSave = true; change('Amount', '7.00'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(trigger.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.querySelector('[data-view-heading]'));
  expect(screen.getByTestId('announcer').textContent).toBe('Milk no longer matches this view');
  await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByRole('button', { name: 'Edit Amount: Milk' });
  expect(api.mock.calls.some(([url]) => url.endsWith('/undo'))).toBe(true);
});

it('reuses optional dateTime editing, rejecting DST gaps and requiring the repeated-hour occurrence', async () => {
  mount({ type: 'list', entity: 'task', fields: [{ field: 'at', editable: true }] });
  await open('Appointment');
  expect((screen.getByLabelText('Appointment date') as HTMLInputElement).value).toBe('2026-03-29');
  change('Appointment time (Europe/Budapest)', '02:30'); await save(); expect(patches()).toEqual([]);
  expect(screen.getByText(/does not exist/)).toBeTruthy();
  change('Appointment date', '2026-10-25'); await save(); expect(patches()).toEqual([]);
  change('Which occurrence?', '2026-10-25T01:30:00.000Z'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([{ values: { at: '2026-10-25T01:30:00.000Z' }, ifValues: { at: '2026-03-29' } }]);
  await open('Appointment'); change('Appointment time (Europe/Budapest)', ''); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()[1]).toEqual({ values: { at: '2026-10-25' }, ifValues: { at: '2026-10-25T01:30:00.000Z' } });
});

it('offers English and Hungarian Set and edit labels', async () => {
  setLocale('hu'); current.values.amount = null;
  mount({ type: 'cards', entity: 'task', fields: [{ field: 'amount', editable: true }] });
  await userEvent.click(await screen.findByRole('button', { name: 'Amount megadása' }));
  expect(screen.getByRole('dialog', { name: 'Amount szerkesztése' })).toBeTruthy();
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mégse' })).toBeTruthy();
});

it('date edits guard the opened date and equivalent timed values send no mutation', async () => {
  current.values.at = '2026-03-29T08:30:00Z';
  mount({ type: 'list', entity: 'task', fields: [{ field: 'due', editable: true }, { field: 'at', editable: true }] });
  await open('Appointment'); change('Appointment time (Europe/Budapest)', '10:30'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(patches()).toEqual([]);
  await open('Due'); change('Due', '2026-11-16'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([{ values: { due: '2026-11-16' }, ifValues: { due: '2026-11-15' } }]);
});

it('a removed choice label keeps last-write-wins and replacing it still uses the shared write path', async () => {
  current.values.status = { removedOption: 'Old stage' };
  mount({ type: 'list', entity: 'task', fields: [{ field: 'status', editable: true }] });
  await open('Status'); change('Status', 'done'); await save();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches()).toEqual([{ values: { status: 'done' } }]);
});

it('a pending save blocks repeated submission and closing the Sheet', async () => {
  const original = api.getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  api.mockImplementation(async (url: string, opts?: RequestInit) => { if (opts?.method === 'PATCH') await pending; return original(url, opts); });
  mount({ type: 'list', entity: 'task', fields: [{ field: 'amount', editable: true }] });
  await open(); change('Amount', '2.00'); await save();
  expect(screen.getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Cancel' }).matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Close' }).matches(':disabled')).toBe(true);
  fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
  expect(patches()).toHaveLength(1);
  release(); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(patches()).toHaveLength(1);
});
