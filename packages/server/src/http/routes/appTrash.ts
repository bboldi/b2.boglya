import type { Hono } from 'hono';
import { listAppTrash, purgeTrashedApps, restoreApp, trashApp } from '../../domain/appTrash.ts';
import { validation } from '../../errors.ts';
import { body, string, type HttpDeps, type HttpEnv } from '../security.ts';

/** The App Trash (domain/appTrash.ts): Owner only, web only. No MCP tool does any of this. */
export function appTrash(h: Hono<HttpEnv>, { db, cfg }: HttpDeps) {
  // Move to the App Trash; `name` is the App name the person typed to confirm.
  h.delete('/api/apps/:id', async (c) => { trashApp(db, c.get('actor'), c.req.param('id'), string((await body(c)).name, 'name')); return c.body(null, 204); });
  h.get('/api/app-trash', (c) => c.json(listAppTrash(db, c.get('actor'), cfg.trashDays)));
  h.post('/api/app-trash/:id/restore', (c) => { restoreApp(db, c.get('actor'), c.req.param('id')); return c.body(null, 204); });
  h.delete('/api/app-trash/:id', (c) => c.json(purgeTrashedApps(db, c.get('actor'), [c.req.param('id')])));
  // Empty Trash: exactly the Apps the person confirmed (the ids the App Trash listed), all or nothing.
  h.post('/api/app-trash/empty', async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 100) throw validation('ids must be an array of 1 to 100 App ids');
    const ids = b.ids.map((id, i) => string(id, `ids[${i}]`));
    if (new Set(ids).size !== ids.length) throw validation('ids must be unique');
    return c.json(purgeTrashedApps(db, c.get('actor'), ids));
  });
}
