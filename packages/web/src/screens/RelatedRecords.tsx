import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import { t } from '../i18n';
import { canRead, canWrite, recordTitle, type App, type RecordOut, type RecordPage, type StoredEntity, type StoredField } from '../runtime';
import { QueryFailure } from './Feedback';
import { FieldValue } from '../fields/FieldValue';
import { knownOf, passOrigin } from '../views/variables';
import { PlusIcon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';

export function RelatedRecords({ app, record, personId }: { app: App; record: RecordOut; personId: string }) {
  const relations = app.expanded.spec.entities.flatMap(entity => entity.fields.filter(field => field.type === 'relation' && field.target === record.entity).map(field => ({ entity, field })));
  if (!relations.length) return null;
  return <div className="flex flex-col"><h3 className="sr-only">{t('relation.related')}</h3>{relations.map(({ entity, field }) => <RelatedList key={field.id} app={app} record={record} entity={entity} field={field} personId={personId} />)}</div>;
}
function RelatedList({ app, record, entity, field, personId }: { app: App; record: RecordOut; entity: StoredEntity; field: StoredField; personId: string }) {
  const [params] = useSearchParams(), origin = passOrigin(params, app.expanded.spec.views ?? [], knownOf(app)), queryString = new URLSearchParams(origin).toString();
  const query = useInfiniteQuery({ queryKey: ['records', app.appId, 'related', entity.id, field.key, record.id, app.seq], initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: RecordPage) => page.nextCursor ?? undefined, retry: false,
    queryFn: ({ signal, pageParam }) => api<RecordPage>(`/api/apps/${app.appId}/records/query`, { method: 'POST', signal, body: JSON.stringify({ entity: entity.key, filter: { field: field.key, op: 'eq', value: record.id }, sort: [{ field: '$createdAt', direction: 'desc' }], cursor: pageParam }) }) });
  const records = query.data?.pages.flatMap(page => page.records).filter(row => canRead(app, personId, row)) ?? [];
  const details = entity.fields.filter(candidate => candidate.id !== field.id && candidate.type !== 'longText').slice(0, 3);
  return <section aria-label={t('relation.section', { entity: entity.label, field: field.label })} className="detail-section">
    <div className="detail-section-head"><h4>{entity.label} <span className="muted text-sm font-normal">{field.label}</span></h4>{canWrite(app, personId) && <Link className={buttonVariants({ variant: 'tonal', size: 'sm' })} to={`/a/${app.slug}/new/${entity.key}?${new URLSearchParams({ prefill: `${field.key}:${record.id}`, ...origin })}`}><PlusIcon aria-hidden="true" />{t('relation.add', { entity: entity.label })}</Link>}</div>
    {query.error ? <QueryFailure error={query.error} retry={() => void query.refetch()} /> : query.isPending ? <p role="status">{t('loading')}</p> : <>
      {records.length ? <ul className="record-list">{records.map(row => <li key={row.id} className="record-row"><div className="record-main"><Link className="record-title" to={`/a/${app.slug}/r/${row.id}${queryString ? `?${queryString}` : ''}`}>{recordTitle(entity, row)}</Link><div className="record-support">{details.map(detail => <span className="record-meta" key={detail.id}><span className="record-meta-label">{detail.label}: </span><FieldValue app={app} field={detail} value={row.values[detail.key]} origin={origin} /></span>)}</div></div></li>)}</ul> : <p className="muted px-1">{t('records.empty')}</p>}
      {query.hasNextPage && <Button variant="tonal" size="sm" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t('load.more')}</Button>}
    </>}
  </section>;
}
