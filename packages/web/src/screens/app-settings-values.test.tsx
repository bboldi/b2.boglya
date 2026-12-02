import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TestRouter } from '../test-router';
import { testApp } from '../test-app';
import { RuntimeContext, type App } from '../runtime';
import { setLocale } from '../i18n';
import { AppSettingValues, MissingAppSettings } from './AppSettingValues';
import { AppSettings } from './AppSettings';
import { RecordForm } from './RecordForm';
import { ViewScreen } from '../views/View';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const fixture = () => testApp({ dslVersion: '2', name: 'Pocket money', settings: [
  { key: 'rate', label: 'Rate', type: 'decimal', scale: 2, currency: 'EUR', default: '1.25' },
  { key: 'currency', label: 'Currency', type: 'text', suggestions: ['EUR', 'HUF'] },
  { key: 'person', label: 'Treasurer', type: 'person', required: true },
  { key: 'enabled', label: 'Enabled', type: 'boolean' },
], entities: [{ key: 'entry', label: 'Entry', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text', default: { var: 'app.currency' }, suggestions: ['Milk', 'Bread'] },
  { key: 'amount', label: 'Amount', type: 'decimal', currency: { var: 'app.currency' }, default: { var: 'app.rate' } },
] }], views: [{ key: 'all', label: 'All', blocks: [
  { type: 'heading', text: 'Rate: {app.rate}' }, { type: 'section', label: '{app.person}', blocks: [{ type: 'text', text: '{{app.rate}} {app.currency} {app.enabled}' }] },
] }] }, { members: [{ personId: 'ada', name: 'Ada', role: 'owner' }], settings: { revision: 1, values: { rate: '1.25', currency: 'EUR', enabled: false } } });
let change: (app: App) => void;
function show(app = fixture(), screenName: 'values' | 'form' | 'view' | 'settings' | 'missing' = 'values') {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Host() {
    const [current, set] = useState(app); change = set;
    return <RuntimeContext.Provider value={{ app: current, personId: 'ada' }}>
      {screenName === 'values' ? <AppSettingValues app={current} /> : screenName === 'form' ? <RecordForm app={current} entity={current.expanded.spec.entities[0]!} onSaved={vi.fn()} /> : screenName === 'view' ? <ViewScreen view={current.expanded.spec.views![0]!} /> : screenName === 'settings' ? <AppSettings app={current} summary={current} /> : <MissingAppSettings app={current} />}
    </RuntimeContext.Provider>;
  }
  render(<QueryClientProvider client={queries}><TestRouter><Host /></TestRouter></QueryClientProvider>);
  return queries;
}
beforeEach(() => { vi.clearAllMocks(); setLocale('en'); api.mockImplementation(async (url: string) => url === '/api/me' ? { personId: 'ada', name: 'Ada', locale: 'en' } : url.endsWith('/notifications') ? { muted: false } : url === '/api/notifications/config' ? { publicKey: null } : {}); });
const patches = () => api.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body));

it('edits typed values, offers suggestions and warns about relabelling existing amounts', async () => {
  show();
  expect((screen.getByRole('combobox', { name: 'Currency' }) as HTMLInputElement).list!.options[1]!.value).toBe('HUF');
  expect(screen.getByText(/without converting them/).textContent).toContain('Entry: Amount');
  await userEvent.clear(screen.getByLabelText('Rate')); await userEvent.type(screen.getByLabelText('Rate'), '2,50');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patches()).toEqual([{ values: { rate: '2.50' }, baseRevision: 1, baseSeq: 1 }]));
});

it('follows untouched values, catches concurrent changes and keeps mine only after an explicit choice', async () => {
  const app = fixture(); show(app);
  await userEvent.clear(screen.getByLabelText('Rate')); await userEvent.type(screen.getByLabelText('Rate'), '7');
  act(() => change({ ...app, settings: { revision: 2, values: { rate: '3.00', currency: 'HUF' } } }));
  expect((screen.getByLabelText('Currency') as HTMLInputElement).value).toBe('HUF');
  expect((await screen.findByRole('alert')).textContent).toContain('Rate was changed elsewhere to: €3.00');
  await userEvent.click(screen.getByRole('button', { name: 'Save' })); expect(patches()).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patches()).toEqual([{ values: { rate: '7' }, baseRevision: 2, baseSeq: 1 }]));
});

it('Use theirs drops the edit and required Settings can be explicitly empty', async () => {
  const app = fixture(); show(app);
  await userEvent.type(screen.getByLabelText('Currency'), 'X');
  act(() => change({ ...app, settings: { revision: 2, values: { currency: 'HUF', rate: '1.25' } } }));
  await userEvent.click(await screen.findByRole('button', { name: 'Use theirs' }));
  await userEvent.selectOptions(screen.getByLabelText('Treasurer'), 'ada');
  await userEvent.selectOptions(screen.getByLabelText('Treasurer'), '');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(patches()).toEqual([]);
});

it.each(['contributor', 'viewer'] as const)('shows values read-only and no missing notice to a %s', role => {
  const app = { ...fixture(), role }; show(app);
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(screen.queryByLabelText('Currency')).toBeNull(); expect(screen.getByText('€1.25')).toBeTruthy();
  act(() => change({ ...app, settings: { revision: 2, values: { rate: '2.00' } } }));
  expect(screen.getByText('€2.00')).toBeTruthy();
});

it.each(['owner', 'editor', 'contributor', 'viewer'] as const)('shows missing required Settings only to editors (%s)', role => {
  show({ ...fixture(), role }, 'missing');
  expect(!!screen.queryByText('Missing in Settings: Treasurer')).toBe(role === 'owner' || role === 'editor');
});

it('Settings are above General, including in Hungarian', () => {
  setLocale('hu'); show(fixture(), 'settings');
  const headings = screen.getAllByText('Beállítások'); expect(headings.length).toBeGreaterThan(0);
  expect(screen.getByText('Általános')).toBeTruthy();
  expect(screen.getByLabelText('Currency').compareDocumentPosition(screen.getByText('Általános')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('offers app defaults and free-form text suggestions on creation; touched defaults become explicit values', async () => {
  show(fixture(), 'form');
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('EUR');
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('1.25');
  expect((screen.getByRole('combobox', { name: 'Name' }) as HTMLInputElement).list!.options[0]!.value).toBe('Milk');
  await userEvent.clear(screen.getByLabelText('Amount')); await userEvent.type(screen.getByLabelText('Amount'), '9');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.mock.calls.some(([, init]) => init?.method === 'POST' && JSON.parse(init.body).items[0].values.amount === '9')).toBe(true));
});

it('renders nested Block placeholders by reader language, escapes braces, updates live and treats values as plain text', async () => {
  const app = fixture(); setLocale('hu'); show(app, 'view');
  expect(screen.getByRole('heading', { name: 'Rate: 1,25 €' })).toBeTruthy();
  expect(screen.getByText('{app.rate} EUR Nem')).toBeTruthy();
  act(() => change({ ...app, settings: { revision: 2, values: { rate: '2.50', person: 'ada', currency: '<b>HUF</b>', enabled: true } } }));
  expect(screen.getByRole('heading', { name: 'Ada' })).toBeTruthy();
  expect(screen.getByText('{app.rate} <b>HUF</b> Igen').querySelector('b')).toBeNull();
});

it('a missing required Setting named constructor cannot inherit a value from the object prototype', () => {
  const app = fixture(); app.spec.settings!.push({ id: 's_constructor', key: 'constructor', label: 'Contact', type: 'text', required: true });
  show(app, 'missing'); expect(screen.getByText('Missing in Settings: Treasurer, Contact')).toBeTruthy();
});
