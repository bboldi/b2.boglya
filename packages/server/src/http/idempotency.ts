import type { Context } from 'hono';
import type { Database } from '../db/open.ts';
import { withIdempotency } from '../domain/idempotency.ts';
import { validation } from '../errors.ts';
import type { HttpEnv } from './security.ts';

export function httpIdempotencyKey(c: Context<HttpEnv>): string | undefined {
  const key = c.req.header('Idempotency-Key');
  if (key !== undefined && (!key.trim() || key.length > 200)) throw validation('Idempotency-Key must contain 1 to 200 characters and not be blank');
  return key;
}

/** Person-scoped, separate from MCP connection ids; a new browser session can retry the same intent. */
export function repeatHttp<T, R>(c: Context<HttpEnv>, db: Database, operation: string, request: unknown,
  fns: { authorize: (result: R) => void; run: () => R; read: (result: R) => T }): T {
  const key = httpIdempotencyKey(c);
  if (key === undefined) return fns.read(fns.run());
  return withIdempotency(db, { connectionId: `web:${c.get('actor').personId}`, tool: operation, key }, request, fns);
}
