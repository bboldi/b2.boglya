import { useAppMode } from '../install';
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../notifications';
import { t } from '../i18n';
import { ErrorNotice, QueryFailure } from './Feedback';
import { BellIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { homePath } from '../paths';

export function Notifications({ invitationFor }: { invitationFor?: string } = {}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const dismissalKey = `boglya-notifications-later:${invitationFor}`;
  const [dismissed, setDismissed] = useState(() => {
    try { return !!invitationFor && sessionStorage.getItem(dismissalKey) === '1'; } catch { return false; }
  });
  const supported = pushSupported();
  const state = useQuery({ queryKey: ['notifications'], retry: false, enabled: !dismissed, queryFn: async () => {
    const cfg = await api<{ publicKey: string | null }>('/api/notifications/config');
    const sub = await currentSubscription();
    const enabled = sub && Notification.permission === 'granted' ? (await api<{ enabled: boolean }>('/api/notifications/status', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) })).enabled : false;
    return { ...cfg, enabled };
  } });
  async function toggle() {
    setBusy(true); setError(undefined);
    try { if (state.data?.enabled) await disablePush(); else if (state.data?.publicKey) await enablePush(state.data.publicKey); await state.refetch(); }
    catch (e) { setError(e); } finally { setBusy(false); }
  }
  const denied = supported && Notification.permission === 'denied';
  if (invitationFor) {
    if (dismissed || !supported || denied || !state.data?.publicKey || state.data.enabled) return null;
    return <section className="banner" aria-labelledby="notification-invitation-title">
      <span className="banner-icon" aria-hidden="true"><BellIcon className="size-5" /></span>
      <div className="banner-text"><h2 id="notification-invitation-title">{t('notifications.invitation')}</h2><p>{t('notifications.invitationNote')} <Link className="text-link" to={homePath('account') + '#notifications'}>{t('notifications.settings')}</Link></p></div>
      <div className="actions">
        <Button variant="quiet" size="sm" className="text-inherit" disabled={busy} onClick={() => { setDismissed(true); try { sessionStorage.setItem(dismissalKey, '1'); } catch {} }}>{t('notifications.later')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void toggle()}>{t('notifications.enable')}</Button>
      </div>
      {!!error && <div className="basis-full"><ErrorNotice error={error} /></div>}
    </section>;
  }
  return <section id="notifications" className="panel" aria-labelledby="notifications-title"><div className="panel-body">
    <h2 id="notifications-title">{t('notifications.title')}</h2>
    <p className="muted">{t('notifications.description')}</p>
    <p className="hint">{t('notifications.ios')}</p>
    {!supported ? <p role="status">{t('notifications.unsupported')}</p> : denied ? <p role="status">{t('notifications.denied')}</p> : null}
    {state.error ? <QueryFailure error={state.error} retry={() => void state.refetch()} /> : state.isPending ? <p role="status">{t('loading')}</p> : !state.data.publicKey ? <p role="status">{t('notifications.unconfigured')}</p> : <>
      <p role="status">{state.data.enabled ? t('notifications.enabled') : t('notifications.disabled')}</p>
      <Button variant={state.data.enabled ? 'tonal' : 'default'} className="self-start" disabled={busy || !supported || (denied && !state.data.enabled)} onClick={() => void toggle()}>{state.data.enabled ? t('notifications.disable') : t('notifications.enable')}</Button>
    </>}
    <ErrorNotice error={error} />
  </div></section>;
}

export function AppNotifications({ appId }: { appId: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), appMode = useAppMode();
  const state = useQuery({ queryKey: ['app-notifications', appId], retry: false, queryFn: () => api<{ muted: boolean }>(`/api/apps/${appId}/notifications`) });
  async function toggle() {
    setBusy(true); setError(undefined);
    try { await api(`/api/apps/${appId}/notifications`, { method: 'PUT', body: JSON.stringify({ muted: !state.data?.muted }) }); await state.refetch(); }
    catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <section className="panel" aria-labelledby="app-notifications-title"><div className="panel-body">
    <h3 id="app-notifications-title">{t('notifications.title')}</h3>
    <p className="muted">{t('notifications.muteNote')}</p>
    {state.error ? <QueryFailure error={state.error} retry={() => void state.refetch()} /> : state.isPending ? <p role="status">{t('loading')}</p> : <Button variant="tonal" size="sm" className="self-start" disabled={busy} onClick={() => void toggle()}>{state.data.muted ? t('notifications.unmute') : t('notifications.mute')}</Button>}
    {appMode ? <a className="text-link self-start text-sm" href={homePath('account') + '#notifications'} target="_blank" rel="noopener">{t('notifications.deviceSettings')}<span className="sr-only"> {t('appMode.external')}</span></a>
      : <Link className="text-link self-start text-sm" to={homePath('account') + '#notifications'}>{t('notifications.deviceSettings')}</Link>}
    <ErrorNotice error={error} />
  </div></section>;
}
