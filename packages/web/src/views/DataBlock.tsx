import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type { DataBlock, Filter, RowPart, Sort } from '@boglya/app-spec/types';
import { validContact } from '@boglya/app-spec/formats';
import { api } from '../api';
import { contextKey, createLabel, type CreateSource } from './creation';
import { EmphasisLabels } from './EmphasisLabels';
import { t, useLocale } from '../i18n';
import { canRead, canWrite, recordTitle, useRuntime, type App, type RecordOut, type StoredEntity, type StoredField, type StoredView } from '../runtime';
import { FieldValue } from '../fields/FieldValue';
import { FieldEditSheet } from '../fields/FieldEditSheet';
import { ErrorNotice, QueryFailure } from '../screens/Feedback';
import { Agenda } from './Agenda';
import { Board, BoardColumnPicker, usePhoneBoard } from './Board';
import { SwipeRow } from './SwipeRow';
import { TableTotals } from './TableTotals';
import { QuickAdd, quickAddField } from './QuickAdd';
import { localDay, addDays, useNow } from './days';
import { useViewState } from '../view-state';
import type { Scope } from './Controls';
import { ControlView } from './ControlDisplay';
import { DayPicker, todayOf, variableLabel } from './Selectors';
import { emphasisClass, isControl, refKey, toRows, type BlockOut, type Part, type RowModel } from './model';
import { EMPTY_REFINE, isRefined } from '../refine/model';
import { RefineBar } from '../refine/RefineBar';
import { canLeave, readRefine, refineRequest, refineTarget, refines, writeRefine } from './refine';
import { boundDays, knownOf, originParams, type Values } from './variables';
import { ArrowUpRightIcon, CalendarIcon, InboxIcon, PencilIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';

/** What a person adds to a Block query: a further filter, and for a Block with `refine` their own order and the Block conditions they turned off. Never a filter the App Spec holds. */
export type Further = { filter?: unknown; sort?: Sort; drop?: string[]; search?: string; calendar?: { day: string; start: string; month: string }; board?: { column: string | null } };
/** The key starts with ['records', appId], so every Record change and live event queries the Block again. */
export const blockKey = (app: App, viewKey: string, path: string, values: Values, further: Further = {}) => ['records', app.appId, 'block', app.seq, viewKey, path, values, further, localDay(app.expanded.spec.timezone ?? 'UTC')];
/** One Block of a View as the server evaluates it for this person. */
export function useBlock(app: App, viewKey: string, path: string, values: Values, further: Further = {}, enabled = true,
  { retainPrevious = true, restartPaging = false }: { retainPrevious?: boolean; restartPaging?: boolean } = {}) {
  useNow();
  return useInfiniteQuery({ queryKey: blockKey(app, viewKey, path, values, further), enabled, retry: false,
    // Preserve mounted selection/focus during ordinary View changes, but never show another search's results.
    placeholderData: retainPrevious ? (previous, previousQuery) => (previousQuery?.queryKey[7] as Further | undefined)?.search === further.search ? previous : undefined : undefined,
    // Returning to a previous search or board column starts from page one, rather than cached later pages.
    gcTime: !retainPrevious || restartPaging ? 0 : undefined,
    initialPageParam: undefined as string | undefined, getNextPageParam: (page: BlockOut) => page.nextCursor ?? undefined,
    queryFn: ({ signal, pageParam }) => api<BlockOut>(`/api/apps/${app.appId}/blocks/query`, { method: 'POST', signal, body: JSON.stringify({ view: viewKey, block: path, variables: values, ...further, ...(pageParam && { cursor: pageParam }) }) }) });
}
const filled = (value: unknown) => value != null && value !== '' && !(Array.isArray(value) && !value.length);
const loading = <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>;

type Props = { view: StoredView; block: DataBlock; path: string; values: Values; fab: boolean; onResolved(variables: BlockOut['variables']): void; onSelect(name: string, recordId: string | undefined): void };
export function DataBlockView({ view, block, path, values, fab, onResolved, onSelect }: Props) {
  const locale = useLocale();
  const { app, personId } = useRuntime(), today = todayOf(app, useNow()), queries = useQueryClient(), [params, setParams] = useSearchParams();
  const location = useLocation(), navigation = useNavigationType(), popKey = useRef(location.key);
  // Back cancels pending typing even if both history entries have the same committed search.
  // Replacing unrelated refinement state keeps a pending search independent.
  if (navigation === 'POP') popKey.current = location.key;
  const entity = app.expanded.spec.entities.find(candidate => candidate.key === block.entity);
  const groupBy = block.type === 'board' ? entity?.fields.find(field => field.key === block.groupBy) : undefined;
  const phoneBoard = usePhoneBoard(block.type === 'board');
  const firstColumn = groupBy?.type === 'choice' ? groupBy.options[0]?.key ?? null : null;
  const [pickedColumn, setPickedColumn] = useViewState<string | null>(`${personId}/${app.appId}/${view.id}${path}/column`, app.seq, firstColumn);
  const column = pickedColumn === null || groupBy?.type === 'choice' && groupBy.options.some(option => option.key === pickedColumn) ? pickedColumn : firstColumn;
  const dateField = block.type === 'calendar' ? entity?.fields.find(field => field.key === block.dateField) : undefined;
  const [picked, setPicked] = useViewState<string | undefined>(`${personId}/${app.appId}/${view.id}${path}/day`, app.seq, undefined);
  // With `day` the calendar shows a day View Variable (in the URL, readable by the whole View); without it the person's own day in the tab.
  const bound = block.type === 'calendar' && block.day ? view.variables?.find(variable => variable.name === block.day && variable.type === 'day') : undefined;
  const boundDay = bound && values[bound.name];
  const day = bound ? (typeof boundDay === 'string' ? boundDay : addDays(today, bound.type === 'day' && bound.default === 'tomorrow' ? 1 : bound.type === 'day' && bound.default === 'yesterday' ? -1 : 0)) : picked ?? today, tz = app.expanded.spec.timezone ?? 'UTC';
  const formatDay = (date: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${date}T12:00:00Z`));
  const bounds = bound?.type === 'day' ? { first: boundDays(bound.min, today)?.first, last: boundDays(bound.max, today)?.last } : {};
  const [agendaStart, setAgendaStart] = useState<string>();
  const [month, setMonth] = useState<string>();
  // Keep the Sheet outside the Record's row: saving may remove that row from the View.
  const [edit, setEdit] = useState<{ record: RecordOut; field: StoredField }>();
  useEffect(() => { setEdit(undefined); }, [app.seq, view.id, path, app.role]);
  // Track date edits that may remove a row; the server applies the calendar range itself.
  const filter: Filter | undefined = dateField ? { field: dateField.key, op: 'eq', value: day } : undefined;

  // "Filter and sort" of a Block with `refine`: the person's choice lives in the URL; the query is sent their choice, never the Block's own filter.
  const sheetId = `${view.id}${path.replaceAll('/', '-')}`, offered = entity && refines(block) ? refineTarget(entity, block, sheetId) : undefined;
  const refine = offered ? readRefine(offered, params, path) : EMPTY_REFINE;
  const further: Further = offered ? refineRequest(offered, refine) : dateField ? { calendar: { day, start: agendaStart ?? today, month: month ?? day } } : phoneBoard ? { board: { column } } : {};
  const query = useBlock(app, view.key, path, values, further, !!entity, { retainPrevious: block.type !== 'board', restartPaging: !!offered });
  const pages = query.data?.pages ?? [], first = pages[0];
  const target = entity && offered ? refineTarget(entity, block, sheetId, first?.variables) : undefined;
  useEffect(() => { if (first && !query.isPlaceholderData) onResolved(first.variables); }, [first, query.isPlaceholderData]);
  if (!entity || first?.block.visible === false) return null;
  // The server returns only what this person may see; rows loaded before a role change are held back until the Block is queried again.
  const rows = toRows(block, entity, pages).filter(model => canRead(app, personId, model.record));
  // After a Control changed a Record: wait for this Block's invalidation to finish, including refetches cancelled by live updates.
  const left = async (recordId: string, fields: string[]) => {
    if (!canLeave(block, offered, refine, filter, fields)) return false;
    const cached = queries.getQueryCache().find<InfiniteData<BlockOut>>({ queryKey: blockKey(app, view.key, path, values, further) });
    if (!cached) return false;
    while (cached.state.isInvalidated) {
      try { await cached.fetch(undefined, { cancelRefetch: false }); }
      catch { return false; }
    }
    return !!cached.state.data && !cached.state.error && !cached.state.data.pages.some(page => page.records?.some(record => record.id === recordId));
  };
  const scope: Scope = { app, entity, view, variables: first?.variables ?? {}, can: first?.can ?? { create: false, actions: {} }, left };
  const canCreate = first?.can.create === true && !query.error, origin = originParams(view, values, knownOf(app).refine?.(view, params));
  // Creation carries the selected day as an editable start value.
  const source: CreateSource = { view: view.key, block: path, seq: first?.seq ?? app.seq, variables: first?.variables ?? {} };
  const create = `/a/${app.slug}/new/${entity.key}?${new URLSearchParams({ ...origin, source: contextKey(source), ...(dateField && { day: `${dateField.key}:${day}` }) })}`;
  const showCreate = block.create && canCreate, addLabel = createLabel(block) ?? t('add.entity', { entity: entity.label });
  const selected = block.select ? first?.variables[block.select] : undefined;
  const row = (model: RowModel, variant: Variant, extra?: ReactNode) => <RecordRow key={model.record.id} model={model} variant={variant} block={block} entity={entity} scope={scope} origin={origin} selected={selected === model.record.id} onSelect={block.select ? id => onSelect(block.select!, id) : undefined} onEdit={field => setEdit({ record: model.record, field })} extra={extra} />;
  const columns = columnsOf(block, entity);
  const refined = isRefined(refine), EmptyIcon = dateField ? CalendarIcon : refined ? SearchIcon : showCreate ? null : InboxIcon;
  const empty = <div className="empty-state compact">
    {EmptyIcon && <span className="empty-state-icon" aria-hidden="true"><EmptyIcon /></span>}
    <p>{t(dateField ? (block.type === 'calendar' && block.mode === 'agenda' ? 'agenda.emptyRange' : 'agenda.empty') : refined ? 'records.noMatch' : 'records.empty')}</p>
    {showCreate && <Link className={buttonVariants({ variant: 'tonal' })} to={create}><PlusIcon aria-hidden="true" />{addLabel}</Link>}
  </div>;
  return <><section inert={query.isPlaceholderData} className={`data-block block-${block.type} ${emphasisClass(first?.block.emphasis)}`} aria-label={block.label ?? entity.label}>
    {(block.label || (showCreate && !fab)) && <div className="block-head">{block.label && <h3 className="block-label">{block.label}</h3>}{showCreate && !fab && <Link className={buttonVariants({ variant: 'tonal', size: 'sm', className: 'ml-auto' })} to={create}><PlusIcon aria-hidden="true" />{addLabel}</Link>}</div>}
    {showCreate && fab && <Link className={buttonVariants({ variant: 'fab', size: 'fab', className: 'fab' })} to={create}><PlusIcon aria-hidden="true" /><span className="fab-label">{addLabel}</span></Link>}
    <EmphasisLabels labels={first?.block.labels} />
    {phoneBoard && groupBy?.type === 'choice' && <BoardColumnPicker field={groupBy} groups={first?.board?.groups} column={column} onChange={setPickedColumn} />}
    {dateField && <DayPicker label={bound ? variableLabel(app, bound) : undefined} day={day} today={today} {...bounds} markers={first?.calendar?.days} month={month} onMonth={setMonth} strip onPick={next => bound ? onSelect(bound.name, next) : setPicked(next === today ? undefined : next)} />}
    {block.type === 'calendar' && block.mode === 'agenda' && <div className="var-period" role="group" aria-label={t('agenda.range')}>
      <Button variant="quiet" onClick={() => setAgendaStart(addDays(agendaStart ?? today, -(block.agendaDays ?? 14)))}>{t('period.previous')}</Button>
      <p>{t('agenda.rangeDays', { from: formatDay(first?.calendar?.from ?? agendaStart ?? today), to: formatDay(addDays(first?.calendar?.to ?? addDays(agendaStart ?? today, block.agendaDays ?? 14), -1)) })}</p>
      <Button variant="quiet" onClick={() => setAgendaStart(addDays(agendaStart ?? today, block.agendaDays ?? 14))}>{t('period.next')}</Button>
    </div>}
    {target && <div className="block-refine"><RefineBar app={app} target={target} value={refine} resetKey={popKey.current} name={block.label} titleSearch={!declaredSearch(view, block)} onChange={next => setParams(current => writeRefine(current, path, next), { replace: true })} /></div>}
    {query.error ? <QueryFailure error={query.error} retry={() => void query.refetch()} /> : query.isPending ? loading
      : first?.create?.missing.length ? <div className="empty-state compact" role="status">{first.create.missing.map((key, index) => <p key={index}>{t('context.choose', { parent: app.expanded.spec.entities.find(e => e.key === key)?.label ?? '', entity: entity.label })}</p>)}</div>
      : <div className="block-body" inert={query.isPlaceholderData} aria-busy={query.isPlaceholderData || undefined}>
        {block.quickAdd && canCreate && quickAddField(entity, first?.create?.values) && <QuickAdd key={contextKey(source)} source={source} context={first?.create} destination={create} app={app} entity={entity} viewKey={view.key} personId={personId} />}
        {groupBy?.type === 'choice' ? <Board app={app} field={groupBy} groups={first?.board?.groups} sum={block.type === 'board' ? block.sum : undefined} column={phoneBoard ? column : undefined} rows={rows} render={row} title={model => recordTitle(entity, model.record)} />
          : !rows.length && !(block.type === 'table' && first?.totals) ? empty
          : block.type === 'calendar' && block.mode === 'agenda' && dateField ? <Agenda rows={rows} field={dateField} timezone={tz} render={model => row(model, 'list')} />
          : block.type === 'cards' ? <ul className="card-grid">{rows.map(model => row(model, 'card'))}</ul>
          : block.type === 'table' ? <><div className="table-scroll"><table className="data-table"><thead><tr>{columns.map(column => <th key={column.key} scope="col" className={column.numeric ? 'numeric' : undefined}>{column.label}</th>)}</tr></thead><tbody>{rows.length ? rows.map(model => row(model, 'table')) : <tr><td colSpan={columns.length}>{empty}</td></tr>}</tbody>{first?.totals && <TableTotals totals={first.totals} columns={columns} />}</table></div>{first?.totals && <TableTotals totals={first.totals} columns={columns} summary />}</>
          : <ul className="record-list">{(dateField ? [...rows].sort((a, b) => Number(b.allDay ?? false) - Number(a.allDay ?? false)) : rows).map(model => row(model, 'list'))}</ul>}
        {query.hasNextPage && <Button variant="tonal" className="mt-3 self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? t('loading') : t('load.more')}</Button>}
      </div>}
  </section>{edit && canWrite(app, personId, edit.record) && entity.fields.some(field => field.id === edit.field.id) && <FieldEditSheet key={`${edit.record.id}/${edit.field.id}`} scope={scope} personId={personId} record={edit.record} field={edit.field} onClose={() => setEdit(undefined)} />}</>;
}

type Variant = 'list' | 'card' | 'table' | 'board';
type Column = { key: string; label: string; numeric: boolean; field?: string };
/** The columns of a table: the leading part, the title, the Fields, then the supporting and trailing parts (README.md §5.2). */
function columnsOf(block: DataBlock, entity: StoredEntity): Column[] {
  const field = (key: string) => entity.fields.find(candidate => candidate.key === key);
  const column = (part: RowPart, key: string): Column => {
    if (!isControl(part)) { const found = field(refKey(part)), type = found?.type === 'computed' || found?.type === 'rollup' ? found.resultType : found?.type; return { key, field: found?.key, label: found?.label ?? '', numeric: type === 'number' || type === 'decimal' }; }
    const action = 'on' in part && part.on ? entity.actions?.find(candidate => Object.values(part.on as Record<string, string>).includes(candidate.key)) : undefined;
    return { key, label: part.label ?? ('field' in part && part.field ? field(part.field)?.label : undefined) ?? action?.label ?? t('control.name'), numeric: false };
  };
  return [...(block.leading ? [column(block.leading, 'leading')] : []), { key: 'title', label: field(entity.titleField)?.label ?? '', numeric: false },
    ...(block.fields ?? []).filter(ref => refKey(ref) !== entity.titleField).map(ref => column(ref, `field-${refKey(ref)}`)),
    ...(block.supporting ?? []).map((part, index) => column(part, `supporting-${index}`)), ...(block.trailing ? [column(block.trailing, 'trailing')] : [])];
}

function RecordRow({ model, variant, block, entity, scope, origin, selected, onSelect, onEdit, extra }: { model: RowModel; variant: Variant; block: DataBlock; entity: StoredEntity; scope: Scope; origin: Record<string, string>; selected: boolean; onSelect?(recordId: string | undefined): void; onEdit(field: StoredField): void; extra?: ReactNode }) {
  const { app } = useRuntime(), [error, setError] = useState<unknown>();
  const { record } = model, name = recordTitle(entity, record), titleField = entity.fields.find(field => field.key === entity.titleField);
  const text = titleField ? <FieldValue app={app} field={titleField} value={record.values[entity.titleField] ?? record.id} links={false} /> : name;
  const titleContact = titleField?.type === 'text' && titleField.format && typeof record.values[titleField.key] === 'string' && validContact(titleField.format, record.values[titleField.key] as string);
  const detail = `/a/${app.slug}/r/${record.id}?${new URLSearchParams(origin)}`;
  const canEdit = (part: Part | undefined) => !!part?.field && part.editable === true && model.editable && app.role !== 'viewer';
  // A title reference keeps its declared display, but its edit button belongs beside navigation/selection.
  const editable = (part: Part | undefined) => canEdit(part) && part?.field?.key !== entity.titleField;
  const editButton = (part: Part | undefined) => canEdit(part) && part?.field && <Button variant="quiet" size={filled(record.values[part.field.key]) ? 'icon-sm' : 'sm'} className="field-edit-button" aria-label={filled(record.values[part.field.key]) ? t('field.editRecord', { field: part.field.label, title: name }) : undefined} onPointerDown={event => event.stopPropagation()} onDragStart={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => { event.preventDefault(); event.stopPropagation(); onEdit(part.field!); }}>{filled(record.values[part.field.key]) ? <PencilIcon aria-hidden="true" /> : t('field.set', { field: part.field.label })}</Button>;
  const title = <>{onSelect ? <span className="record-selection"><button type="button" className={`record-title ${emphasisClass(model.title?.shown.emphasis)}`} aria-pressed={selected} onClick={() => onSelect(selected ? undefined : record.id)}>{text}</button>
    <Link className={buttonVariants({ variant: 'quiet', size: 'icon', className: 'record-open' })} to={detail} aria-label={t('record.open', { title: name })}><ArrowUpRightIcon aria-hidden="true" /></Link></span>
    : <Link className={`record-title ${emphasisClass(model.title?.shown.emphasis)}`} to={detail}>{text}</Link>}{editButton(model.title)}<EmphasisLabels labels={model.title?.shown.labels} />{titleContact && <FieldValue app={app} field={titleField} value={record.values[titleField.key]} compact />}</>;
  /** `labelled`: a Field value carries its label unless it is a coloured chip; an empty value is not shown in a line of values. */
  const show = (part: Part | undefined, labelled: boolean, always = false) => {
    if (!part) return null;
    if (part.control) return <ControlView key={part.key} scope={{ ...scope, record }} control={part.control} shown={part.shown} recordId={record.id} editable={model.editable} title={name} report={setError} />;
    const value = record.values[part.field.key];
    if (!always && !filled(value) && !editable(part)) return null;
    const chip = part.field.type === 'choice';
    // In a table the column header names the Field; elsewhere a label that is not drawn is still read out.
    return <span key={part.key} className={`record-meta ${emphasisClass(part.shown.emphasis)}`}>{variant !== 'table' && <span className={labelled && !chip ? 'record-meta-label' : 'sr-only'}>{part.field.label}</span>}{(filled(value) || !editable(part)) && <FieldValue app={app} field={part.field} value={value} origin={origin} dates={block.dates ?? 'relative'} overdue={block.overdue === part.field.key} />}{editable(part) && editButton(part)}<EmphasisLabels labels={part.shown.labels} /></span>;
  };
  const tone = `${emphasisClass(model.emphasis)}${selected ? ' selected' : ''}`;
  if (variant === 'table') {
    const parts = [model.leading, ...model.fields, ...model.supporting, model.trailing];
    return <><tr className={tone} data-record-id={record.id}>{columnsOf(block, entity).map(column => <td key={column.key} className={column.numeric ? 'numeric' : undefined}>{column.key === 'title' ? <span className="cell-title-wrap">{title}<EmphasisLabels labels={model.labels} /></span> : <><span className="table-cell-label" aria-hidden="true">{column.label}</span>{show(parts.find(part => part?.key === column.key), false, true)}</>}</td>)}</tr>{error !== undefined && <tr><td colSpan={columnsOf(block, entity).length}><ErrorNotice error={error} /></td></tr>}</>;
  }
  if (variant === 'card' || variant === 'board') return <li className={`record-card ${tone}`} data-record-id={record.id} draggable={variant === 'board' && model.editable || undefined} onDragStart={variant === 'board' ? event => { event.dataTransfer.setData('text/plain', record.id); event.dataTransfer.effectAllowed = 'move'; } : undefined}>
    <div className="record-card-head">{model.leading && <div className="record-lead">{show(model.leading, false, true)}</div>}<div className="record-headline">{title}<EmphasisLabels labels={model.labels} /></div>{model.trailing && <div className="record-trail">{show(model.trailing, false, true)}</div>}</div>
    {model.fields.some(part => filled(record.values[part.field?.key ?? '']) || editable(part)) && <dl className="record-card-fields">{model.fields.map(part => part.field && (filled(record.values[part.field.key]) || editable(part)) && <div key={part.key} className={emphasisClass(part.shown.emphasis)}><dt>{part.field.label}</dt><dd>{show(part, false, true)}</dd></div>)}</dl>}
    <div className="record-support">{model.supporting.map(part => show(part, true))}</div>{extra}<ErrorNotice error={error} />
  </li>;
  return <SwipeRow className={`record-row ${tone}`} swipe={block.type === 'list' || block.type === 'calendar' ? block.swipe : undefined} scope={{ ...scope, record }} recordId={record.id} editable={model.editable} title={name} report={setError}>
    {model.leading && <div className={`record-lead${model.leading.control ? '' : ' lead-value'}`}>{show(model.leading, false, true)}</div>}
    {model.trailing && <div className="record-trail">{show(model.trailing, false, true)}</div>}
    <div className="record-main"><div className="record-headline">{title}<EmphasisLabels labels={model.labels} /></div><div className="record-support">{[...model.fields, ...model.supporting].map(part => show(part, true))}</div></div>
    <ErrorNotice error={error} />
  </SwipeRow>;
}

/** A Block that already filters on a text View Variable has its own search; a second, Runtime one would compete with it. */
function declaredSearch(view: { variables?: { name: string; type: string }[] }, block: { filter?: unknown }): boolean {
  const filter = JSON.stringify(block.filter ?? null);
  return (view.variables ?? []).some(variable => variable.type === 'text' && filter.includes(`"view.${variable.name}"`));
}
