// Runs an Entity's Action (README.md §8, ADR 0005): the steps in one transaction, through the same Record writes
// as records_create, records_update and records_delete, so validation, permissions, Record History, live updates and
// reminders are theirs. Nothing here grants a right the actor does not already have.
import {
  BUDGETS, bindFilter, checkExpressions, evaluateExpression,
  type Action as SpecAction, type ActionStep, type EvalContext, type EvalValue, type Filter, type Stored,
  type StoredAction, type StoredEntity,
} from '@boglya/app-spec';
import { checkValues } from './record-preconditions.ts';
import type { Database } from '../db/open.ts';
import { runCommitted } from '../db/tx.ts';
import { BoglyaError, forbidden, notFound, validation } from '../errors.ts';
import { newId } from '../ids.ts';
import { can, canEditRecord, canSeeRecord, type Action as Permission, type Actor, type Role } from './policy.ts';
import { evalRecord, readVariables, todayIn, type Variables } from './evaluate.ts';
import { matchIds } from './query.ts';
import { EvaluationBudget } from './evaluationBudget.ts';
import {
  createRecords, deleteRecords, load, present, restoreRecords, revertUpdate, updateRecord, visibleRow, withActionTag,
  type Ctx, type RecordOut, type Row, type RecurrenceEffect,
} from './records.ts';

/** How long a run can be undone. */
export const UNDO_MS = 60_000;
const RECEIPT_TTL_MS = 24 * 3600_000;

/** What the caller does next; the server never opens or navigates anything. */
export type Instruction = { open: 'form' | 'detail'; recordId: string } | { navigate: string };
export type ActionInput = { entity: string; action: string; recordId?: string; context?: unknown; ifValues?: Record<string, unknown> };
/** What a run did, as ids. This is also what an idempotent retry stores. */
export type ActionRun = {
  created: string[]; updated: string[]; trashed: string[]; instruction: Instruction | null;
  subjectId: string | null;
  recurrence?: RecurrenceEffect & { recordId: string };
  /** Only for a run from a web session that changed something: undo it within `expiresAt`. */
  receipt: { id: string; expiresAt: string } | null;
};

/** The permissions the steps of an Action need, whatever Records they end up touching. */
function permissionsOf(action: SpecAction): Permission[] {
  const out = new Set<Permission>();
  for (const s of action.steps) { if ('create' in s) out.add('record.create'); else if ('update' in s || 'trash' in s) out.add('record.write'); }
  return [...out];
}
/** True when the actor's role and Agent Grant allow every step. A person for whom this is false does not see the Control. */
export const mayRun = (actor: Actor, role: Role, action: SpecAction): boolean => permissionsOf(action).every((p) => can(actor, p, role));

type Resolved = { c: Ctx; entity: StoredEntity; action: StoredAction; usesRecord: boolean; needs: { name: string; type: never; entity?: string; field?: string }[] };

/** Finds the Action and checks what does not depend on data: the App, the Entity, the Action and the actor's rights. */
function resolve(db: Database, actor: Actor, appId: string, input: ActionInput, budget?: EvaluationBudget): Resolved {
  const c = load(db, actor, appId, budget); // an unknown or invisible App is NOT_FOUND
  const entity = c.spec.entities.find((e) => e.key === input.entity);
  if (!entity) throw notFound();
  const action = entity.actions?.find((a) => a.key === input.action);
  if (!action) throw validation(`"${input.action}" is not an Action of "${entity.key}" (Actions: ${entity.actions?.map((a) => a.key).join(', ') || 'none'}). apps_describe lists the Actions of every Entity`);
  for (const p of permissionsOf(action)) if (!can(actor, p, c.role)) throw forbidden(`Not allowed: ${p}`);
  const info = checkExpressions(c.spec).actions.get(entity.key)?.get(action.key);
  const needs = [...(info?.needs ?? [])].map(([name, v]) => ({ name, ...v })) as Resolved['needs'];
  return { c, entity, action, usesRecord: info?.usesRecord ?? true, needs };
}

/** The Record the Action runs on: visible, live and of the Action's Entity, or NOT_FOUND exactly as a Record read. */
function recordOf(r: Resolved, recordId: string | undefined): Row | undefined {
  if (recordId === undefined) {
    if (r.usesRecord) throw validation(`Action "${r.action.key}" works on a Record of "${r.entity.key}". Give its id in recordId`);
    return undefined;
  }
  const row = visibleRow(r.c, recordId);
  if (row.entity_id !== r.entity.id) throw notFound();
  return row;
}

