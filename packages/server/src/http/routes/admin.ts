import { readBuildIdentity } from '../../build.ts';
import { errorCount } from '../../log.ts';
import type { Hono } from 'hono';
import { listBackups } from '../../ops/backup.ts';
import { createInvite, issueAccountRecovery, removePerson, setBuilder, getSettings, updateSettings, type Settings } from '../../domain/circle.ts';
import { bus } from '../../live/bus.ts';
import { homePath } from '../../paths.ts';
import { body, boolean, object, operator, string, type HttpDeps, type HttpEnv } from '../security.ts';
export function admin(h: Hono<HttpEnv>, { db, cfg, buildIdentity = readBuildIdentity() }: HttpDeps) {
  h.use('/api/admin/*', operator);
  h.get('/api/admin/status', async (c) => c.json({ ...buildIdentity, errorCount, latestBackupAt: (await listBackups(cfg.dataDir)).find(backup => backup.complete)?.createdAt ?? null }));
  h.get('/api/admin/people', (c) => c.json(db.prepare('SELECT id AS personId, name, email, isOperator, isBuilder, locale FROM "user" WHERE removedAt IS NULL ORDER BY name').all()));
  for (const path of ['/api/admin/people', '/api/admin/invites']) h.post(path, (c) => { const token = createInvite(db, c.get('actor')); return c.json({ token, url: `${cfg.publicUrl.origin}${homePath('invites')}/${token}` }, 201); });
  h.post('/api/admin/people/:id/recovery', (c) => { const token = issueAccountRecovery(db, c.get('actor'), c.req.param('id')); return c.json({ token, url: `${cfg.publicUrl.origin}${homePath('recover')}/${token}` }, 201); });
  h.patch('/api/admin/people/:id', async (c) => { setBuilder(db, c.get('actor'), c.req.param('id'), boolean((await body(c)).isBuilder, 'isBuilder')); return c.body(null, 204); });
  h.delete('/api/admin/people/:id', (c) => { removePerson(db, c.get('actor'), c.req.param('id'), (personId) => bus.emit({ kind: 'personRemoved', personId })); return c.body(null, 204); });
  h.get('/api/admin/settings', (c) => c.json(getSettings(db, cfg.trashDays)));
  h.patch('/api/admin/settings', async (c) => {
    const b = await body(c);
    if (b.limits !== undefined) object(b.limits, 'limits');
    if (b.defaultTimezone !== undefined) string(b.defaultTimezone, 'defaultTimezone');
    updateSettings(db, c.get('actor'), b as Partial<Settings>); return c.json(getSettings(db, cfg.trashDays));
  });
}
