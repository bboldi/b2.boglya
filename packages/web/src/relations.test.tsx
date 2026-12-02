import { TestRouter } from './test-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppSpec } from '@boglya/app-spec';
import { AppRoutes } from './router';
import { setLocale } from './i18n';
import type { App, RecordOut } from './runtime';
import { parseDraft, sameValue } from './fields/parse';
import { testApp, testBlock, testRecord as rec } from './test-app';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
vi.mock('./auth', () => ({ authClient: {} }));
class Events extends EventTarget { static current: Events; close = vi.fn(); constructor() { super(); Events.current = this; } }
let app: App, habit: RecordOut, log: RecordOut;
const habits = (): AppSpec => ({ dslVersion: '2', name: 'Habits', entities: [
  { key: 'habit', label: 'Habit', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
  { key: 'log', label: 'Log', titleField: 'entry', fields: [{ key: 'entry', label: 'Entry', type: 'text', default: 'Done' }, { key: 'habit', label: 'Habit', type: 'relation', target: 'habit' }] },
], views: [{ key: 'logs', label: 'Logs', blocks: [{ type: 'table', entity: 'log', fields: ['habit'], refine: false }] }] });
const make = (change: (spec: AppSpec) => void = () => {}, role: App['role'] = 'owner') => { const spec = habits(); change(spec); return testApp(spec, { slug: 'habits', role }); };
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal('EventSource', Events); setLocale('en');
  app = make();
  habit = rec('r_aaaaaaaaaaaaaaaa', 'habit', { name: 'Run' }); log = rec('r_bbbbbbbbbbbbbbbb', 'log', { entry: 'Morning run', habit: { id: habit.id, title: 'Run' } });
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url === '/api/me') return { personId: 'me', name: 'Ada', locale: 'en' };
    if (url === '/api/apps') return [app];
    if (url === '/api/apps/app?expand=true') return app;
    if (url.endsWith('/blocks/query')) return testBlock(app, JSON.parse(String(opts?.body)), [log]);
    if (url.endsWith('/detail')) return { seq: 1, fields: {} };
    if (url.endsWith('/query')) return { records: JSON.parse(String(opts?.body)).entity === 'habit' ? [habit] : [log], nextCursor: null };
    if (url.endsWith(`/${habit.id}`)) return habit;
    if (opts?.method === 'POST') return [log];
    return log;
  });
});
function show(path = '/a/habits') {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { queries, ...render(<QueryClientProvider client={queries}><TestRouter initialEntries={[path]}><AppRoutes /></TestRouter></QueryClientProvider>) };
}
const writes = () => api.mock.calls.filter(([, opts]) => opts?.method === 'PATCH' || (opts?.method === 'POST' && !String(opts?.body).includes('cursor') && !String(opts?.body).includes('sort') && String(opts?.body).includes('items')));
const edit = async () => { show(`/a/habits/r/${log.id}`); await userEvent.click(await screen.findByRole('button', { name: 'Edit' })); };
it('compares Relation ids and parses resolved values as input ids', () => {
  const field = app.spec.entities[1]!.fields[1]!;
  expect(parseDraft(field, { id: habit.id, title: 'Run' })).toEqual({ ok: true, value: habit.id });
  expect(sameValue(habit.id, { id: habit.id, title: 'New title' })).toBe(true);
});
it('links a Relation in a row to its target, separately from the row\'s own Record, and renders a hidden one without an id', async () => {
  show(); const target = await screen.findByRole('link', { name: 'Run' });
  expect(target.getAttribute('href')).toBe(`/a/habits/r/${habit.id}?from=logs`); expect(target.parentElement?.closest('a')).toBeNull();
  expect(screen.getByRole('link', { name: 'Morning run' }).getAttribute('href')).toBe(`/a/habits/r/${log.id}?from=logs`);
  log = { ...log, values: { entry: 'Morning run', habit: { hidden: true } } };
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{}' })));
  expect(await screen.findByText('Hidden item')).toBeDefined(); expect(screen.queryByRole('link', { name: 'Run' })).toBeNull();
});
it('paginates target options, keeps the current target outside the loaded page, and saves its id', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => {
    const body = JSON.parse(String(opts?.body ?? '{}'));
    if (url.endsWith('/query') && body.entity === 'habit') return Promise.resolve(body.cursor ? { records: [rec('r_cccccccccccccccc', 'habit', { name: 'Swim' })], nextCursor: null } : { records: [rec('r_dddddddddddddddd', 'habit', { name: 'Bike' })], nextCursor: 'next' });
    return original(url, opts);
  });
  await edit();
  expect((screen.getByLabelText('Habit') as HTMLSelectElement).value).toBe(habit.id);
  expect(await screen.findByRole('option', { name: 'Bike' })).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await userEvent.selectOptions(screen.getByLabelText('Habit'), await screen.findByRole('option', { name: 'Swim' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes()[0]?.[1]?.body).toBe(JSON.stringify({ values: { habit: 'r_cccccccccccccccc' }, ifValues: { habit: habit.id } })));
  expect(api.mock.calls.some(([, opts]) => JSON.parse(String(opts?.body ?? '{}')).sort?.[0]?.field === 'name')).toBe(true);
  expect(api.mock.calls.filter(([url]) => url.endsWith('/query')).every(([, opts]) => JSON.parse(String(opts?.body)).fields?.length === 0)).toBe(true);
});
it('preserves an untouched hidden Relation when the Record is edited', async () => {
  log.values.habit = { hidden: true }; await edit();
  expect(await screen.findByRole('option', { name: 'Hidden item' })).toBeDefined();
  await userEvent.type(screen.getByLabelText('Entry'), ' changed');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByLabelText('Habit')).toBeNull());
  expect(writes()).toHaveLength(1);
  expect(writes().every(([, opts]) => !Object.hasOwn(JSON.parse(opts.body).values, 'habit'))).toBe(true);
});
it('explicit Clear on an empty optional Relation writes null', async () => {
  delete log.values.habit; await edit();
  await userEvent.click(screen.getByRole('button', { name: 'Clear Habit' })); await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes()[0]?.[1]?.body).toBe(JSON.stringify({ values: { habit: null }, ifValues: { habit: null } })));
});
it('disables Clear on a required Relation', async () => {
  app = make(spec => { spec.entities[1]!.fields[1]!.required = true; }); await edit();
  expect((screen.getByRole('button', { name: 'Clear Habit' }) as HTMLButtonElement).disabled).toBe(true);
});
it('queries newest related Records, paginates, and opens a validated fixed prefill sent on create', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => {
    const body = JSON.parse(String(opts?.body ?? '{}'));
    if (url.endsWith('/records/query') && body.filter) return Promise.resolve(body.cursor ? { records: [rec('r_cccccccccccccccc', 'log', { entry: 'Evening run' })], nextCursor: null } : { records: [log], nextCursor: 'next' });
    return original(url, opts);
  });
  show(`/a/habits/r/${habit.id}`); const section = await screen.findByRole('region', { name: 'Log — Habit' });
  expect(await within(section).findByRole('link', { name: 'Morning run' })).toBeDefined();
  await userEvent.click(within(section).getByRole('button', { name: 'Load more' }));
  expect(await within(section).findByRole('link', { name: 'Evening run' })).toBeDefined();
  expect(api.mock.calls.some(([, opts]) => { const b = JSON.parse(String(opts?.body ?? '{}')); return b.filter?.field === 'habit' && b.filter?.value === habit.id && b.sort?.[0]?.field === '$createdAt' && b.sort[0].direction === 'desc'; })).toBe(true);
  await userEvent.click(within(section).getByRole('link', { name: 'Add Log' }));
  expect(await screen.findByText('Run', { selector: 'output' })).toBeDefined(); expect(screen.queryByRole('combobox', { name: 'Habit' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes().some(([, opts]) => JSON.parse(opts.body).items?.[0]?.values.habit === habit.id)).toBe(true));
  // A Record added to another one returns to that Record.
  expect(await screen.findByRole('heading', { name: 'Run' })).toBeDefined();
});
it('shows up to three Fields of each related Record in Field order: a Relation as a link, never long text or the Relation back', async () => {
  app = make(spec => { spec.entities.push({ key: 'set', label: 'Set', titleField: 'name', fields: [
    { key: 'name', label: 'Set name', type: 'text' }, { key: 'back', label: 'Parent', type: 'relation', target: 'habit' }, { key: 'notes', label: 'Notes', type: 'longText' },
    { key: 'target', label: 'Exercise', type: 'relation', target: 'habit' }, { key: 'quantity', label: 'Quantity', type: 'number' },
    { key: 'state', label: 'State', type: 'choice', options: [{ key: 'ready', label: 'Ready', color: 'green' }] }, { key: 'extra', label: 'Extra', type: 'text' },
  ] }); });
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.endsWith('/records/query') && JSON.parse(String(opts?.body)).entity === 'set') return { records: [rec('r_eeeeeeeeeeeeeeee', 'set', { name: 'First set', target: { id: 'r_ffffffffffffffff', title: 'Squat' }, quantity: 5, state: 'ready', notes: 'Omitted', extra: 'Fourth' })], nextCursor: null };
    return original(url, opts);
  });
  show(`/a/habits/r/${habit.id}`);
  const region = await screen.findByRole('region', { name: 'Set — Parent' });
  expect(await within(region).findByRole('link', { name: 'First set' })).toBeDefined();
  expect(within(region).getByRole('link', { name: 'Squat' })).toBeDefined();
  expect(within(region).getByText('Quantity:')).toBeDefined(); expect(within(region).getByText('5')).toBeDefined();
  for (const absent of ['Omitted', 'Parent:', 'Ready', 'Fourth']) expect(within(region).queryByText(absent)).toBeNull();
  // The other Relation of the same Entity to this Record has its own section.
  expect(screen.getByRole('region', { name: 'Set — Exercise' })).toBeDefined();
});
it.each(['entry:r_aaaaaaaaaaaaaaaa', 'habit:r_bbbbbbbbbbbbbbbb', 'habit:bad/id'])('rejects invalid prefill %s and blocks creation', async prefill => {
  show(`/a/habits/new/log?prefill=${encodeURIComponent(prefill)}`);
  expect(await screen.findByText('This selection is no longer available. Open a new form to choose again.')).toBeDefined();
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true); expect(writes()).toHaveLength(0);
});
it('keeps explicit Clear intent when the target is trashed while the Record is edited', async () => {
  await edit();
  await userEvent.click(screen.getByRole('button', { name: 'Clear Habit' }));
  log = { ...log, values: { entry: 'Morning run' } };
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{}' })));
  await waitFor(() => expect(api.mock.calls.filter(([url]) => String(url).endsWith(`/records/${log.id}`)).length).toBeGreaterThan(1));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes()[0]?.[1]?.body).toBe(JSON.stringify({ values: { habit: null }, ifValues: { habit: null } })));
});
it('discards cached target labels after access loss while the Record is edited', async () => {
  app = make(undefined, 'editor');
  const original = api.getMockImplementation()!;
  let hidden = false;
  api.mockImplementation((url: string, opts?: RequestInit) => {
    if (hidden && url.endsWith('/query') && JSON.parse(String(opts?.body)).entity === 'habit') return Promise.resolve({ records: [], nextCursor: null });
    return original(url, opts);
  });
  await edit();
  // Touch the current option too: it must not become a persistent private-title cache in the form draft.
  await userEvent.selectOptions(screen.getByLabelText('Habit'), await screen.findByRole('option', { name: 'Run' }));
  hidden = true; log = { ...log, values: { entry: 'Morning run', habit: { hidden: true } } };
  act(() => Events.current.dispatchEvent(new MessageEvent('record', { data: '{}' })));
  expect(await screen.findByRole('option', { name: 'Hidden item' })).toBeDefined();
  expect(screen.queryByRole('option', { name: 'Run' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByLabelText('Habit')).toBeNull());
  expect(writes().every(([, opts]) => !Object.hasOwn(JSON.parse(opts.body).values, 'habit'))).toBe(true);
});
it('invalidates a fixed prefill if its target becomes inaccessible before Save', async () => {
  app = make(undefined, 'editor'); show(`/a/habits/new/log?prefill=habit:${habit.id}`);
  await screen.findByText('Run', { selector: 'output' });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith(`/${habit.id}`) ? Promise.reject({ code: 'NOT_FOUND' }) : original(url, opts));
  act(() => Events.current.dispatchEvent(new Event('record')));
  await screen.findByText('This selection is no longer available. Open a new form to choose again.');
  expect(screen.queryByText('Run', { selector: 'output' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
});
it('does not keep old picker labels while an authorization refresh is still pending', async () => {
  await edit();
  await screen.findByRole('option', { name: 'Run' });
  const original = api.getMockImplementation()!;
  api.mockImplementation((url: string, opts?: RequestInit) => url.endsWith('/query') && JSON.parse(String(opts?.body)).entity === 'habit' ? new Promise(() => {}) : original(url, opts));
  log = { ...log, values: { entry: 'Morning run', habit: { hidden: true } } };
  act(() => Events.current.dispatchEvent(new Event('record')));
  await screen.findByRole('option', { name: 'Hidden item' });
  expect(screen.queryByRole('option', { name: 'Run' })).toBeNull();
});
it('adding the target of a Relation from a form returns to that form', async () => {
  show('/a/habits/new/log');
  await userEvent.clear(await screen.findByLabelText('Entry')); await userEvent.type(screen.getByLabelText('Entry'), 'Evening');
  await userEvent.click(screen.getByRole('link', { name: 'Add Habit' }));
  await userEvent.type(await screen.findByLabelText('Name'), 'Swim');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { name: 'New Log' })).toBeDefined();
  expect(await screen.findByLabelText('Entry')).toHaveProperty('value', 'Evening');
});
