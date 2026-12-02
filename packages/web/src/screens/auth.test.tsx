import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Login } from './Login';
import { Enrollment } from './Enrollment';
import { setLocale } from '../i18n';
const { email, passkey, addPasskey, api } = vi.hoisted(() => ({ email: vi.fn(), passkey: vi.fn(), addPasskey: vi.fn(), api: vi.fn() }));
vi.mock('../auth', () => ({ authClient: { signIn: { email, passkey }, passkey: { addPasskey } } }));
vi.mock('../api', async (original) => ({ ...await original<typeof import('../api')>(), api }));
beforeEach(() => { vi.clearAllMocks(); setLocale('en'); api.mockResolvedValue({ valid: true }); email.mockResolvedValue({ data: { redirect: false }, error: null }); passkey.mockResolvedValue({ data: {}, error: null }); addPasskey.mockResolvedValue({ data: {}, error: null }); });
function show(element: React.ReactNode, path = '/') {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Routes><Route path="/" element={element} /><Route path="/home/consent" element={<p>Consent destination</p>} /></Routes></MemoryRouter></QueryClientProvider>);
}
it('offers a preferred passkey sign-in and a labelled password form', () => {
  show(<Login />);
  expect(screen.getByRole('button', { name: 'Sign in with a passkey' })).toBeDefined();
  expect(screen.getByLabelText('Email')).toBeDefined(); expect(screen.getByLabelText('Password')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Sign in with password' })).toBeDefined();
});
it('shows localized auth errors instead of declaring success', async () => {
  email.mockResolvedValue({ data: null, error: { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'raw server message' } });
  show(<Login />); const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'person@example.com'); await user.type(screen.getByLabelText('Password'), 'password123');
  await user.click(screen.getByRole('button', { name: 'Sign in with password' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Check your email and password and try again.');
  expect(document.activeElement).toBe(alert);
  expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('person@example.com');
  expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
});
it('keeps both sign-in methods disabled and announces progress while passkey sign-in is pending', async () => {
  let finish!: (value: unknown) => void;
  passkey.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  show(<Login />);
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign in with a passkey' }));
  await userEvent.keyboard('{Enter}');
  expect(screen.getByRole('status').textContent).toContain('Please wait');
  for (const control of document.querySelectorAll('button, input')) expect(control.matches(':disabled')).toBe(true);
  await act(async () => { finish({ data: null, error: { code: 'AUTH_CANCELLED' } }); });
  expect(await screen.findByRole('alert')).toBe(document.activeElement);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign in with a passkey' }).matches(':disabled')).toBe(false);
});
it('uses passkey sign-in and resumes the server-approved OAuth consent URL', async () => {
  passkey.mockResolvedValue({ data: { redirect: true, url: '/home/consent?request=signed' }, error: null });
  show(<Login />); await userEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
  expect(await screen.findByText('Consent destination')).toBeDefined(); expect(passkey).toHaveBeenCalledOnce();
});
it('keeps failed passkey registration on the registration step', async () => {
  addPasskey.mockResolvedValue({ error: { code: 'UNKNOWN', message: 'cancelled' } });
  show(<Enrollment kind="invite" token="secret" />); const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Ada'); await user.type(screen.getByLabelText('Email'), 'ada@example.com'); await user.type(screen.getByLabelText('New password'), 'password123');
  await user.click(screen.getByRole('button', { name: 'Join the circle' }));
  await user.click(await screen.findByRole('button', { name: 'Add a passkey' }));
  expect(await screen.findByRole('alert')).toBeDefined(); expect(screen.queryByText('Your passkey is ready.')).toBeNull();
  expect(api).toHaveBeenCalledWith('/api/invites/secret', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', password: 'password123' }) }));
});
it('requires a successful sign-in before offering passkey enrollment', async () => {
  email.mockResolvedValue({ error: { code: 'INVALID_EMAIL_OR_PASSWORD' } });
  show(<Enrollment kind="recover" token="secret" />); const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ada@example.com'); await user.type(screen.getByLabelText('New password'), 'password123');
  await user.click(screen.getByRole('button', { name: 'Reset password' }));
  expect(await screen.findByRole('alert')).toBeDefined(); expect(screen.queryByRole('button', { name: 'Add a passkey' })).toBeNull();
  expect(screen.getByText('Your password was saved. Sign in to continue.')).toBeDefined(); expect(screen.queryByLabelText('New password')).toBeNull();
  expect(api).toHaveBeenCalledWith('/api/recover/secret', { method: 'POST', body: JSON.stringify({ password: 'password123' }) });
});
it('validates an invitation before accepting credentials', async () => {
  api.mockRejectedValue({ code: 'NOT_FOUND' }); show(<Enrollment kind="invite" token="expired" />);
  await waitFor(() => expect(screen.getByRole('alert')).toBeDefined()); expect(screen.queryByLabelText('New password')).toBeNull();
});
it('submits a setup token and signs in before passkey enrollment', async () => {
  show(<Enrollment kind="setup" token="bootstrap" />); const user = userEvent.setup();
  await user.type(screen.getByLabelText('Name'), 'Ada'); await user.type(screen.getByLabelText('Email'), 'ada@example.com'); await user.type(screen.getByLabelText('New password'), 'password123');
  await user.click(screen.getByRole('button', { name: 'Create the circle' }));
  expect(await screen.findByRole('button', { name: 'Add a passkey' })).toBeDefined();
  expect(api).toHaveBeenCalledWith('/api/setup', expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'bootstrap', name: 'Ada', email: 'ada@example.com', password: 'password123' }) }));
  expect(email).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'password123' });
});
it('rejects an executable OAuth redirect', async () => {
  passkey.mockResolvedValue({ data: { redirect: true, url: 'javascript:alert(1)' }, error: null });
  show(<Login />); await userEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
  expect(await screen.findByRole('alert')).toBeDefined();
});

afterEach(() => vi.unstubAllGlobals());
it.each(['https://client.example/callback?code=approved', 'http://127.0.0.1:4567/callback?code=approved', 'myapp://callback?code=approved', '/api/auth/oauth2/authorize?request=signed'])('follows server-approved OAuth callback %s with full navigation', async url => {
  const assign = vi.fn(); vi.stubGlobal('location', { origin: 'http://localhost:3000', assign });
  passkey.mockResolvedValue({ data: { redirect: true, url }, error: null });
  show(<Login />); await userEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith(new URL(url, location.origin).href));
});
