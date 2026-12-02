import { randomBytes, randomUUID } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { Auth } from '../auth/auth.ts';
import type { BuildIdentity } from '../build.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/open.ts';
import type { HistoricalFieldDescriptors } from '../domain/history-descriptors.ts';
import type { Actor } from '../domain/policy.ts';
import { BoglyaError, forbidden, validation } from '../errors.ts';
import { internalFailure, log } from '../log.ts';
import type { McpObserver } from '../observation.ts';

export type HttpEnv = { Variables: { actor: Actor; requestId: string; sessionId: string } };
export type HttpDeps = { db: Database; auth: Auth; cfg: Config; history?: HistoricalFieldDescriptors; buildIdentity?: BuildIdentity; observer?: McpObserver };
export function security(cfg: Config): MiddlewareHandler<HttpEnv> {
  return async (c, next) => {
    const requestId = randomUUID(); c.set('requestId', requestId);
    c.header('X-Request-Id', requestId);
    // ADR 0006: scripts stay 'self'; inline styles are allowed (component libraries position overlays with them).
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    c.header('X-Content-Type-Options', 'nosniff'); c.header('Referrer-Policy', 'same-origin');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('Cache-Control', 'no-store');
    try {
      const host = c.req.header('host') ?? new URL(c.req.url).host;
      const expected = cfg.publicUrl;
      let parsed: URL;
      try { parsed = new URL(`${expected.protocol}//${host}`); } catch { throw forbidden('Invalid Host'); }
      if (parsed.host !== host.toLowerCase() || parsed.port !== expected.port || !(parsed.hostname === expected.hostname || parsed.hostname.endsWith(`.${expected.hostname}`))) throw forbidden('Invalid Host');
      const path = c.req.path;
      const browser = (path === '/api' || path.startsWith('/api/')) && path !== '/api/auth' && !path.startsWith('/api/auth/');
      if (browser) {
        if (/^Bearer(?:\s|$)/i.test(c.req.header('authorization') ?? '')) throw new BoglyaError('UNAUTHORIZED', 'Browser session required');
        const csrf = getCookie(c, 'bg_csrf');
        if (!csrf) setCookie(c, 'bg_csrf', randomBytes(32).toString('base64url'), { path: '/', secure: expected.protocol === 'https:', sameSite: 'Strict', httpOnly: false });
        if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
          if (c.req.header('origin') !== expected.origin) throw forbidden('Invalid Origin');
          if (!csrf || c.req.header('x-csrf-token') !== csrf) throw forbidden('Invalid CSRF token');
        }
      }
      await next();
    } finally {
      // Never log the URL: invite and recovery paths contain credentials.
      if (c.res.status >= 500) internalFailure('HTTP request failed');
      log.info({ requestId, method: c.req.method, status: c.res.status }, 'HTTP request');
    }
  };
}

export async function resolveActor(c: Context, { db, auth }: HttpDeps): Promise<Actor | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers, query: { disableCookieCache: true } });
  if (!session) return null;
  c.set('sessionId', session.session.id);
  const row = db.prepare('SELECT id, isOperator, isBuilder FROM "user" WHERE id = ? AND removedAt IS NULL').get(session.user.id) as { id: string; isOperator: number; isBuilder: number } | undefined;
  return row ? { via: 'web', personId: row.id, isOperator: !!row.isOperator, isBuilder: !!row.isBuilder } : null;
}
export function signedIn(deps: HttpDeps): MiddlewareHandler<HttpEnv> {
  return async (c, next) => {
    const actor = await resolveActor(c, deps);
    if (!actor) throw new BoglyaError('UNAUTHORIZED', 'Sign in required');
    c.set('actor', actor); await next();
  };
}
export const operator: MiddlewareHandler<HttpEnv> = async (c, next) => {
  if (!c.get('actor').isOperator) throw forbidden('Operator only'); await next();
};
export function object(value: unknown, name = 'body'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw validation(`${name} must be an object`);
  return value as Record<string, unknown>;
}
export async function body(c: Context): Promise<Record<string, unknown>> {
  let input: unknown;
  try { input = await c.req.json(); } catch { throw validation('Malformed JSON'); }
  return object(input);
}
export function string(value: unknown, name: string): string {
  if (typeof value !== 'string') throw validation(`${name} must be a string`); return value;
}
export function integer(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw validation(`${name} must be a non-negative integer`); return value as number;
}
export function boolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw validation(`${name} must be a boolean`); return value;
}
export function visibility(value: unknown): 'shared' | 'private' {
  if (value !== 'shared' && value !== 'private') throw validation('visibility must be shared or private'); return value;
}
