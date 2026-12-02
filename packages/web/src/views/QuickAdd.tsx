import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api';
import { useWriteIntent } from '../writes';
import { contextKey, type CreateContext, type CreateSource } from './creation';
import { t } from '../i18n';
import { parseDraft } from '../fields/parse';
import { clearDraft, draftKey, readDraft, readVisibility, writeDraft, writeVisibility } from '../drafts';
import { useDraft } from '../navigation';
import { ErrorNotice } from '../screens/Feedback';
import type { App, RecordOut, StoredEntity } from '../runtime';
import { PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

export function quickAddField(entity: StoredEntity, values: Record<string, unknown> = {}) {
  const title = entity.fields.find(field => field.key === entity.titleField && field.type === 'text');
  return title && entity.fields.every(field => {
    if (field === title || !field.required || values[field.key] != null) return true;
    if (('defaultToday' in field && field.defaultToday) || ('defaultNow' in field && field.defaultNow) || ('defaultCurrentPerson' in field && field.defaultCurrentPerson)) return true;
    return 'default' in field && field.default !== undefined && parseDraft(field, field.default).ok;
  }) ? title : undefined;
}

/** The one-line add of a data Block with `quickAdd`: it fills the title Field. `viewKey` is the View a new Record's link returns to. */
export function QuickAdd({ app, entity, viewKey, personId, source, context, destination }: { app: App; entity: StoredEntity; viewKey: string; personId: string; source?: CreateSource; context?: CreateContext; destination: string }) {
  const field = quickAddField(entity, context?.values)!;
  const format = field.type === 'text' ? field.format : undefined;
  const key = draftKey(personId, app.appId, entity.key, contextKey(source));
  const [text, setText] = useState(() => String(readDraft(key)?.[field.key] ?? '')), [visibility, setVisibility] = useState<'shared' | 'private'>(() => readVisibility(key));
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [created, setCreated] = useState<string>();
  const inputId = useId(), visibilityId = useId(), { pathname } = useLocation();
  const complete = useDraft(!!text, busy, () => clearDraft(key), path => path === pathname), input = useRef<HTMLInputElement>(null), running = useRef(false);
  const queries = useQueryClient(), navigate = useNavigate();
  const write = useWriteIntent(key);
  useEffect(() => { const next = { ...readDraft(key) }; if (text) next[field.key] = text; else delete next[field.key]; writeDraft(key, next); }, [key, field.key, text]);
  useEffect(() => { writeVisibility(key, visibility); }, [key, visibility]);
  function expand() {
    writeDraft(key, { ...readDraft(key), ...(text && { [field.key]: text }) });
    writeVisibility(key, visibility); complete(); navigate(destination);
  }
  async function save() {
    if (running.current || !text) return;
    const parsed = parseDraft(field, text);
    if (!parsed.ok) { setError(new ApiError('CLIENT_VALIDATION', parsed.message)); return; }
    running.current = true; setBusy(true); setError(undefined); setCreated(undefined);
    try {
      const records = await write<RecordOut[] | { changes: { created: string[] } }>(`/api/apps/${app.appId}/records`, { method: 'POST', body: JSON.stringify({ entity: entity.key, ...(source && { source }), items: [{ values: { ...context?.values, [field.key]: parsed.value }, visibility }] }) });
      complete(); clearDraft(key); setText(''); setCreated(Array.isArray(records) ? records[0]?.id : records.changes.created[0]);
      await queries.invalidateQueries({ queryKey: ['records', app.appId] });
    } catch (cause) { setError(cause); }
    finally { running.current = false; setBusy(false); requestAnimationFrame(() => input.current?.focus()); }
  }
  return <form noValidate className="quick-add" onSubmit={event => { event.preventDefault(); void save(); }} aria-label={t('quick.title')}>
    <fieldset disabled={busy}><span className="quick-add-icon" aria-hidden="true"><PlusIcon /></span><label className="sr-only" htmlFor={inputId}>{t('quick.title')}</label><input ref={input} id={inputId} className="quick-add-input" placeholder={t('quick.placeholder', { entity: entity.label })} value={text} onChange={event => setText(event.target.value)} required type={format === 'phone' ? 'tel' : format ?? 'text'} inputMode={format === 'phone' ? 'tel' : format} autoComplete={format === 'phone' ? 'tel' : format ?? 'off'} enterKeyHint="done" />
      <div className="quick-add-actions">{entity.allowPrivate && <><label className="sr-only" htmlFor={visibilityId}>{t('visibility')}</label><NativeSelect size="sm" wrapperClassName="w-auto" className="quick-choice" id={visibilityId} value={visibility} onChange={event => setVisibility(event.target.value as 'shared' | 'private')}><option value="shared">{t('shared')}</option><option value="private">{t('private')}</option></NativeSelect></>}
        <Button variant="ghost" size="sm" onClick={expand}>{t('quick.more')}</Button><Button size="sm" type="submit">{busy ? t('working') : t('quick.add')}</Button></div>
    </fieldset><ErrorNotice error={error} />{created && <p role="status">{t('saved')} <Link className="text-link" to={`/a/${app.slug}/r/${created}?${new URLSearchParams({ from: viewKey })}`}>{t('quick.open')}</Link></p>}
  </form>;
}
