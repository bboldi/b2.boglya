import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Filter } from '@boglya/app-spec/types';
import { Sheet } from '../Sheet';
import { t, type TranslationKey } from '../i18n';
import { ALL, EMPTY_REFINE, PRESETS, SYSTEM, choose, clearField, describe, display, fixedConditions, isRecordId, isRefined, ownDefaults, shownValues, sortLabel, type Refine, type RefineField, type Target } from './model';
import type { App } from '../runtime';
import { RelationInput } from '../fields/RelationInput';
import { useRelationCaption } from '../fields/relation-caption';
import { ArrowDownUpIcon, SlidersHorizontalIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';

function RelationCaption({ app, field, value, children }: { app: App; field: RefineField; value: string; children(caption: string): ReactNode }) {
  const { caption, pending } = useRelationCaption(app, field.target, value);
  return children(caption ?? t(pending ? 'loading' : 'refine.unavailable'));
}

function ConditionText({ app, target, condition }: { app: App; target: Target; condition: Filter }) {
  const field = 'field' in condition ? target.all.find(field => field.key === condition.field) : undefined;
  return field?.type === 'relation' && 'op' in condition && condition.op === 'eq' && isRecordId(condition.value)
    ? <RelationCaption app={app} field={field} value={condition.value}>{caption => `${field.label}: ${caption}`}</RelationCaption>
    : describe(target, condition);
}

function FilterChip({ field, caption, onRemove }: { field: RefineField; caption: string; onRemove(): void }) {
  return <button type="button" className="filter-chip state-layer" onClick={onRemove} aria-label={`${field.label}: ${caption}. ${t('refine.remove', { field: field.label })}`}>{field.label}: {caption} <XIcon aria-hidden="true" /></button>;
}

function RefineControls({ app, target, value, onChange }: { app: App; target: Target; value: Refine; onChange(next: Refine): void }) {
  const id = (key: string) => `refine-${target.id}-${key}`;
  const defaults = ownDefaults(target), shown = shownValues(target, value), fixed = fixedConditions(target, value);
  const pinned = (key: string) => fixedConditions(target, EMPTY_REFINE).some(c => 'field' in c && c.field === key); // nothing chosen keeps a condition the sheet cannot show
  const sort = value.sort ?? [];
  const setSort = (i: number, field: string, direction?: 'asc' | 'desc') => {
    const next = [...sort];
    if (!field) next.splice(i); else next[i] = { field, ...(direction === 'desc' && { direction }) };
    onChange({ ...value, sort: next.length ? next : undefined });
  };
  const label = (key: string) => sortLabel(target, key);
  return <div className="filter-fields">
      {target.fields.map(f => <Field key={f.id}><FieldLabel htmlFor={id(f.key)} label={f.label} />
        {f.type === 'relation' && f.target ? <RelationInput app={app} field={{ ...f, type: 'relation', target: f.target }} id={id(f.key)} mode="refinement"
          anyValue={defaults[f.key] ? ALL : ''} anyLabel={t(pinned(f.key) ? 'refine.viewDefault' : 'refine.any')}
          value={shown[f.key] ?? ''} onChange={next => onChange(choose(target, value, f.key, next as string))} /> : <NativeSelect id={id(f.key)} value={shown[f.key] ?? ''} onChange={e => onChange(choose(target, value, f.key, e.target.value))}>
          {defaults[f.key] ? <option value={ALL}>{t('refine.all')}</option> : <option value="">{t(pinned(f.key) ? 'refine.viewDefault' : 'refine.all')}</option>}
          {f.type === 'choice' && f.options?.map(o => <option key={o.id} value={o.key}>{o.label}</option>)}
          {f.type === 'boolean' && <><option value="yes">{t('yes')}</option><option value="no">{display(target, defaults, f.key, 'no')}</option></>}
          {f.type === 'person' && <option value="me">{t('refine.me')}</option>}
          {(f.type === 'date' || f.type === 'dateTime') && PRESETS.map(p => <option key={p} value={p}>{t(`refine.${p}` as TranslationKey)}</option>)}
          {!f.required && f.type !== 'boolean' && <option value="empty">{t('refine.empty')}</option>}
        </NativeSelect>}</Field>)}
      {[0, 1, 2].slice(0, Math.min(sort.length + 1, 3)).map(i => <Field key={i}><FieldLabel htmlFor={id(`$sort${i}`)} label={i ? t('refine.thenBy') : t('refine.sortBy')} />
        <div className="sort-pair">
          <NativeSelect id={id(`$sort${i}`)} value={sort[i]?.field ?? ''} onChange={e => setSort(i, e.target.value, sort[i]?.direction)}>
            <option value="">{i ? t('refine.none') : t('refine.viewOrder')}</option>
            {[...target.sortable.map(f => f.key), ...SYSTEM].filter(k => k === sort[i]?.field || !sort.some(s => s.field === k)).map(k => <option key={k} value={k}>{label(k)}</option>)}
          </NativeSelect>
          {sort[i] && <NativeSelect wrapperClassName="w-40 shrink-0" aria-label={t('refine.direction', { field: label(sort[i]!.field) })} value={sort[i]!.direction ?? 'asc'} onChange={e => setSort(i, sort[i]!.field, e.target.value as 'asc' | 'desc')}>
            <option value="asc">{t('refine.asc')}</option><option value="desc">{t('refine.desc')}</option></NativeSelect>}
        </div></Field>)}
      {fixed.length > 0 && <div className="filter-note" role="note"><p>{t('refine.fixedNote')}</p><ul>{[...new Map(fixed.map(c => [JSON.stringify(c), c])).entries()].map(([key, condition]) => <li key={key}><ConditionText app={app} target={target} condition={condition} /></li>)}</ul></div>}
      {isRefined(value) && <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => onChange(EMPTY_REFINE)}>{t('refine.reset')}</Button>}
  </div>;
}

