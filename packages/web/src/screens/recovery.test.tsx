import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TestRouter } from '../test-router';
import { RuntimeContext, type App } from '../runtime';
import { setLocale } from '../i18n';
import { AppHistory, HistoryList, RecordHistory, type HistoryEvent } from './History';
import { AppExport, AppImport } from './AppArchive';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
const spec = { dslVersion: '2', name: 'Tasks', entities: [{ id: 'e_123456', key: 'task', label: 'Task', fields: [] }] } as unknown as App['spec'];
const app: App = { appId: 'app', slug: 'tasks', name: 'Tasks', seq: 1, role: 'owner', spec, members: [{ personId: 'ada', name: 'Ada', role: 'owner' }], expanded: { spec, derived: [] } };
const event: HistoryEvent = { seq: 4, recordId: 'milk', title: 'Milk', entity: 'task', entityLabel: 'Task', kind: 'update', at: '2026-11-13T10:00:00Z',
  actor: { personId: 'ada', name: 'Ada', clientName: 'Helpful Agent' }, action: null, visibilityBefore: 'shared', visibilityAfter: 'shared',
  changes: [{ fieldId: 'f_amount', label: 'Amount', type: 'number', before: 1, after: 2, restorable: true }] };
beforeEach(() => { vi.clearAllMocks(); api.mockReset(); setLocale('en'); api.mockResolvedValue({ events: [event], nextCursor: null }); });
function show(node: React.ReactNode, role: App['role'] = 'owner') {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queries}><TestRouter><RuntimeContext.Provider value={{ app: { ...app, role }, personId: 'ada' }}>{node}</RuntimeContext.Provider></TestRouter></QueryClientProvider>);
  return queries;
}

it('loads Record History on demand, shows person via client and restores a selected value', async () => {
  show(<RecordHistory recordId="milk" />);
  expect(api).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('History'));
  expect(await screen.findByText('Ada via Helpful Agent')).toBeTruthy();
  expect(screen.getByText('1 → 2').textContent).toBe('1 → 2');
  await userEvent.click(screen.getByRole('button', { name: 'Restore this value: Amount (Before)' }));
  expect(api).toHaveBeenCalledWith('/api/apps/app/records/milk/history/restore', { method: 'POST', body: JSON.stringify({ seq: 4, fieldId: 'f_amount', side: 'before' }) });
});

it('shows no restore affordance without edit rights', async () => {
  api.mockResolvedValueOnce({ events: [{ ...event, changes: event.changes.map(c => ({ ...c, restorable: false })) }], nextCursor: null });
  show(<AppHistory />, 'editor'); await screen.findByText('Ada via Helpful Agent');
  expect(screen.queryByRole('button', { name: /Restore this value/ })).toBeNull();
});

