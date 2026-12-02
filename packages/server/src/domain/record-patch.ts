import { normalizeInput, type Stored } from '@boglya/app-spec';
import * as z from 'zod/v4';
import type { Database } from '../db/open.ts';
import { runCommitted } from '../db/tx.ts';
import { BoglyaError, forbidden, validation } from '../errors.ts';
import { EvaluationBudget } from './evaluationBudget.ts';
import { withIdempotency } from './idempotency.ts';
import { canEditRecord, type Actor } from './policy.ts';
import { authorizeRecordWrites, getRecords, load, MAX_BATCH, revertUpdate, updateRecord, visibleRow, type RecordOut, type RecurrenceEffect } from './records.ts';

export type RecordPatch = { values: Record<string, unknown>; ifValues?: Record<string, unknown> } | { op: 'increment'; field: string; by: number | string };
export type RecordUndo = { revision: number; specSeq: number };
export type RecordWrite = RecordOut & { undo: RecordUndo | null; recurrence?: RecurrenceEffect };

export function recordPatch(input: { values?: unknown; ifValues?: unknown; op?: unknown; field?: unknown; by?: unknown }): RecordPatch {
  if (input.values !== undefined && input.op === undefined && input.field === undefined && input.by === undefined) {
    if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values)) throw validation('values must be an object');
    if (input.ifValues !== undefined && (!input.ifValues || typeof input.ifValues !== 'object' || Array.isArray(input.ifValues))) throw validation('ifValues must be an object');
    return { values: input.values as Record<string, unknown>, ...(input.ifValues !== undefined && { ifValues: input.ifValues as Record<string, unknown> }) };
  }
  if (input.values === undefined && input.ifValues === undefined && input.op === 'increment' && typeof input.field === 'string' && (typeof input.by === 'number' || typeof input.by === 'string'))
    return { op: 'increment', field: input.field, by: input.by };
  throw validation('Supply either values or { op: "increment", field, by }');
}

/** Replays still need today's write permission and Record visibility. */
export function authorizeRecordWrite(db: Database, actor: Actor, appId: string, recordId: string, budget?: EvaluationBudget) {
  const c = load(db, actor, appId, budget), row = visibleRow(c, recordId);
  if (!canEditRecord(actor, c.role, { visibility: row.visibility, createdBy: row.created_by })) throw forbidden('Not allowed to change this Record');
  return { c, row };
}

const revisionOf = (db: Database, id: string) => (db.prepare('SELECT max(seq) AS revision FROM record_event WHERE record_id = ?').get(id) as { revision: number }).revision;

/** The read, arithmetic, validation and write share BEGIN IMMEDIATE; two phones cannot lose a delta. */
export function patchRecord(db: Database, actor: Actor, appId: string, recordId: string, patch: RecordPatch, budget = new EvaluationBudget(), opts: { storedOnly?: boolean } = {}): RecordWrite {
  return runCommitted(db, () => {
    const { c, row } = authorizeRecordWrite(db, actor, appId, recordId, budget), before = revisionOf(db, recordId);
    let values: Record<string, unknown>;
    if ('values' in patch) {
      values = patch.values;
    }
    else {
      const field = c.spec.entities.find(e => e.id === row.entity_id)!.fields.find(f => f.key === patch.field);
      if (!field || (field.type !== 'number' && field.type !== 'decimal')) throw validation('increment needs a stored number or decimal Field');
      // A delta has the Field's type and scale, but min/max constrain the resulting value, not the delta.
      const unconstrained = field.type === 'number' ? { ...field, display: undefined, min: undefined, max: undefined } : { ...field, min: undefined, max: undefined };
      const delta = normalizeInput(unconstrained, patch.by, { memberIds: c.members });
      if (!delta.ok) throw validation(delta.message);
      if (delta.value === undefined) throw validation('by must be a number or decimal delta');
      // A counter's first tap on an empty Field starts from zero; min/max still check the result.
      const current = (JSON.parse(row.data) as Record<string, Stored>)[field.id] ?? (field.type === 'number' ? 0 : '0');
      const valid = normalizeInput(unconstrained, current, { memberIds: c.members });
      if (!valid.ok) throw validation(`"${field.key}" needs a valid value before incrementing it`);
      let next: number | string;
      if (field.type === 'number') next = (current as number) + (delta.value as number);
      else {
        const scale = field.scale ?? 2, factor = 10n ** BigInt(scale);
        const scaled = (value: string) => {
          const [whole, fraction = ''] = value.replace('-', '').split('.');
          const n = BigInt(whole!) * factor + BigInt(fraction.padEnd(scale, '0') || '0');
          return value.startsWith('-') ? -n : n;
        };
        const sum = scaled(current as string) + scaled(delta.value as string), abs = sum < 0n ? -sum : sum;
        next = `${sum < 0n ? '-' : ''}${abs / factor}${scale ? `.${String(abs % factor).padStart(scale, '0')}` : ''}`;
      }
      values = { [field.key]: next };
    }
    const record = updateRecord(db, actor, appId, recordId, values, { budget, ...opts, now: c.now, ...('values' in patch && { ifValues: patch.ifValues }) }), revision = revisionOf(db, recordId);
    return { ...record, undo: actor.via === 'web' && revision !== before ? { revision, specSeq: c.seq } : null };
  });
}

