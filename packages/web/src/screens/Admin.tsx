import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useMe, type Me } from '../router';
import { t } from '../i18n';
import { ErrorNotice, QueryFailure } from './Feedback';
import { CopyIcon, UserPlusIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
type Settings = { defaultTimezone: string; appQuotaPerBuilder: number; trashDays: number };
export function Admin() {
  const me = useMe();
  return me.data?.isOperator ? <AdminPanel /> : <h1>{t('notfound')}</h1>;
}
function AdminPanel() {
  const queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [link, setLink] = useState<{ url: string; label: string }>(), [copied, setCopied] = useState(false), [saved, setSaved] = useState(false), [removing, setRemoving] = useState<string>();
  const people = useQuery({ queryKey: ['admin', 'people'], retry: false, queryFn: ({ signal }) => api<Me[]>('/api/admin/people', { signal }) });
  const settings = useQuery({ queryKey: ['admin', 'settings'], retry: false, queryFn: ({ signal }) => api<Settings>('/api/admin/settings', { signal }) });
  const status = useQuery({ queryKey: ['admin', 'status'], retry: false, queryFn: ({ signal }) => api<{ version: string; errorCount: number; latestBackupAt: string | null }>('/api/admin/status', { signal }) });
  async function act(work: () => Promise<unknown>) { setBusy(true); setError(undefined); setSaved(false); try { await work(); } catch (cause) { setError(cause); } finally { setBusy(false); } }
  function issue(path: string, label: string) { setLink(undefined); setCopied(false); void act(async () => { const result = await api<{ url: string }>(path, { method: 'POST' }); setLink({ url: result.url, label }); }); }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget), before = settings.data!;
    const next: Settings = { defaultTimezone: String(data.get('defaultTimezone')), appQuotaPerBuilder: Number(data.get('appQuotaPerBuilder')), trashDays: Number(data.get('trashDays')) };
    const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== before[key as keyof Settings]));
    void act(async () => { const updated = await api<Settings>('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) }); await queries.cancelQueries({ queryKey: ['admin', 'settings'], exact: true }); queries.setQueryData(['admin', 'settings'], updated); setSaved(true); });
  }
  return <section className="screen-stack admin-screen"><header className="page-header"><h1>{t('admin')}</h1></header><ErrorNotice error={error} /><nav className="section-nav" aria-label={t('admin')}>{([['people-title', 'admin.people'], ['settings-title', 'admin.settings'], ['backup-title', 'admin.backup']] as const).map(([id, label]) => <a key={id} className={buttonVariants({ variant: 'outline', size: 'sm' })} href={`#${id}`}>{t(label)}</a>)}</nav>
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    <section className="flex flex-col gap-3" aria-labelledby="people-title">
      <div className="detail-section-head"><h2 id="people-title" className="section-title">{t('admin.people')}</h2><Button size="sm" disabled={busy} onClick={() => issue('/api/admin/invites', t('admin.invitation'))}><UserPlusIcon aria-hidden="true" />{t('admin.invite')}</Button></div>
      {link && <div className="link-card"><Field><FieldLabel htmlFor="private-link" label={link.label} /><Input id="private-link" readOnly value={link.url} onFocus={e => e.target.select()} /></Field><Notice variant="warning">{t('admin.trusted')}</Notice><Button variant="tonal" size="sm" disabled={busy} onClick={() => void act(async () => { await navigator.clipboard.writeText(link.url); setCopied(true); })}><CopyIcon aria-hidden="true" />{t('copy')}</Button>{copied && <Notice variant="success" role="status">{t('copied')}</Notice>}</div>}
      {people.error ? <QueryFailure error={people.error} retry={() => void people.refetch()} /> : people.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> :
        <ul className="record-list" aria-labelledby="people-title">{people.data.map(person => <li className="record-row stacked" key={person.personId}>
          <div className="record-main"><div className="record-headline"><span className="record-title">{person.name}</span>{!!person.isOperator && <Badge>{t('admin.operator')}</Badge>}</div><div className="record-support wrap">{person.email}</div></div>
          <div className="flex shrink-0 items-center gap-1 text-sm"><span id={`builder-${person.personId}`}>{t('admin.builderName', { name: person.name })}</span><Checkbox toggle aria-labelledby={`builder-${person.personId}`} checked={!!person.isBuilder} disabled={busy} onCheckedChange={isBuilder => { void act(async () => { await api(`/api/admin/people/${encodeURIComponent(person.personId)}`, { method: 'PATCH', body: JSON.stringify({ isBuilder }) }); await queries.invalidateQueries({ queryKey: ['admin', 'people'] }); await queries.invalidateQueries({ queryKey: ['me'] }); }); }} /></div>
          <div className="record-trail"><Button variant="ghost" size="sm" disabled={busy} onClick={() => issue(`/api/admin/people/${encodeURIComponent(person.personId)}/recovery`, t('admin.recoveryName', { name: person.name }))}>{t('admin.recoveryName', { name: person.name })}</Button>{!person.isOperator && <Button variant="danger" size="sm" disabled={busy} aria-label={t('remove.name', { name: person.name })} onClick={() => setRemoving(person.personId)}>{t('remove.name', { name: person.name })}</Button>}</div>
          {removing === person.personId && <div className="order-4 flex basis-full flex-col gap-2 pl-2"><Notice variant="warning">{t('admin.removal')}</Notice><div className="actions"><Button variant="destructive" size="sm" disabled={busy} onClick={() => void act(async () => { await api(`/api/admin/people/${encodeURIComponent(person.personId)}`, { method: 'DELETE' }); setRemoving(undefined); setLink(undefined); await queries.invalidateQueries({ queryKey: ['admin', 'people'] }); await queries.invalidateQueries({ queryKey: ['people'] }); await queries.invalidateQueries({ queryKey: ['apps'] }); })}>{t('admin.confirmRemove', { name: person.name })}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => setRemoving(undefined)}>{t('cancel')}</Button></div></div>}
        </li>)}</ul>}
    </section>
    <section className="panel" aria-labelledby="settings-title"><div className="panel-body">
      <h2 id="settings-title">{t('admin.settings')}</h2>{settings.error ? <QueryFailure error={settings.error} retry={() => void settings.refetch()} /> : settings.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : <form key={JSON.stringify(settings.data)} onSubmit={save} aria-busy={busy}><fieldset className="form-stack" disabled={busy}>
        <Field><FieldLabel htmlFor="defaultTimezone" label={t('admin.timezone')} /><Input id="defaultTimezone" name="defaultTimezone" required defaultValue={settings.data.defaultTimezone} /></Field>
        <Field><FieldLabel htmlFor="appQuotaPerBuilder" label={t('admin.quota')} /><Input id="appQuotaPerBuilder" name="appQuotaPerBuilder" type="number" required min={1} step={1} defaultValue={settings.data.appQuotaPerBuilder} /></Field>
        <Field><FieldLabel htmlFor="trashDays" label={t('admin.trashDays')} /><Input id="trashDays" name="trashDays" type="number" required min={1} step={1} defaultValue={settings.data.trashDays} /></Field><Button type="submit" className="self-start">{t('admin.save')}</Button>
      </fieldset></form>}{saved && <Notice variant="success" role="status">{t('admin.saved')}</Notice>}
    </div></section>
    <section className="panel" aria-labelledby="backup-title"><div className="panel-body">
      <h2 id="backup-title">{t('admin.backup')}</h2>{status.error ? <QueryFailure error={status.error} retry={() => void status.refetch()} /> : status.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : status.data.latestBackupAt ? <time dateTime={status.data.latestBackupAt}>{status.data.latestBackupAt}</time> : <p className="muted">{t('admin.noBackup')}</p>}
      {status.data && <div className="flex flex-wrap gap-2"><Badge variant="outline" className="whitespace-normal">{t('admin.version', { version: status.data.version })}</Badge><Badge variant="outline" className="whitespace-normal">{t('admin.errors', { count: status.data.errorCount })}</Badge></div>}
    </div></section>
  </section>;
}
