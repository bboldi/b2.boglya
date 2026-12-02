import { RecordHistory } from './History';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldRef } from '@boglya/app-spec/types';
import { api } from '../api';
import { recordUndo, useWriteIntent, type RecordWrite } from '../writes';
import { useAnnounce } from '../announce';
import { t } from '../i18n';
import { canRead, canWrite, useRuntime, type RecordOut } from '../runtime';
import { Sheet } from '../Sheet';
import { FieldValue, FieldWarning } from '../fields/FieldValue';
import { ErrorNotice, QueryFailure } from './Feedback';
import { RecordForm } from './RecordForm';
import { RelatedRecords } from './RelatedRecords';
import { EmphasisLabels } from '../views/EmphasisLabels';
import { emphasisClass, refKey, type Shown } from '../views/model';
import { knownOf, passOrigin, returnPath } from '../views/variables';
import { ArrowLeftIcon, LockIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Notice } from '@/components/ui/notice';

/** A Record's detail: the Fields of its Entity's `detail` in order and in groups, each shown and emphasised as the server evaluated it; derived Fields are read-only and a yes/no Field is a switch. */
export function RecordDetail({ rid }: { rid: string }) {
  const { app, personId } = useRuntime(), [params] = useSearchParams(), navigate = useNavigate(), announce = useAnnounce(), queries = useQueryClient();
  const query = useQuery({ queryKey: ['record', rid, app.appId], queryFn: ({ signal }) => api<RecordOut>(`/api/apps/${app.appId}/records/${rid}`, { signal }), retry: false });
  const presentation = useQuery({ queryKey: ['record', rid, app.appId, 'detail', app.seq], queryFn: ({ signal }) => api<{ fields: Record<string, Shown> }>(`/api/apps/${app.appId}/records/${rid}/detail`, { signal }), retry: false });
  const [editing, setEditing] = useState(params.get('edit') === '1'), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [audience, setAudience] = useState<'shared' | 'private'>();
  const writeIntent = useWriteIntent();
  if (query.error || presentation.error) return <QueryFailure error={query.error ?? presentation.error} retry={() => { void query.refetch(); void presentation.refetch(); }} />;
  if (query.isPending || presentation.isPending) return <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>;
  const record = query.data, entity = app.expanded.spec.entities.find(candidate => candidate.key === record.entity);
  if (!entity || !canRead(app, personId, record)) return <h2>{t('notfound')}</h2>;
  const origin = passOrigin(params, app.expanded.spec.views ?? [], knownOf(app));
  const destination = returnPath(app.slug, app.expanded.spec.views ?? [], params, knownOf(app)), write = canWrite(app, personId, record);
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['trash', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
  async function mutate(path: string, method: string, body?: unknown) {
    setBusy(true); setError(undefined);
    try {
      const out = await (method === 'PATCH' ? writeIntent : api)<RecordWrite>(`/api/apps/${app.appId}/records/${rid}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (method === 'DELETE') {
        queries.removeQueries({ queryKey: ['record', rid] }); await Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['trash', app.appId] })]);
        announce(t('trash.moved', { n: 1 }), { label: t('undo'), scope: `/a/${app.slug}`, run: async () => { await api(`/api/apps/${app.appId}/records/${rid}/restore`, { method: 'POST' }); await refresh(); } });
        navigate(destination);
      } else {
        await refresh(); setAudience(undefined);
        announce(t('saved'), method === 'PATCH' && out.undo ? { label: t('undo'), scope: `/a/${app.slug}/r/${rid}`, exact: true, duration: 8000, done: t('undone'), run: recordUndo(app.appId, rid, out.undo, refresh) } : undefined);
      }
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  const titleField = entity.fields.find(field => field.key === entity.titleField);
  const groups = entity.detail?.groups ?? [{ label: '', fields: entity.detail?.fields ?? [] }];
  const row = (ref: FieldRef) => {
    const field = entity.fields.find(candidate => candidate.key === refKey(ref)), shown = presentation.data.fields[refKey(ref)];
    if (!field || shown?.visible === false) return null;
    const value = record.values[field.key], toggle = field.type === 'boolean' && write;
    return <div key={field.id} className={`detail-row${toggle ? ' inline' : ''} ${emphasisClass(shown?.emphasis)}`}>
      <dt>{field.label}</dt>
      <dd>{toggle ? <Checkbox toggle aria-label={field.label} checked={value === true} disabled={busy} onCheckedChange={checked => void mutate('', 'PATCH', { values: { [field.key]: checked } })} /> : <FieldValue app={app} field={field} value={value} origin={origin} />}<EmphasisLabels labels={shown?.labels} />{record.flags.grandfathered.includes(field.key) && <Notice variant="warning"><FieldWarning field={field} record={record} /></Notice>}</dd>
    </div>;
  };
  return <>
    <div className="detail-header">
      <Link className={buttonVariants({ variant: 'quiet', size: 'icon', className: 'back-view' })} to={destination} aria-label={t('back.app')}><ArrowLeftIcon aria-hidden="true" /></Link>
      <div className="detail-title"><h2 tabIndex={-1} data-view-heading>{titleField ? <FieldValue app={app} field={titleField} value={record.values[entity.titleField] ?? record.id} origin={origin} /> : record.id}</h2><Badge variant={record.visibility === 'private' ? 'default' : 'outline'}>{record.visibility === 'private' && <LockIcon className="size-3.5" aria-hidden="true" />}{record.visibility === 'private' ? t('private') : t('shared')}</Badge></div>
      {write && !editing && <div className="actions"><Button variant="tonal" size="sm" onClick={() => setEditing(true)}><PencilIcon aria-hidden="true" />{t('edit')}</Button><Button variant="danger" size="sm" disabled={busy} onClick={() => void mutate('', 'DELETE')}><Trash2Icon aria-hidden="true" />{t('delete')}</Button></div>}
    </div>
    <ErrorNotice error={error} />
    {editing && write ? <RecordForm key={record.id} app={app} entity={entity} record={record} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} /> : <>
      {groups.map((group, index) => <section key={index} className="detail-group" aria-label={group.label || entity.label}>{group.label && <h3 className="section-label">{group.label}</h3>}<dl className="detail-list">{group.fields.map(row)}</dl></section>)}
      {record.createdBy === personId && write && (entity.allowPrivate || record.visibility === 'private') && <Field className="max-w-md"><FieldLabel htmlFor="visibility" label={t('visibility')} /><NativeSelect id="visibility" disabled={busy} value={record.visibility} onChange={event => setAudience(event.target.value as 'shared' | 'private')}><option value="shared">{t('shared')}</option><option value="private">{t('private')}</option></NativeSelect><FieldDescription>{t('private.help')}</FieldDescription></Field>}
    </>}
    <Sheet open={!!audience} title={t('visibility.confirm')} onClose={() => setAudience(undefined)} busy={busy}><p>{t(audience === 'shared' ? 'visibility.share' : 'visibility.restrict')}</p><ErrorNotice error={error} /><div className="sheet-actions"><Button variant="ghost" disabled={busy} onClick={() => setAudience(undefined)}>{t('cancel')}</Button><Button disabled={busy} onClick={() => void mutate('/visibility', 'POST', { visibility: audience })}>{t('save')}</Button></div></Sheet>
    <RecordHistory recordId={rid} />
    <RelatedRecords app={app} record={record} personId={personId} />
  </>;
}
