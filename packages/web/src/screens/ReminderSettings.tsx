import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { App } from '../runtime';
import { api, ApiError } from '../api';
import { t } from '../i18n';
import { ErrorNotice } from './Feedback';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Notice } from '@/components/ui/notice';

const OFFSETS = { P0D: 'reminders.at', PT15M: 'reminders.minutes15', PT1H: 'reminders.hour1', PT2H: 'reminders.hours2', P1D: 'reminders.day1', P2D: 'reminders.days2', P7D: 'reminders.week1' } as const;

export function ReminderSettings({ app }: { app: App }) {
  const [base, setBase] = useState(app);
  const fields = base.spec.entities.flatMap(e => e.fields.filter(f => f.type === 'date' || f.type === 'dateTime').map(f => ({ entity: e, field: f })));
  const [offsets, setOffsets] = useState<Record<string, string | null>>(() => Object.fromEntries(fields.map(({ field: f }) => [f.id, 'remind' in f ? f.remind?.before ?? null : null])));
  const [time, setTime] = useState(app.spec.reminderTime ?? '09:00');
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [saved, setSaved] = useState(false);
  const queries = useQueryClient();
  if (!fields.length) return null;
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(undefined); setSaved(false);
    const spec = { ...base.spec, reminderTime: time, entities: base.spec.entities.map(e => ({ ...e, fields: e.fields.map(f => {
      if (f.type !== 'date' && f.type !== 'dateTime') return f;
      const { remind: _old, ...rest } = f;
      const before = offsets[f.id];
      return before != null ? { ...rest, remind: { ...f.remind, before } } : rest;
    }) })) };
    try { const result = await api<{ seq: number }>(`/api/apps/${app.appId}`, { method: 'PUT', body: JSON.stringify({ baseSeq: base.seq, spec }) }); setBase({ ...base, spec, seq: result.seq }); await queries.invalidateQueries({ queryKey: ['app', app.appId] }); setSaved(true); }
    catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <form className="panel" onSubmit={e => void save(e)}><div className="panel-body"><fieldset className="form-stack" disabled={busy}>
    <legend className="section-title">{t('reminders.title')}</legend>
    <p className="muted">{t('reminders.help')}</p>
    <Field><FieldLabel htmlFor="reminder-time" label={t('reminders.time', { timezone: app.spec.timezone ?? 'UTC' })} /><Input className="w-40" id="reminder-time" type="time" required value={time} onChange={e => { setTime(e.target.value); setSaved(false); }} /></Field>
    {fields.map(({ entity, field }) => <div key={field.id} className="flex flex-col gap-2">
      <div className="switch-row"><span id={`reminder-on-${field.id}`}>{entity.label}: {field.label}</span><Checkbox toggle aria-labelledby={`reminder-on-${field.id}`} checked={offsets[field.id] != null} onCheckedChange={checked => { setOffsets(o => ({ ...o, [field.id]: checked ? 'P0D' : null })); setSaved(false); }} /></div>
      {offsets[field.id] != null && <Field><FieldLabel htmlFor={`reminder-${field.id}`} label={t('reminders.before', { field: field.label })} /><NativeSelect id={`reminder-${field.id}`} value={offsets[field.id] ?? 'P0D'} onChange={e => { setOffsets(o => ({ ...o, [field.id]: e.target.value })); setSaved(false); }} aria-describedby="reminder-offset-help">{Object.entries(OFFSETS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}{!Object.hasOwn(OFFSETS, offsets[field.id]!) && <option value={offsets[field.id]!}>{t('reminders.custom', { offset: offsets[field.id]! })}</option>}</NativeSelect></Field>}
    </div>)}
    <FieldDescription id="reminder-offset-help">{t('reminders.offsetHelp')}</FieldDescription>
    <ErrorNotice error={error} />{error instanceof ApiError && error.code === 'CONFLICT' && <p>{t('reminders.conflict')}</p>}{saved && <Notice variant="success" role="status">{t('settings.saved')}</Notice>}
    <Button type="submit" className="self-start">{t('reminders.save')}</Button>
  </fieldset></div></form>;
}