/**
 * The "Filter and sort" button, the chips of everything that applies, and the sheet. The Spec's own conditions the sheet can show are
 * preselected and removable; the others are listed, not editable. Reset returns to the Spec's own filter and order.
 * `name` tells several bars on one screen apart (the label of a Block).
 */
export function RefineBar({ app, target, value, name, resetKey, onChange, titleSearch = true }: { app: App; target: Target; value: Refine; name?: string; resetKey?: string; onChange(next: Refine): void; titleSearch?: boolean }) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(value);
  const [resetSearch, setResetSearch] = useState(false);
  const [search, setSearch] = useState(value.search ?? '');
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => { clearTimeout(timer.current); timer.current = undefined; };
  const flush = (text: string) => {
    cancel();
    const { value: current, onChange: change } = latest.current;
    if ((text.trim() || undefined) !== current.search) change({ ...current, search: text.trim() || undefined });
  };
  // Reload, Back and Reset adopt the URL value and cancel an uncommitted search.
  useEffect(() => { cancel(); setSearch(value.search ?? ''); }, [value.search, resetKey, target.id]);
  useEffect(() => () => cancel(), []);
  const reset = () => { cancel(); setSearch(''); onChange(EMPTY_REFINE); };
  const openSheet = () => { setDraft(value); setResetSearch(false); setOpen(true); };
  const defaults = ownDefaults(target), shown = shownValues(target, value), fixed = fixedConditions(target, value);
  // The button counts the person's own choices; the chips show everything that applies, the Spec's own conditions included.
  const filters = Object.values(value.values).filter(v => v && v !== ALL).length, sorts = value.sort?.length ?? 0;
  const named = (text: string) => name ? `${text}: ${name}` : text, refined = isRefined(value);
  return <div className="collection-refinements">
    {titleSearch && <div className="title-search">
      <Input type="search" size="sm" aria-label={named(t('refine.search'))} placeholder={t('refine.search')} value={search}
        onChange={event => {
          const text = event.target.value;
          if ([...text].length > 100) return;
          cancel(); setSearch(text); timer.current = setTimeout(() => flush(text), 250);
        }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); flush(search); } }} />
      {search && <Button variant="ghost" size="icon" aria-label={named(t('refine.clearSearch'))} onClick={() => { setSearch(''); flush(''); }}><XIcon aria-hidden="true" /></Button>}
    </div>}
    <Button variant="outline" size="sm" className="text-on-surface-variant" aria-label={name ? named(filters || sorts ? t('refine.summary', { filters, sorts }) : t('refine.title')) : undefined} onClick={openSheet}><SlidersHorizontalIcon className="size-4.5" aria-hidden="true" />{filters || sorts ? t('refine.summary', { filters, sorts }) : t('refine.title')}</Button>
    <div className="filter-chips" role="group" aria-label={named(t('refine.active'))}>
      {fixed.map((condition, index) => <span className="filter-chip saved-filter" key={index}><ConditionText app={app} target={target} condition={condition} /> <span>{t('refine.saved')}</span></span>)}
      {target.fields.filter(field => shown[field.key] && shown[field.key] !== ALL).map(field => field.type === 'relation' && isRecordId(shown[field.key])
        ? <RelationCaption key={field.id} app={app} field={field} value={shown[field.key]!}>{caption => <FilterChip field={field} caption={caption} onRemove={() => onChange(clearField(target, value, field.key))} />}</RelationCaption>
        : <FilterChip key={field.id} field={field} caption={display(target, defaults, field.key, shown[field.key])} onRemove={() => onChange(clearField(target, value, field.key))} />)}
      {!!sorts && <button type="button" className="filter-chip state-layer" onClick={openSheet}><ArrowDownUpIcon aria-hidden="true" />{t('refine.sortBy')}: {value.sort!.map(sort => `${sortLabel(target, sort.field)} ${sort.direction === 'desc' ? '↓' : '↑'}`).join(', ')}</button>}
      {refined && <Button variant="ghost" size="sm" onClick={reset}>{t('refine.reset')}</Button>}
    </div>
    <Sheet title={named(t('refine.title'))} open={open} onClose={() => setOpen(false)}>
      <RefineControls app={app} target={target} value={draft} onChange={next => { setDraft(next); if (next === EMPTY_REFINE) setResetSearch(true); }} />
      <div className="sheet-actions"><Button variant="ghost" onClick={() => setOpen(false)}>{t('cancel')}</Button><Button onClick={() => {
        if (resetSearch) { cancel(); setSearch(''); }
        onChange({ ...draft, search: resetSearch ? undefined : value.search }); setOpen(false);
      }}>{t('apply')}</Button></div>
    </Sheet>
  </div>;
}
