import { TestRouter } from '../test-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { setLocale } from '../i18n';
import type { RecordOut } from '../runtime';
import { testApp, testRecord } from '../test-app';
import { RecordForm } from './RecordForm';
import { ApiError } from '../api';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const app = testApp({ dslVersion: '2', name: 'Shopping', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' }, { key: 'quantity', label: 'Quantity', type: 'number' }, { key: 'note', label: 'Note', type: 'text' },
] }] });
const entity = app.expanded.spec.entities[0]!;
const first = testRecord('r_aaaaaaaaaaaaaaaa', 'item', { name: 'Milk', quantity: 1, note: null });
let setRecord: (record: RecordOut) => void;
const saved = vi.fn();
function Host() {
  const queries = useQueryClient();
  setRecord = record => { queries.setQueryData(['record', first.id, app.appId], record); };
  const query = useQuery({ queryKey: ['record', first.id, app.appId], queryFn: (): Promise<RecordOut> => api(`/api/apps/${app.appId}/records/${first.id}`), initialData: first, staleTime: Infinity });
  return <RecordForm app={app} entity={entity} record={query.data} onSaved={saved} />;
}
beforeEach(() => {
  vi.clearAllMocks(); setLocale('en');
  api.mockImplementation(async (url: string) => url === '/api/me' ? { personId: 'me', name: 'Ada', locale: 'en' } : first);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><Host /></TestRouter></QueryClientProvider>);
});
const elsewhere = (values: Record<string, unknown>) => act(() => setRecord(testRecord(first.id, 'item', { ...first.values, ...values })));
const patches = () => api.mock.calls.filter(([, opts]) => opts?.method === 'PATCH').map(([, opts]) => JSON.parse(String(opts.body)));

it('asks before overwriting a Field changed elsewhere, and Keep mine saves the own value', async () => {
  await userEvent.clear(screen.getByLabelText('Quantity')); await userEvent.type(screen.getByLabelText('Quantity'), '7');
  elsewhere({ quantity: 3, note: 'Lidl' });
  const notice = await screen.findByRole('alert');
  expect((notice).textContent).toContain('Quantity was changed elsewhere to: 3');
  // Untouched Fields follow; the edited one keeps the person's text.
  expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('Lidl');
  expect((screen.getByLabelText('Quantity') as HTMLInputElement).value).toBe('7');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Choose which value to keep for each detail changed elsewhere.')).toBeTruthy();
  expect(patches()).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
  expect(screen.queryByText(/changed elsewhere/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(patches()).toEqual([{ values: { quantity: 7 }, ifValues: { quantity: 3 } }]);
});

it('Use theirs drops the own change, so Save writes nothing for that Field', async () => {
  await userEvent.clear(screen.getByLabelText('Quantity')); await userEvent.type(screen.getByLabelText('Quantity'), '7');
  elsewhere({ quantity: 3 });
  await userEvent.click(await screen.findByRole('button', { name: 'Use theirs' }));
  expect((screen.getByLabelText('Quantity') as HTMLInputElement).value).toBe('3');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(patches()).toEqual([]);
});

it('a Field edited back to where it started, or to the value set elsewhere, needs no choice', async () => {
  const quantity = screen.getByLabelText('Quantity'), name = screen.getByLabelText('Name');
  await userEvent.clear(quantity); await userEvent.type(quantity, '1');
  await userEvent.clear(name); await userEvent.type(name, 'Oat milk');
  elsewhere({ quantity: 4, name: 'Oat milk' });
  await waitFor(() => expect((quantity as HTMLInputElement).value).toBe('4'));
  expect(screen.queryByRole('alert')).toBeNull();
  // After the agreement nothing of the person's is unsaved in Name, so the next change elsewhere follows too.
  elsewhere({ quantity: 4, name: 'Soy milk' });
  await waitFor(() => expect((name as HTMLInputElement).value).toBe('Soy milk'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['Keep mine', 'Use theirs'])('refetches after a server CONFLICT and waits for %s before saving', async choice => {
  const remote = testRecord(first.id, 'item', { name: 'Milk', quantity: 3, note: 'Lidl' });
  api.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      if (patches().length === 1) throw new ApiError('CONFLICT', 'Changed', { currentValues: { quantity: 3 } });
      return { ...remote, undo: null };
    }
    return remote;
  });
  await userEvent.clear(screen.getByLabelText('Quantity')); await userEvent.type(screen.getByLabelText('Quantity'), '7');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByText(/Quantity was changed elsewhere to:/)).textContent).toContain('Quantity was changed elsewhere to: 3');
  expect(api).toHaveBeenCalledWith(`/api/apps/${app.appId}/records/${first.id}`);
  expect(patches()).toEqual([{ values: { quantity: 7 }, ifValues: { quantity: 1 } }]);
  expect(saved).not.toHaveBeenCalled();
  expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('Lidl');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(patches()).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: choice }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(patches()).toEqual(choice === 'Keep mine'
    ? [{ values: { quantity: 7 }, ifValues: { quantity: 1 } }, { values: { quantity: 7 }, ifValues: { quantity: 3 } }]
    : [{ values: { quantity: 7 }, ifValues: { quantity: 1 } }]);
});

it('sends null as the precondition for an empty starting value', async () => {
  await userEvent.type(screen.getByLabelText('Note'), 'A note');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(patches()).toEqual([{ values: { note: 'A note' }, ifValues: { note: null } }]);
});
