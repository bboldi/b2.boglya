import { Sheet } from '../Sheet';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { t, useLocale } from '../i18n';
import { ErrorNotice, QueryFailure } from './Feedback';
import type { Grant } from './Consent';
import { CopyIcon, PlugIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
type Connection = { id: string; clientName: string; grant: Grant; createdAt: string; lastUsedAt: string | null };
export function Connections() {
  const locale = useLocale(), [removing, setRemoving] = useState<Connection>(), [copied, setCopied] = useState(false);
  const queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const query = useQuery({ queryKey: ['connections'], retry: false, queryFn: ({ signal }) => api<Connection[]>('/api/connections', { signal }) });
  async function revoke(id: string) {
    setBusy(true); setError(undefined);
    try { await api(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }); await queries.cancelQueries({ queryKey: ['connections'], exact: true }); queries.setQueryData<Connection[]>(['connections'], rows => rows?.filter(row => row.id !== id)); setRemoving(undefined); }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <section className="screen-stack"><header className="page-header"><h1 id="connections-title">{t('connections')}</h1></header>{!removing && <ErrorNotice error={error} />}
    <div className="connection-endpoint"><p>{t('connections.connect')}</p><code>{location.origin}/mcp</code><Button variant="tonal" size="sm" onClick={() => { void navigator.clipboard.writeText(`${location.origin}/mcp`).then(() => setCopied(true), cause => setError(cause)); }}><CopyIcon aria-hidden="true" />{t('copy')}</Button>{copied && <p role="status">{t('copied')}</p>}</div>
    <Sheet title={t('connections.revoke')} open={!!removing} onClose={() => setRemoving(undefined)} busy={busy}><p>{t('connections.revokeHelp')}</p><ErrorNotice error={error} /><div className="sheet-actions"><Button variant="ghost" disabled={busy} onClick={() => setRemoving(undefined)}>{t('cancel')}</Button><Button variant="destructive" disabled={busy} onClick={() => removing && void revoke(removing.id)}>{t('connections.confirm')}</Button></div></Sheet>
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    {query.error ? <QueryFailure error={query.error} retry={() => void query.refetch()} /> : query.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : !query.data.length ? <div className="empty-state"><span className="empty-state-icon" aria-hidden="true"><PlugIcon /></span><p>{t('connections.empty')}</p></div> :
      <ul className="record-list" aria-labelledby="connections-title">{query.data.map(row => <li className="record-row" key={row.id}>
        <div className="record-main"><div className="record-headline"><span className="record-title">{row.clientName}</span><Badge variant="outline" title={t('consent.grant')}>{t(`grant.${row.grant}`)}</Badge></div><div className="record-support"><span className="record-meta"><span className="record-meta-label">{t('connections.lastUse')}: </span>{row.lastUsedAt ? <time dateTime={row.lastUsedAt}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(row.lastUsedAt))}</time> : t('connections.never')}</span></div></div>
        <div className="record-trail"><Button variant="danger" size="sm" disabled={busy} aria-label={t('connections.revokeName', { name: row.clientName })} onClick={() => { setError(undefined); setRemoving(row); }}>{t('connections.revoke')}</Button></div>
      </li>)}</ul>}
  </section>;
}