/**
 * For an idempotent retry: the checks of a run that write nothing. The Record may be in Trash by now (the first run
 * may have moved it there), as on a records_delete retry; it must still be one the actor can see.
 */
export function authorizeAction(db: Database, actor: Actor, appId: string, input: ActionInput, budget?: EvaluationBudget): void {
  const r = resolve(db, actor, appId, input, budget);
  try { recordOf(r, input.recordId); }
  catch (err) {
    if (!(err instanceof BoglyaError) || err.code !== 'NOT_FOUND' || input.recordId === undefined) throw err;
    if (visibleRow(r.c, input.recordId, true).entity_id !== r.entity.id) throw notFound();
  }
}

/** A replay cannot outlive permission to change the Records the original run affected. */
export function authorizeActionReplay(db: Database, actor: Actor, appId: string, input: ActionInput, run: ActionRun, budget?: EvaluationBudget): void {
  authorizeAction(db, actor, appId, input, budget);
  const c = load(db, actor, appId, budget);
  for (const id of new Set([...run.created, ...run.updated, ...run.trashed])) {
    const row = db.prepare('SELECT * FROM record WHERE id = ? AND app_id = ?').get(id, appId) as Row | undefined;
    if (!row) continue;
    if (!canSeeRecord(actor.personId, c.role, { visibility: row.visibility, createdBy: row.created_by })) throw notFound();
    if (!canEditRecord(actor, c.role, { visibility: row.visibility, createdBy: row.created_by })) throw forbidden('Not allowed to change this Record');
  }
}

