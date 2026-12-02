import webpush from 'web-push';
import type { Database } from '../db/open.ts';
import type { PushConfig, Subscription } from '../domain/push.ts';
import { parseSubscription } from '../domain/push.ts';
import { canSeeRecord, type Role } from '../domain/policy.ts';
import { load, titleOf } from '../domain/records.ts';
import { internalFailure } from '../log.ts';

const DAY = 86400_000;
export type SendPush = (subscription: Subscription, payload: string, options: { TTL: number; topic: string; urgency: 'high' }) => Promise<unknown>;
/** Independent of backup work; the database is the queue, never an in-memory timer per Record. */
export function startPushWorker(db: Database, cfg: PushConfig, send: SendPush = (sub, payload, opts) => webpush.sendNotification(sub, payload, { ...opts, vapidDetails: cfg, timeout: 5000 }), { timers = true } = {}) {
  let stopped = false, pending: Promise<void> | undefined;
  const tick = (now = new Date()): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      const at = now.toISOString(), cutoff = new Date(now.getTime() - DAY).toISOString();
      db.prepare('DELETE FROM push_subscription WHERE vapid_key <> ?').run(cfg.publicKey);
      db.prepare(`UPDATE push_delivery SET state='expired' WHERE state='pending' AND occurrence_id IN
        (SELECT id FROM reminder_occurrence WHERE due_at <= ?)`).run(cutoff);
      db.prepare(`INSERT OR IGNORE INTO push_delivery(occurrence_id,subscription_id,state,next_at)
        SELECT o.id,s.id,'pending',o.due_at FROM reminder_occurrence o JOIN push_subscription s ON s.person_id=o.person_id
        WHERE o.active=1 AND o.due_at > ? AND o.due_at <= ? AND s.created_at <= o.due_at`).run(cutoff, at);
      const jobs = db.prepare(`SELECT occurrence_id,subscription_id FROM push_delivery WHERE state='pending' AND next_at<=? ORDER BY next_at LIMIT 10`).all(at) as { occurrence_id: string; subscription_id: string }[];
      for (const job of jobs) {
        if (stopped) break;
        // Re-read immediately before each send: access, session, mute and Record may have changed while awaiting another provider.
        const r = db.prepare(`SELECT o.active,o.due_at,o.person_id,s.endpoint,s.p256dh,s.auth,s.vapid_key,
          ss.expiresAt,u.removedAt,u.locale,m.role,m.notifications_muted,r.visibility,r.created_by,r.deleted_at,
          a.deleted_at AS app_deleted,a.name,a.slug,r.id AS record_id,r.app_id,r.entity_id,r.data
          FROM reminder_occurrence o JOIN push_subscription s ON s.id=? AND s.person_id=o.person_id
          JOIN session ss ON ss.id=s.session_id AND ss.userId=s.person_id JOIN "user" u ON u.id=s.person_id
          JOIN record r ON r.id=o.record_id JOIN app a ON a.id=r.app_id
          LEFT JOIN app_member m ON m.app_id=a.id AND m.person_id=o.person_id WHERE o.id=?`)
          .get(job.subscription_id, job.occurrence_id) as { active: number; due_at: string; person_id: string; endpoint: string; p256dh: string; auth: string; vapid_key: string; expiresAt: string | number; removedAt: unknown; locale: string | null; role: Role | null; notifications_muted: number; visibility: 'shared'|'private'; created_by: string; deleted_at: string | null; app_deleted: string | null; name: string; slug: string; record_id: string; app_id: string; entity_id: string; data: string } | undefined;
        const clock = Math.max(now.getTime(), Date.now());
        const eligible = r && r.active && !r.removedAt && !r.deleted_at && !r.app_deleted && !r.notifications_muted
          && new Date(r.expiresAt).getTime() > clock && r.vapid_key === cfg.publicKey
          && canSeeRecord(r.person_id, r.role, { visibility: r.visibility, createdBy: r.created_by });
        if (!eligible || Date.parse(r!.due_at) + DAY <= clock) {
          db.prepare("UPDATE push_delivery SET state=? WHERE occurrence_id=? AND subscription_id=? AND state='pending'")
            .run(eligible ? 'expired' : 'cancelled', job.occurrence_id, job.subscription_id); continue;
        }
        const claimed = db.prepare(`UPDATE push_delivery SET attempts=attempts+1,next_at=? WHERE occurrence_id=? AND subscription_id=? AND state='pending' AND next_at<=?`)
          .run(new Date(clock + 60_000).toISOString(), job.occurrence_id, job.subscription_id, at).changes;
        if (!claimed) continue;
        try {
          const sub = parseSubscription({ endpoint: r!.endpoint, keys: { p256dh: r!.p256dh, auth: r!.auth } });
          // Resolve from the current Spec and values for this recipient, after the access check above.
          const c = load(db, { personId: r!.person_id, via: 'web', isBuilder: false, isOperator: false }, r!.app_id);
          const entity = c.spec.entities.find(e => e.id === r!.entity_id);
          const recordTitle = (entity ? titleOf(c, entity, { id: r!.record_id, data: r!.data }, '') : '').trim();
          // The service worker drops titles over 80 characters, and App names may be up to 200.
          const clip = (text: string, max: number) => { const cs = [...text]; return cs.length > max ? `${cs.slice(0, max - 1).join('')}…` : text; };
          const appName = clip(r!.name.trim() || 'Boglya', 80);
          const body = clip(recordTitle, 120)
            || (r!.locale === 'hu' ? `Emlékeztetőd van itt: ${appName}` : `You have a reminder in ${appName}`);
          const payload = JSON.stringify({ id: job.occurrence_id, title: appName, body, url: `/a/${encodeURIComponent(r!.slug)}/r/${encodeURIComponent(r!.record_id)}` });
          await send(sub, payload, { TTL: Math.max(1, Math.floor((Date.parse(r!.due_at) + DAY - clock) / 1000)), topic: job.occurrence_id.slice(0,32), urgency: 'high' });
          db.prepare("UPDATE push_delivery SET state='sent' WHERE occurrence_id=? AND subscription_id=?").run(job.occurrence_id, job.subscription_id);
        } catch (error) {
          const status = (error as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) db.prepare('DELETE FROM push_subscription WHERE id=?').run(job.subscription_id);
          else {
            const attempts = db.prepare('SELECT attempts FROM push_delivery WHERE occurrence_id=? AND subscription_id=?').get(job.occurrence_id, job.subscription_id)?.attempts as number | undefined;
            const permanent = status !== undefined && status >= 400 && status < 500 && ![408,429].includes(status);
            db.prepare("UPDATE push_delivery SET state=?,next_at=? WHERE occurrence_id=? AND subscription_id=? AND state='pending'")
              .run(permanent ? 'failed' : 'pending', new Date(clock + Math.min(3600, 60 * 2 ** Math.min(attempts ?? 1, 6)) * 1000).toISOString(), job.occurrence_id, job.subscription_id);
            internalFailure('Push delivery failed'); // Never log provider errors: they contain subscription secrets.
          }
        }
      }
    })().finally(() => { pending = undefined; });
    return pending;
  };
  const timer = timers ? setInterval(() => { void tick().catch(() => internalFailure('Reminder worker failed')); }, 15_000) : undefined;
  timer?.unref();
  return { tick, async stop() { stopped = true; clearInterval(timer); await pending; } };
}
