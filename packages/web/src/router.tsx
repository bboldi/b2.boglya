import { notificationDestination } from './notifications';
import { useAppMode } from './install';
import { clearDrafts } from './drafts';
import { clearViewState } from './view-state';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { chooseLocale, setLocale, t, useLocale, type Locale } from './i18n';
import { Login } from './screens/Login';
import { Setup } from './screens/Setup';
import { Invite } from './screens/Invite';
import { Recover } from './screens/Recover';
import { Account } from './screens/Account';
import { Notifications } from './screens/Notifications';
import { Connections } from './screens/Connections';
import { Admin } from './screens/Admin';
import { Consent } from './screens/Consent';
import { Home } from './screens/Home';
import { AppTrash } from './screens/AppTrash';
import { AppShell } from './screens/AppShell';
import { ErrorNotice } from './screens/Feedback';
import { AnnouncerProvider } from './announce';
import { Icon } from './icons';
import { DraftProvider } from './navigation';
import { HOME, homePath, legacyPath } from './paths';
import { Button, buttonVariants } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
export type Me = { personId: string; name: string; email: string; locale: Locale; isOperator: boolean; isBuilder: boolean };
export function useMe() {
  return useQuery({ queryKey: ['me'], retry: false, queryFn: async ({ signal }) => {
    try { return await api<Me>('/api/me', { signal }); } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'UNAUTHORIZED') return null;
      throw error;
    }
  } });
}
export function Shell() {
  const locale = useLocale();
  const { data: me } = useMe();
  const queries = useQueryClient();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => { if (me === null) { clearDrafts(); clearViewState(); } }, [me]);
  useEffect(() => { if (me) setLocale(chooseLocale(me.locale)); }, [me?.locale]);
  useEffect(() => { main.current?.focus(); }, [pathname]);
  async function changeLocale(next: Locale) {
    setError(undefined); setBusy(true);
    try {
      if (me) {
        const updated = await api<Me>('/api/me', { method: 'PATCH', body: JSON.stringify({ locale: next }) });
        await queries.cancelQueries({ queryKey: ['me'], exact: true });
        queries.setQueryData(['me'], updated);
      }
      setLocale(next);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  const here = (path: string) => (path === HOME ? pathname === HOME || pathname === homePath('app-trash') || pathname.startsWith('/a/') : pathname.startsWith(path)) ? 'page' : undefined;
  const inApp = pathname.startsWith('/a/'), appMode = useAppMode();
  return <DraftProvider><AnnouncerProvider>
    <a className="skip-link" href="#main">{t('skip')}</a>
    <div className={`site-frame${me ? ' signed-in' : ''}${inApp ? ' in-app' : ''}${appMode ? ' app-mode' : ''}`}>
      <header className="site-header">
        {appMode ? <span className="brand"><img src="/icon.svg" alt="" />{t('brand')}</span> : <Link className="brand" to={HOME}><img src="/icon.svg" alt="" />{t('brand')}</Link>}
        {!me && <div className="language-control"><label className="sr-only" htmlFor="locale">{t('language')}</label><NativeSelect id="locale" size="sm" wrapperClassName="w-auto" value={locale} disabled={busy} onChange={event => void changeLocale(event.target.value as Locale)}><option value="en">{t('english')}</option><option value="hu">{t('hungarian')}</option></NativeSelect></div>}
        {me && appMode && <nav className="global-nav" aria-label={t('navigation')}>
          {/* An installed App keeps its window to its own pages; the rest of Boglya opens in the browser. */}
          <a href={homePath('connections')} target="_blank" rel="noopener"><Icon name="sparkles" />{t('connections')}<span className="sr-only"> {t('appMode.external')}</span></a>
          <a href={homePath('account')} target="_blank" rel="noopener"><Icon name="users" />{t('account')}<span className="sr-only"> {t('appMode.external')}</span></a>
        </nav>}
        {me && !appMode && <nav className="global-nav" aria-label={t('navigation')}>
          <Link aria-current={here(HOME)} to={HOME}><Icon name="house" />{t('apps.title')}</Link>
          <Link aria-current={here(homePath('connections'))} to={homePath('connections')}><Icon name="sparkles" />{t('connections')}</Link>
          <Link aria-current={here(homePath('account'))} to={homePath('account')}><Icon name="users" />{t('account')}</Link>
          {!!me.isOperator && <Link className="desktop-admin" aria-current={here(homePath('admin'))} to={homePath('admin')}><Icon name="wrench" />{t('admin')}</Link>}
        </nav>}
      </header>
      <main id="main" className="page" tabIndex={-1} ref={main}><ErrorNotice error={error} />{me && pathname !== homePath('account') && pathname !== homePath('consent') && <Notifications key={me.personId} invitationFor={me.personId} />}<Outlet /></main>
    </div>
  </AnnouncerProvider></DraftProvider>;
}
function SignedIn() {
  const location = useLocation();
  const { data: me, error, isPending, refetch } = useMe();
  if (isPending) return <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>;
  if (error) return <section className="panel"><div className="panel-body"><ErrorNotice error={error} /><Button variant="tonal" className="self-start" onClick={() => void refetch()}>{t('retry')}</Button></div></section>;
  return me ? <Outlet /> : <Navigate to={location.pathname === homePath('consent') ? `${homePath('login')}${location.search}` : notificationDestination(location.pathname) ? `${homePath('login')}?next=${encodeURIComponent(location.pathname)}` : homePath('login')} replace />;
}
/** `/home` without the slash is outside Boglya's scope (`/home/`): it goes to HOME, as the server does. */
function HomeScope() {
  const { pathname, search, hash } = useLocation();
  return pathname === '/home' ? <Navigate to={HOME + search + hash} replace /> : <Outlet />;
}
/** An old path (before Boglya's screens moved under HOME) goes to its new one, with its query and hash; anything else is not found. */
function NotFound() {
  const { pathname, search, hash } = useLocation();
  const moved = legacyPath(pathname);
  if (moved) return <Navigate to={moved + search + hash} replace />;
  return <section className="panel"><div className="panel-body"><h1>{t('notfound')}</h1><Link className={buttonVariants({ className: 'self-start' })} to={HOME}>{t('continue')}</Link></div></section>;
}
export function AppRoutes() {
  useLocale();
  return <Routes><Route element={<Shell />}>
    <Route path="home" element={<HomeScope />}>
      <Route element={<SignedIn />}><Route index element={<Home />} /><Route path="app-trash" element={<AppTrash />} /><Route path="account" element={<Account />} /><Route path="connections" element={<Connections />} /><Route path="admin" element={<Admin />} /><Route path="consent" element={<Consent />} /></Route>
      <Route path="login" element={<Login />} />
      <Route path="setup" element={<Setup />} />
      <Route path="invites/:token" element={<Invite />} />
      <Route path="recover/:token" element={<Recover />} />
    </Route>
    <Route element={<SignedIn />}><Route path="a/:slug/members" element={<AppShell members />} /><Route path="a/:slug" element={<AppShell />} /><Route path="a/:slug/v/:viewKey" element={<AppShell />} /><Route path="a/:slug/r/:rid" element={<AppShell />} /><Route path="a/:slug/new/:entityKey" element={<AppShell />} /><Route path="a/:slug/trash" element={<AppShell trash />} /><Route path="a/:slug/history" element={<AppShell history />} /><Route path="a/:slug/settings" element={<AppShell settings />} /></Route>
    <Route index element={<NotFound />} />
    <Route path="*" element={<NotFound />} />
  </Route></Routes>;
}
