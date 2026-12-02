import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { authClient } from '../auth';
import { refreshSession } from '../session';
import { t } from '../i18n';
import { ErrorNotice } from './Feedback';
import { KeyRoundIcon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { HOME, homePath } from '../paths';
export function Enrollment({ kind, token = '' }: { kind: 'setup' | 'invite' | 'recover'; token?: string }) {
  const [valid, setValid] = useState(kind !== 'invite');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [step, setStep] = useState<'password' | 'saved' | 'passkey' | 'done'>('password');
  const queries = useQueryClient();
  useEffect(() => {
    if (kind !== 'invite') return;
    const controller = new AbortController();
    void api(`/api/invites/${encodeURIComponent(token)}`, { signal: controller.signal }).then(() => setValid(true), cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [kind, token]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email'));
    const password = String(data.get('password'));
    const name = String(data.get('name'));
    setBusy(true); setError(undefined);
    try {
      const path = kind === 'setup' ? '/api/setup' : `/api/${kind === 'invite' ? 'invites' : 'recover'}/${encodeURIComponent(token)}`;
      const body = kind === 'recover' ? { password } : kind === 'setup' ? { token: String(data.get('token')), name, email, password } : { name, email, password };
      await api(path, { method: 'POST', body: JSON.stringify(body) });
      form.reset(); setStep('saved');
      const result = await authClient.signIn.email({ email, password });
      if (result.error) throw result.error;
      if (!result.data) throw new ApiError('UNAUTHORIZED', 'Session not established');
      await refreshSession(queries);
      setStep('passkey');
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  async function addPasskey() {
    setBusy(true); setError(undefined);
    try {
      const result = await authClient.passkey.addPasskey();
      if (result?.error) throw result.error;
      if (!result?.data) throw new ApiError('AUTH_CANCELLED', 'Passkey not registered');
      setStep('done');
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <section className="auth-panel" aria-labelledby="enrollment-title">
    <div className="panel-body gap-5 sm:p-8"><h1 id="enrollment-title">{t(step === 'passkey' || step === 'done' ? 'passkey.title' : `${kind}.title`)}</h1>
    <ol className="enrollment-progress" aria-label={t('enroll.progress')}><li aria-current={step === 'password' || step === 'saved' ? 'step' : undefined}>1. {t('enroll.account')}</li><li aria-current={step === 'passkey' ? 'step' : undefined}>2. {t('enroll.security')}</li><li aria-current={step === 'done' ? 'step' : undefined}>3. {t('enroll.ready')}</li></ol>
    <ErrorNotice error={error} />
    {step === 'password' && <>
      <p className="muted">{t(`${kind}.description`)}</p>
      {!valid && !error && <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>}
      {valid && <form onSubmit={event => void submit(event)} aria-busy={busy}><fieldset className="form-stack" disabled={busy}>
        {kind === 'setup' && <Field><FieldLabel htmlFor="token" label={t('setup.token')} /><Input id="token" name="token" defaultValue={token} required autoComplete="off" /></Field>}
        {kind !== 'recover' && <Field><FieldLabel htmlFor="name" label={t('name')} /><Input id="name" name="name" autoComplete="name" required /></Field>}
        <Field><FieldLabel htmlFor="email" label={t('email')} /><Input id="email" name="email" type="email" autoComplete="username" required /></Field>
        <Field><FieldLabel htmlFor="new-password" label={t('newPassword')} /><Input id="new-password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} aria-describedby="password-help" required />
        <FieldDescription id="password-help">{t('password.help')}</FieldDescription></Field>
        <Button size="lg" type="submit">{t(`${kind}.submit`)}</Button>
      </fieldset></form>}
    </>}
    {step === 'saved' && <><Notice role="status">{t('saved.signin')}</Notice><Link className={buttonVariants({ variant: 'ghost' })} to={homePath('login')}>{t('signin')}</Link></>}
    {step === 'passkey' && <><Notice role="status">{t('passkey.description')}</Notice><Button size="lg" disabled={busy} onClick={() => void addPasskey()}><KeyRoundIcon aria-hidden="true" />{t('passkey.add')}</Button></>}
    {step === 'done' && <Notice variant="success" role="status">{t('passkey.ready')}</Notice>}
    {(step === 'passkey' || step === 'done') && <Link className={buttonVariants({ variant: step === 'done' ? 'default' : 'ghost', size: 'lg' })} to={HOME}>{t('continue')}</Link>}
    {busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}
  </div></section>;
}
