import { appSettingsHistory, updateAppSettings } from '../../domain/app-settings.ts';
import type { Hono } from 'hono';
import { describeApp, listAppsWithHidden, setHidden, listVersions, restoreVersion, updateSpec } from '../../domain/apps.ts';
import { presentUnconverted } from '../../domain/records.ts';
import { validation } from '../../errors.ts';
import { body, integer, type HttpDeps, type HttpEnv } from '../security.ts';
export function apps(h: Hono<HttpEnv>, { db }: HttpDeps) {
  h.get('/api/apps', (c) => c.json(listAppsWithHidden(db, c.get('actor'))));
  // ?expand=true: also the derived defaults and one line per Control (as apps_describe).
  h.get('/api/apps/:id', (c) => c.json(describeApp(db, c.get('actor'), c.req.param('id'), { expand: c.req.query('expand') === 'true' })));
  // `brief` is optional: without it the stored Brief stays.
  h.put('/api/apps/:id', async (c) => { const b = await body(c); const r = updateSpec(db, c.get('actor'), c.req.param('id'), integer(b.baseSeq, 'baseSeq'), b.spec, { brief: b.brief }); return c.json({ ...r, unconverted: presentUnconverted(db, c.get('actor'), c.req.param('id'), r.unconverted) }); });
  h.patch('/api/apps/:id/settings', async c => { const b = await body(c); return c.json(updateAppSettings(db, c.get('actor'), c.req.param('id'), { values: b.values, baseSeq: integer(b.baseSeq, 'baseSeq'), baseRevision: integer(b.baseRevision, 'baseRevision') })); });
  h.get('/api/apps/:id/settings/history', c => c.json(appSettingsHistory(db, c.get('actor'), c.req.param('id'))));
  h.put('/api/apps/:id/hidden', async (c) => { const b = await body(c); if (typeof b.hidden !== 'boolean') throw validation('hidden must be a boolean'); setHidden(db, c.get('actor'), c.req.param('id'), b.hidden); return c.body(null, 204); });
  h.get('/api/apps/:id/versions', (c) => c.json(listVersions(db, c.get('actor'), c.req.param('id'))));
  h.post('/api/apps/:id/restore', async (c) => { const b = await body(c); return c.json(restoreVersion(db, c.get('actor'), c.req.param('id'), integer(b.seq, 'seq'), integer(b.baseSeq, 'baseSeq'))); });
}
