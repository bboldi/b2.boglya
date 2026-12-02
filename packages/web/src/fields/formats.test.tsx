import { useState, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { validContact } from '@boglya/app-spec/formats';
import { AnnouncerProvider } from '../announce';
import { ApiError } from '../api';
import { setLocale, errorMessage } from '../i18n';
import { TestRouter } from '../test-router';
import { testApp, testBlock, testRecord } from '../test-app';
import { RuntimeContext, type App } from '../runtime';
import { ViewScreen } from '../views/View';
import { QuickAdd } from '../views/QuickAdd';
import { RecordDetail } from '../screens/RecordDetail';
import { RecordForm } from '../screens/RecordForm';
import { FieldValue } from './FieldValue';
import { FieldInput } from './FieldInput';
import { parseDraft } from './parse';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const app = testApp({ dslVersion: '2', name: 'Books and people', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'email', label: 'Email', type: 'text', format: 'email' },
  { key: 'phone', label: 'Phone', type: 'text', format: 'phone' },
  { key: 'url', label: 'Website', type: 'text', format: 'url', suggestions: ['https://example.com'] },
  { key: 'rating', label: 'Rating', type: 'number', display: 'rating', integer: true, min: 1, max: 5 },
] }], views: [
  { key: 'list', label: 'List', blocks: [{ type: 'list', entity: 'item', fields: ['email', 'phone', 'url'], supporting: [{ control: 'rating', field: 'rating' }] }] },
  { key: 'table', label: 'Table', blocks: [{ type: 'table', entity: 'item', fields: ['email', 'phone', 'url', 'rating'] }] },
] });
const entity = app.expanded.spec.entities[0]!, record = () => testRecord('r_aaaaaaaaaaaaaaaa', 'item', {
  name: 'Anna', email: 'anna+books@example.com', phone: '+36 (30) 123-4567', url: 'https://example.com/books?private=query#top', rating: 3,
});
let current = record(), activeApp: App;
beforeEach(() => {
  setLocale('en'); current = record(); activeApp = app; api.mockReset();
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return { personId: 'me' };
    if (url.endsWith('/blocks/query')) return testBlock(activeApp, JSON.parse(String(init?.body)), [current]);
    if (url.endsWith('/detail')) return { fields: {} };
    if (url.endsWith('/undo')) { current = { ...current, values: { ...current.values, rating: 3 } }; return {}; }
    if (init?.method === 'PATCH') { current = { ...current, values: { ...current.values, ...JSON.parse(String(init.body)).values } }; return { ...current, undo: { revision: 2, specSeq: 1 } }; }
    if (url.endsWith(`/records/${current.id}`)) return current;
    if (init?.method === 'POST' && url.endsWith('/records')) return [current];
    return { records: [] };
  });
});
function mount(children: ReactNode, candidate = app) {
  activeApp = candidate;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter initialEntries={['/a/app/v/list']}><AnnouncerProvider><RuntimeContext.Provider value={{ app: candidate, personId: 'me' }}>{children}</RuntimeContext.Provider></AnnouncerProvider></TestRouter></QueryClientProvider>);
}
function links() {
  expect(screen.getByRole('link', { name: 'anna+books@example.com' }).getAttribute('href')).toBe('mailto:anna%2Bbooks@example.com');
  expect(screen.getByRole('link', { name: '+36 (30) 123-4567' }).getAttribute('href')).toBe('tel:+36301234567');
  const url = screen.getByRole('link', { name: 'example.com/books' });
  expect(url.getAttribute('href')).toBe(current.values.url);
  expect(url.getAttribute('target')).toBe('_blank');
  expect(url.getAttribute('rel')).toBe('noopener noreferrer');
}
it.each([0, 1])('links contact values in rows and tables, with rating fields read-only (%s)', async index => {
  mount(<ViewScreen view={app.expanded.spec.views![index]!} />);
  await screen.findByRole('link', { name: /^Anna$/ }); links();
  if (index === 1) { expect(screen.getByRole('img', { name: 'Rating: 3 of 5' })).toBeTruthy(); expect(screen.queryByRole('radio')).toBeNull(); }
});
it('links contacts and shows read-only stars in detail', async () => {
  mount(<RecordDetail rid={current.id} />);
  await screen.findByRole('heading', { name: 'Anna' }); links();
  expect(screen.getByRole('img', { name: 'Rating: 3 of 5' })).toBeTruthy();
});
it('keeps contact titles navigable and provides a separate contact link without nested anchors', async () => {
  const candidate = { ...app, expanded: { ...app.expanded, spec: { ...app.expanded.spec, entities: [{ ...entity, titleField: 'email' }] } } };
  const { container } = mount(<ViewScreen view={candidate.expanded.spec.views![0]!} />, candidate);
  const contact = await screen.findByRole('link', { name: 'Email: anna+books@example.com' });
  expect(contact.getAttribute('href')).toBe('mailto:anna%2Bbooks@example.com');
  expect(container.querySelector('a.record-title')?.getAttribute('href')).toContain(`/r/${current.id}`);
  expect(container.querySelector('a a')).toBeNull();
});
it('keeps unsafe legacy text inert and shortens long URLs without changing their target', () => {
  const field = entity.fields.find(f => f.key === 'url')!;
  const { rerender } = render(<FieldValue app={app} field={field} value="javascript:alert(1)" />);
  expect(screen.queryByRole('link')).toBeNull(); expect(screen.getByText('javascript:alert(1)')).toBeTruthy();
  const long = `https://example.com/${'a'.repeat(100)}?token=secret`;
  rerender(<FieldValue app={app} field={field} value={long} />);
  expect(screen.getByRole('link').textContent).toHaveLength(60);
  expect(screen.getByRole('link').getAttribute('href')).toBe(long);
  rerender(<FieldValue app={app} field={field} value={long} links={false} />);
  expect(screen.queryByRole('link')).toBeNull();
});
it('uses contact input hints, preserves suggestions and gives shared, translated validation', () => {
  render(<>{entity.fields.slice(1, 4).map(field => <FieldInput key={field.key} field={field} value="" app={app} onChange={vi.fn()} />)}</>);
  for (const [name, type] of [['Email', 'email'], ['Phone', 'tel'], ['Website', 'url']]) {
    const input = screen.getByLabelText(name!) as HTMLInputElement;
    expect(input.type).toBe(type); expect(input.inputMode).toBe(type); expect(input.autocomplete).toBe(type);
  }
  expect(screen.getByLabelText('Website').getAttribute('list')).toBe('field-url-suggestions');
  for (const locale of ['en', 'hu'] as const) {
    setLocale(locale);
    for (const field of entity.fields.slice(1, 4)) {
      if (field.type !== 'text' || !field.format) continue;
      const parsed = parseDraft(field, 'invalid'), message = errorMessage(new ApiError('VALIDATION_ERROR', 'server', { format: field.format }));
      expect(validContact(field.format, 'invalid')).toBe(false);
      expect(parsed).toEqual({ ok: false, message });
      expect(message).not.toBe('server');
    }
  }
});
it('chooses stars with tap, arrows, Home and End in a form, and clears without writing zero', async () => {
  function Host() {
    const [value, setValue] = useState<unknown>();
    return <FieldInput field={entity.fields[4]!} value={value} app={app} onChange={setValue} />;
  }
  render(<Host />);
  const radios = screen.getAllByRole('radio');
  expect(radios.every(radio => radio.getAttribute('aria-checked') === 'false')).toBe(true);
  expect(radios[0]!.tabIndex).toBe(0);
  await userEvent.click(screen.getByRole('radio', { name: '3 of 5' }));
  await userEvent.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: '4 of 5' }));
  await userEvent.keyboard('{End}'); expect(screen.getByRole('radio', { name: '5 of 5' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.keyboard('{ArrowRight}'); expect(screen.getByRole('radio', { name: '1 of 5' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.keyboard('{ArrowLeft}{Home}'); expect(screen.getByRole('radio', { name: '1 of 5' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.click(screen.getByRole('button', { name: 'Clear Rating' }));
  expect(screen.getAllByRole('radio').every(radio => radio.getAttribute('aria-checked') === 'false')).toBe(true);
});
it('saves a form rating as a number through the Field-edit write path', async () => {
  const saved = vi.fn();
  mount(<RecordForm app={app} entity={entity} record={current} onSaved={saved} />);
  await userEvent.click(screen.getByRole('radio', { name: '5 of 5' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(JSON.parse(api.mock.calls.find(([, init]) => init?.method === 'PATCH')![1].body)).toEqual({ values: { rating: 5 }, ifValues: { rating: 3 } });
});
it('focuses an empty required rating after validation and lets the keyboard fill it', async () => {
  const required = { ...entity, fields: entity.fields.map(field => field.type === 'number' && field.key === 'rating' ? { ...field, required: true } : field) };
  const saved = vi.fn();
  mount(<RecordForm app={app} entity={required} onSaved={saved} />);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  const group = screen.getByRole('radiogroup', { name: 'Rating' });
  expect(group.getAttribute('aria-required')).toBe('true');
  expect(group.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '1 of 5' }));
  await userEvent.keyboard('{End} ');
  expect(within(group).getByRole('radio', { name: '5 of 5' }).getAttribute('aria-checked')).toBe('true');
  expect(saved).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
});
it.each([4, { var: 'app.score' }] as const)('previews an explicit rating default %j without treating it as a form edit', async value => {
  const candidate = { ...app, settings: { revision: 1, values: { score: '4.00' } } };
  const defaulted = { ...entity, fields: entity.fields.map(field => field.type === 'number' && field.key === 'rating' ? { ...field, default: value } : field) };
  const saved = vi.fn();
  mount(<RecordForm app={candidate} entity={defaulted} onSaved={saved} />, candidate);
  expect(screen.getByRole('radio', { name: '4 of 5' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const write = api.mock.calls.find(([, init]) => init?.method === 'POST')!;
  expect(JSON.parse(write[1].body).items[0].values).toEqual({});
});
it('uses shared validation for contact quick add, including Unicode addresses accepted by the server', async () => {
  const contactEntity = { ...entity, titleField: 'email' };
  mount(<QuickAdd app={app} entity={contactEntity} viewKey="list" personId="me" destination="/new" />);
  const input = screen.getByRole('textbox', { name: 'Quick add' }) as HTMLInputElement;
  expect(input.type).toBe('email'); expect(input.inputMode).toBe('email'); expect(input.autocomplete).toBe('email');
  await userEvent.type(input, 'bad'); await userEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  await userEvent.clear(input); await userEvent.type(input, 'Ági@példa.hu');
  await userEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  await waitFor(() => expect(api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
  const write = api.mock.calls.find(([, init]) => init?.method === 'POST')!;
  expect(JSON.parse(write[1].body).items[0].values.email).toBe('Ági@példa.hu');
  await waitFor(() => expect(input.value).toBe(''));
  expect(screen.queryByRole('alert')).toBeNull();
});
it('writes a bound row rating, offers conditional Undo, and reuses the key on an uncertain retry', async () => {
  mount(<ViewScreen view={app.expanded.spec.views![0]!} />);
  const group = await screen.findByRole('radiogroup', { name: 'Rating: Anna' });
  api.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline'));
  await userEvent.click(within(group).getByRole('radio', { name: '4 of 5' }));
  await screen.findByRole('alert');
  await userEvent.click(within(group).getByRole('radio', { name: '4 of 5' }));
  await waitFor(() => expect(within(group).getByRole('radio', { name: '4 of 5' }).getAttribute('aria-checked')).toBe('true'));
  const writes = api.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[0]![1].body)).toEqual({ values: { rating: 4 } });
  const key = new Headers(writes[0]![1].headers).get('Idempotency-Key');
  expect(key).toBeTruthy(); expect(new Headers(writes[1]![1].headers).get('Idempotency-Key')).toBe(key);
  await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(within(group).getByRole('radio', { name: '3 of 5' }).getAttribute('aria-checked')).toBe('true'));
});
it.each(['viewer', 'private'] as const)('makes bound ratings read-only for %s', async kind => {
  if (kind === 'private') current = { ...current, visibility: 'private', createdBy: 'someone-else' };
  mount(<ViewScreen view={app.expanded.spec.views![0]!} />, kind === 'viewer' ? { ...app, role: 'viewer' } : app);
  expect(await screen.findByRole('img', { name: 'Rating: Anna: 3 of 5' })).toBeTruthy();
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(api.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
});
it('localizes rating labels and errors, and preserves a legacy out-of-range score visibly', () => {
  const field = entity.fields[4]!;
  const { rerender } = render(<FieldValue app={app} field={field} value={3} />);
  act(() => setLocale('hu'));
  expect(screen.getByRole('img', { name: 'Rating: 3 / 5' })).toBeTruthy();
  expect(parseDraft(field, 0)).toEqual({ ok: false, message: 'Az értékelés 1 és 5 közötti egész szám legyen.' });
  rerender(<FieldValue app={app} field={field} value={7} />);
  expect(screen.getByRole('img', { name: 'Rating: 7' }).textContent).toBe('7');
});
