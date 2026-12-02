import { resolveDefault } from '@boglya/app-spec/settings';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { contextKey, type CreateContext, type CreateSource } from '../views/creation';
import { knownOf, passOrigin } from '../views/variables';
import { api, ApiError } from '../api';
import { recordUndo, useWriteIntent, movedMessage, type RecordWrite } from '../writes';
import { useAnnounce } from '../announce';
import { t, errorMessage } from '../i18n';
import { canRead, formFields, recordTitle, relationId, type App, type StoredEntity, type RecordOut } from '../runtime';
import { useMe } from '../router';
import { FieldInput } from '../fields/FieldInput';
import { FieldValue, FieldWarning } from '../fields/FieldValue';
import { ErrorNotice } from './Feedback';
import { assertionErrors } from './assertion-errors';
import { parseDraft, sameValue } from '../fields/parse';
import { clearDraft, draftKey, readDraft, writeDraft, readVisibility, writeVisibility } from '../drafts';
import { useDraft } from '../navigation';
import { localDay } from '../views/days';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Notice } from '@/components/ui/notice';
/**
 * The form of an Entity: the Fields of its `form` in order, with a label above the first Field of each group. `prefill` fixes one Relation
 * ("field:recordId"). `start` holds values a new Record starts with, by Field key (the day of a calendar); they are sent like a typed value.
 */
