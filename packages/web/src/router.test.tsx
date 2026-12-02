import { TestRouter } from './test-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { AppRoutes } from './router';
import { setLocale } from './i18n';
const { api, email, passkey } = vi.hoisted(() => ({ api: vi.fn(), email: vi.fn(), passkey: vi.fn() }));
vi.mock('./auth', () => ({ authClient: { signIn: { email, passkey }, passkey: { listUserPasskeys: async () => ({ data: [] }) } } }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
beforeEach(() => { vi.clearAllMocks(); setLocale('en'); });
function show() { render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><AppRoutes /></TestRouter></QueryClientProvider>); }
it('routes anonymous visitors to sign in within the shared shell', async () => {
  api.mockRejectedValue({ code: 'UNAUTHORIZED' }); show();
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeDefined(); expect(screen.getByRole('link', { name: 'Skip to content' })).toBeDefined();
  expect(document.querySelector('.brand img')?.getAttribute('src')).toBe('/icon.svg');
});
it('renders the signed-in skeleton with the account locale and persists changes', async () => {
  const me = { personId: '1', name: 'Ada', email: 'ada@example.com', locale: 'hu', isOperator: true, isBuilder: true };
  api.mockImplementation(async url => url === '/api/apps' ? [] : me); show();
  expect(await screen.findByRole('heading', { name: 'A köröd' })).toBeDefined(); expect(document.documentElement.lang).toBe('hu');
  expect(document.querySelector('.brand img')?.getAttribute('src')).toBe('/icon.svg');
  await userEvent.click(screen.getByRole('link', { name: 'Fiók' }));
  api.mockImplementation(async url => url === '/api/apps' ? [] : { ...me, locale: 'en' });
  await userEvent.selectOptions(await screen.findByLabelText('A fiók nyelve'), 'en');
  await userEvent.click(screen.getByRole('link', { name: 'Apps' }));
  expect(await screen.findByRole('heading', { name: 'Your circle' })).toBeDefined();
  expect(api).toHaveBeenCalledWith('/api/me', { method: 'PATCH', body: JSON.stringify({ locale: 'en' }) });
});
it('shows network failure and a retry instead of treating it as a sign-out', async () => {
  api.mockRejectedValue({ code: 'NETWORK_ERROR' }); show();
  expect(await screen.findByRole('alert')).toBeDefined(); expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined(); expect(screen.queryByRole('heading', { name: 'Welcome back' })).toBeNull();
});

it.each(['/home/login', '/home/setup?token=bootstrap', '/home/invites/invitation', '/home/recover/recovery'])('replaces a delayed anonymous session read after successful authentication at %s', async path => {
  const me = { personId: 'new-person', name: 'Ada', email: 'ada@example.com', locale: 'en', isOperator: false, isBuilder: false };
  let rejectAnonymous!: (reason: unknown) => void;
  let first = true;
  api.mockImplementation((url: string) => {
    if (url === '/api/apps') return Promise.resolve([]);
    if (url !== '/api/me') return Promise.resolve({ valid: true });
    if (first) { first = false; return new Promise((_, reject) => { rejectAnonymous = reject; }); }
    return Promise.resolve(me);
  });
  email.mockResolvedValue({ data: { redirect: false }, error: null });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queries.setQueryData(['apps'], [{ id: 'previous-person-private-app' }]);
  render(<QueryClientProvider client={queries}><TestRouter initialEntries={[path]}><AppRoutes /></TestRouter></QueryClientProvider>);
  const user = userEvent.setup();
  if (path !== '/home/login' && !path.startsWith('/home/recover')) await user.type(await screen.findByLabelText('Name'), 'Ada');
  await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
  await user.type(screen.getByLabelText(path === '/home/login' ? 'Password' : 'New password'), 'password123');
  await user.click(screen.getByRole('button', { name: path === '/home/login' ? 'Sign in with password' : path.startsWith('/home/setup') ? 'Create the circle' : path.startsWith('/home/invites') ? 'Join the circle' : 'Reset password' }));
  await waitFor(() => expect(queries.getQueryData(['me'])).toEqual(me));
  await act(async () => { rejectAnonymous({ code: 'UNAUTHORIZED' }); });
  if (path !== '/home/login') await user.click(await screen.findByRole('link', { name: 'Continue to your circle' }));
  expect(await screen.findByRole('heading', { name: 'Your circle' })).toBeDefined();
  expect(queries.getQueryData(['me'])).toEqual(me);
  await waitFor(() => expect(queries.getQueryData(['apps'])).toEqual([]));
});

function Where() { const { pathname, search, hash } = useLocation(); return <output aria-label="Current route">{pathname + search + hash}</output>; }
it.each([
  ['/', '/home/'], ['/home', '/home/'], ['/?from=email#top', '/home/?from=email#top'], ['/account?tab=1#notifications', '/home/account?tab=1#notifications'],
  ['/connections', '/home/connections'], ['/admin', '/home/admin'], ['/app-trash', '/home/app-trash'],
  ['/login?next=%2Fa%2Fchores%2Fr%2Fr_1', '/home/login?next=%2Fa%2Fchores%2Fr%2Fr_1'], ['/consent?client_id=c&sig=s', '/home/consent?client_id=c&sig=s'],
  ['/setup?token=t', '/home/setup?token=t'], ['/invites/t0k', '/home/invites/t0k'], ['/recover/t0k', '/home/recover/t0k'],
])('sends the old bookmark %s to %s, keeping its query and hash', async (from, to) => {
  const me = { personId: '1', name: 'Ada', email: 'ada@example.com', locale: 'en', isOperator: true, isBuilder: true };
  api.mockImplementation(async (url: string) => url === '/api/apps' ? [] : url === '/api/me' ? me : { valid: true });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter initialEntries={[from]}><AppRoutes /><Where /></TestRouter></QueryClientProvider>);
  await waitFor(() => expect(screen.getByRole('status', { name: 'Current route' }).textContent).toBe(to));
});
it('keeps unknown paths as they are and shows not found, with a way Home', async () => {
  api.mockRejectedValue({ code: 'UNAUTHORIZED' });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter initialEntries={['/nope']}><AppRoutes /><Where /></TestRouter></QueryClientProvider>);
  expect(await screen.findByRole('heading', { name: 'This page could not be found.' })).toBeDefined();
  expect(screen.getByRole('status', { name: 'Current route' }).textContent).toBe('/nope');
  expect(screen.getByRole('link', { name: 'Continue to your circle' }).getAttribute('href')).toBe('/home/');
});
it('links Home, Connections and Account under /home/ in the site navigation', async () => {
  const me = { personId: '1', name: 'Ada', email: 'ada@example.com', locale: 'en', isOperator: true, isBuilder: true };
  api.mockImplementation(async (url: string) => url === '/api/apps' ? [] : me); show();
  expect(await screen.findByRole('heading', { name: 'Your circle' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Boglya' }).getAttribute('href')).toBe('/home/');
  expect(screen.getByRole('link', { name: 'Apps' }).getAttribute('aria-current')).toBe('page');
  expect(['Apps', 'Connections', 'Account', 'Admin'].map(name => screen.getByRole('link', { name }).getAttribute('href'))).toEqual(['/home/', '/home/connections', '/home/account', '/home/admin']);
});