/** A step value in the form records_create takes for the Field. Empty stays undefined. */
function toInput(entity: StoredEntity, key: string, v: EvalValue | undefined): unknown {
  const f = entity.fields.find((x) => x.key === key);
  if (v === undefined || !f) return v;
  if (f.type === 'decimal' && typeof v === 'number') return v.toFixed(f.scale ?? 2);
  if (f.type === 'number' && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/**
 * Runs the Action. All data steps are one transaction: when any step fails (validation, permission, a `where` that
 * matches too many Records) nothing is written and the error is the one the underlying Record write gives. Each step
 * sees what the steps before it changed. `open` and `navigate` are returned as an instruction.
 */
export function runAction(db: Database, actor: Actor, appId: string, input: ActionInput, budget = new EvaluationBudget()): ActionRun {
  return runCommitted(db, () => {
    const r = resolve(db, actor, appId, input, budget), { c, entity, action } = r;
    const subject = recordOf(r, input.recordId);
    if (input.ifValues !== undefined) {
      if (!subject || !input.ifValues || typeof input.ifValues !== 'object' || Array.isArray(input.ifValues)) throw validation('ifValues needs a subject Record and an object of previously read Field values');
      checkValues(c, subject, input.ifValues);
    }
    const completed = new Set<string>();
    let recurrence: ActionRun['recurrence'];
    const variables: Variables = readVariables(c, r.needs, input.context, `Action "${action.key}"`, true);
    const runId = newId('u');
    let instruction: Instruction | null = null;

    const context = (): EvalContext => {
      const now = c.now;
      // Read again before every step, so a step sees what earlier steps of this run did to the Record.
      const row = input.recordId === undefined ? undefined : db.prepare('SELECT * FROM record WHERE id = ?').get(input.recordId) as Row | undefined;
      c.budget.consume(row ? 1 : 0);
      return { entity, record: row && evalRecord(c, entity, row), today: todayIn(c.tz, now), now: now.toISOString(), me: actor.personId, variables, settings: c.spec.settings, appValues: c.appValues, check: () => budget.check() };
    };
    const targetOf = (key: string) => c.spec.entities.find((e) => e.key === key)!;
    const valuesOf = (step: Extract<ActionStep, { values: unknown }>, target: StoredEntity, ctx: EvalContext, clearing: boolean) => {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(step.values)) {
        const v = x === null ? undefined : toInput(target, k, evaluateExpression(x, ctx));
        // In an update an empty value clears the Field; in a create it is left to the Field's default.
        if (v !== undefined) out[k] = v; else if (clearing) out[k] = null;
      }
      return out;
    };
    const matches = (step: { where?: unknown; pick?: 'latest' }, target: StoredEntity, ctx: EvalContext): string[] => {
      const bound = bindFilter(step.where as never, ctx);
      // Every need has a value, so no condition can drop out; a filter that binds to nothing must never mean "all Records".
      if (!bound) throw validation(`Action "${action.key}": the "where" of a step selects nothing that can be checked. Nothing was changed`);
      if (step.pick === 'latest') return matchIds(c, target, bound as Filter, new Date(ctx.now!), 1);
      const ids = matchIds(c, target, bound as Filter, new Date(ctx.now!), BUDGETS.recordsPerWhereTarget + 1);
      if (ids.length > BUDGETS.recordsPerWhereTarget)
        throw validation(`The "where" matches more than ${BUDGETS.recordsPerWhereTarget} Records of "${target.key}", and one step changes at most ${BUDGETS.recordsPerWhereTarget}. Nothing was changed. Narrow the "where" in the App Spec, or change the Records with records_update or records_delete`);
      return ids;
    };

    withActionTag({ actionId: action.id, actionKey: action.key, runId }, () => {
      action.steps.forEach((step, i) => {
        try {
          if ('open' in step) { instruction = { open: step.open, recordId: input.recordId! }; return; }
          if ('navigate' in step) { instruction = { navigate: step.navigate }; return; }
          const ctx = context();
          if ('create' in step) { createRecords(db, actor, appId, step.create, [{ values: valuesOf(step, targetOf(step.create), ctx, false) }], { budget, storedOnly: true, now: c.now }); return; }
          const target = targetOf('update' in step ? step.update : step.trash);
          const ids = step.where ? matches(step, target, ctx) : [input.recordId!];
          if ('update' in step) { const values = valuesOf(step, target, ctx, true); for (const id of ids) {
            const result = updateRecord(db, actor, appId, id, values, { budget, storedOnly: true, now: c.now,
              ifValues: id === input.recordId ? input.ifValues : undefined, preconditionsChecked: true,
              onRecurringCompletion: () => {
                if (completed.has(id)) throw validation('A recurring Record cannot be completed twice in one Action run');
                completed.add(id);
              },
            });
            if (result.recurrence) recurrence = { ...result.recurrence, recordId: id };
          } }
          else if (ids.length) deleteRecords(db, actor, appId, ids, budget);
        } catch (err) {
          // Say which step failed; the code and details stay those of the underlying Record write.
          if (err instanceof BoglyaError && err.code === 'VALIDATION_ERROR') err.message = `Action "${action.key}", step ${i + 1}: ${err.message}`;
          throw err;
        }
      });
    });

    const events = db.prepare('SELECT seq, record_id, kind FROM record_event WHERE run_id = ? ORDER BY seq').all(runId) as { seq: number; record_id: string; kind: string }[];
    const ids = (kind: string) => [...new Set(events.filter((e) => e.kind === kind).map((e) => e.record_id))];
    const trashed = ids('delete'), created = ids('create').filter((id) => !trashed.includes(id));
    const updated = ids('update').filter((id) => !trashed.includes(id) && !created.includes(id));
    let receipt: ActionRun['receipt'] = null;
    if (actor.via === 'web' && events.length) {
      const at = Date.now();
      db.prepare('DELETE FROM action_run WHERE created_at < ?').run(new Date(at - RECEIPT_TTL_MS).toISOString());
      db.prepare('INSERT INTO action_run (id, app_id, person_id, action_id, action_key, spec_seq, last_event, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(runId, appId, actor.personId, action.id, action.key, c.seq, events[events.length - 1]!.seq, new Date(at).toISOString());
      receipt = { id: runId, expiresAt: new Date(at + UNDO_MS).toISOString() };
    }
    return { created, updated, trashed, instruction, receipt, subjectId: input.recordId ?? null, ...(recurrence && { recurrence }) };
  });
}

export type ActionPresentation = { available: true } | { available: false; code: 'EVALUATION_BUDGET_EXCEEDED'; message: string };
export type ActionOut = { subject: RecordOut | null; created: RecordOut[]; updated: RecordOut[]; trashed: string[]; instruction: Instruction | null; receipt: ActionRun['receipt'];
  recurrence?: ActionRun['recurrence']; changes: { created: string[]; updated: string[]; trashed: string[] }; presentation: ActionPresentation };

/**
 * A run as the caller reads it now: the created and changed Records as the current actor sees them. A Record that
 * has since moved to Trash or become invisible is left out, so a replayed result is never an authorization snapshot.
 */
export function presentRun(db: Database, actor: Actor, appId: string, run: ActionRun, budget = new EvaluationBudget()): ActionOut {
  const c = load(db, actor, appId, budget);
  const visible = (ids: string[]) => ids.flatMap((id) => {
    const row = db.prepare('SELECT * FROM record WHERE id = ? AND app_id = ?').get(id, appId) as Row | undefined;
    return row && row.deleted_at === null && canSeeRecord(actor.personId, c.role, { visibility: row.visibility, createdBy: row.created_by })
      && c.spec.entities.some((e) => e.id === row.entity_id) ? [row] : [];
  });
  // Re-authorize even on a replay. IDs are the write receipt; no partly refreshed Records leave this function.
  const subject = run.subjectId ? visible([run.subjectId]) : [], created = visible(run.created), updated = visible(run.updated);
  const changes = { created: created.map((r) => r.id), updated: updated.map((r) => r.id), trashed: run.trashed };
  const result = { trashed: run.trashed, instruction: run.instruction, receipt: run.receipt, changes, ...(run.recurrence && { recurrence: run.recurrence }) };
  try {
    c.budget.consume(subject.length + created.length + updated.length);
    return { ...result, subject: subject.length ? present(c, subject)[0]! : null, created: present(c, created), updated: present(c, updated), presentation: { available: true } };
  } catch (err) {
    if (!(err instanceof BoglyaError) || err.code !== 'EVALUATION_BUDGET_EXCEEDED') throw err;
    return { ...result, subject: null, created: [], updated: [], presentation: { available: false, code: err.code, message: err.message } };
  }
}

const conflict = (message: string) => new BoglyaError('CONFLICT', message);

/**
 * Undoes a run: restores what it moved to Trash, moves what it created to Trash and puts changed values back, in
 * reverse order, through the same Record writes (so the undo is in Record History too). Only the person who ran
 * it, from a web session, within 60 seconds, and only if none of the touched Records changed since; otherwise
 * nothing is changed and the answer is CONFLICT.
 */
export function undoAction(db: Database, actor: Actor, appId: string, receiptId: string, budget = new EvaluationBudget()): { recordIds: string[] } {
  if (actor.via !== 'web') throw forbidden('Undo is available in the web app only');
  return runCommitted(db, () => {
    const c = load(db, actor, appId, budget);
    const run = db.prepare('SELECT action_id, action_key, spec_seq, last_event, created_at, undone_at FROM action_run WHERE id = ? AND app_id = ? AND person_id = ?')
      .get(receiptId, appId, actor.personId) as { action_id: string; action_key: string; spec_seq: number; last_event: number; created_at: string; undone_at: string | null } | undefined;
    if (!run) throw notFound();
    if (run.undone_at) throw conflict('This Action run was already undone');
    if (Date.now() - Date.parse(run.created_at) > UNDO_MS) throw conflict('An Action can be undone for 60 seconds, and that time has passed. Nothing was changed');
    if (run.spec_seq !== c.seq) throw conflict('The App Spec changed after this Action ran, so it cannot be undone. Nothing was changed');
    const events = db.prepare('SELECT seq, record_id, kind, before, after FROM record_event WHERE run_id = ? ORDER BY seq DESC')
      .all(receiptId) as { seq: number; record_id: string; kind: string; before: string | null; after: string | null }[];
    const recordIds = [...new Set(events.map((e) => e.record_id))];
    for (const id of recordIds) {
      const gone = !db.prepare('SELECT 1 FROM record WHERE id = ? AND app_id = ?').get(id, appId);
      if (gone || db.prepare('SELECT 1 FROM record_event WHERE record_id = ? AND seq > ? LIMIT 1').get(id, run.last_event))
        throw conflict('A Record this Action changed was changed again afterwards, so the Action cannot be undone. Nothing was changed');
    }
    withActionTag({ actionId: run.action_id, actionKey: run.action_key, runId: null }, () => {
      for (const e of events) {
        if (e.kind === 'create') deleteRecords(db, actor, appId, [e.record_id], budget);
        else if (e.kind === 'delete') restoreRecords(db, actor, appId, [e.record_id], { budget, storedOnly: true });
        else if (e.kind === 'update') revertUpdate(c, e.record_id, JSON.parse(e.before ?? '{}') as Record<string, Stored>, JSON.parse(e.after ?? '{}') as Record<string, Stored>);
      }
    });
    db.prepare('UPDATE action_run SET undone_at = ? WHERE id = ?').run(new Date().toISOString(), receiptId);
    return { recordIds };
  });
}
