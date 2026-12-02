import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import type { AppSpec } from '@boglya/app-spec';
import { AppRoutes } from './router';
import { TestRouter } from './test-router';
import { testApp, testBlock, testRecord } from './test-app';
import { clearDrafts } from './drafts';
import { setLocale } from './i18n';
import type { App, RecordOut } from './runtime';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
vi.mock('./auth', () => ({ authClient: {} }));
class Events extends EventTarget { close = vi.fn(); }
const anna = 'r_aaaaaaaaaaaaaaaa', bob = 'r_bbbbbbbbbbbbbbbb', chris = 'r_cccccccccccccccc';
const period = { start: '2026-10-01', end: '2026-11-01' }, refinement = 'stage-planned.*name';
const spec = (): AppSpec => ({ dslVersion: '2', name: 'Parties', entities: [
  { key: 'event', label: 'Event', titleField: 'name', fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'planned', label: 'Planned' }] },
  ], actions: [{ key: 'inspect', label: 'Inspect', steps: [{ open: 'detail' }] }] },
  { key: 'guest', label: 'Guest', titleField: 'name', fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'event', label: 'Event', type: 'relation', target: 'event' },
    { key: 'host', label: 'Host', type: 'relation', target: 'event' },
  ] },
], views: [
  { key: 'home', label: 'Overview', blocks: [{ type: 'text', text: 'Overview of parties' }] },
  { key: 'party', label: 'Party', variables: [
    { name: 'event', type: 'record', entity: 'event', selectFirst: true },
    { name: 'period', label: 'Period', type: 'period', unit: 'month' },
  ], blocks: [
    { type: 'list', entity: 'event', select: 'event', refine: true, trailing: { control: 'button', on: { press: 'inspect' } } },
    { type: 'list', entity: 'guest', fields: ['event', 'host'], filter: { field: 'event', op: 'eq', value: { var: 'view.event' } } },
  ] },
] });
let app: App, parents: RecordOut[], guest: RecordOut, open: 'detail' | 'form';
beforeEach(() => {
  clearDrafts(); api.mockReset(); setLocale('en'); vi.stubGlobal('EventSource', Events);
  app = testApp(spec()); open = 'detail';
  parents = [testRecord(anna, 'event', { name: 'Anna party', stage: 'planned' }), testRecord(bob, 'event', { name: 'Bob party', stage: 'planned' })];
  guest = testRecord(chris, 'guest', { name: 'Chris', event: { id: bob, title: 'Bob party' }, host: { hidden: true } });
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url === '/api/me') return { personId: 'me', name: 'Me', locale: 'en' };
    if (url === '/api/apps') return [app];
    if (url === '/api/apps/app?expand=true') return app;
    const body = JSON.parse(String(options?.body ?? '{}'));
    if (url.endsWith('/blocks/query')) {
      const out = testBlock(app, body, body.block === '/blocks/0' ? parents : [guest]);
      out.variables = { period, event: anna, ...body.variables };
      return out;
    }
    if (url.endsWith('/actions/run')) return { subject: parents[0], created: [], updated: [], trashed: [], receipt: null, instruction: { open, recordId: body.recordId } };
    if (url.endsWith('/detail')) return { seq: app.seq, fields: {} };
    if (url.endsWith('/records/query')) return { records: body.entity === 'guest' && body.filter.field === 'event' ? [guest] : [], nextCursor: null };
    const record = [...parents, guest].find(candidate => url.endsWith(`/records/${candidate.id}`));
    if (record) return record;
    return { records: [] };
  });
});
const state = (event = bob) => `event=${event}&period=2026-10-01&refine.0=${refinement}`;
const recordPath = (id: string, event = bob) => `/a/app/r/${id}?${new URLSearchParams({ from: 'party', fv: state(event) })}`;
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}</output>; }
function show(path = `/a/app/v/party?${state()}`) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { queries, ...render(<QueryClientProvider client={queries}><TestRouter initialEntries={[path]}><AppRoutes /><Location /></TestRouter></QueryClientProvider>) };
}
const location = () => screen.getByTestId('location').textContent;

