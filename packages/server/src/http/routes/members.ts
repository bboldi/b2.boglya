import type { Hono } from 'hono';
import { setMember } from '../../domain/apps.ts';
import type { Role } from '../../domain/policy.ts';
import { body, string, type HttpDeps, type HttpEnv } from '../security.ts';
export function members(h: Hono<HttpEnv>, { db }: HttpDeps) {
  h.put('/api/apps/:id/members/:personId', async (c) => {
    const b = await body(c);
    setMember(db, c.get('actor'), c.req.param('id'), c.req.param('personId'), b.role === null ? null : string(b.role, 'role') as Role);
    return c.body(null, 204);
  });
}
