export type ReminderPayload = { id: string; title: string; body: string; url: string };
export function reminderPayload(value: unknown): ReminderPayload | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<ReminderPayload>;
  return typeof p.id === 'string' && /^[a-f0-9]{64}$/.test(p.id)
    && typeof p.title === 'string' && p.title.trim().length > 0 && [...p.title].length <= 80
    && typeof p.body === 'string' && p.body.length <= 400 && typeof p.url === 'string'
    && /^\/a\/[a-z0-9-]+\/r\/r_[a-z0-9]+$/.test(p.url) ? p as ReminderPayload : null;
}

/** Every push must display a notification (Safari revokes silent subscriptions); tags replace visible duplicates. */
export async function showReminder(worker: ServiceWorkerGlobalScope, payload: ReminderPayload) {
  await worker.registration.showNotification(payload.title, { body: payload.body, tag: payload.id, icon: '/icon-192.png', data: { url: payload.url } });
}
