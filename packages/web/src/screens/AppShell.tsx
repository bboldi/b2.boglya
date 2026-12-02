import { useEffect, useMemo, useRef } from 'react';
import { enterApp, leaveApp } from '../appearance';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useClearRecovery } from '../announce';
import { contextKey, type CreateSource } from '../views/creation';
import type { BlockOut } from '../views/model';
import { api } from '../api';
import { onActionSubject } from '../action-subject';
import { t } from '../i18n';
import { RuntimeContext, useRuntime, type App } from '../runtime';
import { useMe } from '../router';
import { useAppMode } from '../install';
import { useLive } from '../live';
import { useApps } from './Home';
import { QueryFailure } from './Feedback';
import { RecordForm } from './RecordForm';
import { RecordDetail } from './RecordDetail';
import { AppMembers } from './AppMembers';
import { Trash } from './Trash';
import { AppHistory } from './History';
import { AppSettings } from './AppSettings';
import { InstallFlow, InstallSuggestion } from './InstallApp';
import { RelationCreationContext } from '../fields/RelationInput';
import { AppIcon, TILE } from '../AppIcon';
import { clearDrafts } from '../drafts';
import { clearViewState } from '../view-state';
import { ViewNavigation } from '../ViewNavigation';
import { ViewScreen, isFocusedView } from '../views/View';
import { themeClasses } from '../views/model';
import { relationReturnPath } from '../views/query';
import { knownOf, returnPath, validDay } from '../views/variables';
import { timeInstants } from '../views/days';
import { ArrowLeftIcon } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { MissingAppSettings } from './AppSettingValues';
import { HOME } from '../paths';

const loading = <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>;