it('shows a failed restore message and leaves the historical value available', async () => {
  const { ApiError } = await import('../api');
  api.mockImplementation(async (_url, init) => {
    if (init?.method === 'POST') throw new ApiError('VALIDATION_ERROR', 'Cannot restore this value: the Field no longer exists');
    return { events: [event], nextCursor: null };
  });
  show(<RecordHistory recordId="milk" />); await userEvent.click(screen.getByText('History'));
  await userEvent.click(await screen.findByRole('button', { name: 'Restore this value: Amount (Before)' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Field no longer exists');
  expect(screen.getByText('1 → 2')).toBeTruthy();
});

it('hides App History from Contributors and Viewers without making a request', () => {
  show(<AppHistory />, 'contributor'); expect(screen.getByRole('heading').textContent).toBe('This page could not be found.'); expect(api).not.toHaveBeenCalled();
});

it('never reuses another reader’s cached History while a fresh read is pending', async () => {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (personId: string) => <QueryClientProvider client={queries}><RuntimeContext.Provider value={{ app, personId }}><TestRouter><HistoryList recordId="milk" /></TestRouter></RuntimeContext.Provider></QueryClientProvider>;
  const rendered = render(view('ada')); await screen.findByText('Ada via Helpful Agent');
  let finish!: (value: unknown) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  rendered.rerender(view('ben'));
  expect(screen.queryByText('Ada via Helpful Agent')).toBeNull();
  await act(async () => finish({ events: [], nextCursor: null }));
  expect(await screen.findByText('No visible changes in this period.')).toBeTruthy();
});

it('filters App History by person, Entity and time, pages older events, and renders Hungarian wording', async () => {
  api.mockImplementation(async (url: string) => ({ events: [{ ...event, seq: url.includes('cursor=') ? 3 : 4, changes: [] }], nextCursor: url.includes('cursor=') ? null : 'older' }));
  show(<AppHistory />); await screen.findByText('Milk');
  await userEvent.selectOptions(screen.getByLabelText('Changed by'), 'ada');
  await userEvent.selectOptions(screen.getByLabelText('Kind of item'), 'task');
  await userEvent.click(await screen.findByRole('button', { name: 'Older changes' }));
  await waitFor(() => expect(api.mock.calls.some(([url]) => url.includes('personId=ada') && url.includes('entity=task') && url.includes('cursor=older'))).toBe(true));
  setLocale('hu'); expect(await screen.findAllByText('Ada, Helpful Agent használatával')).toHaveLength(2);
});

it('warns Owners about Private Records before offering an export download', () => {
  show(<AppExport app={app} />);
  expect(screen.getByText(/other people’s Private Records and history/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Download App archive' })).toBeTruthy();
});

it('hides export for non-Owners', () => {
  show(<AppExport app={{ ...app, role: 'editor' }} />); expect(screen.queryByRole('button')).toBeNull();
});

it('shows an export failure instead of downloading an error response as an archive', async () => {
  api.mockRejectedValue({ code: 'FORBIDDEN' }); show(<AppExport app={app} />);
  await userEvent.click(screen.getByRole('button', { name: 'Download App archive' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(api).toHaveBeenCalledWith('/api/apps/app/export');
});

it('imports a file as a new App and limits optional mapping to Assignees', async () => {
  const text = JSON.stringify({ boglyaArchive: 1, people: [{ id: 'old', name: 'Previous person' }] });
  const file = new File([text], 'tasks.boglya.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => text });
  api.mockImplementation(async (url: string) => url === '/api/circle/people' ? [{ personId: 'ada', name: 'Ada' }] : { slug: 'imported' });
  show(<AppImport />); await userEvent.click(screen.getByText('Import App', { selector: 'summary' }));
  await userEvent.upload(screen.getByLabelText('App archive file'), file);
  await userEvent.click(await screen.findByText('Map Assignees (optional)'));
  await userEvent.selectOptions(screen.getByLabelText('Previous person'), 'ada');
  await userEvent.click(screen.getByRole('button', { name: 'Import App' }));
  expect((await screen.findByRole('link', { name: 'Open imported App' })).getAttribute('href')).toBe('/a/imported/');
  expect(api).toHaveBeenCalledWith(`/api/apps/import?assignees=${encodeURIComponent(JSON.stringify({ old: 'ada' }))}`, { method: 'POST', body: text });
});

it('rejects an oversized archive before reading or sending it', async () => {
  const file = new File(['{}'], 'large.json', { type: 'application/json' }); Object.defineProperty(file, 'size', { value: 21 * 1024 * 1024 });
  show(<AppImport />); await userEvent.click(screen.getByText('Import App', { selector: 'summary' }));
  await userEvent.upload(screen.getByLabelText('App archive file'), file);
  expect((await screen.findByRole('alert')).textContent).toContain('at most 20 MiB'); expect(api).not.toHaveBeenCalled();
});

it('History displays all-day dateTime changes as a date without a time', async () => {
  api.mockResolvedValue({ events: [{ ...event, changes: [{ fieldId: 'f_at', label: 'At', type: 'dateTime', before: '2026-10-25', after: '2026-10-25T10:30:00Z', restorable: true }] }], nextCursor: null });
  show(<AppHistory />);
  await screen.findByText('Ada via Helpful Agent');
  expect(screen.getByText('Oct 25, 2026 → Oct 25, 2026, 10:30 AM')).toBeTruthy();
});
