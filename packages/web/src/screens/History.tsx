import { formatDate } from '../format';
import { useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { t, useLocale } from '../i18n';
import { useRuntime } from '../runtime';
import { ErrorNotice, QueryFailure } from './Feedback';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';

export type HistoryEvent = {
  seq: number; recordId: string; title: string; entity: string; entityLabel: string; kind: 'create' | 'update' | 'delete' | 'restore' | 'visibility'; at: string;
  actor: { personId: string; name: string; clientName: string | null }; action: { key: string | null } | null;
  visibilityBefore: string | null; visibilityAfter: string | null;
  changes: { fieldId: string; label: string; type: string | null; before: unknown; after: unknown; restorable: boolean }[];
};
type Page = { events: HistoryEvent[]; nextCursor: string | null };

export function RecordHistory({ recordId }: { recordId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="disclosure mt-6" onToggle={event => setOpen(event.currentTarget.open)}><summary>{t('history.title')}</summary>
    {open && <HistoryList recordId={recordId} />}
  </details>;
}

export function AppHistory() {
  const { app } = useRuntime();
  if (app.role !== 'owner' && app.role !== 'editor') return <h2>{t('notfound')}</h2>;
  return <><h2 className="screen-title">{t('history.title')}</h2><HistoryList /></>;
}

export function HistoryList({ recordId }: { recordId?: string }) {
  const { app, personId } = useRuntime(), locale = useLocale(), queries = useQueryClient();
  const [person, setPerson] = useState(''), [entity, setEntity] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const query = useInfiniteQuery({ queryKey: ['history', app.appId, personId, app.role, recordId, person, entity, from, to], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (person) params.set('personId', person); if (entity) params.set('entity', entity);
      if (from) params.set('from', new Date(from).toISOString()); if (to) params.set('to', new Date(to).toISOString());
      if (pageParam) params.set('cursor', pageParam);
      return api<Page>(`/api/apps/${app.appId}${recordId ? `/records/${recordId}` : ''}/history?${params}`, { signal });
    }, getNextPageParam: page => page.nextCursor, retry: false });
  const people = new Map(app.members.map(p => [p.personId, p.name]));
  for (const page of query.data?.pages ?? []) for (const e of page.events) people.set(e.actor.personId, e.actor.name);
  async function restore(event: HistoryEvent, fieldId: string, side: 'before' | 'after') {
    setBusy(true); setError(undefined);
    try {
      await api(`/api/apps/${app.appId}/records/${event.recordId}/history/restore`, { method: 'POST', body: JSON.stringify({ seq: event.seq, fieldId, side }) });
      await Promise.all([queries.invalidateQueries({ queryKey: ['history', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] }), queries.invalidateQueries({ queryKey: ['records', app.appId] })]);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  const events = query.data?.pages.flatMap(page => page.events) ?? [];
  return <div className="form-stack mt-4">
    {!recordId && <div className="flex flex-wrap gap-3">
      <Field><FieldLabel htmlFor="history-person" label={t('history.person')} /><NativeSelect id="history-person" value={person} onChange={e => setPerson(e.target.value)}><option value="">{t('history.allPeople')}</option>{[...people].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</NativeSelect></Field>
      <Field><FieldLabel htmlFor="history-entity" label={t('history.entity')} /><NativeSelect id="history-entity" value={entity} onChange={e => setEntity(e.target.value)}><option value="">{t('history.allEntities')}</option>{app.spec.entities.map(e => <option key={e.id} value={e.key}>{e.label}</option>)}</NativeSelect></Field>
      <Field><FieldLabel htmlFor="history-from" label={t('history.from')} /><Input id="history-from" type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></Field>
      <Field><FieldLabel htmlFor="history-to" label={t('history.to')} /><Input id="history-to" type="datetime-local" value={to} onChange={e => setTo(e.target.value)} /></Field>
    </div>}
    <ErrorNotice error={error} />
    {query.error ? <QueryFailure error={query.error} retry={() => void query.refetch()} /> : query.isPending ? <p role="status">{t('loading')}</p> : <>
      {!events.length && <p>{t('history.empty')}</p>}
      <ol className="form-stack">{events.map(event => <li key={event.seq} className="panel"><div className="panel-body">
        <p><strong>{event.actor.clientName ? t('history.via', { person: event.actor.name, client: event.actor.clientName }) : event.actor.name}</strong>{' · '}<time dateTime={event.at}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: app.spec.timezone ?? 'UTC' }).format(new Date(event.at))}</time></p>
        <p>{t(event.kind === 'restore' ? 'history.restoreEvent' : `history.${event.kind}`)}{!recordId && <>: <Link className="text-link" to={event.kind === 'delete' ? `/a/${app.slug}/trash` : `/a/${app.slug}/r/${event.recordId}`}>{event.title}</Link>{' · '}{event.entityLabel}</>}{event.action?.key && <> · {t('history.action', { name: event.action.key })}</>}</p>
        {event.kind === 'visibility' && event.visibilityAfter && <p>{t(event.visibilityAfter === 'private' ? 'history.madePrivate' : 'history.madeShared')}</p>}
        <dl className="detail-list">{event.changes.map(change => <div key={change.fieldId} className="detail-row"><dt>{change.label}</dt><dd>
          <span><HistoryValue value={change.before} type={change.type} timezone={app.spec.timezone ?? 'UTC'} /> → <HistoryValue value={change.after} type={change.type} timezone={app.spec.timezone ?? 'UTC'} /></span>
          {change.restorable && <div className="flex flex-wrap gap-2 mt-2">{(['before', 'after'] as const).map(side => <Button key={side} size="sm" variant="tonal" disabled={busy} aria-label={`${t('history.restore')}: ${change.label} (${t(`history.${side}`)})`} onClick={() => void restore(event, change.fieldId, side)}>{t(side === 'before' ? 'history.restoreBefore' : 'history.restore')}</Button>)}</div>}
        </dd></div>)}</dl>
      </div></li>)}</ol>
      {query.hasNextPage && <Button variant="tonal" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t('history.more')}</Button>}
    </>}
  </div>;
}

function HistoryValue({ value, type, timezone }: { value: unknown; type: string | null; timezone: string }) {
  const locale = useLocale();
  if (value === null) return <span className="muted">{t('history.emptyValue')}</span>;
  if (typeof value === 'boolean') return <>{t(value ? 'yes' : 'no')}</>;
  if (Array.isArray(value)) return <>{value.join(', ')}</>;
  if (typeof value === 'object') {
    if ('hidden' in value) return <>{t('relation.hidden')}</>;
    if ('name' in value) return <>{String(value.name)}</>;
    if ('title' in value) return <>{String(value.title)}</>;
    return <>{t('history.emptyValue')}</>;
  }
  if ((type === 'date' || type === 'dateTime') && typeof value === 'string' && Number.isFinite(Date.parse(value))) return <>{formatDate(value, type, locale, timezone)}</>;
  return <>{String(value)}</>;
}
