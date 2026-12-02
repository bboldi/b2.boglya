import type { Hono, MiddlewareHandler } from 'hono';
import { inspectInvite, redeemInvite, redeemRecovery, redeemSetup } from '../../domain/circle.ts';
import { BoglyaError, validation } from '../../errors.ts';
import { body, string, type HttpDeps, type HttpEnv } from '../security.ts';
const creds = (b: Record<string, unknown>) => ({ name: string(b.name, 'name'), email: string(b.email, 'email'), password: string(b.password, 'password') });
export function publicCircle(h: Hono<HttpEnv>, { db, auth, cfg }: HttpDeps) {
  const attempts = new Map<string, { expires: number; n: number }>();
  const limit: MiddlewareHandler<HttpEnv> = async (c, next) => {
    if (c.req.method !== 'POST') return next();
    const now = Date.now(), key = c.req.header(cfg.ipHeader)?.split(',')[0]?.trim() || 'unknown';
    let entry = attempts.get(key);
    if (!entry || entry.expires <= now) {
      if (attempts.size >= 10000) for (const [ip, v] of attempts) if (v.expires <= now) attempts.delete(ip);
      if (!entry && attempts.size >= 10000) throw new BoglyaError('RATE_LIMITED', 'Try again later');
      entry = { expires: now + 60000, n: 0 }; attempts.set(key, entry);
    }
    if (++entry.n > 10) throw new BoglyaError('RATE_LIMITED', 'Try again later');
    await next();
  };
  h.post('/api/setup', limit, async (c) => { const b = await body(c); return c.json(await redeemSetup(db, auth, string(b.token, 'token'), creds(b)), 201); });
  h.get('/api/invites/:token', (c) => { inspectInvite(db, c.req.param('token')); return c.json({ valid: true }); });
  h.post('/api/invites/:token', limit, async (c) => c.json(await redeemInvite(db, auth, c.req.param('token'), creds(await body(c))), 201));
  h.post('/api/recover/:token', limit, async (c) => { await redeemRecovery(db, auth, c.req.param('token'), { password: string((await body(c)).password, 'password') }); return c.body(null, 204); });
}
export function circle(h: Hono<HttpEnv>, { db }: HttpDeps) {
  const me = (personId: string) => db.prepare('SELECT id AS personId, name, email, locale, isOperator, isBuilder FROM "user" WHERE id = ?').get(personId)!;
  h.get('/api/me', (c) => c.json(me(c.get('actor').personId)));
  h.patch('/api/me', async (c) => { const b = await body(c); if (b.locale !== 'en' && b.locale !== 'hu') throw validation('locale must be en or hu'); db.prepare('UPDATE "user" SET locale = ?, updatedAt = ? WHERE id = ?').run(b.locale, new Date().toISOString(), c.get('actor').personId); return c.json(me(c.get('actor').personId)); });
  h.get('/api/circle/people', (c) => c.json(db.prepare('SELECT id AS personId, name FROM "user" WHERE removedAt IS NULL ORDER BY name').all()));
}