const fieldValues = z.record(z.string(), z.unknown());
export const recordPatchItems = z.array(z.strictObject({
  recordId: z.string().min(1).max(200),
  values: fieldValues,
  ifValues: fieldValues.optional(),
})).min(1).max(MAX_BATCH);

function itemError(err: unknown, i: number): never {
  if (!(err instanceof BoglyaError)) throw err;
  const details = err.details as { path?: string } | undefined;
  const path = details?.path ?? (err.code === 'CONFLICT' ? '/ifValues' : err.code === 'VALIDATION_ERROR' ? '/values' : '/recordId');
  throw new BoglyaError(err.code, err.message, { ...details, path: `/items/${i}${path}` });
}

export function patchRecords(db: Database, actor: Actor, appId: string, input: unknown, budget: EvaluationBudget, key?: string) {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_BATCH)
    throw new BoglyaError('VALIDATION_ERROR', `items must be an array of 1 to ${MAX_BATCH} Record updates`, { path: '/items' });
  const checked = recordPatchItems.safeParse(input);
  if (!checked.success) {
    const issue = checked.error.issues[0]!;
    const segments = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
    const path = segments.map(segment => String(segment).replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
    throw new BoglyaError('VALIDATION_ERROR', issue.message, { path: `/items/${path}` });
  }
  // Keep the original Field keys so the Record writer validates every key, including keys stripped by z.record.
  const items = input as typeof checked.data, seen = new Set<string>();
  items.forEach(({ recordId }, i) => {
    if (seen.has(recordId)) throw new BoglyaError('VALIDATION_ERROR', 'Record IDs must be unique', { path: `/items/${i}/recordId` });
    seen.add(recordId);
  });
  const run = () => ({
    appId, records: items.map(({ recordId, ...patch }, i) => {
      try {
        const { id, undo, recurrence } = patchRecord(db, actor, appId, recordId, patch, budget, { storedOnly: true });
        return { id, undo, recurrence };
      } catch (err) { itemError(err, i); }
    }),
  });
  type Receipt = ReturnType<typeof run>;
  const authorize = (receipt: Receipt) => receipt.records.forEach(({ id }, i) => {
    try { authorizeRecordWrites(db, actor, receipt.appId, [id], budget, false, { liveOnly: true }); }
    catch (err) { itemError(err, i); }
  });
  const read = (receipt: Receipt) => ({
    records: getRecords(db, actor, receipt.appId, receipt.records.map(r => r.id), budget).map((record, i) => {
      const { undo, recurrence } = receipt.records[i]!;
      return { ...record, ...(actor.via === 'web' && { undo }), ...(recurrence && { recurrence }) };
    }),
  });
  // Write, receipt and full batch presentation share one transaction and one Evaluation Budget.
  return runCommitted(db, () => key === undefined ? read(run()) : withIdempotency(db, {
    connectionId: actor.via === 'web' ? `web:${actor.personId}` : actor.connectionId, tool: 'records_update_many', key,
  }, { appId, items: input }, { authorize, run, read }));
}

/** Undo only this person's last direct edit, within 60 seconds and under the same App Spec. */
export function undoRecord(db: Database, actor: Actor, appId: string, recordId: string, undo: RecordUndo): void {
  if (actor.via !== 'web') throw forbidden('Undo is available in the web app only');
  return runCommitted(db, () => {
    const { c } = authorizeRecordWrite(db, actor, appId, recordId);
    const event = db.prepare("SELECT before, after, at FROM record_event WHERE record_id = ? AND seq = ? AND actor_id = ? AND connection_id IS NULL AND action_id IS NULL AND kind = 'update'")
      .get(recordId, undo.revision, actor.personId) as { before: string; after: string; at: string } | undefined;
    if (!event || c.seq !== undo.specSeq || Date.now() - Date.parse(event.at) > 60_000)
      throw new BoglyaError('CONFLICT', 'This edit can no longer be undone', { reason: 'expired-or-spec' });
    if (revisionOf(db, recordId) !== undo.revision) throw new BoglyaError('CONFLICT', 'Changed by someone else since; not undone');
    revertUpdate(c, recordId, JSON.parse(event.before ?? '{}'), JSON.parse(event.after ?? '{}'));
  });
}
