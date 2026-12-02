import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { api, ApiError } from '../api';
import { useAnnounce } from '../announce';
import { t } from '../i18n';
import { canWrite, recordTitle, type RecordOut, type StoredField } from '../runtime';
import { Sheet } from '../Sheet';
import { ErrorNotice } from '../screens/Feedback';
import { assertionErrors } from '../screens/assertion-errors';
import type { Scope } from '../views/Controls';
import { recordUndo, useWriteIntent, type RecordWrite } from '../writes';
import { FieldInput } from './FieldInput';
import { FieldValue, FieldWarning, removedLabel } from './FieldValue';
import { parseDraft, sameFieldValue, sameValue } from './parse';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

/** The opened value is the baseline until the person explicitly resolves a conflict. */
export function FieldEditSheet({ scope, personId, record, field, onClose }: { scope: Scope; personId: string; record: RecordOut; field: StoredField; onClose(): void }) {
  const { app, entity } = scope, queries = useQueryClient(), write = useWriteIntent(), announce = useAnnounce(), { pathname } = useLocation();
  const [base, setBase] = useState(record.values[field.key]);
  const [draft, setDraft] = useState(record.values[field.key]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [saveConflict, setSaveConflict] = useState(false);
  const current = useQuery({ queryKey: ['record', record.id, app.appId], initialData: record, retry: false,
    queryFn: ({ signal }) => api<RecordOut>(`/api/apps/${app.appId}/records/${record.id}`, { signal }) });
  const latest = current.data.values[field.key];
  const equal = (a: unknown, b: unknown) => sameFieldValue(field, a, b);
  const parsed = parseDraft(field, draft);
  const unchanged = sameValue(draft, base) || (parsed.ok && equal(parsed.value, base));
  const conflict = saveConflict || (!unchanged && !equal(latest, base) && !(parsed.ok && equal(parsed.value, latest)));
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
  const resolve = (mine: boolean) => { setBase(latest); if (!mine) setDraft(latest); setSaveConflict(false); setError(undefined); };
  async function save() {
    if (busy) return;
    // Unchanged grandfathered values may no longer pass input validation; saving them still writes nothing.
    if (unchanged && !saveConflict) { onClose(); return; }
    if (conflict) { setError(new ApiError('CLIENT_VALIDATION', t('form.resolveFirst'))); return; }
    if (!parsed.ok) { setError(new ApiError('CLIENT_VALIDATION', parsed.message)); return; }
    if (equal(parsed.value, base) || equal(parsed.value, latest)) { onClose(); return; }
    setBusy(true); setError(undefined);
    try {
      // Removed option labels cannot identify the stored option; these keep the existing last-write-wins behavior.
      const ifValues = removedLabel(base) === undefined ? { [field.key]: base ?? null } : undefined;
      const out = await write<RecordWrite>(`/api/apps/${app.appId}/records/${record.id}`, { method: 'PATCH', body: JSON.stringify({ values: { [field.key]: parsed.value }, ...(ifValues && { ifValues }) }) });
      await refresh();
      const left = await scope.left?.(record.id, [field.key]);
      announce(left ? t('view.left', { title: recordTitle(entity, record) }) : t('saved'), out.undo ? { label: t('undo'), scope: pathname, exact: true, duration: 8000, done: t('undone'), run: recordUndo(app.appId, record.id, out.undo, refresh) } : undefined);
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'CONFLICT') {
        setSaveConflict(true);
        await current.refetch();
        setError(new ApiError('CLIENT_VALIDATION', t('form.saveConflict')));
      } else setError(cause);
    } finally { setBusy(false); }
  }
  const assertions = assertionErrors(error), fieldAssertions = assertions.filter(a => a.fields.length === 1 && a.fields[0] === field.key);
  const fieldError = fieldAssertions.map(a => a.message).join('; ') || (error instanceof ApiError && error.code === 'CLIENT_VALIDATION' && !conflict ? error.message : undefined);
  const otherAssertions = assertions.filter(a => !fieldAssertions.includes(a));
  const formError = assertions.length ? otherAssertions.length ? new ApiError('CLIENT_VALIDATION', otherAssertions.map(a => a.message).join('; ')) : undefined : fieldError ? undefined : error;
  if (!canWrite(app, personId, current.data)) return null;
  return <Sheet title={t('field.edit', { field: field.label })} open onClose={onClose} busy={busy}>
    <form noValidate className="record-form field-edit-form" aria-busy={busy} onSubmit={event => { event.preventDefault(); void save(); }}>
      <ErrorNotice error={current.error ?? formError} />
      <fieldset className="record-fields" disabled={busy || !!current.error}>
        <FieldWarning record={current.data} field={field} />
        <FieldInput app={app} field={field} value={draft} invalid={!!fieldError} error={fieldError} onChange={value => { setDraft(value); setError(undefined); }} />
        {conflict && <Notice variant="warning" role="alert"><span>{t('form.changedElsewhere', { field: field.label })} <FieldValue app={app} field={field} value={latest} /></span><span className="actions"><Button variant="outline" size="xs" onClick={() => resolve(false)}>{t('form.useTheirs')}</Button><Button variant="outline" size="xs" onClick={() => resolve(true)}>{t('form.keepMine')}</Button></span></Notice>}
        <div className="form-actions"><Button type="submit">{t('save')}</Button><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button></div>
      </fieldset>
    </form>
  </Sheet>;
}
