import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, ApiError } from '../api';
import { t } from '../i18n';
import type { App } from '../runtime';
import { ErrorNotice } from './Feedback';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';

const MAX_BYTES = 20 * 1024 * 1024;
type Person = { id: string; name: string };

export function AppExport({ app }: { app: App }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  async function download() {
    setBusy(true); setError(undefined);
    try {
      const archive = await api<unknown>(`/api/apps/${app.appId}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(archive)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'boglya-app.boglya.json';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  if (app.role !== 'owner') return null;
  return <section className="panel" aria-labelledby="app-export-title"><div className="panel-body">
    <h3 id="app-export-title">{t('archive.export')}</h3>
    <Notice variant="warning">{t('archive.warning')}</Notice>
    <p className="muted">{t('archive.contents')}</p>
    <ErrorNotice error={error} />
    <Button variant="tonal" className="self-start" disabled={busy} onClick={() => void download()}>{t('archive.download')}</Button>
  </div></section>;
}

export function AppImport() {
  const queries = useQueryClient();
  const [file, setFile] = useState<File>(), [people, setPeople] = useState<Person[]>([]), [circle, setCircle] = useState<Person[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({}), [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const [created, setCreated] = useState<{ slug: string }>();
  async function inspect(selected: File | undefined) {
    setFile(selected); setReady(false); setError(undefined); setCreated(undefined); setPeople([]); setMapping({});
    if (!selected) return;
    setBusy(true);
    try {
      if (selected.size > MAX_BYTES) throw new ApiError('CLIENT_VALIDATION', t('archive.tooLarge'));
      const text = await selected.text();
      let raw: { boglyaArchive?: unknown; people?: unknown };
      try { raw = JSON.parse(text); } catch { throw new ApiError('CLIENT_VALIDATION', t('archive.invalid')); }
      if (raw?.boglyaArchive !== 1 || !Array.isArray(raw.people) || raw.people.length > 10000 || !raw.people.every(p => p && typeof p.id === 'string' && typeof p.name === 'string')) throw new ApiError('CLIENT_VALIDATION', t('archive.invalid'));
      const members = await api<{ personId: string; name: string }[]>('/api/circle/people');
      setPeople(raw.people); setCircle(members.map(p => ({ id: p.personId, name: p.name }))); setReady(true);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  async function importArchive(event: FormEvent) {
    event.preventDefault(); if (!file || !ready) return;
    setBusy(true); setError(undefined);
    try {
      const params = Object.keys(mapping).length ? `?assignees=${encodeURIComponent(JSON.stringify(mapping))}` : '';
      const result = await api<{ slug: string }>(`/api/apps/import${params}`, { method: 'POST', body: await file.text() });
      setCreated(result); setReady(false); await queries.invalidateQueries({ queryKey: ['apps'] });
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <details className="disclosure mt-8 max-w-xl"><summary>{t('archive.import')}</summary>
    <form className="form-stack mt-4" onSubmit={event => void importArchive(event)}>
      <p>{t('archive.importHelp')}</p>
      <Field><FieldLabel htmlFor="app-archive-file" label={t('archive.file')} /><Input id="app-archive-file" type="file" accept=".json,.boglya" disabled={busy} onChange={event => void inspect(event.target.files?.[0])} /></Field>
      {ready && <details className="disclosure"><summary>{t('archive.mapAssignees')}</summary><p className="muted">{t('archive.mappingHelp')}</p>
        {people.map(person => <Field key={person.id}><FieldLabel htmlFor={`archive-person-${person.id}`} label={person.name} /><select id={`archive-person-${person.id}`} value={mapping[person.id] ?? ''} disabled={busy} onChange={event => setMapping(previous => { const next = { ...previous }; if (event.target.value) next[person.id] = event.target.value; else delete next[person.id]; return next; })}>
          <option value="">{t('archive.historical')}</option>{circle.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></Field>)}
      </details>}
      <ErrorNotice error={error} />
      {created ? <Link className="text-link" to={`/a/${created.slug}/`}>{t('archive.open')}</Link> : <Button type="submit" className="self-start" disabled={busy || !ready}>{t('archive.import')}</Button>}
    </form>
  </details>;
}
