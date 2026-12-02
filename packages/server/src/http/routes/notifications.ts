import type { Hono } from 'hono';
import { getRole } from '../../domain/apps.ts';
import { subscribe } from '../../domain/push.ts';
import { notFound, validation } from '../../errors.ts';
import { body, boolean, string, type HttpDeps, type HttpEnv } from '../security.ts';

export function notifications(h: Hono<HttpEnv>, { db, cfg }: HttpDeps) {
  h.get('/api/notifications/config', c => c.json({ publicKey: cfg.push?.publicKey ?? null }));
  h.post('/api/notifications/status', async c => {
    const b = await body(c);
    const sub = db.prepare('SELECT vapid_key FROM push_subscription WHERE endpoint=? AND person_id=? AND session_id=?')
      .get(string(b.endpoint, 'endpoint'), c.get('actor').personId, c.get('sessionId'));
    return c.json({ enabled: !!cfg.push && sub?.vapid_key === cfg.push.publicKey });
  });
  h.post('/api/notifications/subscriptions', async c => {
    if (!cfg.push) throw validation('Notifications are not configured on this server');
    subscribe(db, c.get('actor').personId, c.get('sessionId'), await body(c), cfg.push.publicKey);
    return c.body(null, 204);
  });
  h.delete('/api/notifications/subscriptions', async c => {
    const b = await body(c);
    db.prepare('DELETE FROM push_subscription WHERE endpoint=? AND person_id=?').run(string(b.endpoint, 'endpoint'), c.get('actor').personId);
    return c.body(null, 204);
  });
  h.get('/api/apps/:id/notifications', c => {
    const id = c.req.param('id'), actor = c.get('actor');
    if (!getRole(db, actor, id)) throw notFound();
    const row = db.prepare('SELECT notifications_muted FROM app_member WHERE app_id=? AND person_id=?').get(id, actor.personId)!;
    return c.json({ muted: !!row.notifications_muted });
  });
  h.put('/api/apps/:id/notifications', async c => {
    const id = c.req.param('id'), actor = c.get('actor'), b = await body(c);
    if (!getRole(db, actor, id)) throw notFound();
    db.prepare('UPDATE app_member SET notifications_muted=? WHERE app_id=? AND person_id=?').run(boolean(b.muted, 'muted') ? 1 : 0, id, actor.personId);
    return c.body(null, 204);
  });
}
