import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAnnounce } from '../announce';
import { canRead, recordTitle, canWrite, type App, type RecordOut } from '../runtime';
import { FieldValue } from '../fields/FieldValue';
import { t } from '../i18n';
import { ErrorNotice, QueryFailure } from './Feedback';
import { Trash2Icon, Undo2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
export function Trash({ app, personId }: { app: App; personId: string }) {
  const queries = useQueryClient(), query = useQuery({ queryKey: ['trash', app.appId], queryFn: ({ signal }) => api<RecordOut[]>(`/api/apps/${app.appId}/trash`, { signal }), retry: false });
  const [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false), [confirming, setConfirming] = useState<string[]>(), [result, setResult] = useState('');
  const announce = useAnnounce(), emptyButton = useRef<HTMLButtonElement>(null), confirmButton = useRef<HTMLButtonElement>(null);
  async function restore(record: RecordOut) { setBusy(true); setError(undefined); try { await api(`/api/apps/${app.appId}/records/${record.id}/restore`, { method: 'POST' }); await Promise.all([queries.invalidateQueries({ queryKey: ['trash', app.appId] }), queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record', record.id] })]); } catch (cause) { setError(cause); } finally { setBusy(false); } }
  // Purges exactly the ids the owner confirmed; Records trashed after the confirmation stay in Trash.
  async function purge(ids: string[]) {
    setBusy(true); setError(undefined); let purged = 0;
    try { for (let offset = 0; offset < ids.length; offset += 100) { const batch = ids.slice(offset, offset + 100); await api(`/api/apps/${app.appId}/trash/purge`, { method: 'POST', body: JSON.stringify({ ids: batch }) }); purged += batch.length; } }
    catch (cause) { setError(cause); }
    const message = t('trash.purged', { n: purged }); setResult(message); announce(message); setConfirming(undefined);
    await queries.invalidateQueries({ queryKey: ['trash', app.appId] }); setBusy(false);
  }
  if (query.error) return <QueryFailure error={query.error} retry={() => void query.refetch()} />;
  const records = query.data?.filter(record => canRead(app, personId, record)) ?? [];
  return <><div className="collection-heading"><h2 id="trash-title">{t('trash')}</h2>
    {app.role === 'owner' && records.length > 0 && !confirming && <Button ref={emptyButton} variant="danger" size="sm" disabled={busy} onClick={() => { setResult(''); setConfirming(records.map(record => record.id)); requestAnimationFrame(() => confirmButton.current?.focus()); }}><Trash2Icon aria-hidden="true" />{t('trash.emptyButton')}</Button>}</div>
    {confirming && <div className="confirm-bar" role="group" aria-label={t('trash.purgeConfirm', { n: confirming.length })}>
      <span>{t('trash.purgeConfirm', { n: confirming.length })}</span>
      <Button ref={confirmButton} variant="destructive" size="sm" disabled={busy} onClick={() => void purge(confirming)}>{t('trash.purgeButton')}</Button>
      <Button variant="quiet" size="sm" className="text-inherit" disabled={busy} onClick={() => { setConfirming(undefined); requestAnimationFrame(() => emptyButton.current?.focus()); }}>{t('cancel')}</Button>
    </div>}
    {result && <p>{result}</p>}<ErrorNotice error={error} />
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    {query.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : !records.length ? <div className="empty-state"><span className="empty-state-icon" aria-hidden="true"><Trash2Icon /></span><p>{t('trash.empty')}</p></div> :
      <ul className="record-list" aria-labelledby="trash-title">{records.map(record => { const entity = app.expanded.spec.entities.find(e => e.key === record.entity), name = recordTitle(entity, record); return <li className="record-row" key={record.id}>
        <div className="record-main"><span className="record-title">{entity ? <FieldValue app={app} field={entity.fields.find(field => field.key === entity.titleField)!} value={record.values[entity.titleField] ?? record.id} /> : name}</span><div className="record-support">{entity?.label}</div></div>
        {canWrite(app, personId, record) && <div className="record-trail"><Button variant="ghost" size="sm" disabled={busy} aria-label={t('restore.record', { name })} onClick={() => void restore(record)}><Undo2Icon aria-hidden="true" />{t('restore')}</Button></div>}
      </li>; })}</ul>}
  </>;
}
