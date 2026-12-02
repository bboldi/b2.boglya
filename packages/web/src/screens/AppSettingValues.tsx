import { Link } from 'react-router';
import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { settingField, settingKey, settingValue } from '@boglya/app-spec/settings';
import { api, ApiError } from '../api';
import type { App } from '../runtime';
import { t } from '../i18n';
import { parseDraft, sameValue } from '../fields/parse';
import { FieldInput } from '../fields/FieldInput';
import { FieldValue } from '../fields/FieldValue';
import { ErrorNotice } from './Feedback';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

/** A Setting is shared data. Follow untouched values and require a choice for concurrent edits, as the Record form does. */
export function AppSettingValues({ app }: { app: App }) {
  const queries = useQueryClient(), settings = app.spec.settings ?? [];
  const remote = Object.fromEntries(settings.map(s => [s.key, settingValue(app.settings?.values, s.key)]));
  const [changes, setChanges] = useState<Record<string, unknown>>({}), [base, setBase] = useState(remote);
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [saved, setSaved] = useState(false);
  const [seq, setSeq] = useState(app.seq);
  const fields = settings.map(s => settingField(s));
  const clean = (key: string, draft: unknown, value: unknown) => {
    const field = fields.find(f => f.key === key);
    const parsed = field && parseDraft({ ...field, required: false }, draft);
    return parsed && parsed.ok && sameValue(parsed.value, value);
  };
  useEffect(() => {
    const followed = Object.keys(changes).filter(key => !sameValue(remote[key], base[key]) && clean(key, changes[key], base[key]));
    const kept = Object.keys(changes).filter(key => !sameValue(remote[key], base[key]) && !followed.includes(key) && !clean(key, changes[key], remote[key]));
    if (followed.length) setChanges(current => Object.fromEntries(Object.entries(current).filter(([key]) => !followed.includes(key))));
    setBase(Object.fromEntries([...new Set([...Object.keys(remote), ...kept])].map(key => [key, kept.includes(key) ? base[key] : remote[key]])));
  }, [app.settings]);
  const conflicts = fields.filter(f => Object.hasOwn(changes, f.key) && !sameValue(remote[f.key], base[f.key]) && !clean(f.key, changes[f.key], base[f.key]) && !clean(f.key, changes[f.key], remote[f.key]));
  const resolve = (key: string, mine: boolean) => {
    if (!mine) setChanges(current => Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)));
    setBase(current => ({ ...current, [key]: remote[key] })); setError(undefined);
  };
  async function save(event: FormEvent) {
    event.preventDefault(); setError(undefined); setSaved(false);
    if (conflicts.length) { setError(new ApiError('CLIENT_VALIDATION', t('form.resolveFirst'))); return; }
    setBusy(true);
    try {
      const values = Object.fromEntries(Object.entries(changes).flatMap(([key, draft]) => {
        const field = fields.find(f => f.key === key);
        if (!field) throw new ApiError('CLIENT_VALIDATION', t('settings.conflict'));
        const result = parseDraft({ ...field, required: false }, draft);
        if (!result.ok) throw new ApiError('CLIENT_VALIDATION', result.message);
        return sameValue(result.value, remote[key]) ? [] : [[key, result.value]];
      }));
      if (Object.keys(values).length) await api(`/api/apps/${app.appId}/settings`, { method: 'PATCH', body: JSON.stringify({ values, baseRevision: app.settings?.revision ?? 0, baseSeq: seq }) });
      setChanges({});
      await Promise.all([queries.invalidateQueries({ queryKey: ['app', app.appId] }), queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
      setSaved(true);
    } catch (cause) {
      setError(cause);
      if (cause instanceof ApiError && cause.code === 'CONFLICT') await queries.invalidateQueries({ queryKey: ['app', app.appId] });
    } finally { setBusy(false); }
  }
  const editable = app.role === 'owner' || app.role === 'editor';
  return <form className="panel" onSubmit={event => void save(event)} aria-busy={busy}><div className="panel-body"><fieldset className="form-stack wide" disabled={busy}>
    <legend className="section-title">{t('settings.values')}</legend>
    {fields.map(field => {
      const references = app.spec.entities.flatMap(e => e.fields.filter(f => ('currency' in f && settingKey(f.currency) === field.key) || ('unit' in f && settingKey(f.unit) === field.key)).map(f => `${e.label}: ${f.label}`));
      return <div key={field.id}>
        {editable ? <FieldInput field={field} app={app} nullable value={Object.hasOwn(changes, field.key) ? changes[field.key] : remote[field.key]} onChange={value => { setChanges(current => ({ ...current, [field.key]: value })); setSaved(false); }} /> : <p><span className="font-medium">{field.label}: </span><FieldValue field={field} app={app} value={remote[field.key]} /></p>}
        {editable && references.length > 0 && <p className="hint">{t('settings.relabel', { fields: references.join(', ') })}</p>}
        {conflicts.includes(field) && <Notice variant="warning" role="alert"><span>{t('form.changedElsewhere', { field: field.label })} <FieldValue field={field} app={app} value={remote[field.key]} /></span><span className="actions"><Button variant="outline" size="xs" onClick={() => resolve(field.key, false)}>{t('form.useTheirs')}</Button><Button variant="outline" size="xs" onClick={() => resolve(field.key, true)}>{t('form.keepMine')}</Button></span></Notice>}
      </div>;
    })}
    <ErrorNotice error={error} />
    {seq !== app.seq && <Notice variant="warning" role="alert">{t('settings.conflict')} <Button variant="outline" size="xs" onClick={() => { setChanges({}); setBase(remote); setSeq(app.seq); setError(undefined); }}>{t('settings.reload')}</Button></Notice>}
    {saved && <Notice variant="success" role="status">{t('settings.saved')}</Notice>}
    {editable && <Button className="self-start" type="submit" disabled={seq !== app.seq}>{t('save')}</Button>}
  </fieldset></div></form>;
}

export function MissingAppSettings({ app }: { app: App }) {
  if (app.role !== 'owner' && app.role !== 'editor') return null;
  const missing = app.spec.settings?.filter(s => s.required && (settingValue(app.settings?.values, s.key) === undefined || settingValue(app.settings?.values, s.key) === null || settingValue(app.settings?.values, s.key) === '')) ?? [];
  return missing.length ? <Notice variant="warning" role="status"><Link className="text-link" to={`/a/${app.slug}/settings`}>{t('settings.missing', { settings: missing.map(s => s.label).join(', ') })}</Link></Notice> : null;
}
