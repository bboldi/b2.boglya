import { recovery } from './routes/recovery.ts';
import { notifications } from './routes/notifications.ts';
import { Hono } from 'hono';
import { BoglyaError, notFound } from '../errors.ts';
import { sseHandler } from '../live/sse.ts';
import { security, signedIn, resolveActor, type HttpDeps, type HttpEnv } from './security.ts';
import { apps } from './routes/apps.ts';
import { appTrash } from './routes/appTrash.ts';
import { members } from './routes/members.ts';
import { records } from './routes/records.ts';
import { actions } from './routes/actions.ts';
import { admin } from './routes/admin.ts';
import { connections } from './routes/connections.ts';
import { circle, publicCircle } from './routes/circle.ts';
import { appPwa } from './routes/appPwa.ts';
import { homeRedirects } from './routes/homePaths.ts';

export function buildHttp(deps: HttpDeps) {
  const h = new Hono<HttpEnv>();
  h.get('/healthz', (c) => c.json({ ok: true }));
  h.use('*', security(deps.cfg));
  h.onError((e, c) => {
    const error = e instanceof BoglyaError && e.code !== 'INTERNAL_ERROR' ? e : new BoglyaError('INTERNAL_ERROR', 'Internal server error');
    const statuses = { NOT_FOUND: 404, FORBIDDEN: 403, UNAUTHORIZED: 401, VALIDATION_ERROR: 422, CONFLICT: 409, RATE_LIMITED: 429, EVALUATION_BUDGET_EXCEEDED: 422, DERIVED_QUERY_LIMIT_EXCEEDED: 422, INVALID_CURSOR: 409, INTERNAL_ERROR: 500 } as const;
    return c.json({ error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } }, statuses[error.code] ?? 500);
  });
  h.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: notFound().message } }, 404));
  homeRedirects(h);
  h.all('/api/auth/*', (c) => deps.auth.handler(c.req.raw));
  h.all('/.well-known/*', (c) => deps.auth.handler(c.req.raw));
  publicCircle(h, deps);
  appPwa(h, deps);
  const session = signedIn(deps);
  for (const path of ['/api/notifications/*', '/api/me', '/api/apps', '/api/apps/*', '/api/app-trash', '/api/app-trash/*', '/api/admin/*', '/api/connections', '/api/connections/*', '/api/circle/*']) h.use(path, session);
  notifications(h, deps);
  recovery(h, deps); apps(h, deps); appTrash(h, deps); members(h, deps); records(h, deps); actions(h, deps); admin(h, deps); connections(h, deps); circle(h, deps);
  const sse = sseHandler(deps.db, (c) => resolveActor(c, deps));
  h.get('/api/apps/:appId/events', sse);
  return Object.assign(h, { dispose: sse.dispose });
}
