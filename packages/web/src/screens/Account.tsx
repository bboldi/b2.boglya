import { Notifications } from './Notifications';
import { clearDevicePush } from '../notifications';
import { clearViewState } from '../view-state';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { authClient } from '../auth';
import { useMe, type Me } from '../router';
import { t, setLocale, type Locale } from '../i18n';
import { Link, useNavigate } from 'react-router';
import { clearDrafts } from '../drafts';
import { setAppearance, setTheme, useAppearance, useTheme, type Appearance } from '../appearance';
import { ThemeOptions } from './ThemeOptions';
import { ErrorNotice, QueryFailure } from './Feedback';
import { KeyRoundIcon, LogOutIcon, PlusIcon, WrenchIcon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Notice } from '@/components/ui/notice';
import { homePath } from '../paths';
export function Account() {
  const appearance = useAppearance(), theme = useTheme(), navigate = useNavigate();
  const me = useMe(), queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [saved, setSaved] = useState(false);
  const keys = useQuery({ queryKey: ['passkeys'], retry: false, queryFn: async () => { const result = await authClient.passkey.listUserPasskeys(); if (result.error) throw result.error; return result.data ?? []; } });
  async function act(work: () => Promise<unknown>) {
    setBusy(true); setError(undefined); setSaved(false);
    try { await work(); } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  async function passkey(work: () => Promise<{ error?: unknown; data?: unknown }>) {
    await act(async () => { const result = await work(); if (result.error) throw result.error; if (!result.data) throw new ApiError('AUTH_CANCELLED', 'Passkey request did not complete'); await queries.cancelQueries({ queryKey: ['passkeys'], exact: true }); await queries.invalidateQueries({ queryKey: ['passkeys'] }); });
  }
  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form);
    void act(async () => { const result = await authClient.changePassword({ currentPassword: String(data.get('currentPassword')), newPassword: String(data.get('newPassword')) }); if (result.error) throw result.error; if (!result.data) throw new ApiError('INTERNAL_ERROR', 'Password change did not complete'); form.reset(); setSaved(true); });
  }
  return <section className="screen-stack"><header className="page-header"><h1>{t('account')}</h1>{me.data && <p className="muted">{me.data.name} · {me.data.email}</p>}</header><ErrorNotice error={error} />
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    <Notifications />
    <div className="panel"><div className="panel-body gap-5">
      <Field className="max-w-md"><FieldLabel htmlFor="account-locale" label={t('account.language')} />
        <NativeSelect id="account-locale" value={me.data?.locale ?? 'en'} disabled={busy} onChange={e => { const locale = e.target.value as Locale; void act(async () => { const updated = await api<Me>('/api/me', { method: 'PATCH', body: JSON.stringify({ locale }) }); await queries.cancelQueries({ queryKey: ['me'], exact: true }); queries.setQueryData(['me'], updated); setLocale(locale); }); }}><option value="en">{t('english')}</option><option value="hu">{t('hungarian')}</option></NativeSelect></Field>
      <Field className="max-w-md"><FieldLabel htmlFor="appearance" label={t('appearance.title')} />
        <NativeSelect id="appearance" value={appearance} onChange={event => setAppearance(event.target.value as Appearance)}>{(['system', 'light', 'dark'] as const).map(value => <option key={value} value={value}>{t(`appearance.${value}`)}</option>)}</NativeSelect></Field>
      <ThemeOptions name="theme" legend={t('theme.title')} value={theme} onChange={key => { if (key) setTheme(key); }} />
    </div></div>
    <section className="panel" aria-labelledby="passkeys-title"><div className="panel-body">
      <h2 id="passkeys-title">{t('account.passkeys')}</h2>
      {keys.error ? <QueryFailure error={keys.error} retry={() => void keys.refetch()} /> : keys.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : !keys.data.length ? <p className="muted">{t('account.noPasskeys')}</p> :
        <ul className="flex flex-col" aria-labelledby="passkeys-title">{keys.data.map(key => <li key={key.id} className="flex flex-wrap items-center gap-x-3 border-t border-outline-variant py-2 first:border-t-0">
          <KeyRoundIcon className="size-5 shrink-0 text-on-surface-variant" aria-hidden="true" /><span className="min-w-0 flex-1 font-medium break-words">{key.name ?? t('account.passkey')}</span><details className="disclosure passkey-actions"><summary>{t('account.manageKey', { name: key.name ?? t('account.passkey') })}</summary><form id={`rename-${key.id}`} onSubmit={event => { event.preventDefault(); const name = String(new FormData(event.currentTarget).get('name')).trim(); if (name) void passkey(() => authClient.passkey.updatePasskey({ id: key.id, name })); }}>
            <label className="sr-only" htmlFor={`key-${key.id}`}>{t('account.passkeyName')}</label><Input size="sm" className="max-w-md" key={key.name} id={`key-${key.id}`} name="name" required maxLength={100} defaultValue={key.name ?? ''} disabled={busy} />
          </form>
          <div className="actions py-2"><Button variant="tonal" size="sm" type="submit" form={`rename-${key.id}`} disabled={busy} aria-label={t('rename.name', { name: key.name ?? t('account.passkey') })}>{t('rename.name', { name: key.name ?? t('account.passkey') })}</Button><Button variant="danger" size="sm" disabled={busy} aria-label={t('remove.name', { name: key.name ?? t('account.passkey') })} onClick={() => void passkey(() => authClient.passkey.deletePasskey({ id: key.id }))}>{t('remove.name', { name: key.name ?? t('account.passkey') })}</Button></div></details>
        </li>)}</ul>}
      <Button variant="tonal" className="self-start" disabled={busy} onClick={() => void passkey(() => authClient.passkey.addPasskey())}><PlusIcon aria-hidden="true" />{t('passkey.add')}</Button>
    </div></section>
    <section className="panel" aria-labelledby="password-title"><div className="panel-body">
      <h2 id="password-title">{t('account.password')}</h2><form onSubmit={changePassword} aria-busy={busy}><fieldset className="form-stack" disabled={busy}>
        <Field><FieldLabel htmlFor="current-password" label={t('account.currentPassword')} /><Input id="current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} /></Field>
        <Field><FieldLabel htmlFor="new-password" label={t('newPassword')} /><Input id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={8} maxLength={128} aria-describedby="password-help" /><FieldDescription id="password-help">{t('password.help')}</FieldDescription></Field>
        <Button variant="tonal" type="submit" className="self-start">{t('account.changePassword')}</Button>
      </fieldset></form>{saved && <Notice variant="success" role="status">{t('account.passwordChanged')}</Notice>}
    </div></section>
    <div className="actions">{me.data?.isOperator && <Link className={buttonVariants({ variant: 'tonal' })} to={homePath('admin')}><WrenchIcon aria-hidden="true" />{t('admin')}</Link>}<Button variant="outline" disabled={busy} onClick={() => void act(async () => { const result = await authClient.signOut(); if (result.error) throw result.error; await clearDevicePush().catch(() => {}); queries.clear(); clearDrafts(); clearViewState(); navigate(homePath('login'), { replace: true }); })}><LogOutIcon aria-hidden="true" />{t('signout')}</Button></div>
  </section>;
}
