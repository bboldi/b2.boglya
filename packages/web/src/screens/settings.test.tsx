import { TestRouter } from '../test-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRoutes } from '../router';
import { setLocale } from '../i18n';
import { initNavigation } from '../navigation-mode';
import { version } from '../../../server/package.json';
const { api, list, add, remove, rename, password } = vi.hoisted(() => ({ api: vi.fn(), list: vi.fn(), add: vi.fn(), remove: vi.fn(), rename: vi.fn(), password: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
vi.mock('../auth', () => ({ authClient: { passkey: { listUserPasskeys: list, addPasskey: add, deletePasskey: remove, updatePasskey: rename }, changePassword: password } }));
vi.mock('../live', () => ({ useLive: vi.fn() }));
const me = { personId: 'ada', name: 'Ada', email: 'ada@example.org', locale: 'en', isOperator: false, isBuilder: false };
const spec = { dslVersion: '2', name: 'Tasks', entities: [], views: [] };
const app = { appId: 'app', slug: 'tasks', name: 'Tasks', role: 'owner', seq: 1, spec, expanded: { spec, derived: [] }, members: [{ personId: 'ada', name: 'Ada', role: 'owner' }] };
let operator = false;
beforeEach(() => {
  vi.clearAllMocks(); setLocale('en'); operator = false; localStorage.clear(); initNavigation();
  api.mockImplementation(async (url: string) => {
    if (url === '/api/notifications/config') return { publicKey: null };
    if (url.endsWith('/notifications')) return { muted: false };
    if (url === '/api/me') return { ...me, isOperator: operator };
    if (url === '/api/apps') return [app];
    if (url === '/api/apps/app?expand=true') return app;
    if (url === '/api/circle/people') return [{ personId: 'ada', name: 'Ada' }, { personId: 'ben', name: 'Ben' }];
    if (url === '/api/connections') return [{ id: 'conn', clientName: 'Helpful Agent', grant: 'read', lastUsedAt: null, createdAt: '2026-01-01' }];
    if (url === '/api/admin/people') return [{ ...me, isOperator: 1 }, { ...me, personId: 'ben', name: 'Ben', isOperator: 0 }];
    if (url === '/api/admin/settings') return { defaultTimezone: 'UTC', appQuotaPerBuilder: 20, trashDays: 7, recordsPerApp: 50000 };
    if (url === '/api/admin/status') return { version, errorCount: 3, latestBackupAt: '2026-11-05T03:00:00.000Z' };
    return undefined;
  });
  list.mockResolvedValue({ data: [{ id: 'key', name: 'Laptop' }], error: null });
  add.mockResolvedValue({ data: {}, error: null }); remove.mockResolvedValue({ data: {}, error: null }); rename.mockResolvedValue({ data: {}, error: null }); password.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => vi.unstubAllGlobals());
function CurrentRoute() { const location = useLocation(); return <output aria-label="Current route">{location.pathname + location.search}</output>; }
function show(path: string) { const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } }); render(<QueryClientProvider client={queries}><TestRouter initialEntries={[path]}><AppRoutes /><CurrentRoute /></TestRouter></QueryClientProvider>); return queries; }
it('hides Admin navigation and blocks a direct route for non-Operators', async () => {
  show('/home/admin'); expect(await screen.findByRole('heading', { name: 'This page could not be found.' })).toBeDefined();
  expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull(); expect(api.mock.calls.some(([url]) => url.startsWith('/api/admin'))).toBe(false);
});
it('removes a revoked connection only after success', async () => {
  const queries = show('/home/connections'); await screen.findByText('Helpful Agent');
  await userEvent.click(screen.getByRole('button', { name: 'Revoke access: Helpful Agent' })); await userEvent.click(screen.getByRole('button', { name: 'Confirm revocation' }));
  await waitFor(() => expect(screen.queryByText('Helpful Agent')).toBeNull());
  expect(api).toHaveBeenCalledWith('/api/connections/conn', { method: 'DELETE' }); expect(queries.getQueryData(['connections'])).toEqual([]);
});
it('keeps a connection visible when revocation fails', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => init?.method === 'DELETE' ? Promise.reject({ code: 'NETWORK_ERROR' }) : original(url, init));
  show('/home/connections'); await userEvent.click(await screen.findByRole('button', { name: 'Revoke access: Helpful Agent' })); await userEvent.click(screen.getByRole('button', { name: 'Confirm revocation' })); expect(await screen.findByRole('alert')).toBe(document.activeElement); expect(screen.getByText('Helpful Agent')).toBeDefined();
});
it('submits passkey renaming by keyboard and disables its table controls while pending', async () => {
  let finish!: (value: unknown) => void;
  rename.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  show('/home/account'); await userEvent.click(await screen.findByText('Manage Laptop'));
  const input = await screen.findByLabelText('Passkey name');
  await userEvent.clear(input); await userEvent.type(input, 'Travel key{Enter}');
  expect(rename).toHaveBeenCalledWith({ id: 'key', name: 'Travel key' });
  expect(input.matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Rename Laptop' }).matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Remove Laptop' }).matches(':disabled')).toBe(true);
  expect(screen.getByText('Please wait…')).toBeDefined();
  await act(async () => { finish({ data: null, error: { code: 'NETWORK_ERROR' } }); });
  expect(await screen.findByRole('alert')).toBe(document.activeElement);
  expect((screen.getByLabelText('Passkey name') as HTMLInputElement).value).toBe('Travel key');
});
it('shows the last-Owner error inline and keeps membership', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => init?.method === 'PUT' ? Promise.reject({ code: 'VALIDATION_ERROR', message: 'An App needs at least one Owner' }) : original(url, init));
  show('/a/tasks/members'); await userEvent.click(await screen.findByRole('button', { name: 'Change Ada' })); await userEvent.click(screen.getByRole('button', { name: 'Remove from App: Ada' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Keep at least one Owner. Make another person an Owner before removing or changing this membership.');
  expect(screen.getByRole('button', { name: 'Remove from App: Ada' })).toBeDefined();
});
it('adds a Circle person with the chosen role', async () => {
  show('/a/tasks/members'); await userEvent.selectOptions(await screen.findByLabelText('Circle person'), 'ben'); await userEvent.selectOptions(screen.getByLabelText('Role'), 'editor'); await userEvent.click(screen.getByRole('button', { name: 'Add member' }));
  expect(api).toHaveBeenCalledWith('/api/apps/app/members/ben', { method: 'PUT', body: JSON.stringify({ role: 'editor' }) });
});
it('only sends edited settings and shows the complete backup timestamp', async () => {
  operator = true; show('/home/admin'); const field = await screen.findByLabelText('App quota per Builder'); await userEvent.clear(field); await userEvent.type(field, '12'); await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ appQuotaPerBuilder: 12 }) })); expect(screen.getByText('2026-11-05T03:00:00.000Z')).toBeDefined();
});
it('creates and copies an invitation with a trusted-channel warning', async () => {
  operator = true; const original = api.getMockImplementation()!; api.mockImplementation((url, init) => url === '/api/admin/invites' ? Promise.resolve({ url: 'https://circle.example/invites/token' }) : original(url, init));
  const user = userEvent.setup(); const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(); show('/home/admin'); await user.click(await screen.findByRole('button', { name: 'Create invitation' }));
  expect(await screen.findByText('Send this private link through a trusted channel. Anyone with it can use it.')).toBeDefined(); await user.click(screen.getByRole('button', { name: 'Copy' })); expect(copy).toHaveBeenCalledWith('https://circle.example/invites/token');
});
it('changes password with Better Auth and reports errors without success', async () => {
  password.mockResolvedValue({ error: { code: 'INVALID_PASSWORD' } }); show('/home/account'); await userEvent.type(await screen.findByLabelText('Current password'), 'old-password'); await userEvent.type(screen.getByLabelText('New password'), 'new-password'); await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
  expect(password).toHaveBeenCalledWith({ currentPassword: 'old-password', newPassword: 'new-password' }); expect(await screen.findByRole('alert')).toBeDefined(); expect(screen.queryByText('Password changed.')).toBeNull(); expect(api.mock.calls.some(([url]) => url.startsWith('/api/connections'))).toBe(false);
});
it('manages passkeys and does not report a cancelled registration as success', async () => {
  add.mockResolvedValue({ data: null, error: null }); show('/home/account'); await userEvent.click(await screen.findByText('Manage Laptop')); await screen.findByDisplayValue('Laptop'); await userEvent.click(screen.getByRole('button', { name: 'Add a passkey' })); expect(await screen.findByRole('alert')).toBeDefined();
  const input = screen.getByDisplayValue('Laptop'); await userEvent.clear(input); await userEvent.type(input, 'Phone'); await userEvent.click(screen.getByRole('button', { name: 'Rename Laptop' })); expect(rename).toHaveBeenCalledWith({ id: 'key', name: 'Phone' });
  await userEvent.click(screen.getByRole('button', { name: 'Remove Laptop' })); expect(remove).toHaveBeenCalledWith({ id: 'key' });
});
it('uses the account language control to persist locale', async () => {
  show('/home/account'); await userEvent.selectOptions(await screen.findByLabelText('Account language'), 'hu'); expect(api).toHaveBeenCalledWith('/api/me', { method: 'PATCH', body: JSON.stringify({ locale: 'hu' }) });
});
const signed = 'client_id=unverified&redirect_uri=evil&scope=boglya%3Aread&sig=abc%2Bdef';
function consentResponse(status = 200, body: unknown = { clientName: 'Verified Agent', redirectHost: 'client.example:8443', levels: ['read', 'read+write', 'build'], subset: false }) { return new Response(JSON.stringify(body), { status }); }
it('shows registered client metadata, Build creation authority and exact future reach without a per-App picker', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(consentResponse())); show(`/home/consent?${signed}`);
  expect(await screen.findByText('Verified Agent')).toBeDefined(); expect(screen.getByText('Client name')).toBeDefined(); expect(screen.queryByText('Verified client name')).toBeNull(); expect(screen.getByLabelText(/Build/).closest('label')?.textContent).toContain('create Apps if you are a Builder'); expect(screen.getByText('client.example:8443')).toBeDefined(); expect(screen.getByText(/every App you can use now or in the future/)).toBeDefined();
  expect(screen.getByLabelText(/Build/).hasAttribute('disabled')).toBe(false); expect(screen.queryByText('unverified')).toBeNull(); expect(screen.queryByRole('combobox', { name: /App/ })).toBeNull();
});
it.each([true, false])('follows the successful provider redirect on consent accept=%s and preserves signed query', async accept => {
  const assign = vi.fn(); vi.stubGlobal('location', { origin: 'http://localhost:3000', assign }); const fetch = vi.fn().mockResolvedValueOnce(consentResponse()).mockResolvedValueOnce(consentResponse(200, { redirect: true, url: 'myagent://callback?code=ok' })); vi.stubGlobal('fetch', fetch);
  show(`/home/consent?${signed}`); await userEvent.click(await screen.findByRole('button', { name: accept ? 'Allow access' : 'Deny' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('myagent://callback?code=ok')); expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ accept, ...(accept ? { grant: 'read' } : {}), oauth_query: signed });
});
it('disables unrequested grants and rejects executable provider redirects', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(consentResponse(200, { clientName: 'Agent', redirectHost: 'safe.example', levels: ['read'], subset: true })).mockResolvedValueOnce(consentResponse(200, { redirect: true, url: 'javascript:alert(1)' })));
  show(`/home/consent?${signed}`); expect((await screen.findByLabelText(/Build/)).hasAttribute('disabled')).toBe(true); await userEvent.click(screen.getByRole('button', { name: 'Allow access' })); expect(await screen.findByRole('alert')).toBeDefined();
});
it('never shows unverified metadata for an invalid consent query', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(consentResponse(400, { error: 'invalid_request', error_description: 'bad query' }))); show(`/home/consent?${signed}`);
  expect((await screen.findByRole('alert')).textContent).toBe('This authorization request is invalid or expired. Start connecting again from your Agent.'); expect(screen.queryByText('unverified')).toBeNull(); expect(screen.queryByRole('button', { name: 'Allow access' })).toBeNull();
});
it('preserves the signed query when consent session expires', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(consentResponse(401, { error: 'invalid_request', error_description: 'Sign in required' }))); show(`/home/consent?${signed}`); expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeDefined(); expect(screen.getByLabelText('Current route').textContent).toBe(`/home/login?${signed}`);
});

