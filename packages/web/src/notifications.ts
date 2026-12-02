import { api, ApiError } from './api';

export const pushSupported = () => window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
export async function currentSubscription() {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;
}
export async function enablePush(publicKey: string) {
  // Permission must be requested directly from the button gesture (especially on iOS).
  if (await Notification.requestPermission() !== 'granted') return false;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active) throw new ApiError('VALIDATION_ERROR', 'Reload Boglya and try again once it has finished loading.');
  const old = await registration.pushManager.getSubscription();
  if (old && !await old.unsubscribe()) throw new ApiError('INTERNAL_ERROR', 'Could not replace the device subscription');
  if (old) await api('/api/notifications/subscriptions', { method: 'DELETE', body: JSON.stringify({ endpoint: old.endpoint }) });
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  try { await api('/api/notifications/subscriptions', { method: 'POST', body: JSON.stringify(subscription) }); }
  catch (error) { await subscription.unsubscribe().catch(() => {}); throw error; }
  return true;
}
export async function disablePush() {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api('/api/notifications/subscriptions', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
  if (!await subscription.unsubscribe()) throw new ApiError('INTERNAL_ERROR', 'Could not remove the device subscription');
}
/** Session deletion already disables server delivery; local cleanup is best effort after sign-out succeeds. */
export async function clearDevicePush() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
  for (const notification of await registration?.getNotifications() ?? []) notification.close();
}

export function notificationDestination(value: unknown): string | null {
  return typeof value === 'string' && /^\/a\/[a-z0-9-]+\/r\/r_[a-z0-9]+$/.test(value) ? value : null;
}
