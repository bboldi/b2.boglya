import { useState } from 'react';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, it, expect, vi } from 'vitest';
import { useLocation } from 'react-router';
import { DraftProvider } from '../navigation';
import { TestRouter } from '../test-router';
import { testApp, testBlock, testRecord } from '../test-app';
import { RuntimeContext } from '../runtime';
import { clearDrafts } from '../drafts';
import { setLocale } from '../i18n';
import { ViewScreen } from './View';
import { RecordForm } from '../screens/RecordForm';
import { primaryCreate, type CreateSource } from './creation';
import { quickAddField } from './QuickAdd';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const a = 'r_aaaaaaaaaaaaaaaa', b = 'r_bbbbbbbbbbbbbbbb';
const app = testApp({ dslVersion: '2', name: 'Party', entities: [
  { key: 'event', label: 'Event', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
  { key: 'guest', label: 'Guest', titleField: 'name', form: { fields: ['name'] }, fields: [
    { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'event', label: 'Event', type: 'relation', target: 'event', required: true },
    { key: 'rsvp', label: 'RSVP', type: 'choice', options: [{ key: 'yes', label: 'Coming' }] },
  ] },
], views: [{ key: 'party', label: 'Party', variables: [{ name: 'event', type: 'record', entity: 'event', selectFirst: true }], blocks: [
  { type: 'list', entity: 'event', select: 'event', create: true },
  { type: 'list', entity: 'guest', create: { values: { event: { var: 'view.event' } }, label: 'Add guest' }, quickAdd: true, supporting: ['rsvp'] },
] }] });
const view = app.expanded.spec.views![0]!;
const source = (event: string | null): CreateSource => ({ view: 'party', block: '/blocks/1', seq: 1, variables: { event } });
const context = (id: string) => ({ values: { event: id }, relations: [{ field: 'event', id, title: id === a ? "Anna's birthday" : "Bob's birthday" }], missing: [], writable: true });
let empty: boolean;
beforeEach(() => {
  setLocale('en'); clearDrafts(); empty = false; api.mockReset();
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url === '/api/me') return { personId: 'me', name: 'Me', locale: 'en' };
    if (url.endsWith('/blocks/query')) {
      const body = JSON.parse(String(opts?.body)), selected = Object.hasOwn(body.variables ?? {}, 'event') ? body.variables.event || null : empty ? null : a;
      const parents = [testRecord(a, 'event', { name: "Anna's birthday" }), testRecord(b, 'event', { name: "Bob's birthday" })];
      const out = testBlock(app, body, body.block === '/blocks/0' ? parents : selected ? [testRecord('r_cccccccccccccccc', 'guest', { name: 'Chris', rsvp: 'yes' })] : []);
      out.variables = { event: selected };
      if (body.block === '/blocks/1') {
        out.create = selected ? context(selected) : { values: {}, relations: [], missing: ['event'], writable: true };
        out.can.create = !!selected;
        if (out.rows?.[0]) { out.rows[0].labels = ['Low', 'Expired']; out.rows[0].emphasis = 'warning'; }
      }
      return out;
    }
    if (url.endsWith('/records/query')) return { records: [] };
    return [testRecord('r_dddddddddddddddd', 'guest', { name: 'New' })];
  });
});
function Location() { return <output data-testid="location">{useLocation().search}</output>; }
function mount(children = <ViewScreen view={view} />) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><DraftProvider><RuntimeContext.Provider value={{ app, personId: 'me' }}>{children}<Location /></RuntimeContext.Provider></DraftProvider></TestRouter></QueryClientProvider>);
}
it('shows the distinct nothing-selected state and hides dependent content and add controls in en and hu', async () => {
  empty = true;
  mount();
  expect(await screen.findByText('Choose Event to add: Guest')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Add guest' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText('Chris')).toBeNull();
  act(() => setLocale('hu'));
  expect(await screen.findByText('Új Guest hozzáadásához előbb válassz: Event.')).toBeTruthy();
});
it('pins selectFirst, has one primary FAB and a named secondary, and renders every emphasis reason', async () => {
  const { container } = mount();
  expect(await screen.findByRole('link', { name: 'Add guest' })).toBeTruthy();
  expect(container.querySelectorAll('.fab')).toHaveLength(1);
  expect(container.querySelector('.fab')?.textContent).toContain('Add Event');
  const link = screen.getByRole('link', { name: 'Add guest' }) as HTMLAnchorElement;
  expect(JSON.parse(new URL(link.href).searchParams.get('source')!)).toEqual(source(a));
  await waitFor(() => expect(screen.getByTestId('location').textContent).toContain(`event=${a}`));
  expect(screen.getByRole('button', { name: "Anna's birthday" }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('Low')).toBeTruthy(); expect(screen.getByText('Expired')).toBeTruthy();
  // The option describes itself. Its accessible Field label remains available.
  expect(container.querySelector('.record-meta-label')).toBeNull();
  expect(container.querySelector('.record-meta .sr-only')?.textContent).toBe('RSVP');
  await userEvent.click(screen.getByRole('button', { name: "Anna's birthday" }));
  expect(await screen.findByText('Choose Event to add: Guest')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Add guest' })).toBeNull();
});
it('quickAdd supplies the required Relation and keeps drafts in their own context when selection changes', async () => {
  mount();
  const input = await screen.findByRole('textbox');
  await userEvent.type(input, 'Anna guest');
  await userEvent.click(screen.getByRole('button', { name: "Bob's birthday" }));
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe(''));
  await userEvent.type(screen.getByRole('textbox'), 'Bob guest');
  await userEvent.click(screen.getByRole('button', { name: "Anna's birthday" }));
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Anna guest'));
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(api.mock.calls.some(([url, opts]) => url.endsWith('/records') && JSON.parse(opts.body).source?.variables.event === a)).toBe(true));
  const write = api.mock.calls.find(([url]) => url.endsWith('/records'))!;
  expect(JSON.parse(write[1].body)).toMatchObject({ source: source(a), items: [{ values: { name: 'Anna guest', event: a } }] });
});
it('binds full-form drafts to context, displays Adding to, and saves the opening selection', async () => {
  let select: (id: string) => void = () => {};
  function Host() {
    const [id, setId] = useState(a); select = setId;
    return <RecordForm key={id} app={app} entity={app.expanded.spec.entities[1]!} source={source(id)} creation={context(id)} onSaved={vi.fn()} />;
  }
  mount(<Host />);
  expect(screen.getByText("Adding to: Anna's birthday")).toBeTruthy();
  await userEvent.type(screen.getByLabelText('Name'), 'Anna draft');
  act(() => select(b));
  expect(screen.getByText("Adding to: Bob's birthday")).toBeTruthy();
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
  await userEvent.type(screen.getByLabelText('Name'), 'Bob draft');
  act(() => select(a));
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Anna draft');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.mock.calls.some(([url]) => url.endsWith('/records'))).toBe(true));
  expect(JSON.parse(api.mock.calls.find(([url]) => url.endsWith('/records'))![1].body)).toMatchObject({ source: source(a), items: [{ values: { name: 'Anna draft', event: a } }] });
});
it('first-action guidance comes from the Brief and disappears once visible data exists', async () => {
  app.brief = { mode: 'auto', answers: {} as never, activities: [{ text: 'Start by adding your first event', view: 'party', create: 'event' }] };
  mount();
  expect(await screen.findByText('What to do first')).toBeTruthy();
  expect(screen.getByText('Start by adding your first event')).toBeTruthy();
  cleanup();
  api.mockImplementation(async () => ({ records: [testRecord(a, 'event', { name: 'Real event' })] }));
  const { FirstAction } = await import('./FirstAction');
  mount(<FirstAction />);
  await waitFor(() => expect(api).toHaveBeenCalled());
  expect(screen.queryByText('What to do first')).toBeNull();
  delete app.brief;
});
it('chooses the primary by explicit declaration and lets primary:false stay secondary', () => {
  const changed = structuredClone(view);
  (changed.blocks[1] as any).create.primary = true;
  expect(primaryCreate(changed)).toBe('/blocks/1');
  (changed.blocks[1] as any).create.primary = false;
  expect(primaryCreate(changed)).toBe('/blocks/0');
  (changed.blocks[0] as any).create = false;
  expect(primaryCreate(changed)).toBeUndefined();
  expect(quickAddField(app.expanded.spec.entities[1]!)).toBeUndefined();
  expect(quickAddField(app.expanded.spec.entities[1]!, { event: a })?.key).toBe('name');
});

it('More details carries the exact parent snapshot and the quick-add draft', async () => {
  mount();
  await userEvent.type(await screen.findByRole('textbox'), 'Anna guest');
  await userEvent.click(screen.getByRole('button', { name: 'More details' }));
  const params = new URLSearchParams(screen.getByTestId('location').textContent!);
  expect(JSON.parse(params.get('source')!)).toEqual(source(a));
});
