import type { Hono } from 'hono';
import { revokeConnection } from '../../auth/connections.ts';
import type { HttpDeps, HttpEnv } from '../security.ts';
export function connections(h: Hono<HttpEnv>, { db }: HttpDeps) {
  h.get('/api/connections', (c) => c.json(db.prepare('SELECT id, client_name AS clientName, grant, created_at AS createdAt, last_used_at AS lastUsedAt FROM agent_connection WHERE person_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(c.get('actor').personId)));
  h.delete('/api/connections/:cid', (c) => {
    revokeConnection(db, c.get('actor'), c.req.param('cid'));
    return c.body(null, 204);
  });
}