export function RecordForm({ app, entity, record, onSaved, onCancel, prefill = null, start, calendarDay, creation, source }: { app: App; entity: StoredEntity; record?: RecordOut; onSaved?(): void; onCancel?(): void; prefill?: string | null; start?: Record<string, unknown>; calendarDay?: { field: string; day: string }; creation?: CreateContext; source?: CreateSource }) {
  const me0 = useMe(), fields = formFields(entity), groups = entity.form?.groups;
  // Creation drafts survive in-app navigation in memory only (drafts.ts); edits of existing Records do not.
  const calendarField = !record && calendarDay ? entity.fields.find(field => field.key === calendarDay.field) : undefined;
  const scope = source ? contextKey(source) : prefill;
  const key = !record && me0.data ? draftKey(me0.data.personId, app.appId, entity.key, calendarDay ? `${scope ?? ''}/day:${calendarDay.field}:${calendarDay.day}` : scope) : undefined;
  const write = useWriteIntent(key, true), announce = useAnnounce(), { pathname } = useLocation();
  const [restored, setRestored] = useState(() => !!key && !!readDraft(key));
  const [changes, setChanges] = useState<Record<string, unknown>>(() => (key && readDraft(key)) || (!record && start) || {});
  const [invalidKey, setInvalidKey] = useState<string>();
  useEffect(() => { if (key) writeDraft(key, changes); }, [key, changes]);
  const previousValues = useRef(record?.values);
  // The stored value each edited Field started from. A change elsewhere moves it on, unless the person must choose (`conflicts`).
  const [base, setBase] = useState<Record<string, unknown>>(() => record?.values ?? {});
  const clean = (key: string, draft: unknown, from: unknown) => {
    const field = entity.fields.find(candidate => candidate.key === key);
    const parsed = field ? parseDraft(field, draft) : { ok: true as const, value: draft };
    return parsed.ok && sameValue(parsed.value, from);
  };
  useEffect(() => {
    const previous = previousValues.current;
    previousValues.current = record?.values;
    if (!previous || !record) return;
    const remote = record.values;
    // A touched-but-unchanged Relation follows fresh authorization/title output; explicit Clear stays a write.
    const stale = entity.fields.filter(field => field.type === 'relation' && Object.hasOwn(changes, field.key) && changes[field.key] !== null && sameValue(changes[field.key], previous[field.key]) && JSON.stringify(previous[field.key]) !== JSON.stringify(remote[field.key]));
    // Changed elsewhere: a Field edited back to where it started follows; one that already holds the new value agrees; any other keeps its base.
    const followed = Object.keys(changes).filter(key => !sameValue(remote[key], base[key]) && clean(key, changes[key], base[key]));
    const kept = Object.keys(changes).filter(key => !sameValue(remote[key], base[key]) && !followed.includes(key) && !clean(key, changes[key], remote[key]));
    if (stale.length || followed.length) setChanges(current => { const next = { ...current }; for (const key of [...stale.map(field => field.key), ...followed]) delete next[key]; return next; });
    setBase(Object.fromEntries([...new Set([...Object.keys(remote), ...kept])].map(key => [key, kept.includes(key) ? base[key] : remote[key]])));
    // Runs per remote change only; `changes` and `base` are read as they are at that render.
  }, [record?.values, entity.fields]);
  const conflicts = record ? entity.fields.filter(field => Object.hasOwn(changes, field.key) && !sameValue(record.values[field.key], base[field.key]) && !clean(field.key, changes[field.key], base[field.key]) && !clean(field.key, changes[field.key], record.values[field.key])) : [];
  const resolve = (key: string, mine: boolean) => {
    if (!mine) setChanges(current => { const next = { ...current }; delete next[key]; return next; });
    setBase(current => ({ ...current, [key]: record?.values[key] }));
    if (invalidKey === key) { setInvalidKey(undefined); setError(undefined); }
  };
  const [visibility, setVisibility] = useState<'shared' | 'private'>(() => key ? readVisibility(key) : 'shared');
  useEffect(() => { if (key) writeVisibility(key, visibility); }, [key, visibility]);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const dirty = Object.keys(changes).length > 0 || (!record && visibility !== 'shared');
  const completeDraft = useDraft(dirty, busy, () => { if (key) clearDraft(key); }, (path, state) => {
    if (record || !state || typeof state !== 'object' || !('relationReturn' in state)) return false;
    const origin = state.relationReturn;
    return !!origin && typeof origin === 'object' && 'appId' in origin && origin.appId === app.appId && 'entity' in origin && origin.entity === entity.key && entity.fields.some(field => field.type === 'relation' && path === `/a/${app.slug}/new/${field.target}`);
  });
  const queries = useQueryClient(), navigate = useNavigate(), [params] = useSearchParams();
  const origin = passOrigin(params, app.expanded.spec.views ?? [], knownOf(app));
  const me = useMe();
  const parts = prefill?.match(/^([a-z][a-z0-9_]{0,39}):(r_[0-9a-z]{16})$/);
  const fixedField = !record && parts ? entity.fields.find(field => field.key === parts[1] && field.type === 'relation') : undefined;
  const targetQuery = useQuery({ queryKey: ['record', parts?.[2], app.appId], enabled: !!fixedField,
    queryFn: ({ signal }) => api<RecordOut>(`/api/apps/${app.appId}/records/${parts![2]}`, { signal }), retry: false });
  const target = targetQuery.data;
  const fixed = fixedField?.type === 'relation' && target && target.entity === fixedField.target && canRead(app, me.data?.personId ?? '', target) && !targetQuery.error ? { field: fixedField, record: target } : undefined;
  const prefillPending = prefill !== null && !!fixedField && targetQuery.isPending;
  const prefillInvalid = prefill !== null && !prefillPending && !fixed;
  const privateBlocked = !record && visibility === 'private' && !entity.allowPrivate;
  async function save() {
    setBusy(true); setError(undefined);
    try {
      if (prefill !== null && !fixed) throw new ApiError('CLIENT_VALIDATION', t('relation.prefillInvalid'));
      // Another person's change is never overwritten without a choice.
      if (conflicts[0]) { setInvalidKey(conflicts[0].key); throw new ApiError('CLIENT_VALIDATION', t('form.resolveFirst')); }
      setInvalidKey(undefined);
      // Creation: a required Field nobody filled and without a default would be rejected by the server; say which one.
      const missing = !record && fields.find(field => field.required && !Object.hasOwn(changes, field.key) && preview(field) === undefined && fixed?.field.id !== field.id);
      if (missing) { setInvalidKey(missing.key); throw new ApiError('CLIENT_VALIDATION', t('error.required', { field: missing.label })); }
      if (privateBlocked) throw new ApiError('VALIDATION_ERROR', 'Private creation is no longer allowed');
      // Only touched Fields are parsed and sent: untouched creation Fields get server defaults, untouched grandfathered values stay valid.
      const values = Object.fromEntries(Object.entries(changes).map(([key, draft]) => {
        const field = entity.fields.find(candidate => candidate.key === key);
        if (!field) return [key, draft] as const;
        const parsed = parseDraft(field, draft);
        if (!parsed.ok) { setInvalidKey(field.key); throw new ApiError('CLIENT_VALIDATION', parsed.message); }
        return [key, parsed.value] as const;
      }).filter(([key, value]) => !record || value === null || !sameValue(value, record.values[key])));
      if (fixed) values[fixed.field.key] = fixed.record.id;
      for (const relation of creation?.relations ?? []) values[relation.field] = relation.id;
      // An edit that changes nothing writes nothing: no request, no Record History event.
      if (record && !Object.keys(values).length) { completeDraft(); if (onSaved) onSaved(); else navigate(`/a/${app.slug}/`); return; }
      if (record) {
        const ifValues = Object.fromEntries(Object.keys(values).map(key => [key, relationId(base[key]) ?? base[key] ?? null]));
        const recurring = entity.fields.find(f => f.type === 'recurrence');
        if (recurring?.type === 'recurrence' && entity.completedBy && values[entity.completedBy] === true) {
          ifValues[entity.completedBy] = base[entity.completedBy] ?? null;
          ifValues[recurring.of] = base[recurring.of] ?? null;
        }
        const out = await write<RecordWrite>(`/api/apps/${app.appId}/records/${record.id}`, { method: 'PATCH', body: JSON.stringify({ values, ifValues }) });
        if (out.undo) announce(movedMessage(out.recurrence, app.expanded.spec.timezone) ?? t('saved'), { label: t('undo'), scope: pathname, exact: true, duration: 8000, done: t('undone'), run: recordUndo(app.appId, record.id, out.undo, () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })])) });
      } else await write(`/api/apps/${app.appId}/records`, { method: 'POST', body: JSON.stringify({ entity: entity.key, ...(source && { source }), items: [{ values, visibility }] }) });
      await Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
      completeDraft();
      if (key) clearDraft(key);
      // Without a caller that knows where to go, a Record added to another one returns to that Record, which keeps the View it was opened from.
      const originQuery = new URLSearchParams(origin);
      if (onSaved) onSaved(); else navigate(fixed ? `/a/${app.slug}/r/${fixed.record.id}${originQuery.size ? `?${originQuery}` : ''}` : `/a/${app.slug}/`);
    } catch (cause) {
      if (record && cause instanceof ApiError && cause.code === 'CONFLICT') {
        // A save can see a change before the live update arrives; refresh without discarding the person's draft or base.
        await queries.invalidateQueries({ queryKey: ['record', record.id, app.appId] });
        setError(new ApiError('CLIENT_VALIDATION', t('form.saveConflict')));
        return;
      }
      const first = assertionErrors(cause).find(a => a.fields.length === 1);
      if (first) setInvalidKey(first.fields[0]);
      setError(cause);
    } finally { setBusy(false); }
  }
  /** Spec default shown in a creation form; dynamic ones are marked "set when saved". Never sent unless touched. */
  function preview(field: (typeof entity.fields)[number]): unknown {
    if (record) return undefined;
    if (creation && Object.hasOwn(creation.values, field.key)) return creation.values[field.key];
    const f = field as typeof field & { default?: unknown; defaultToday?: boolean; defaultNow?: boolean; defaultCurrentPerson?: boolean };
    if (f.default !== undefined) { const value = resolveDefault(f.default as never, app.settings?.values ?? {}); return typeof value === 'number' ? String(value) : value; }
    if (f.defaultToday) return localDay(app.expanded.spec.timezone ?? 'UTC');
    if (f.defaultNow) return new Date().toISOString();
    if (f.defaultCurrentPerson) return me0.data?.personId;
    return undefined;
  }
  const dynamic = (field: (typeof entity.fields)[number]) => !record && !Object.hasOwn(changes, field.key) && !!((field as { defaultToday?: boolean }).defaultToday || (field as { defaultNow?: boolean }).defaultNow || (field as { defaultCurrentPerson?: boolean }).defaultCurrentPerson);
  useEffect(() => { if (invalidKey) document.getElementById(`field-${invalidKey}`)?.focus(); }, [invalidKey, error]);
  const shown = [...fields, ...(calendarField && !fields.includes(calendarField) ? [calendarField] : []), ...(fixed && !fields.includes(fixed.field) ? [fixed.field] : [])];
  const assertions = assertionErrors(error);
  const placed = (a: (typeof assertions)[number]) => a.fields.length === 1 && shown.some(f => f.key === a.fields[0] && f.id !== fixed?.field.id && !creation?.relations.some(r => r.field === f.key));
  const formAssertions = assertions.filter(a => !placed(a));
  const formError = assertions.length ? (formAssertions.length ? new ApiError('CLIENT_VALIDATION', formAssertions.map(a => a.message).join('; ')) : undefined) : error;
  const assertionMessage = (key: string) => assertions.filter(a => placed(a) && a.fields[0] === key).map(a => a.message).join('; ') || undefined;
  // A problem with one visible Field is reported under that Field; everything else at the top of the form.
  const fieldError = !!error && shown.some(field => field.key === invalidKey && fixed?.field.id !== field.id);
  return <form noValidate className="record-form" aria-busy={busy} onSubmit={event => { event.preventDefault(); void save(); }}><ErrorNotice error={assertions.length ? formError : fieldError ? undefined : error} />{creation?.relations.map(relation => <p className="form-note" key={relation.field}>{t('context.addingTo', { title: relation.title })}</p>)}{prefillPending && <p role="status">{t('loading')}</p>}{prefillInvalid && <p role="alert">{t('relation.prefillInvalid')}</p>}{restored && <div className="form-note" role="status">{t('form.draftRestored')}<button type="button" className="field-clear ml-auto" onClick={() => { setChanges(start ?? {}); setVisibility('shared'); setRestored(false); if (key) clearDraft(key); }}>{t('form.discardDraft')}</button></div>}<fieldset className="record-fields" disabled={busy || prefillPending}>{shown.map(field => <div key={field.id}>{groups?.filter(group => group.fields[0] === field.key).map(group => <h3 key={group.label} className="form-group-label">{group.label}</h3>)}{record && <FieldWarning record={record} field={field} />}{creation?.relations.some(r => r.field === field.key) ? <output className="fixed-relation">{creation.relations.find(r => r.field === field.key)?.title}</output> : fixed?.field.id === field.id ? <div className="flex flex-col gap-1.5"><div className="field-head"><Label htmlFor={`fixed-${field.id}`}>{field.label}</Label></div><output className="fixed-relation" id={`fixed-${field.id}`}>{recordTitle(app.expanded.spec.entities.find(candidate => candidate.key === fixed.record.entity), fixed.record)}</output></div> : <FieldInput field={field} app={app} invalid={invalidKey === field.key || !!assertionMessage(field.key)} error={assertionMessage(field.key) ?? (fieldError && invalidKey === field.key && !assertions.length ? errorMessage(error) : undefined)} note={field.type === 'recurrence' && (Object.hasOwn(changes, field.key) ? changes[field.key] : record?.values[field.key]) && !(Object.hasOwn(changes, field.of) ? changes[field.of] : record?.values[field.of] ?? start?.[field.of] ?? creation?.values[field.of]) ? t('recurrence.dormant', { field: entity.fields.find(f => f.key === field.of)?.label ?? field.of }) : dynamic(field) ? t('form.dynamicDefault') : undefined} value={Object.hasOwn(changes, field.key) ? changes[field.key] : record ? record.values[field.key] : preview(field)} onChange={value => { if (invalidKey === field.key || assertions.length) { setInvalidKey(undefined); setError(undefined); } setChanges(current => ({ ...current, [field.key]: value })); }} />}{record && conflicts.includes(field) && <Notice variant="warning" role="alert" className="mt-2">
        <span>{t('form.changedElsewhere', { field: field.label })} <FieldValue field={field} app={app} value={record.values[field.key]} origin={origin} /></span>
        <span className="actions"><Button variant="outline" size="xs" onClick={() => resolve(field.key, false)}>{t('form.useTheirs')}</Button><Button variant="outline" size="xs" onClick={() => resolve(field.key, true)}>{t('form.keepMine')}</Button></span>
      </Notice>}</div>)}{!record && (entity.allowPrivate || visibility === 'private') && <Field><div className="field-head"><Label htmlFor="visibility">{t('visibility')}</Label></div><NativeSelect id="visibility" value={visibility} onChange={e => setVisibility(e.target.value as 'shared' | 'private')}><option value="shared">{t('shared')}</option><option value="private" disabled={!entity.allowPrivate}>{t('private')}</option></NativeSelect><FieldDescription>{t('private.help')}</FieldDescription></Field>}{privateBlocked && <Notice variant="warning" role="status">{t('private.disabled')}</Notice>}<div className="form-actions"><Button size="lg" type="submit" disabled={privateBlocked || prefillInvalid || prefillPending}>{t('save')}</Button>{onCancel && <Button variant="ghost" size="lg" className="px-5" onClick={() => { if (dirty) setLeaving(true); else onCancel(); }}>{t('cancel')}</Button>}</div></fieldset>{leaving && <div className="leave-inline" role="alert"><p>{t('leave.description')}</p><div className="actions"><Button size="sm" onClick={() => setLeaving(false)}>{t('leave.stay')}</Button><Button variant="outline" size="sm" onClick={() => { completeDraft(); if (key) clearDraft(key); onCancel?.(); }}>{t('leave.discard')}</Button></div></div>}{busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}</form>;
}
