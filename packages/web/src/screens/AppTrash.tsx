import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAnnounce } from '../announce';
import { t, useLocale } from '../i18n';
import { AppIcon } from '../AppIcon';
import { Sheet } from '../Sheet';
import { ErrorNotice, QueryFailure } from './Feedback';
import { ArrowLeftIcon, Trash2Icon, Undo2Icon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { HOME } from '../paths';

/** `GET /api/app-trash`: the trashed Apps the person is Owner of. */
export type TrashedApp = { appId: string; slug: string; name: string; icon?: string; accentColor?: string; deletedAt: string; purgeAt: string };
export const useAppTrash = () => useQuery({ queryKey: ['app-trash'], queryFn: ({ signal }) => api<TrashedApp[]>('/api/app-trash', { signal }), retry: false });

/** The App Trash, reached from Home: Restore, Delete permanently, and Empty Trash for exactly the Apps listed. */
export function AppTrash() {
  const queries = useQueryClient(), query = useAppTrash(), announce = useAnnounce(), locale = useLocale();
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  // What the confirm dialog is about: one App, or every App listed when Empty Trash was pressed.
  const [confirming, setConfirming] = useState<{ ids: string[]; one?: TrashedApp }>();
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['app-trash'] }), queries.invalidateQueries({ queryKey: ['apps'] })]);
  async function restore(app: TrashedApp) {
    setBusy(true); setError(undefined);
    try { await api(`/api/app-trash/${app.appId}/restore`, { method: 'POST' }); await refresh(); announce(t('appTrash.restored', { name: app.name })); }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  // Purges exactly the Apps the person confirmed; an App trashed after the confirmation stays in the App Trash.
  async function purge({ ids, one }: { ids: string[]; one?: TrashedApp }) {
    setBusy(true); setError(undefined); let purged = 0;
    try {
      if (one) purged += (await api<{ apps: number }>(`/api/app-trash/${one.appId}`, { method: 'DELETE' })).apps;
      else for (let offset = 0; offset < ids.length; offset += 100)
        purged += (await api<{ apps: number }>('/api/app-trash/empty', { method: 'POST', body: JSON.stringify({ ids: ids.slice(offset, offset + 100) }) })).apps;
      setConfirming(undefined);
    } catch (cause) { setError(cause); }
    if (purged) announce(t('appTrash.purged', { n: purged }));
    await refresh(); setBusy(false);
  }
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(iso));
  const apps = query.data ?? [];
  return <section className="screen-stack max-w-3xl">
    <Link className={buttonVariants({ variant: 'quiet', size: 'sm', className: 'self-start' })} to={HOME}><ArrowLeftIcon aria-hidden="true" />{t('apps')}</Link>
    <div className="collection-heading"><h1 id="app-trash-title" className="screen-title">{t('appTrash')}</h1>
      {apps.length > 0 && <Button variant="danger" size="sm" disabled={busy} onClick={() => { setError(undefined); setConfirming({ ids: apps.map(app => app.appId) }); }}><Trash2Icon aria-hidden="true" />{t('trash.emptyButton')}</Button>}</div>
    <p className="muted">{t('appTrash.note')}</p>
    {!confirming && <ErrorNotice error={error} />}
    {busy && !confirming && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    {query.error ? <QueryFailure error={query.error} retry={() => void query.refetch()} />
      : query.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>
      : !apps.length ? <div className="panel"><div className="empty-state"><span className="empty-state-icon" aria-hidden="true"><Trash2Icon /></span><p>{t('appTrash.empty')}</p></div></div>
      : <ul className="record-list" aria-labelledby="app-trash-title">{apps.map(app => <li className="record-row stack-narrow" key={app.appId}>
          <div className="record-lead px-2"><AppIcon name={app.name} icon={app.icon} accentColor={app.accentColor} size="sm" /></div>
          <div className="record-main"><span className="record-title">{app.name}</span><div className="record-support">{t('appTrash.purgeOn', { date: date(app.purgeAt) })}</div></div>
          <div className="record-trail">
            <Button variant="ghost" size="sm" disabled={busy} aria-label={t('appTrash.restore', { name: app.name })} onClick={() => void restore(app)}><Undo2Icon aria-hidden="true" />{t('restore')}</Button>
            <Button variant="danger" size="sm" disabled={busy} aria-label={t('appTrash.purgeOne', { name: app.name })} onClick={() => { setError(undefined); setConfirming({ ids: [app.appId], one: app }); }}><Trash2Icon aria-hidden="true" />{t('trash.purgeButton')}</Button>
          </div>
        </li>)}</ul>}
    <Sheet title={confirming?.one ? t('appTrash.purgeOneTitle', { name: confirming.one.name }) : t('appTrash.emptyTitle')} open={!!confirming} onClose={() => setConfirming(undefined)} busy={busy}>
      <p>{confirming?.one ? t('appTrash.purgeOneHelp') : t('appTrash.emptyConfirm', { n: confirming?.ids.length ?? 0 })}</p>
      <ErrorNotice error={error} />
      <div className="sheet-actions"><Button variant="ghost" disabled={busy} onClick={() => setConfirming(undefined)}>{t('cancel')}</Button><Button variant="destructive" disabled={busy} onClick={() => confirming && void purge(confirming)}>{t('trash.purgeButton')}</Button></div>
    </Sheet>
  </section>;
}
