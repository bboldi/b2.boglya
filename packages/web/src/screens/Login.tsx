import { notificationDestination } from '../notifications';
import { useAppMode } from '../install';
import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { authClient } from '../auth';
import { refreshSession } from '../session';
import { ApiError } from '../api';
import { followAuthRedirect } from '../auth-redirect';
import { t } from '../i18n';
import { ErrorNotice } from './Feedback';
import { KeyRoundIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { HOME } from '../paths';
export function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const navigate = useNavigate(), location = useLocation(), appMode = useAppMode();
  const queries = useQueryClient();
  async function signIn(credentials?: { email: string; password: string }) {
    setBusy(true); setError(undefined);
    try {
      const result = credentials ? await authClient.signIn.email(credentials) : await authClient.signIn.passkey();
      if (result.error) throw result.error;
      if (!result.data) throw new ApiError('AUTH_CANCELLED', 'Sign-in did not complete');
      await refreshSession(queries);
      const data = result.data as { redirect?: boolean; url?: string };
      if (data.redirect) followAuthRedirect(data, navigate);
      else navigate(notificationDestination(new URLSearchParams(location.search).get('next')) ?? (appMode ? `/a/${appMode}/` : HOME), { replace: true });
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void signIn({ email: String(data.get('email')), password: String(data.get('password')) });
    const password = event.currentTarget.elements.namedItem('password');
    if (password instanceof HTMLInputElement) password.value = '';
  }
  return <section className="auth-panel" aria-labelledby="login-title">
    <div className="panel-body gap-5 sm:p-8"><div className="flex flex-col gap-1"><h1 id="login-title">{t('login.title')}</h1><p className="muted">{t('login.description')}</p></div>
    <ErrorNotice error={error} />
    <Button size="lg" disabled={busy} onClick={() => void signIn()}><KeyRoundIcon aria-hidden="true" />{t('login.passkey')}</Button>
    <p className="divider-text">{t('login.alternative')}</p>
    <form onSubmit={submit} aria-busy={busy}>
      <fieldset className="form-stack" disabled={busy}>
        <Field><FieldLabel htmlFor="email" label={t('email')} /><Input id="email" name="email" type="email" autoComplete="username webauthn" required /></Field>
        <Field><FieldLabel htmlFor="password" label={t('password')} /><Input id="password" name="password" type="password" autoComplete="current-password" required maxLength={128} /></Field>
        <Button variant="tonal" size="lg" type="submit">{t('login.password')}</Button>
      </fieldset>
    </form>
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
    <p className="hint">{t('login.help')}</p>
  </div></section>;
}
