import { createHash } from 'node:crypto';
import type { Database } from '../db/open.ts';
import { validation } from '../errors.ts';
import { runCommitted } from '../db/tx.ts';

const TTL_MS = 24 * 3600_000;
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)])) : v;

/**
 * The mutation and its replay data commit together. Record mutations store only affected IDs.
 * On replay, authorize checks current access before the payload hash. read must reauthorize cached
 * data or re-read Records under the current Actor; cached values are not an authorization snapshot.
 */
export function withIdempotency<T, R = string[]>(
  db: Database, scope: { connectionId: string; tool: string; key: string }, request: unknown,
  fns: { authorize: (ids: R) => void; run: () => R; read: (ids: R) => T },
): T {
  const hash = createHash('sha256').update(JSON.stringify(canonical(request) ?? null)).digest('hex');
  const { ids } = runCommitted(db, () => {
    const now = Date.now();
    db.prepare('DELETE FROM idempotency WHERE created_at < ?').run(new Date(now - TTL_MS).toISOString());
    const row = db.prepare('SELECT request_hash, response FROM idempotency WHERE connection_id = ? AND tool = ? AND key = ?')
      .get(scope.connectionId, scope.tool, scope.key) as { request_hash: string; response: string } | undefined;
    if (row) {
      const ids = JSON.parse(row.response) as R;
      fns.authorize(ids);
      if (row.request_hash !== hash) throw validation('Idempotency key was already used with a different request');
      return { ids, replay: true };
    }
    const ids = fns.run();
    db.prepare('INSERT INTO idempotency (connection_id, tool, key, request_hash, response, created_at) VALUES (?,?,?,?,?,?)')
      .run(scope.connectionId, scope.tool, scope.key, hash, JSON.stringify(ids), new Date(now).toISOString());
    return { ids, replay: false };
  });
  return fns.read(ids);
}
