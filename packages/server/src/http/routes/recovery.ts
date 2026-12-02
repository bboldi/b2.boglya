import type { Hono } from 'hono';
import { exportApp, importApp, MAX_ARCHIVE_BYTES } from '../../domain/archive.ts';
import { recordHistory, restoreFieldValue, type HistoryInput } from '../../domain/history.ts';
import { forbidden, validation } from '../../errors.ts';
import { body, integer, object, resolveActor, string, type HttpDeps, type HttpEnv } from '../security.ts';
import { BoglyaError } from '../../errors.ts';

export function recovery(h: Hono<HttpEnv>, deps: HttpDeps) {
  const { db, history } = deps;
  h.get('/api/apps/:id/history', c => {
    // Same rule as the record_history tool: any App Member, filtered by what they could see then and now.
    const input: HistoryInput = c.req.query();
    if (c.req.query('limit')) input.limit = Number(c.req.query('limit'));
    return c.json(recordHistory(db, c.get('actor'), c.req.param('id'), input, history));
  });
  h.get('/api/apps/:id/records/:rid/history', c => {
    const input: HistoryInput = { ...c.req.query(), recordId: c.req.param('rid') };
    if (c.req.query('limit')) input.limit = Number(c.req.query('limit'));
    return c.json(recordHistory(db, c.get('actor'), c.req.param('id'), input, history));
  });
  h.post('/api/apps/:id/records/:rid/history/restore', async c => {
    const b = await body(c), side = b.side ?? 'before';
    if (side !== 'before' && side !== 'after') throw validation('Choose before or after');
    return c.json(restoreFieldValue(db, c.get('actor'), c.req.param('id'), c.req.param('rid'), integer(b.seq, 'seq'), string(b.fieldId, 'fieldId'), side));
  });
  h.get('/api/apps/:id/export', c => {
    const archive = exportApp(db, c.get('actor'), c.req.param('id'));
    c.header('Content-Type', 'application/json');
    c.header('Content-Disposition', 'attachment; filename="boglya-app.boglya.json"');
    return c.body(archive);
  });
  h.post('/api/apps/import', async c => {
    if (!c.get('actor').isBuilder) throw forbidden('Only a Builder can import an App');
    const length = Number(c.req.header('content-length'));
    if (length > MAX_ARCHIVE_BYTES) throw validation('App archive exceeds 20 MiB');
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw validation('App archive is required');
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        size += value.byteLength;
        if (size > MAX_ARCHIVE_BYTES) { await reader.cancel(); throw validation('App archive exceeds 20 MiB'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const mapping = c.req.query('assignees');
    let assignees: Record<string, string> = {};
    if (mapping) {
      let raw: unknown; try { raw = JSON.parse(mapping); } catch { throw validation('Invalid Assignee mapping'); }
      assignees = Object.fromEntries(Object.entries(object(raw, 'assignees')).map(([key, value]) => [key, string(value, 'Assignee')]));
    }
    const actor = await resolveActor(c, deps);
    if (!actor) throw new BoglyaError('UNAUTHORIZED', 'Sign in required');
    return c.json(importApp(db, actor, Buffer.concat(chunks).toString('utf8'), assignees), 201);
  });
}
