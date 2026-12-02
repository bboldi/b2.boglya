import { AppImport } from './AppArchive';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { t } from '../i18n';
import type { AppSummary } from '../runtime';
import { AppIcon } from '../AppIcon';
import { ErrorNotice } from './Feedback';
import { useMe } from '../router';
import { setHidden } from './AppSettings';
import { SearchIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { HOME, homePath } from '../paths';
import { documentAppSlug } from '../install';
import { useAnnounce } from '../announce';
export function useApps() { return useQuery({ queryKey: ['apps'], queryFn: ({ signal }) => api<AppSummary[]>('/api/apps', { signal }), retry: false }); }
export function Home() {
  const apps = useApps(), me = useMe();
  const [search, setSearch] = useState('');
  const shown = apps.data?.filter(app => !app.hidden), hidden = apps.data?.filter(app => app.hidden) ?? [];
  const matches = shown?.filter(app => app.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <section className="home-screen"><DeletedAppNotice /><header className="page-header"><h1>{t('home.title')}</h1><p className="muted">{t('apps.title')}</p></header>
    {(shown?.length ?? 0) > 8 && <div className="home-search"><label className="sr-only" htmlFor="app-search">{t('home.search')}</label><div className="search-bar"><SearchIcon aria-hidden="true" /><input type="search" id="app-search" value={search} maxLength={100} placeholder={t('home.search')} onChange={event => setSearch(event.target.value)} />{search && <Button variant="ghost" size="sm" onClick={() => setSearch('')}>{t('clear')}</Button>}</div></div>}
    {apps.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>
      : apps.error ? <div className="flex max-w-xl flex-col gap-3"><ErrorNotice error={apps.error} /><Button variant="tonal" className="self-start" onClick={() => void apps.refetch()}>{t('retry')}</Button></div>
      : shown?.length ? <><ul className="app-grid">{matches?.map(app => <li key={app.appId}>
          <Link className="app-grid-link" to={`/a/${app.slug}/`} title={app.description ? `${app.name} — ${app.description}` : app.name} aria-label={app.description ? undefined : t('app.tile', { name: app.name, role: t(`role.${app.role}`) })}>
            <AppIcon name={app.name} icon={app.icon} accentColor={app.accentColor} />
            <span className="app-grid-label">{app.name}</span>
            <span className="app-description">{app.description}</span>
            {app.role !== 'owner' && <Badge variant="outline">{t(`role.${app.role}`)}</Badge>}</Link></li>)}</ul>{!matches?.length && <p role="status">{t('home.noMatches')}</p>}</>
      : hidden.length ? <p>{t('home.allHidden')}</p> : <div className="panel max-w-xl"><div className="empty-state"><AppIcon name="?" icon="sparkles" /><h2>{t('home.emptyTitle')}</h2><p>{t(me.data?.isBuilder ? 'home.empty' : 'home.memberEmpty')}</p>{me.data?.isBuilder && <Link className={buttonVariants({ className: 'mt-2' })} to={homePath('connections')}>{t('home.connect')}</Link>}</div></div>}
    {me.data?.isBuilder && <AppImport />}
    {hidden.length > 0 && <HiddenApps apps={hidden} />}
    {!apps.isPending && !apps.error && <Link className={buttonVariants({ variant: 'quiet', size: 'sm', className: 'mt-8' })} to={homePath('app-trash')}><Trash2Icon aria-hidden="true" />{t('appTrash')}</Link>}
  </section>;
}

/** The confirmed deletion's undo offer crosses the App-to-Home document load in history state, then is consumed once. */
function DeletedAppNotice() {
  const { state } = useLocation(), announce = useAnnounce(), queries = useQueryClient();
  const handled = useRef(false);
  useEffect(() => {
    // The old App document may briefly render Home before DocumentNavigation reloads it. Consume only in Home's HTML.
    if (handled.current || documentAppSlug() !== null || !state || typeof state !== 'object') return;
    const deletion = state.deletedApp;
    if (!deletion || typeof deletion !== 'object' || typeof deletion.appId !== 'string' || typeof deletion.name !== 'string' || typeof deletion.expiresAt !== 'number') return;
    handled.current = true;
    const remaining = deletion.expiresAt - Date.now();
    if (remaining <= 0) return;
    // A per-tab receipt prevents replay after Back/reload, without a second navigation racing the next user action.
    try {
      const receipt = JSON.stringify([deletion.appId, deletion.expiresAt]);
      if (sessionStorage.getItem('boglya.deletedAppNotice') === receipt) return;
      sessionStorage.setItem('boglya.deletedAppNotice', receipt);
    } catch { /* Without storage the offer is still bounded by its original expiry. */ }
    announce(t('deleteApp.done', { name: deletion.name }), { label: t('restore'), scope: HOME, exact: true, duration: Math.min(remaining, 10000), run: async () => {
      await api(`/api/app-trash/${encodeURIComponent(deletion.appId)}/restore`, { method: 'POST' });
      await Promise.all([queries.invalidateQueries({ queryKey: ['apps'] }), queries.invalidateQueries({ queryKey: ['app-trash'] })]);
    } });
  }, [state, announce, queries]);
  return null;
}
function HiddenApps({ apps }: { apps: AppSummary[] }) {
  const queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  async function unhide(appId: string) {
    setBusy(true); setError(undefined);
    try { await setHidden(appId, false); await queries.invalidateQueries({ queryKey: ['apps'] }); }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <details className="disclosure mt-8 max-w-xl"><summary>{t('home.hidden', { n: apps.length })}</summary>
    <ul className="record-list mt-2">{apps.map(app => <li key={app.appId} className="record-row">
      <div className="record-lead px-2"><AppIcon name={app.name} icon={app.icon} accentColor={app.accentColor} size="sm" /></div>
      <div className="record-main"><Link className="record-title" to={`/a/${app.slug}/`}>{app.name}</Link></div>
      <div className="record-trail"><Button variant="tonal" size="sm" disabled={busy} aria-label={`${t('settings.unhide')}: ${app.name}`} onClick={() => void unhide(app.appId)}>{t('settings.unhide')}</Button></div>
    </li>)}</ul>
    <ErrorNotice error={error} />
  </details>;
}
