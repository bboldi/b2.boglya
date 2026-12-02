import type { Hono } from 'hono';
import { authorizeActionReplay, presentRun, runAction, undoAction } from '../../domain/actions.ts';
import { repeatHttp } from '../idempotency.ts';
import { queryBlock, queryDetail, type BlockInput } from '../../domain/blocks.ts';
import { EvaluationBudget } from '../../domain/evaluationBudget.ts';
import { validation } from '../../errors.ts';
import { body, integer, object, string, type HttpDeps, type HttpEnv } from '../security.ts';

/** A list of at most 50 different Keys. */
function keys(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > 50 || value.some((k) => typeof k !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(k)) || new Set(value).size !== value.length)
    throw validation(`${name} must be a list of at most 50 different Field Keys`);
  return value as string[];
}

// Actions and Blocks (docs/dsl-v2-server.md).
export function actions(h: Hono<HttpEnv>, { db }: HttpDeps) {
  // Runs an Action as a Control does. `receipt` is set when the run changed something: undo it within 60 seconds.
  h.post('/api/apps/:id/actions/run', async (c) => {
    const b = await body(c), actor = c.get('actor'), appId = c.req.param('id'), budget = new EvaluationBudget();
    const input = {
      entity: string(b.entity, 'entity'), action: string(b.action, 'action'),
      ...(b.recordId === undefined || b.recordId === null ? {} : { recordId: string(b.recordId, 'recordId') }), context: b.context, ...(b.ifValues === undefined ? {} : { ifValues: object(b.ifValues, 'ifValues') }),
    };
    return c.json(repeatHttp(c, db, 'action_run', { ...b, appId }, {
      authorize: result => authorizeActionReplay(db, actor, appId, input, result.run),
      run: () => ({ appId, run: runAction(db, actor, appId, input, budget) }),
      read: result => presentRun(db, actor, appId, result.run, budget),
    }));
  });
  h.post('/api/apps/:id/actions/undo', async (c) => c.json(undoAction(db, c.get('actor'), c.req.param('id'), string((await body(c)).receipt, 'receipt'))));
  // The conditional presentation of a Record's detail: the Field references of its Entity's `detail` that carry visibleWhen or emphasis.
  h.get('/api/apps/:id/records/:rid/detail', (c) => c.json(queryDetail(db, c.get('actor'), c.req.param('id'), c.req.param('rid'), new EvaluationBudget())));
  // One Block of a View for the current person: its page of Records, Control states and conditional presentation.
  h.post('/api/apps/:id/blocks/query', async (c) => {
    const b = await body(c);
    const input: BlockInput = {
      calendar: b.calendar as BlockInput['calendar'], board: b.board as BlockInput['board'], view: string(b.view, 'view'), block: string(b.block, 'block'), variables: b.variables, filter: b.filter as BlockInput['filter'],
      // The person's refinement of a Block with `refine: true`: their own order, and the Block's own conditions they turned off.
      ...(b.sort === undefined ? {} : { sort: b.sort as BlockInput['sort'] }), ...(b.drop === undefined ? {} : { drop: keys(b.drop, 'drop') }),
      ...(b.search === undefined ? {} : { search: b.search as BlockInput['search'] }),
      ...(b.limit === undefined ? {} : { limit: integer(b.limit, 'limit') }), ...(b.cursor === undefined ? {} : { cursor: string(b.cursor, 'cursor') }),
      ...(b.asOf === undefined ? {} : { asOf: string(b.asOf, 'asOf') }),
    };
    return c.json(queryBlock(db, c.get('actor'), c.req.param('id'), input, new EvaluationBudget()));
  });
}