it('uses the provider read+write grant value for Write access', async () => {
  const assign = vi.fn(); vi.stubGlobal('location', { origin: 'http://localhost:3000', assign }); const fetch = vi.fn().mockResolvedValueOnce(consentResponse()).mockResolvedValueOnce(consentResponse(200, { redirect: true, url: 'myagent://callback' })); vi.stubGlobal('fetch', fetch);
  show(`/home/consent?${signed}`); await userEvent.click(await screen.findByLabelText(/Write/)); await userEvent.click(screen.getByRole('button', { name: 'Allow access' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2)); expect(JSON.parse(fetch.mock.calls[1]![1].body).grant).toBe('read+write');
});
it('shows an existing read+write connection grant', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => url === '/api/connections' ? Promise.resolve([{ id: 'conn', clientName: 'Writer', grant: 'read+write', lastUsedAt: null }]) : original(url, init)); show('/home/connections'); expect(await screen.findByText('Write')).toBeDefined();
});

it('blocks sharing controls for non-Owners even on a direct route', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => url === '/api/apps/app?expand=true' ? Promise.resolve({ ...app, role: 'editor' }) : original(url, init)); show('/a/tasks/members');
  expect(await screen.findByRole('heading', { name: 'This page could not be found.' })).toBeDefined(); expect(screen.queryByRole('link', { name: 'Sharing' })).toBeNull(); expect(api.mock.calls.some(([url]) => url === '/api/circle/people')).toBe(false);
});
it('preserves consent query when the initial session has expired', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => url === '/api/me' ? Promise.reject({ code: 'UNAUTHORIZED' }) : original(url, init)); show(`/home/consent?${signed}`);
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeDefined(); expect(screen.getByLabelText('Current route').textContent).toBe(`/home/login?${signed}`);
});
it('does not navigate or declare success when the provider rejects consent', async () => {
  const assign = vi.fn(); vi.stubGlobal('location', { origin: 'http://localhost:3000', assign }); vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(consentResponse()).mockResolvedValueOnce(consentResponse(400, { error: 'invalid_request', error_description: 'expired' })));
  show(`/home/consent?${signed}`); await userEvent.click(await screen.findByRole('button', { name: 'Deny' })); expect(await screen.findByRole('alert')).toBeDefined(); expect(assign).not.toHaveBeenCalled(); expect(screen.getByLabelText('Current route').textContent).toBe(`/home/consent?${signed}`);
});
it('keeps invalid settings editable and does not announce success', async () => {
  operator = true; const original = api.getMockImplementation()!; api.mockImplementation((url, init) => init?.method === 'PATCH' ? Promise.reject({ code: 'VALIDATION_ERROR' }) : original(url, init)); show('/home/admin');
  const zone = await screen.findByLabelText('Default timezone'); await userEvent.clear(zone); await userEvent.type(zone, 'Invalid/Timezone'); await userEvent.click(screen.getByRole('button', { name: 'Save settings' })); expect(await screen.findByRole('alert')).toBeDefined(); expect(screen.getByDisplayValue('Invalid/Timezone')).toBeDefined(); expect(screen.queryByText('Settings saved.')).toBeNull();
});
it('toggles Builder and requires a reassignment notice before removal', async () => {
  operator = true; show('/home/admin'); await userEvent.click(await screen.findByLabelText('Builder: Ben')); expect(api).toHaveBeenCalledWith('/api/admin/people/ben', { method: 'PATCH', body: JSON.stringify({ isBuilder: true }) });
  await userEvent.click(screen.getByRole('button', { name: 'Remove Ben' })); expect(screen.getByText(/Apps they solely own move to the Operator/)).toBeDefined(); expect(api.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Confirm removal of Ben' })); expect(api).toHaveBeenCalledWith('/api/admin/people/ben', { method: 'DELETE' }); expect(screen.queryByRole('button', { name: 'Remove from App: Ada' })).toBeNull();
});

it('refreshes passkeys after registration even when the initial list is still pending', async () => {
  let release!: (value: unknown) => void;
  list.mockReturnValueOnce(new Promise(resolve => { release = resolve; })).mockResolvedValue({ data: [{ id: 'new-key', name: 'New passkey' }], error: null });
  const queries = show('/home/account'); await userEvent.click(await screen.findByRole('button', { name: 'Add a passkey' }));
  await act(async () => { release({ data: [], error: null }); });
  expect(await screen.findByText('Manage New passkey')).toBeDefined(); expect(queries.getQueryData(['passkeys'])).toEqual([{ id: 'new-key', name: 'New passkey' }]);
});
it('does not restore a revoked connection from a delayed background read', async () => {
  const queries = show('/home/connections'); await screen.findByText('Helpful Agent');
  const original = api.getMockImplementation()!, old = queries.getQueryData(['connections']); let release!: (value: unknown) => void;
  api.mockImplementation((url, init) => url === '/api/connections' ? new Promise(resolve => { release = resolve; }) : original(url, init));
  let read!: Promise<void>; act(() => { read = queries.refetchQueries({ queryKey: ['connections'] }); });
  await userEvent.click(screen.getByRole('button', { name: 'Revoke access: Helpful Agent' })); await userEvent.click(screen.getByRole('button', { name: 'Confirm revocation' })); await screen.findByText('No connected Agents.');
  await act(async () => { release(old); await read; });
  expect(screen.queryByText('Helpful Agent')).toBeNull(); expect(queries.getQueryData(['connections'])).toEqual([]);
});
it.each(['Account language'])('keeps the saved locale after a delayed session read from %s', async label => {
  const queries = show('/home/account'); await screen.findByLabelText('Account language');
  const original = api.getMockImplementation()!; let release!: (value: unknown) => void;
  api.mockImplementation((url, init) => url === '/api/me' ? init?.method === 'PATCH' ? Promise.resolve({ ...me, locale: 'hu' }) : new Promise(resolve => { release = resolve; }) : original(url, init));
  let read!: Promise<void>; act(() => { read = queries.refetchQueries({ queryKey: ['me'] }); });
  await userEvent.selectOptions(screen.getByLabelText(label), 'hu'); await screen.findByRole('heading', { name: 'Fiók' });
  await act(async () => { release(me); await read; });
  expect(queries.getQueryData(['me'])).toMatchObject({ locale: 'hu' }); expect(screen.getByRole('heading', { name: 'Fiók' })).toBeDefined(); expect(document.documentElement.lang).toBe('hu');
});
it('keeps saved Admin settings after a delayed background read', async () => {
  operator = true; const queries = show('/home/admin'); const quota = await screen.findByLabelText('App quota per Builder');
  const old = queries.getQueryData(['admin', 'settings']) as object, original = api.getMockImplementation()!; let release!: (value: unknown) => void;
  api.mockImplementation((url, init) => url === '/api/admin/settings' ? init?.method === 'PATCH' ? Promise.resolve({ ...old, appQuotaPerBuilder: 12 }) : new Promise(resolve => { release = resolve; }) : original(url, init));
  let read!: Promise<void>; act(() => { read = queries.refetchQueries({ queryKey: ['admin', 'settings'] }); });
  await userEvent.clear(quota); await userEvent.type(quota, '12'); await userEvent.click(screen.getByRole('button', { name: 'Save settings' })); await screen.findByText('Settings saved.');
  await act(async () => { release(old); await read; });
  expect(queries.getQueryData(['admin', 'settings'])).toMatchObject({ appQuotaPerBuilder: 12 }); expect((screen.getByLabelText('App quota per Builder') as HTMLInputElement).value).toBe('12');
});

it('deletes the App only after its exact name is typed, then returns Home', async () => {
  show('/a/tasks/settings');
  await userEvent.click(await screen.findByRole('button', { name: 'Delete App' }));
  const confirm = screen.getByRole('button', { name: 'Move to App Trash' }), input = screen.getByLabelText('App name');
  expect(screen.getByText('To confirm, type the App name: Tasks')).toBeDefined();
  await userEvent.type(input, 'tasks'); expect(confirm.matches(':disabled')).toBe(true);
  await userEvent.clear(input); await userEvent.type(input, 'Tasks'); expect(confirm.matches(':disabled')).toBe(false);
  await userEvent.click(confirm);
  expect(api).toHaveBeenCalledWith('/api/apps/app', { method: 'DELETE', body: JSON.stringify({ name: 'Tasks' }) });
  await waitFor(() => expect(screen.getByLabelText('Current route').textContent).toBe('/home/'));
  await userEvent.click(await screen.findByRole('button', { name: /^Restore$/ }));
  expect(api).toHaveBeenCalledWith('/api/app-trash/app/restore', { method: 'POST' });
});
it('offers Delete App to Owners only', async () => {
  const original = api.getMockImplementation()!; api.mockImplementation((url, init) => url === '/api/apps/app?expand=true' ? Promise.resolve({ ...app, role: 'editor' }) : original(url, init)); show('/a/tasks/settings');
  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeDefined(); expect(screen.queryByRole('button', { name: 'Delete App' })).toBeNull();
});

it.each(['owner', 'editor', 'contributor', 'viewer'])('allows %s to change phone navigation on this device without a server write', async role => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url, init) => url === '/api/apps/app?expand=true' ? Promise.resolve({ ...app, role }) : original(url, init));
  show('/a/tasks/settings');
  const navigation = await screen.findByRole('combobox', { name: 'Navigation' });
  expect(navigation.textContent).toBe('App default (Menu)TabsMenu');
  await userEvent.selectOptions(navigation, 'tabs');
  expect(screen.getByRole('button', { name: 'App management' })).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('boglya-app-navigation')!)).toEqual({ app: 'tabs' });
  await userEvent.selectOptions(navigation, 'menu');
  expect(screen.getByRole('button', { name: 'Views' })).toBeTruthy();
  await userEvent.selectOptions(navigation, '');
  expect(JSON.parse(localStorage.getItem('boglya-app-navigation')!)).toEqual({});
  expect(api.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it('names the declared App default and translates the navigation choice naturally into Hungarian', async () => {
  const original = api.getMockImplementation()!;
  api.mockImplementation((url, init) => url === '/api/apps/app?expand=true' ? Promise.resolve({ ...app, spec: { ...spec, navigation: 'tabs' }, expanded: { spec: { ...spec, navigation: 'tabs' }, derived: [] } }) : original(url, init));
  show('/a/tasks/settings');
  const navigation = await screen.findByRole('combobox', { name: 'Navigation' });
  expect(navigation.textContent).toBe('App default (Tabs)TabsMenu');
  act(() => setLocale('hu'));
  expect(screen.getByRole('heading', { name: 'Általános' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Navigáció' }).textContent).toBe('Az App alapértelmezése (Fülek)FülekMenü');
});
it('App Trash: restores, deletes one permanently, and empties exactly the listed Apps after a confirmation that names the count', async () => {
  let trash = [{ appId: 'a1', slug: 'one', name: 'One', deletedAt: '2026-11-01T10:00:00.000Z', purgeAt: '2026-12-01T10:00:00.000Z' }, { appId: 'a2', slug: 'two', name: 'Two', deletedAt: '2026-11-02T10:00:00.000Z', purgeAt: '2026-12-02T10:00:00.000Z' }, { appId: 'a3', slug: 'three', name: 'Three', deletedAt: '2026-11-03T10:00:00.000Z', purgeAt: '2026-12-03T10:00:00.000Z' }];
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/app-trash') return trash;
    const id = /^\/api\/app-trash\/(a\d)/.exec(url)?.[1];
    if (id && url.endsWith('/restore')) { trash = trash.filter(a => a.appId !== id); return undefined; }
    if (id && init?.method === 'DELETE') { trash = trash.filter(a => a.appId !== id); return { apps: 1, records: 0 }; }
    if (url === '/api/app-trash/empty') { const ids = JSON.parse(String(init?.body)).ids as string[]; trash = trash.filter(a => !ids.includes(a.appId)); return { apps: ids.length, records: 0 }; }
    return original(url, init);
  });
  show('/'); await userEvent.click(await screen.findByRole('link', { name: 'App Trash' }));
  expect(await screen.findByRole('heading', { name: 'App Trash', level: 1 })).toBeDefined();
  expect(screen.getByText('Deleted permanently on December 1, 2026')).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Restore One' }));
  await waitFor(() => expect(screen.queryByText('One')).toBeNull());
  expect(api).toHaveBeenCalledWith('/api/app-trash/a1/restore', { method: 'POST' });
  await userEvent.click(screen.getByRole('button', { name: 'Delete permanently: Two' }));
  expect(screen.getByRole('heading', { name: 'Delete Two permanently?' })).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(trash).toHaveLength(2);
  await userEvent.click(screen.getByRole('button', { name: 'Empty Trash' }));
  expect(screen.getByText('Permanently delete these 2 Apps and all their items? This cannot be undone.')).toBeDefined();
  await userEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
  expect(api).toHaveBeenCalledWith('/api/app-trash/empty', { method: 'POST', body: JSON.stringify({ ids: ['a2', 'a3'] }) });
  expect(await screen.findByText('The App Trash is empty.')).toBeDefined();
});
it('shows process version and internal failure count to the Operator', async () => {
  operator = true; show('/home/admin');
  expect(await screen.findByText(`Version: ${version}`)).toBeDefined();
  expect(await screen.findByText('Internal failures since startup: 3')).toBeDefined();
});
