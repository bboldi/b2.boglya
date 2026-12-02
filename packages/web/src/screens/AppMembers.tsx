import { Sheet } from '../Sheet';
import { useMe } from '../router';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { t } from '../i18n';
import type { App, Role } from '../runtime';
import { ErrorNotice, QueryFailure } from './Feedback';
import { UserMinusIcon, UserPlusIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Notice } from '@/components/ui/notice';
const roles: Role[] = ['owner', 'editor', 'contributor', 'viewer'];
export function AppMembers({ app }: { app: App }) {
  const me = useMe();
  const [editing, setEditing] = useState<{ personId: string; role: Role }>();
  const member = app.members.find(person => person.personId === editing?.personId);
  const queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [failedPerson, setFailedPerson] = useState('');
  const people = useQuery({ queryKey: ['people'], enabled: app.role === 'owner', retry: false, queryFn: ({ signal }) => api<{ personId: string; name: string }[]>('/api/circle/people', { signal }) });
  if (app.role !== 'owner') return <h2>{t('notfound')}</h2>;
  async function change(personId: string, role: Role | null) {
    setBusy(true); setError(undefined); setFailedPerson(personId);
    try {
      await api(`/api/apps/${app.appId}/members/${encodeURIComponent(personId)}`, { method: 'PUT', body: JSON.stringify({ role }) });
      await Promise.all([queries.invalidateQueries({ queryKey: ['app', app.appId] }), queries.invalidateQueries({ queryKey: ['apps'] })]);
      setEditing(undefined);
    } catch (cause) {
      setError(typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'VALIDATION_ERROR' && 'message' in cause && cause.message === 'An App needs at least one Owner' ? new ApiError('LAST_OWNER', 'Last Owner') : cause);
    } finally { setBusy(false); }
  }
  function add(event: FormEvent<HTMLFormElement>) { event.preventDefault(); const data = new FormData(event.currentTarget); void change(String(data.get('person')), data.get('role') as Role); }
  return <><h2 id="members-title" className="screen-title">{t('members')}</h2>
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    <ul className="record-list" aria-labelledby="members-title">{app.members.map(member => <li className="record-row" key={member.personId}>
      <div className="record-main"><div className="record-headline"><span className="record-title">{member.name}</span><Badge variant={member.role === 'owner' ? 'default' : 'outline'}>{t(`role.${member.role}`)}</Badge></div><div className="record-support">{t(`members.help.${member.role}`)}</div></div>
      <div className="record-trail"><Button variant="tonal" size="sm" disabled={busy} aria-label={t('members.changeName', { name: member.name })} onClick={() => { setError(undefined); setEditing({ personId: member.personId, role: member.role }); }}>{t('members.change')}</Button></div>
    </li>)}</ul>
    <Sheet title={member ? t('members.changeName', { name: member.name }) : t('members')} open={!!member} onClose={() => setEditing(undefined)} busy={busy}>
      {member && editing && <><Field><FieldLabel htmlFor={`member-${member.personId}`} label={t('members.roleName', { name: member.name })} /><NativeSelect id={`member-${member.personId}`} value={editing.role} disabled={busy} onChange={event => setEditing({ ...editing, role: event.target.value as Role })}>{roles.map(role => <option value={role} key={role}>{t(`role.${role}`)}</option>)}</NativeSelect>
        <FieldDescription>{t(`members.help.${editing.role}`)}</FieldDescription></Field>{member.personId === me.data?.personId && <Notice variant="warning">{t('members.self')}</Notice>}
        <ErrorNotice error={failedPerson === member.personId ? error : undefined} /><div className="sheet-actions"><Button variant="ghost" disabled={busy} onClick={() => setEditing(undefined)}>{t('cancel')}</Button><Button disabled={busy} onClick={() => void change(member.personId, editing.role)}>{t('save')}</Button></div>
        <div className="danger-zone"><Button variant="danger" size="sm" className="-ml-3" disabled={busy} aria-label={`${t('members.remove')}: ${member.name}`} onClick={() => void change(member.personId, null)}><UserMinusIcon aria-hidden="true" />{t('members.remove')}</Button></div>
      </>}
    </Sheet>
    {people.error ? <QueryFailure error={people.error} retry={() => void people.refetch()} /> : people.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : <form className="panel" onSubmit={add} aria-busy={busy}><div className="panel-body"><fieldset className="form-stack" disabled={busy}><legend className="section-title">{t('members.add')}</legend>
      <Field><FieldLabel htmlFor="member-person" label={t('members.person')} /><NativeSelect id="member-person" name="person" required defaultValue=""><option value="">{t('unset')}</option>{people.data.filter(person => !app.members.some(member => member.personId === person.personId)).map(person => <option key={person.personId} value={person.personId}>{person.name}</option>)}</NativeSelect></Field>
      <Field><FieldLabel htmlFor="member-role" label={t('members.role')} /><NativeSelect id="member-role" name="role" defaultValue="viewer">{roles.map(role => <option key={role} value={role}>{t(`role.${role}`)}</option>)}</NativeSelect></Field>
      <Button type="submit" className="self-start"><UserPlusIcon aria-hidden="true" />{t('members.add')}</Button>
    </fieldset>{!app.members.some(member => member.personId === failedPerson) && <ErrorNotice error={error} />}</div></form>}
  </>;
}
