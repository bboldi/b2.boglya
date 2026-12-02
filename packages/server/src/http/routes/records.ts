import type { Hono } from 'hono';
import { createRecords, entityByKey, getRecord, load, deleteRecords, restoreRecords, purgeTrash, setVisibility, listTrash } from '../../domain/records.ts';
import { authorizeRecordWrite, patchRecord, patchRecords, recordPatch, undoRecord } from '../../domain/record-patch.ts';
import { createContext, createSite, type CreateSource } from '../../domain/create-context.ts';
import { readVariables } from '../../domain/evaluate.ts';
import { can } from '../../domain/policy.ts';
import { queryRecords, type QueryInput } from '../../domain/query.ts';
import { EvaluationBudget } from '../../domain/evaluationBudget.ts';
import { runCommitted } from '../../db/tx.ts';
import { forbidden, validation } from '../../errors.ts';
import { committedPresentation, presentCreated } from '../committed.ts';
import { httpIdempotencyKey, repeatHttp } from '../idempotency.ts';
import { body, integer, object, string, visibility, type HttpDeps, type HttpEnv } from '../security.ts';
function query(b: Record<string, unknown>): QueryInput {
  if (b.fields !== undefined && b.aggregate !== undefined) throw validation('fields cannot be used with aggregate');
  return { entity: string(b.entity, 'entity'), fields: b.fields as QueryInput['fields'], ...(b.limit === undefined ? {} : { limit: integer(b.limit, 'limit') }), ...(b.cursor === undefined ? {} : { cursor: string(b.cursor, 'cursor') }), filter: b.filter as QueryInput['filter'], sort: b.sort as QueryInput['sort'], ...(b.asOf === undefined ? {} : { asOf: string(b.asOf, 'asOf') }) }; // domain validates projection, filter and sort
}
export function records(h: Hono<HttpEnv>, { db }: HttpDeps) {
  h.get('/api/apps/:id/records', (c) => {
    const b: Record<string, unknown> = c.req.query(), fields = c.req.queries('fields');
    if (fields !== undefined) {
      if (fields.length !== 1) throw validation('Supply fields once as a JSON-encoded array');
      try { b.fields = JSON.parse(fields[0]!); } catch { throw validation('fields must be a JSON-encoded array'); }
    }
    if (b.limit !== undefined) b.limit = Number(b.limit);
    return c.json(queryRecords(db, c.get('actor'), c.req.param('id'), query(b), new EvaluationBudget()));
  });
  h.post('/api/apps/:id/records/query', async (c) => c.json(queryRecords(db, c.get('actor'), c.req.param('id'), query(await body(c)), new EvaluationBudget())));
  h.post('/api/apps/:id/records', async (c) => {
    const b = await body(c); if (!Array.isArray(b.items)) throw validation('items must be an array');
    const items = b.items.map((raw) => { const it = object(raw, 'item'); return { values: object(it.values, 'values'), ...(it.visibility === undefined ? {} : { visibility: visibility(it.visibility) }) }; });
    const actor = c.get('actor'), appId = c.req.param('id'), entity = string(b.entity, 'entity'), budget = new EvaluationBudget();
    const source = b.source === undefined ? undefined : object(b.source, 'source');
    const context = () => {
      const ctx = load(db, actor, appId, budget);
      if (!can(actor, 'record.create', ctx.role)) throw forbidden('Not allowed: record.create');
      if (!source) return undefined;
      const site = createSite(ctx, { view: string(source.view, 'source.view'), block: string(source.block, 'source.block'), seq: integer(source.seq, 'source.seq'), variables: object(source.variables, 'source.variables') } as CreateSource);
      if (site.block.entity !== entity) throw validation('Creation context belongs to a different Entity');
      // Never re-apply defaults here: these are the variable values captured when the form opened.
      const vars = readVariables(ctx, site.view.variables ?? [], source.variables, 'Creation context', false);
      return createContext(ctx, site.view, site.block, vars, true);
    };
    return c.json(repeatHttp(c, db, 'records_create', { ...b, appId }, {
      authorize: () => { const ctx = load(db, actor, appId, budget); entityByKey(ctx, entity); if (!can(actor, 'record.create', ctx.role)) throw forbidden('Not allowed: record.create'); context(); },
      run: () => runCommitted(db, () => {
        const creation = context();
        const fixed = Object.fromEntries(creation?.relations.map(r => [r.field, r.id]) ?? []);
        return { appId, ids: createRecords(db, actor, appId, entity, items.map(item => ({ ...item, values: { ...creation?.values, ...item.values, ...fixed } })), { budget }).map(r => r.id) };
      }),
      read: result => presentCreated(load(db, actor, appId, budget), result.ids),
    }), 201);
  });
  // Batch move to Trash (web "Move to Trash…"): same domain call and rules as MCP records_delete, atomic per call.
  h.post('/api/apps/:id/records/trash', async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 100) throw validation('ids must be an array of 1 to 100 Record ids');
    const ids = b.ids.map((id, i) => string(id, `ids[${i}]`));
    if (new Set(ids).size !== ids.length) throw validation('ids must be unique');
    deleteRecords(db, c.get('actor'), c.req.param('id'), ids); return c.body(null, 204);
  });
  h.get('/api/apps/:id/records/:rid', (c) => c.json(getRecord(db, c.get('actor'), c.req.param('id'), c.req.param('rid'), new EvaluationBudget())));
  h.patch('/api/apps/:id/records', async (c) => {
    const b = await body(c);
    if (Object.keys(b).some(key => key !== 'items')) throw validation('The bulk Record update body accepts only items');
    return c.json(patchRecords(db, c.get('actor'), c.req.param('id'), b.items, new EvaluationBudget(), httpIdempotencyKey(c)));
  });
  h.patch('/api/apps/:id/records/:rid', async (c) => {
    const b = await body(c), patch = recordPatch(b), actor = c.get('actor'), appId = c.req.param('id'), recordId = c.req.param('rid'), budget = new EvaluationBudget();
    return c.json(repeatHttp(c, db, 'records_update', { ...b, appId, recordId }, {
      authorize: () => authorizeRecordWrite(db, actor, appId, recordId),
      run: () => { const result = patchRecord(db, actor, appId, recordId, patch, budget); return { appId, recordId, undo: result.undo, recurrence: result.recurrence }; },
      read: result => committedPresentation(() => ({ ...getRecord(db, actor, appId, recordId, budget), undo: result.undo, ...(result.recurrence && { recurrence: result.recurrence }) }), () => ({ id: recordId, undo: result.undo, ...(result.recurrence && { recurrence: result.recurrence }) })),
    }));
  });
  h.post('/api/apps/:id/records/:rid/undo', async (c) => {
    const b = await body(c), actor = c.get('actor'), appId = c.req.param('id'), recordId = c.req.param('rid');
    const undo = { revision: integer(b.revision, 'revision'), specSeq: integer(b.specSeq, 'specSeq') };
    return c.json(repeatHttp(c, db, 'records_undo', { ...b, appId, recordId }, {
      authorize: () => authorizeRecordWrite(db, actor, appId, recordId),
      run: () => { undoRecord(db, actor, appId, recordId, undo); return { appId, recordId }; },
      read: () => committedPresentation(() => getRecord(db, actor, appId, recordId), () => ({ id: recordId })),
    }));
  });
  h.delete('/api/apps/:id/records/:rid', (c) => { deleteRecords(db, c.get('actor'), c.req.param('id'), [c.req.param('rid')]); return c.body(null, 204); });
  h.post('/api/apps/:id/records/:rid/restore', (c) => c.json(restoreRecords(db, c.get('actor'), c.req.param('id'), [c.req.param('rid')])[0]!));
  h.post('/api/apps/:id/records/:rid/visibility', async (c) => c.json(setVisibility(db, c.get('actor'), c.req.param('id'), c.req.param('rid'), visibility((await body(c)).visibility))));
  h.post('/api/apps/:id/trash/purge', async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 100) throw validation('ids must be an array of 1 to 100 Record ids');
    const ids = b.ids.map((id, i) => string(id, `ids[${i}]`));
    if (new Set(ids).size !== ids.length) throw validation('ids must be unique');
    purgeTrash(db, c.get('actor'), c.req.param('id'), ids); return c.body(null, 204);
  });
  h.get('/api/apps/:id/trash', (c) => c.json(listTrash(db, c.get('actor'), c.req.param('id'))));
}