it('keeps the selected event, period and refinement through detail, a related guest and back', async () => {
  show(`/a/app/v/party?period=2026-10-01&refine.0=${refinement}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Bob party' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bob party' }).getAttribute('aria-pressed')).toBe('true'));
  await userEvent.click(screen.getByRole('link', { name: 'Open Bob party' }));
  await screen.findByRole('heading', { name: 'Bob party' });
  const related = await screen.findByRole('region', { name: 'Guest — Event' });
  const child = await within(related).findByRole('link', { name: 'Chris' });
  expect(child.getAttribute('href')).toBe(recordPath(chris));
  await userEvent.click(child);
  await screen.findByRole('heading', { name: 'Chris' });
  expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe(`/a/app/v/party?${state()}`);
  expect(screen.getByRole('link', { name: 'Bob party' }).getAttribute('href')).toBe(recordPath(bob));
  await userEvent.click(screen.getByRole('link', { name: 'Back to App' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bob party' }).getAttribute('aria-pressed')).toBe('true'));
  expect(location()).toBe(`/a/app/v/party?${state()}`);
  const bodies = api.mock.calls.filter(([url]) => url.endsWith('/blocks/query')).map(([, options]) => JSON.parse(String(options.body)));
  expect(bodies.filter(body => body.block === '/blocks/0').at(-1)).toMatchObject({ variables: { event: bob, period }, filter: { and: [{ field: 'stage', op: 'eq', value: 'planned' }] }, sort: [{ field: 'name' }] });
});

it('opens another selectable Record without changing the selected parent', async () => {
  show();
  await userEvent.click(await screen.findByRole('link', { name: 'Open Anna party' }));
  await screen.findByRole('heading', { name: 'Anna party' });
  expect(location()).toBe(recordPath(anna));
  await userEvent.click(screen.getByRole('link', { name: 'Back to App' }));
  expect((await screen.findByRole('button', { name: 'Bob party' })).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'Anna party' }).getAttribute('aria-pressed')).toBe('false');
});

it.each(['link', 'action'] as const)('preserves an explicit empty selection when inspecting with a %s', async target => {
  show();
  await userEvent.click(await screen.findByRole('button', { name: 'Bob party' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bob party' }).getAttribute('aria-pressed')).toBe('false'));
  await userEvent.click(screen.getByRole(target === 'link' ? 'link' : 'button', { name: target === 'link' ? 'Open Anna party' : 'Inspect: Anna party' }));
  await screen.findByRole('heading', { name: 'Anna party' });
  expect(location()).toBe(recordPath(anna, ''));
  await userEvent.click(screen.getByRole('link', { name: 'Back to App' }));
  expect((await screen.findByRole('button', { name: 'Bob party' })).getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', { name: 'Anna party' }).getAttribute('aria-pressed')).toBe('false');
  expect(location()).toBe(`/a/app/v/party?${state('')}`);
});

it.each(['list', 'cards', 'table'] as const)('offers separate keyboard targets for selecting and opening in a %s Block', async type => {
  const changed = spec();
  changed.views![1]!.blocks[0] = { ...changed.views![1]!.blocks[0]!, type } as never;
  app = testApp(changed);
  const { container } = show();
  const select = await screen.findByRole('button', { name: 'Anna party' });
  select.focus(); await userEvent.keyboard('{Enter}');
  expect(select.getAttribute('aria-pressed')).toBe('true');
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Open Anna party' }));
  expect(container.querySelector('button a, a button, a a')).toBeNull();
  await userEvent.keyboard('{Enter}');
  await screen.findByRole('heading', { name: 'Anna party' });
  expect(location()).toBe(recordPath(anna, anna));
});

it('labels the independent open link in Hungarian', async () => {
  show(); await screen.findByRole('button', { name: 'Anna party' });
  act(() => setLocale('hu'));
  expect(await screen.findByRole('link', { name: 'Anna party megnyitása' })).toBeTruthy();
});

it('carries the View origin through Relation links in a Block and in detail', async () => {
  show();
  const relation = await screen.findByRole('link', { name: 'Bob party' });
  expect(relation.getAttribute('href')).toBe(recordPath(bob));
  await userEvent.click(screen.getByRole('link', { name: 'Chris' }));
  await screen.findByRole('heading', { name: 'Chris' });
  await userEvent.click(screen.getByRole('link', { name: 'Bob party' }));
  await screen.findByRole('heading', { name: 'Bob party' });
  expect(location()).toBe(recordPath(bob));
  expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe(`/a/app/v/party?${state()}`);
});

it('preserves the selected parent when following a Relation shown on a related child', async () => {
  guest.values.host = { id: anna, title: 'Anna party' };
  show(recordPath(bob));
  const related = await screen.findByRole('region', { name: 'Guest — Event' });
  const relation = await within(related).findByRole('link', { name: 'Anna party' });
  expect(relation.getAttribute('href')).toBe(recordPath(anna));
  await userEvent.click(relation);
  await screen.findByRole('heading', { name: 'Anna party' });
  await userEvent.click(screen.getByRole('link', { name: 'Back to App' }));
  expect((await screen.findByRole('button', { name: 'Bob party' })).getAttribute('aria-pressed')).toBe('true');
});

it('keeps the View origin on a Relation shown in an edit conflict', async () => {
  const { queries } = show(recordPath(chris));
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await userEvent.click(screen.getByRole('button', { name: 'Clear Event' }));
  guest = { ...guest, values: { ...guest.values, event: { id: anna, title: 'Anna party' } } };
  await act(async () => { queries.setQueryData(['record', chris, app.appId], guest); });
  const relation = await screen.findByRole('link', { name: 'Anna party' });
  expect(relation.getAttribute('href')).toBe(recordPath(anna));
});

it.each(['detail', 'form'] as const)('Action open %s preserves every View Variable and refinement, including variables absent from needs', async mode => {
  open = mode;
  show();
  await userEvent.click(await screen.findByRole('button', { name: 'Inspect: Anna party' }));
  await screen.findByRole('heading', { name: 'Anna party' });
  expect(location()).toBe(`${recordPath(anna)}${mode === 'form' ? '&edit=1' : ''}`);
  expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe(`/a/app/v/party?${state()}`);
  expect(screen.queryByRole('button', { name: 'Save' }) !== null).toBe(mode === 'form');
});

it('never shows a hidden Relation title or link in a Block, related Records or detail', async () => {
  guest.values.host = { hidden: true, id: anna, title: 'Secret title' };
  show();
  await screen.findByText('Hidden item');
  expect(screen.queryByText('Secret title')).toBeNull();
  await userEvent.click(screen.getByRole('link', { name: 'Open Bob party' }));
  await screen.findByRole('heading', { name: 'Bob party' });
  await screen.findByText('Hidden item');
  expect(screen.queryByText('Secret title')).toBeNull();
  await userEvent.click(screen.getByRole('link', { name: 'Chris' }));
  await screen.findByRole('heading', { name: 'Chris' });
  await screen.findByText('Hidden item');
  expect(screen.queryByText('Secret title')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Secret title' })).toBeNull();
});

it('uses the safe App destination when the origin View is removed by an App Spec change', async () => {
  const { queries } = show(recordPath(bob));
  await screen.findByRole('heading', { name: 'Bob party' });
  const changed = spec(); changed.views!.splice(1, 1);
  app = testApp(changed, { seq: 2 });
  await act(async () => { queries.setQueryData(['app', app.appId], app); });
  await waitFor(() => expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe('/a/app/'));
  const child = await screen.findByRole('link', { name: 'Chris' });
  expect(child.getAttribute('href')).toBe(`/a/app/r/${chris}`);
  await userEvent.click(child);
  await screen.findByRole('heading', { name: 'Chris' });
  await userEvent.click(screen.getByRole('link', { name: 'Back to App' }));
  await screen.findByRole('heading', { name: 'Overview' });
});

it('strips malformed state before passing an origin through a Relation or a related child', async () => {
  const bad = new URLSearchParams({ from: 'party', fv: 'event=forged&period=soon&refine.0=stage-missing&return=https://evil.example' });
  show(`/a/app/r/${bob}?${bad}`);
  await screen.findByRole('heading', { name: 'Bob party' });
  expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe('/a/app/v/party');
  const child = await screen.findByRole('link', { name: 'Chris' });
  expect(child.getAttribute('href')).toBe(`/a/app/r/${chris}?from=party`);
  await userEvent.click(child);
  await screen.findByRole('heading', { name: 'Chris' });
  expect(screen.getByRole('link', { name: 'Bob party' }).getAttribute('href')).toBe(`/a/app/r/${bob}?from=party`);
});

it('discards View Variables and refinements removed by an App Spec change before passing on the origin', async () => {
  const { queries } = show(recordPath(bob));
  await screen.findByRole('heading', { name: 'Bob party' });
  const changed = spec();
  changed.views![1]!.variables!.pop();
  const stage = changed.entities[0]!.fields[1]!;
  if (stage.type === 'choice') stage.options = [{ key: 'past', label: 'Past' }];
  app = testApp(changed, { seq: 2 });
  await act(async () => { queries.setQueryData(['app', app.appId], app); });
  await waitFor(() => expect(screen.getByRole('link', { name: 'Back to App' }).getAttribute('href')).toBe(`/a/app/v/party?event=${bob}`));
  const child = await screen.findByRole('link', { name: 'Chris' });
  expect(child.getAttribute('href')).toBe(`/a/app/r/${chris}?${new URLSearchParams({ from: 'party', fv: `event=${bob}` })}`);
});
