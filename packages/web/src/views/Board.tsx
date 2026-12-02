import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { recordUndo, useWriteIntent, type RecordWrite } from '../writes';
import { useAnnounce } from '../announce';
import { t } from '../i18n';
import type { App, StoredEntity } from '../runtime';
import { FieldValue } from '../fields/FieldValue';
import { ErrorNotice } from '../screens/Feedback';
import { NativeSelect } from '@/components/ui/native-select';
import { TILE } from '../AppIcon';
import type { Group, RowModel } from './model';

export type BoardField = Extract<StoredEntity['fields'][number], { type: 'choice' }>;

/** Match the Runtime's layout breakpoint before requesting any board cards. */
const phoneSnapshot = () => !!window.matchMedia?.('(width < 768px)').matches;
function subscribePhone(changed: () => void) {
  const media = window.matchMedia?.('(width < 768px)');
  media?.addEventListener('change', changed);
  return () => media?.removeEventListener('change', changed);
}
export function usePhoneBoard(enabled: boolean) {
  const phone = useSyncExternalStore(subscribePhone, phoneSnapshot);
  return enabled && phone;
}

function columnsOf(field: BoardField, groups?: Group[], selected?: string | null) {
  return [...field.options.map(option => ({ key: option.key, label: option.label, color: option.color })),
    ...(selected === null || groups?.some(group => group.key === null) ? [{ key: '', label: t('unset'), color: undefined }] : [])];
}

/** Counts come from the complete authorized summary, never from the loaded cards. */
export function BoardColumnPicker({ field, groups, column, onChange }: { field: BoardField; groups?: Group[]; column: string | null; onChange(column: string | null): void }) {
  return <label className="board-column-picker"><span>{t('board.column', { field: field.label })}</span>
    <NativeSelect value={column ?? ''} onChange={event => onChange(event.target.value || null)}>
      {columnsOf(field, groups, column).map(option => <option key={option.key} value={option.key}>{option.label} ({groups ? groups.find(group => (group.key ?? '') === option.key)?.records ?? 0 : '—'})</option>)}
    </NativeSelect>
  </label>;
}

/** Records in one column per option of the choice Field. A card moves by dragging it to another column, or with the select on the card (keyboard and touch). */
export function Board({ app, field, groups, sum, column, rows, render, title }: { app: App; field: BoardField; groups?: Group[]; sum?: string; column?: string | null; rows: RowModel[]; render(model: RowModel, variant: 'board', extra?: ReactNode): ReactNode; title(model: RowModel): string }) {
  const queries = useQueryClient(), announce = useAnnounce(), { pathname } = useLocation();
  const write = useWriteIntent();
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [over, setOver] = useState<string>();
  const valueOf = (model: RowModel) => field.options.find(option => option.key === model.record.values[field.key])?.key ?? '';
  async function move(recordId: string, to: string) {
    const model = rows.find(candidate => candidate.record.id === recordId), from = model ? valueOf(model) : to;
    if (!model?.editable || from === to || busy) return;
    const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
    setBusy(true); setError(undefined);
    try {
      const out = await write<RecordWrite>(`/api/apps/${app.appId}/records/${recordId}`, { method: 'PATCH', body: JSON.stringify({ values: { [field.key]: to || null } }) });
      await refresh(); announce(t('board.moved', { title: title(model), column: field.options.find(option => option.key === to)?.label ?? t('unset') }), out.undo ? { label: t('undo'), scope: pathname, exact: true, duration: 8000, done: t('undone'), run: recordUndo(app.appId, recordId, out.undo, refresh) } : undefined);
    }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  const sumField = sum ? app.expanded.spec.entities.find(entity => entity.fields.includes(field))?.fields.find(field => field.key === sum) : undefined;
  const columns = columnsOf(field, groups, column).filter(option => column === undefined || option.key === (column ?? ''));
  return <><ErrorNotice error={error} /><div className="board" role="group" aria-label={field.label} tabIndex={0} aria-busy={busy || undefined}>{columns.map(column => {
    const cards = rows.filter(model => column.key ? valueOf(model) === column.key : !field.options.some(option => option.key === valueOf(model)));
    const total = groups?.find(group => (group.key ?? '') === column.key);
    const count = groups ? total?.records ?? 0 : undefined;
    return <section key={column.key} className={`board-column${over === column.key ? ' drop-target' : ''}`} aria-label={`${column.label} (${count ?? '—'})`} onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setOver(column.key); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined); }} onDrop={event => { event.preventDefault(); setOver(undefined); void move(event.dataTransfer.getData('text/plain'), column.key); }}>
      <h4 className="board-column-head"><span className={column.color ? `tone-chip board-tone ${TILE[column.color]}` : 'board-tone'}>{column.label}</span><span className="board-count" aria-hidden="true">{count ?? '—'}</span>{sumField && <span className="board-sum"><FieldValue app={app} field={sumField} value={total?.value ?? 0} /></span>}</h4>
      <ul className="board-cards">{cards.map(model => render(model, 'board', model.editable && <div className="board-move"><NativeSelect size="sm" className="quick-choice" aria-label={`${field.label}: ${title(model)}`} value={valueOf(model)} disabled={busy} onChange={event => void move(model.record.id, event.target.value)}>{!valueOf(model) && <option value="">{t('unset')}</option>}{field.options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</NativeSelect></div>))}</ul>
      {!cards.length && <p className="board-empty">{t(count ? 'board.unloaded' : 'board.empty')}</p>}
    </section>;
  })}</div></>;
}
