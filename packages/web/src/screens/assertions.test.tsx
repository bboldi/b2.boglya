import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TestRouter } from '../test-router';
import { testApp } from '../test-app';
import { setLocale } from '../i18n';
import { ApiError } from '../api';
import { FieldValue } from '../fields/FieldValue';
import { RecordForm } from './RecordForm';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: {} }));
const app = testApp({ dslVersion: '2', name: 'Trips', entities: [{ key: 'trip', label: 'Trip', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' }, { key: 'start', label: 'From', type: 'date' }, { key: 'end', label: 'To', type: 'date' },
  { key: 'confirmed', label: 'Confirmed', type: 'boolean' },
  { key: 'total', label: 'Total', type: 'computed', resultType: 'decimal', scale: 2, currency: 'EUR', expression: { value: '12.50', type: 'decimal' } },
] }] });
beforeEach(() => { vi.clearAllMocks(); setLocale('en'); });
function form(fields: string[], message: string, locale: 'en' | 'hu' = 'en') {
  setLocale(locale);
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url === '/api/me') return { personId: 'me', name: 'Ada', locale };
    if (opts?.method === 'POST') throw new ApiError('VALIDATION_ERROR', message, { assertions: [{ fields, message, index: 0 }] });
    return {};
  });
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><RecordForm app={app} entity={app.expanded.spec.entities[0]!} /></TestRouter></QueryClientProvider>);
}
it.each([['en', 'Enter a name.'], ['hu', 'Adj meg egy nevet.']] as const)('places one-Field Spec messages by the input in %s', async (locale, message) => {
  form(['name'], message, locale);
  await userEvent.click(screen.getByRole('button', { name: locale === 'en' ? 'Save' : 'Mentés' }));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  const input = screen.getByLabelText('Name');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(input.getAttribute('aria-describedby')).toContain('field-name-error');
  expect(document.activeElement).toBe(input);
  await userEvent.type(input, 'Vienna');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.queryByLabelText('Total')).toBeNull();
});
it('places cross-Field messages at form level without marking either input invalid', async () => {
  const message = 'To must be on or after From.';
  form(['start', 'end'], message);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(screen.getByLabelText('To').getAttribute('aria-invalid')).toBeNull();
});
it('places one-Field assertions beside a boolean switch too', async () => {
  form(['confirmed'], 'Please confirm.');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Please confirm.');
  expect(screen.getByRole('checkbox').getAttribute('aria-describedby')).toContain('field-confirmed-error');
});
it('renders server Computed values with their declared exact decimal metadata', () => {
  const field = app.expanded.spec.entities[0]!.fields.find(f => f.key === 'total')!;
  const view = render(<FieldValue field={field} value="12.500001" app={app} />);
  expect(view.container.textContent).toBe('€12.500001');
});
