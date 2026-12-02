import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { ApiError } from '../api';
import { followAuthRedirect } from '../auth-redirect';
import { t } from '../i18n';
import { ErrorNotice } from './Feedback';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { homePath } from '../paths';
export type Grant = 'read' | 'read+write' | 'build';
const grants: Grant[] = ['read', 'read+write', 'build'];
async function consentRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try { response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'content-type': 'application/json' } }); }
  catch { throw new ApiError('NETWORK_ERROR', 'Unable to reach the server'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status === 401 ? 'UNAUTHORIZED' : response.status >= 500 ? 'INTERNAL_ERROR' : 'CONSENT_INVALID', 'Authorization request failed');
  if (!data) throw new ApiError('CONSENT_INVALID', 'Invalid authorization response');
  return data as T;
}
export function Consent() {
  const { search } = useLocation(), navigate = useNavigate(), oauth_query = search.slice(1);
  const [grant, setGrant] = useState<Grant>('read'), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const details = useQuery({ queryKey: ['consent', oauth_query], retry: false, gcTime: 0, queryFn: ({ signal }) => consentRequest<{ clientName: string; redirectHost: string; levels: Grant[]; subset: boolean }>(`/api/auth/oauth2/consent-details?${new URLSearchParams({ oauth_query })}`, { signal }) });
  const failure = details.error || error;
  if (failure instanceof ApiError && failure.code === 'UNAUTHORIZED') return <Navigate to={`${homePath('login')}${search}`} replace />;
  async function decide(accept: boolean) {
    setBusy(true); setError(undefined);
    try { followAuthRedirect(await consentRequest('/api/auth/oauth2/consent', { method: 'POST', body: JSON.stringify({ accept, ...(accept ? { grant } : {}), oauth_query }) }), navigate); }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <section className="panel mx-auto max-w-2xl"><div className="panel-body gap-5 sm:p-8"><h1 className="mb-0">{t('consent.title')}</h1><ErrorNotice error={failure} />{details.isPending ? <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p> : !details.error && details.data && <>
    <dl className="detail-list tonal"><div className="detail-row"><dt>{t('consent.client')}</dt><dd>{details.data.clientName}</dd></div><div className="detail-row"><dt>{t('consent.redirect')}</dt><dd>{details.data.redirectHost}</dd></div></dl>
    <Notice>{t('consent.reach')}</Notice><p className="mb-0">{t('consent.limits')}</p>
    {details.data.subset && <p className="hint">{t('consent.subset')}</p>}
    <fieldset className="option-group" disabled={busy}><legend className="section-title">{t('consent.grant')}</legend>{grants.map(level => <label className="option-row" key={level}><input className="radio-native" type="radio" name="grant" value={level} checked={grant === level} disabled={!details.data!.levels.includes(level)} onChange={() => setGrant(level)} /><span><strong>{t(`grant.${level}`)}</strong> — {t(`grant.${level}.description`)}</span></label>)}</fieldset>
    <div className="sheet-actions"><Button variant="ghost" disabled={busy} onClick={() => void decide(false)}>{t('consent.deny')}</Button><Button disabled={busy || !details.data.levels.includes(grant)} onClick={() => void decide(true)}>{t('consent.accept')}</Button></div>
  </>}{busy && <p role="status"><span className="spinner" aria-hidden="true" /> {t('working')}</p>}</div></section>;
}