/** The Runtime of one App: the shell (bar, navigation, live connection) around its Views of Blocks, each Entity's detail and form, and the management screens. */
export function AppShell({ trash = false, members = false, settings = false, history = false }: { trash?: boolean; members?: boolean; settings?: boolean; history?: boolean }) {
  const { slug, viewKey, rid, entityKey } = useParams(), me = useMe(), apps = useApps(), appMode = useAppMode();
  const previousAccess = useRef<{ appId: string; role: string } | undefined>(undefined);
  const clearRecovery = useClearRecovery();
  const summary = apps.data?.find(app => app.slug === slug);
  const query = useQuery({ queryKey: ['app', summary?.appId], queryFn: ({ signal }) => api<App>(`/api/apps/${summary!.appId}?expand=true`, { signal }), enabled: !!summary, retry: false });
  const connection = useLive(summary && query.data && !query.error && !apps.error && me.data ? query.data.appId : undefined);
  const personId = me.data?.personId;
  const queries = useQueryClient();
  useEffect(() => onActionSubject((appId, subject) => {
    if (appId === summary?.appId) queries.setQueryData(['record', subject.id, appId], subject);
  }), [queries, summary?.appId]);
  const context = useMemo(() => query.data && personId ? { app: query.data, personId } : undefined, [query.data, personId]);
  useEffect(() => {
    const before = previousAccess.current;
    const appId = summary?.appId ?? before?.appId;
    const denied = [query.error, apps.error].some(error => error && 'code' in error && ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'].includes(String(error.code)));
    const removed = !apps.isPending && !apps.error && !summary && !!before;
    const roleChanged = before?.appId === summary?.appId && query.data && before?.role !== query.data.role;
    if (appId && (denied || removed || roleChanged)) {
      clearDrafts(`${me.data?.personId}/${appId}/`); clearViewState(`${me.data?.personId}/${appId}/`); clearRecovery();
    }
    if (summary && query.data) previousAccess.current = { appId: summary.appId, role: query.data.role };
  }, [summary?.appId, query.data?.role, query.error, apps.error, apps.isPending, me.data?.personId, clearRecovery]);
  // The App's own theme on this device applies while it is shown.
  useEffect(() => {
    if (!summary) return;
    enterApp(summary.appId, summary.slug);
    return () => leaveApp(summary.appId);
  }, [summary?.appId, summary?.slug]);
  if (apps.error || query.error) return <QueryFailure error={apps.error || query.error} retry={() => { void apps.refetch(); if (summary) void query.refetch(); }} />;
  if (apps.isPending || (summary && query.isPending)) return loading;
  if (!context || !summary) return <h1>{t('notfound')}</h1>;
  const { app } = context, spec = app.expanded.spec, views = spec.views ?? [];
  const view = viewKey ? views.find(candidate => candidate.key === viewKey) : views[0];
  const selected = history ? '$settings' : settings ? '$settings' : members ? '$members' : trash ? '$trash' : !rid && !entityKey ? view?.key : undefined;
  const accent = spec.accentColor && Object.hasOwn(TILE, spec.accentColor) ? TILE[spec.accentColor] : TILE.green;
  const layout = history || settings || members || trash ? ' management-screen' : rid || entityKey || (view && isFocusedView(view)) ? ' focused' : '';
  const onView = !history && !settings && !members && !trash && !rid && !entityKey && !!view;
  return <RuntimeContext.Provider value={context}><InstallFlow app={app}><section className={`runtime ${accent} ${themeClasses(spec.theme)}`}>
    <header className="app-bar">{appMode !== app.slug && <Link className={buttonVariants({ variant: 'quiet', size: 'sm', className: 'back-apps' })} to={HOME}><ArrowLeftIcon aria-hidden="true" /><span className="back-label">{t('apps')}</span></Link>}<div className="app-identity"><AppIcon name={app.name} icon={spec.icon} accentColor={spec.accentColor} size="sm" /><h1>{app.name}</h1></div>{connection && connection !== 'live' && <span role="status" className="connection-status">{t(`connection.${connection}`)}</span>}<ViewNavigation app={app} selected={selected} /></header>
    <div className={`app-content${layout}`}>
      <MissingAppSettings app={app} />
      <InstallSuggestion key={app.appId} app={app} onView={onView} />
      {history ? <AppHistory /> : settings ? <AppSettings key={app.appId} app={app} summary={summary} /> : members ? <AppMembers app={app} /> : trash ? <Trash app={app} personId={context.personId} />
        : rid ? <RecordDetail key={rid} rid={rid} /> : entityKey ? <NewRecord entityKey={entityKey} />
        : view ? <ViewScreen key={`${app.appId}:${view.id}:${context.personId}`} view={view} /> : <h2>{t('notfound')}</h2>}
    </div>
  </section></InstallFlow></RuntimeContext.Provider>;
}

function NewRecord({ entityKey }: { entityKey: string }) {
  const { app } = useRuntime(), [params] = useSearchParams(), navigate = useNavigate(), location = useLocation();
  const entity = app.expanded.spec.entities.find(candidate => candidate.key === entityKey);
  if (!entity) return <h2>{t('notfound')}</h2>;
  if (app.role === 'viewer') return <p>{t('readonly')}</p>;
  const prefill = params.getAll('prefill').length > 1 ? '' : params.get('prefill');
  // "day=field:YYYY-MM-DD" (from a calendar): the start value of that date Field. Anything else is ignored.
  const day = params.getAll('day').length === 1 ? /^([a-z][a-z0-9_]{0,39}):(\d{4}-\d{2}-\d{2})$/.exec(params.get('day')!) : null;
  const chosenDay = day?.[2], field = validDay(chosenDay) ? entity.fields.find(field => field.key === day?.[1]) : undefined;
  const calendarDay = chosenDay && (field?.type === 'date' || field?.type === 'dateTime') ? { field: field.key, day: chosenDay } : undefined;
  const timezone = app.expanded.spec.timezone ?? 'UTC';
  // A required time starts at 09:00 App-local, with noon as a fallback for a clock gap.
  const start = calendarDay && { [calendarDay.field]: field?.type === 'dateTime' && field.time !== 'optional'
    ? timeInstants(calendarDay.day, '09:00', timezone)[0] ?? timeInstants(calendarDay.day, '12:00', timezone)[0] ?? `${calendarDay.day}T09:00`
    : calendarDay.day };
  const destination = relationReturnPath(app, location.state?.relationReturn) ?? returnPath(app.slug, app.expanded.spec.views ?? [], params, knownOf(app));
  return <><h2 className="screen-title" tabIndex={-1} data-view-heading>{t('new.entity', { entity: entity.label })}</h2><RelationCreationContext.Provider value={true}><ContextForm sourceText={params.get('source')} key={`${entity.id}:${prefill}:${day?.[0]}:${params.get('source')}`} app={app} entity={entity} prefill={prefill} start={start} calendarDay={calendarDay} onCancel={() => navigate(destination)} onSaved={prefill === null ? () => navigate(destination) : undefined} /></RelationCreationContext.Provider></>;
}

/** The URL captures the exact variables at opening; a later View selection cannot move this draft. */
function ContextForm({ sourceText, ...props }: Parameters<typeof RecordForm>[0] & { sourceText: string | null }) {
  let source: CreateSource | undefined;
  try {
    if (sourceText) {
      const value = JSON.parse(sourceText);
      if (typeof value.view === 'string' && typeof value.block === 'string' && Number.isInteger(value.seq) && value.variables && typeof value.variables === 'object' && !Array.isArray(value.variables)) source = value;
    }
  } catch { /* Invalid context never falls back to unscoped creation. */ }
  const query = useQuery({ queryKey: ['records', props.app.appId, 'create-context', contextKey(source)], enabled: !!source && source.seq === props.app.seq, retry: false,
    queryFn: ({ signal }) => api<BlockOut>(`/api/apps/${props.app.appId}/blocks/query`, { method: 'POST', signal, body: JSON.stringify(source) }) });
  if (sourceText === null) return <RecordForm {...props} />;
  if (!source || source.seq !== props.app.seq) return <p role="alert">{t('context.unavailable')}</p>;
  if (query.error) return <QueryFailure error={query.error} retry={() => void query.refetch()} />;
  if (query.isPending) return loading;
  if (!query.data.create || query.data.create.missing.length || !query.data.can.create) return <p role="alert">{t('context.unavailable')}</p>;
  return <RecordForm key={contextKey(source)} {...props} source={source} creation={query.data.create} />;
}
