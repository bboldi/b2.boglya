import { createContext, useContext, useEffect, useRef } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { canRead, canWrite, hiddenRelation, recordTitle, relationId, type App, type RecordPage, type StoredField } from '../runtime';
import { useMe } from '../router';
import { t } from '../i18n';
import { knownOf, passOrigin } from '../views/variables';
import { QueryFailure } from '../screens/Feedback';
import { useSearch } from '../views/query';
import { useRelationCaption } from './relation-caption';
import { isRecordId } from '../refine/model';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

// Only creation forms opt in: an empty relation in an existing Record must stay empty.
export const RelationCreationContext = createContext(false);

type Props = { app: App; field: Extract<StoredField, { type: 'relation' }>; value: unknown; onChange(value: unknown): void; id: string; describedBy?: string; invalid?: boolean } &
  ({ mode?: 'form'; anyValue?: never; anyLabel?: never } | { mode: 'refinement'; anyValue: string; anyLabel: string });

export function RelationInput({ app, field, value, onChange, id, describedBy, invalid, mode = 'form', anyValue = '', anyLabel }: Props) {
  const target = app.expanded.spec.entities.find(entity => entity.key === field.target), me = useMe();
  const creationContext = useContext(RelationCreationContext), creating = mode === 'form' && creationContext, preselected = useRef(false);
  const { entityKey } = useParams(), [params] = useSearchParams();
  const search = useSearch();
  const title = target?.fields.find(candidate => candidate.key === target.titleField);
  const filter = title?.type === 'text' && search.query ? { field: title.key, op: 'contains', value: search.query } : undefined;
  const query = useInfiniteQuery({ queryKey: ['records', app.appId, 'relation-options', target?.id, app.seq, filter, { fields: [] }], enabled: !!target,
    initialPageParam: undefined as string | undefined, getNextPageParam: (page: RecordPage) => page.nextCursor ?? undefined, retry: false,
    queryFn: ({ signal, pageParam }) => api<RecordPage>(`/api/apps/${app.appId}/records/query`, { method: 'POST', signal, body: JSON.stringify({ entity: field.target, fields: [], filter, sort: [{ field: target!.titleField }], cursor: pageParam }) }) });
  // Refetches may revoke target access; do not display cached option titles while that check is pending.
  const records = query.error || query.isRefetching ? [] : query.data?.pages.flatMap(page => page.records).filter(record => canRead(app, me.data?.personId ?? '', record)) ?? [];
  const options = new Map(records.map(record => [record.id, recordTitle(target, record)]));
  const current = mode === 'refinement' ? isRecordId(value) ? value : undefined : relationId(value), hidden = mode === 'form' && hiddenRelation(value);
  const selected = useRelationCaption(app, field.target, current);
  // Even an on-page selection must hide its cached title while the authorized read is pending or failed.
  if (current) options.set(current, selected.caption ?? (selected.pending ? t('loading') : t(mode === 'refinement' ? 'refine.unavailable' : 'relation.hidden')));
  const only = records.length === 1 ? records[0] : undefined;
  useEffect(() => {
    if (!preselected.current && creating && field.required && value === undefined && !search.text && !search.query && query.isSuccess && !query.isFetching && !query.hasNextPage && only) {
      preselected.current = true;
      onChange({ id: only.id, title: recordTitle(target, only) });
    }
  }, [creating, field.required, value, search.text, search.query, query.isSuccess, query.isFetching, query.hasNextPage, only, target, onChange]);
  return <>
    {title?.type === 'text' && <><label className="px-1 text-[0.8125rem] leading-5 text-on-surface-variant" htmlFor={`${id}-search`}>{t('relation.search', { entity: target!.label })}</label><div className="flex items-center gap-2"><Input id={`${id}-search`} type="search" size="sm" maxLength={100} value={search.text} onChange={event => search.setText(event.target.value)} />{search.text && <button type="button" className="field-clear" onClick={() => search.setText('')}>{t('clear')}</button>}</div></>}
    <NativeSelect id={id} aria-label={field.label} aria-required={mode === 'form' && field.required || undefined} aria-describedby={describedBy} aria-invalid={invalid || undefined} value={hidden ? 'hidden' : mode === 'refinement' ? typeof value === 'string' && value ? value : anyValue : current ?? ''}
      onChange={event => { const selected = event.target.value; if (selected !== 'hidden') onChange(mode === 'refinement' ? selected : selected ? { id: selected, title: options.get(selected) ?? selected } : null); }}>
      <option value={mode === 'refinement' ? anyValue : ''} disabled={mode === 'form' && field.required}>{mode === 'refinement' ? anyLabel : t('relation.choose', { entity: target?.label ?? field.label })}</option>
      {mode === 'refinement' && !field.required && <option value="empty">{t('refine.empty')}</option>}
      {hidden && <option value="hidden" disabled>{t('relation.hidden')}</option>}
      {[...options].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
    </NativeSelect>
    {query.isPending && <span role="status" className="hint">{t('loading')}</span>}
    {query.error && <QueryFailure error={query.error} retry={() => void query.refetch()} />}
    {query.isSuccess && !query.isFetching && !records.length && <p role="status" className="hint">{filter ? t('relation.noMatches') : t('relation.empty', { entity: target?.label ?? field.label })}</p>}
    {query.hasNextPage && <button type="button" className="field-clear self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t('load.more')}</button>}
    {mode === 'form' && target && canWrite(app, me.data?.personId ?? '') && <Link className="self-start px-1 text-sm font-semibold text-primary no-underline hover:underline" to={`/a/${app.slug}/new/${target.key}`} state={creating && entityKey ? { relationReturn: { appId: app.appId, entity: entityKey, prefill: params.get('prefill'), source: params.get('source'), day: params.get('day'), ...passOrigin(params, app.expanded.spec.views ?? [], knownOf(app)) } } : undefined}>{t('relation.add', { entity: target.label })}</Link>}
  </>;
}
