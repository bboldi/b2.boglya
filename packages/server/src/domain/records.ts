import { checkValues } from './record-preconditions.ts';
import { readAppSettings } from './app-settings.ts';
import { nextOccurrence, resolveDefault, type RecurrenceRule } from '@boglya/app-spec';
import { reconcileReminders } from './reminders.ts';
import { computedValue, formatMessage, normalizeInput, toOutput, type Stored, type StoredEntity, type StoredField, type StoredSpec } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { BoglyaError, forbidden, notFound, validation } from '../errors.ts';
import { newId } from '../ids.ts';
import { afterCommit, readSnapshot, runCommitted } from '../db/tx.ts';
import { observeMutation } from '../observation.ts';
import { getRole, specOf } from './apps.ts';
import { checkRecordQuota } from './circle.ts';
import { addRollups } from './evaluate.ts';
import { assertRecord, sameRecordContext } from './assertions.ts';
import { EvaluationBudget } from './evaluationBudget.ts';
import { historyDescriptorsFor } from './history-descriptors.ts';
import { can, canEditRecord, canSeeRecord, visibleSql, type Actor, type Role } from './policy.ts';

export type Visibility = 'shared' | 'private';
export type RecordOut = {
  id: string; entity: string; visibility: Visibility; createdBy: string; createdAt: string; updatedAt: string;
  values: Record<string, unknown>; flags: { grandfathered: string[] };
};
/** liveChanged: moved to or from Trash, which changes how Relations pointing here resolve. */
export type ChangeInfo = { visibilityBefore: Visibility | null; visibilityAfter: Visibility; createdBy: string; liveChanged?: boolean };

/** Stand-in for the Task 13 event bus; called after commit. */
export const recordHooks = {
  onChanged: (_appId: string, _recordId: string, _info: ChangeInfo): void => {},
};
/** Test seam: runs after the UPDATE statement, inside the transaction. */
export const __testHooks: { beforeUpdate?: () => void; afterUpdate?: () => void } = {};

export const MAX_BATCH = 100;
export type Row = { id: string; app_id: string; entity_id: string; visibility: Visibility; created_by: string; created_at: string; updated_at: string; deleted_at: string | null; data: string };
export type Ctx = { db: Database; actor: Actor; appId: string; role: Role; spec: StoredSpec; seq: number; tz: string; now: Date; members: Set<string>; budget: EvaluationBudget; appValues: Record<string, unknown>; removed?: Map<string, string> };

const emit = (appId: string, recordId: string, info: ChangeInfo) => afterCommit(() => recordHooks.onChanged(appId, recordId, info));

export function load(db: Database, actor: Actor, appId: string, budget = new EvaluationBudget(), now = new Date()): Ctx {
  const role = getRole(db, actor, appId);
  if (!role) throw notFound();
  const app = db.prepare('SELECT current_seq, timezone FROM app WHERE id = ?').get(appId) as { current_seq: number; timezone: string };
  const members = new Set((db.prepare('SELECT person_id FROM app_member WHERE app_id = ?').all(appId) as { person_id: string }[]).map((m) => m.person_id));
  const spec = specOf(db, appId, app.current_seq);
  return { db, actor, appId, role, spec, appValues: spec.settings?.length ? readAppSettings(db, appId, spec).values : {}, seq: app.current_seq, tz: app.timezone, now, members, budget };
}

/** Option id -> last known label, including options removed from the current App Spec. */
export function removedLabels(c: Ctx): Map<string, string> {
  if (!c.removed) {
    const labels = new Map<string, string>();
    for (const e of historyDescriptorsFor(c.db).entities(c.db, c.appId)) for (const f of e.fields)
      if ('options' in f) for (const o of f.options) labels.set(o.id, o.label);
    c.removed = labels;
  }
  return c.removed;
}

const isRollup = (f: StoredField) => f.type === 'rollup';
const writable = (f: StoredField) => f.type !== 'computed' && f.type !== 'file' && !isRollup(f);

/**
 * Set while an Action runs (domain/actions.ts): every Record History event written inside carries the Action's id
 * and Key and the run id. Record writes are synchronous, so one module variable is enough.
 */
export type ActionTag = { actionId: string; actionKey: string; runId: string | null };
let actionTag: ActionTag | null = null;
export function withActionTag<T>(tag: ActionTag, fn: () => T): T {
  const before = actionTag;
  actionTag = tag;
  try { return fn(); } finally { actionTag = before; }
}

/**
 * Relation resolution, one definition for output, grandfathering, input and queries: the target is live when it is a
 * Record of the target Entity in this App and not in Trash. Trashed or purged targets read as empty; the stored id is
 * kept, so restoring the target re-links it (PRD §6.2), and any explicit write replaces it.
 */
export type Resolved = { id: string; title: string } | { hidden: true };
export function targetEntity(c: Ctx, f: StoredField): StoredEntity | undefined {
  return f.type === 'relation' ? c.spec.entities.find((e) => e.key === f.target) : undefined;
}
function liveTarget(c: Ctx, f: StoredField, id: string): Row | undefined {
  const t = targetEntity(c, f);
  return t ? liveIn(c, t.id, id) : undefined;
}
/** Live Record of an active Entity (by stable Entity id). */
function liveIn(c: Ctx, entityId: string, id: string): Row | undefined {
  if (!c.spec.entities.some((e) => e.id === entityId)) return undefined;
  c.budget.check();
  const row = c.db.prepare('SELECT * FROM record WHERE id = ? AND app_id = ? AND entity_id = ? AND deleted_at IS NULL').get(id, c.appId, entityId) as Row | undefined;
  c.budget.consume(row && readable(c, row) ? 1 : 0);
  return row;
}
/** Resolution by stable target Entity id (for diagnostics that outlive a Spec version). */
export function resolveIn(c: Ctx, entityId: string, id: string): Resolved | undefined {
  const row = liveIn(c, entityId, id);
  if (!row) return undefined;
  return readable(c, row) ? { id: row.id, title: titleOf(c, c.spec.entities.find((e) => e.id === entityId)!, row) } : { hidden: true };
}
/** Unconverted diagnostics carry `ref` internally; present them for the current actor (first call and replays). */
export function presentUnconverted<T extends { value: unknown; ref?: { entityId: string; id: string } }>(db: Database, actor: Actor, appId: string, items: T[]): Omit<T, 'ref'>[] {
  const c = items.some((i) => i.ref) ? load(db, actor, appId) : undefined;
  return items.map(({ ref, ...item }) => ref ? { ...item, value: resolveIn(c!, ref.entityId, ref.id) ?? null } : item);
}
const readable = (c: Ctx, row: Row) => canSeeRecord(c.actor.personId, c.role, { visibility: row.visibility, createdBy: row.created_by });
/** Display title shared by Relations and reminders; callers can replace the default Record-id fallback. */
export function titleOf(c: Ctx, e: StoredEntity, row: Pick<Row, 'id' | 'data'>, fallback = row.id): string {
  const f = e.fields.find((x) => x.key === e.titleField);
  if (f?.type === 'computed') return String(computedValue(f, sameRecordContext(c, e, JSON.parse(row.data))) ?? fallback);
  const s = f ? (JSON.parse(row.data) as Record<string, Stored>)[f.id] : undefined;
  if (s === undefined || !f) return fallback;
  if ('options' in f) return f.options.find((o) => o.id === s)?.label ?? removedLabels(c).get(String(s)) ?? fallback;
  return String(s);
}
export function resolveRelation(c: Ctx, f: StoredField, id: string): Resolved | undefined {
  const row = liveTarget(c, f, id);
  if (!row) return undefined;
  return readable(c, row) ? { id: row.id, title: titleOf(c, targetEntity(c, f)!, row) } : { hidden: true };
}
/** Ids (from a filter) that are live targets the actor can read; others are dropped and so match nothing. */
export function readableTargets(c: Ctx, f: StoredField, ids: string[]): string[] {
  return ids.filter((id) => { const row = liveTarget(c, f, id); return !!row && readable(c, row); });
}
export const entityByKey = (c: Ctx, key: string) => c.spec.entities.find((e) => e.key === key) ?? (() => { throw notFound(); })();

export function toRec(c: Ctx, row: Row, keys?: readonly string[]): RecordOut {
  const e = c.spec.entities.find((x) => x.id === row.entity_id);
  if (!e) throw notFound();
  const data = JSON.parse(row.data) as Record<string, Stored>;
  const values: Record<string, unknown> = {}, grandfathered: string[] = [];
  for (const f of e.fields.filter(f => writable(f) && (keys === undefined || keys.includes(f.key)))) {
    const s = data[f.id];
    if (s === undefined) { if (f.required) grandfathered.push(f.key); continue; }
    if (f.type === 'relation') {
      const r = typeof s === 'string' ? resolveRelation(c, f, s) : undefined;
      if (r) values[f.key] = r; else if (f.required) grandfathered.push(f.key);
      continue;
    }
    const ids = (Array.isArray(s) ? s : [s]) as string[];
    const gone = 'options' in f && ids.some((id) => !f.options.some((o) => o.id === id));
    const out = toOutput(f, s, gone ? { removedOptionLabels: removedLabels(c) } : undefined);
    values[f.key] = out;
    if (!normalizeInput(f, out, { memberIds: c.members }).ok) grandfathered.push(f.key);
  }
  return { id: row.id, entity: e.key, visibility: row.visibility, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, values, flags: { grandfathered } };
}

type RecordAccess = Pick<Row, 'entity_id' | 'visibility' | 'created_by' | 'deleted_at'>;
function requireVisible<T extends RecordAccess>(c: Ctx, row: T | undefined, trashed: boolean | 'either'): T {
  if (!row || (trashed !== 'either' && (row.deleted_at !== null) !== trashed) || !canSeeRecord(c.actor.personId, c.role, { visibility: row.visibility, createdBy: row.created_by })
    || !c.spec.entities.some((e) => e.id === row.entity_id)) throw notFound();
  c.budget.consume(1);
  return row;
}
/** Visible, live (or in-Trash) Record of an active Entity; anything else is NOT_FOUND. */
export function visibleRow(c: Ctx, recordId: string, trashed = false): Row {
  const row = c.db.prepare('SELECT * FROM record WHERE id = ? AND app_id = ?').get(recordId, c.appId) as Row | undefined;
  return requireVisible(c, row, trashed);
}
const mayEdit = (c: Ctx, row: Pick<Row, 'visibility' | 'created_by'>) => {
  if (!canEditRecord(c.actor, c.role, { visibility: row.visibility, createdBy: row.created_by })) throw forbidden('Not allowed to change this Record');
};

/** Receipt replay authorizes explicit live or trashed Records without evaluating their presentation. */
export function authorizeRecordWrites(db: Database, actor: Actor, appId: string, ids: string[], budget: EvaluationBudget, creatorOnly = false, opts: { liveOnly?: boolean } = {}): void {
  const c = load(db, actor, appId, budget);
  for (const id of ids) {
    const row = requireVisible(c, c.db.prepare('SELECT entity_id, visibility, created_by, deleted_at FROM record WHERE id = ? AND app_id = ?').get(id, appId) as RecordAccess | undefined, opts.liveOnly ? false : 'either');
    mayEdit(c, row);
    if (creatorOnly && row.created_by !== actor.personId) throw forbidden('Only the creator can change visibility');
  }
}

export function event(c: Ctx, recordId: string, kind: string, before: unknown, after: unknown, visThen: Visibility, creator: string, visAfter: Visibility = visThen) {
  const { lastInsertRowid } = c.db.prepare('INSERT INTO record_event (app_id, record_id, kind, actor_id, connection_id, at, before, after, visibility_then, creator, action_id, action_key, run_id, visibility_after, spec_seq, client_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(c.appId, recordId, kind, c.actor.personId, c.actor.via === 'agent' ? c.actor.connectionId : null, new Date().toISOString(),
      before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), visThen, creator,
      actionTag?.actionId ?? null, actionTag?.actionKey ?? null, actionTag?.runId ?? null, visAfter, c.seq, c.actor.via === 'agent' ? c.actor.clientName : null);
  observeMutation('record_event', c.appId, Number(lastInsertRowid), recordId);
}

/**
 * Puts stored values back as a Record History event recorded them (undo of an Action's update): `before` and `after`
 * are that event's maps by Field id. The same visibility and edit rules as an update, a per-Field patch, and a new
 * History event with the two maps swapped.
 */
export function revertUpdate(c: Ctx, recordId: string, before: Record<string, Stored>, after: Record<string, Stored>): void {
  const row = visibleRow(c, recordId);
  mayEdit(c, row);
  const entity = c.spec.entities.find(e => e.id === row.entity_id)!;
  const next = JSON.parse(row.data) as Record<string, Stored>, ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const fid of ids) { if (before[fid] === undefined) delete next[fid]; else next[fid] = before[fid]!; }
  assertRecord(c, entity, next, new Set(entity.fields.filter(f => ids.has(f.id)).map(f => f.key)));
  let expr = 'data';
  const params: string[] = [];
  for (const fid of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!/^[a-z]_[0-9a-z]+$/.test(fid)) throw new Error(`unsafe field id: ${fid}`);
    if (before[fid] === undefined) { expr = `json_remove(${expr}, ?)`; params.push(`$.${fid}`); }
    else { expr = `json_set(${expr}, ?, json(?))`; params.push(`$.${fid}`, JSON.stringify(before[fid])); }
  }
  if (!params.length) return;
  c.db.prepare(`UPDATE record SET data = ${expr}, updated_at = ? WHERE id = ?`).run(...params, new Date().toISOString(), recordId);
  event(c, recordId, 'update', after, before, row.visibility, row.created_by);
  reconcileReminders(c.db, recordId);
  emit(c.appId, recordId, { visibilityBefore: row.visibility, visibilityAfter: row.visibility, createdBy: row.created_by });
}

/**
 * Records as callers read them: the stored values, and the Rollup Fields of their Entity computed for all `rows` at
 * once for the current actor (domain/evaluate.ts).
 */
export function present(c: Ctx, rows: Row[], now: Date = c.now, keys?: readonly string[]): RecordOut[] {
  c.budget.check();
  c.now = now;
  const recs = rows.map((r) => toRec(c, r, keys));
  addRollups(c, rows, recs, now, keys);
  c.budget.check();
  return recs;
}
export type RecurrenceEffect = { field: string; previousDate: string; nextDate: string | null };
type WriteOptions = { budget?: EvaluationBudget; storedOnly?: boolean; now?: Date; ifValues?: Record<string, unknown>; preconditionsChecked?: boolean; onRecurringCompletion?: () => void };
export type RecordUpdate = RecordOut & { recurrence?: RecurrenceEffect };
const written = (c: Ctx, rows: Row[], opts: WriteOptions): RecordOut[] => {
  c.budget.consume(rows.length);
  return opts.storedOnly ? rows.map((r) => toRec(c, r)) : present(c, rows);
};
const presentOne = (c: Ctx, id: string, opts: WriteOptions): RecordOut => written(c, [c.db.prepare('SELECT * FROM record WHERE id = ?').get(id) as Row], opts)[0]!;

/** Normalises key-form input into stored form keyed by Field id; undefined means "clear". */
function normalize(c: Ctx, e: StoredEntity, values: Record<string, unknown>): Map<string, Stored | undefined> {
  const out = new Map<string, Stored | undefined>();
  for (const [k, v] of Object.entries(values)) {
    const f = e.fields.find((x) => x.key === k);
    if (!f) throw validation(`Unknown field "${k}"`);
    if (isRollup(f)) throw validation(`"${k}" is a Rollup Field and read-only; leave it out`);
    // Agents may echo a resolved Relation value back: accept {id} as its id.
    const input = f.type === 'relation' && typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : v;
    const r = normalizeInput(f, input, { memberIds: c.members });
    if (!r.ok) {
      if (r.format) {
        const person = c.db.prepare('SELECT locale FROM "user" WHERE id = ?').get(c.actor.personId) as { locale: string | null } | undefined;
        throw new BoglyaError('VALIDATION_ERROR', `"${k}": ${formatMessage(r.format, person?.locale === 'hu' ? 'hu' : 'en')}`, { field: k, label: f.label, format: r.format });
      }
      throw validation(r.message);
    }
    // One message for missing, trashed, wrong-Entity and unreadable targets: reveals nothing.
    if (f.type === 'relation' && r.value !== undefined) {
      const row = liveTarget(c, f, r.value as string);
      if (!row || !readable(c, row)) throw validation(`"${k}": not a Record of "${f.target}" you can see`);
    }
    out.set(f.id, r.value);
  }
  return out;
}

/** Normalize the server-maintained anchor from the resulting date; echoed anchors confer no authority. */
function anchorRecurrence(e: StoredEntity, old: Record<string, Stored>, normalized: Map<string, Stored | undefined>, next: Record<string, Stored>) {
  const field = e.fields.find(f => f.type === 'recurrence');
  if (!field || field.type !== 'recurrence') return;
  const rule = next[field.id] as RecurrenceRule | undefined;
  if (!rule) return;
  const previous = old[field.id] as RecurrenceRule | undefined, supplied = normalized.get(field.id) as RecurrenceRule | undefined;
  if (supplied?.anchor !== undefined && supplied.anchor !== previous?.anchor) throw validation('Recurrence anchor is maintained by the server; leave it out or echo its unchanged value');
  const date = e.fields.find(f => f.key === field.of)!, value = next[date.id] as string | undefined;
  const withoutAnchor = (r: RecurrenceRule | undefined) => r && { ...r, anchor: undefined };
  const changed = old[date.id] !== value || JSON.stringify(withoutAnchor(previous)) !== JSON.stringify(withoutAnchor(rule));
  const { anchor: _, ...definition } = rule;
  const anchored: RecurrenceRule = { ...definition, ...(value && { anchor: changed || !previous?.anchor ? value : previous.anchor }) };
  next[field.id] = anchored;
  if (JSON.stringify(old[field.id]) !== JSON.stringify(anchored) || normalized.has(field.id)) normalized.set(field.id, anchored);
}

function defaults(c: Ctx, e: StoredEntity): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  for (const f of e.fields) {
    if ('default' in f && f.default !== undefined) {
      const value = resolveDefault(f.default, c.appValues);
      d[f.key] = typeof value === 'string' && f.type === 'number' ? Number(value) : typeof value === 'number' && f.type === 'decimal' ? String(value) : value;
    }
    else if (f.type === 'date' && f.defaultToday) d[f.key] = new Intl.DateTimeFormat('en-CA', { timeZone: c.tz }).format(c.now);
    else if (f.type === 'dateTime' && f.defaultNow) d[f.key] = c.now.toISOString();
    else if (f.type === 'person' && f.defaultCurrentPerson) d[f.key] = c.actor.personId;
  }
  return d;
}

export function createRecords(db: Database, actor: Actor, appId: string, entityKey: string, items: { values: Record<string, unknown>; visibility?: Visibility }[], opts: WriteOptions = {}): RecordOut[] {
  if (items.length > MAX_BATCH) throw validation(`At most ${MAX_BATCH} Records per call`);
  const out = runCommitted(db, () => {
    const c = load(db, actor, appId, opts.budget, opts.now);
    const e = entityByKey(c, entityKey);
    if (!can(actor, 'record.create', c.role)) throw forbidden('Not allowed: record.create');
    checkRecordQuota(db, appId, items.length);
    const now = new Date().toISOString();
    const ids = items.map((it, i): string => {
      const vis = it.visibility ?? 'shared';
      if (vis === 'private' && !e.allowPrivate) throw validation(`"${e.key}" does not allow private Records`);
      let data: Map<string, Stored | undefined>;
      try {
        data = normalize(c, e, { ...defaults(c, e), ...it.values });
        const next = Object.fromEntries([...data].filter(([, v]) => v !== undefined)) as Record<string, Stored>;
        anchorRecurrence(e, {}, data, next);
        for (const f of e.fields.filter(writable)) if (f.required && data.get(f.id) === undefined) throw validation(`"${f.key}" is required`);
      } catch (err) { if (items.length > 1 && err instanceof Error) err.message = `items[${i}]: ${err.message}`; throw err; }
      const stored = Object.fromEntries([...data].filter(([, v]) => v !== undefined));
      assertRecord(c, e, stored as Record<string, Stored>);
      const id = newId('r');
      db.prepare('INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, appId, e.id, vis, actor.personId, now, now, JSON.stringify(stored));
      event(c, id, 'create', null, stored, vis, actor.personId);
      reconcileReminders(db, id);
      emit(appId, id, { visibilityBefore: null, visibilityAfter: vis, createdBy: actor.personId });
      return id;
    });
    return written(c, ids.map((id) => db.prepare('SELECT * FROM record WHERE id = ?').get(id) as Row), opts);
  });
  return out;
}

export function getRecord(db: Database, actor: Actor, appId: string, recordId: string, budget = new EvaluationBudget()): RecordOut {
  const c = load(db, actor, appId, budget);
  return present(c, [visibleRow(c, recordId)])[0]!;
}

/** Present receipt IDs in their original order, sharing one context and aggregate queries. */
export function getRecords(db: Database, actor: Actor, appId: string, ids: string[], budget: EvaluationBudget): RecordOut[] {
  return readSnapshot(db, () => {
    const c = load(db, actor, appId, budget);
    return present(c, ids.map(id => visibleRow(c, id)));
  });
}

export function updateRecord(db: Database, actor: Actor, appId: string, recordId: string, values: Record<string, unknown>, opts: WriteOptions = {}): RecordUpdate {
  return runCommitted(db, () => {
    const c = load(db, actor, appId, opts.budget, opts.now);
    const row = visibleRow(c, recordId);
    mayEdit(c, row);
    if (opts.ifValues && !opts.preconditionsChecked) checkValues(c, row, opts.ifValues);
    __testHooks.beforeUpdate?.();
    const e = c.spec.entities.find((x) => x.id === row.entity_id)!;
    const old = JSON.parse(row.data) as Record<string, Stored>;
    const normalized = normalize(c, e, values), next = { ...old };
    for (const [fid, v] of normalized) { if (v === undefined) delete next[fid]; else next[fid] = v; }
    anchorRecurrence(e, old, normalized, next);
    let recurrence: RecurrenceEffect | undefined;
    const ruleField = e.fields.find(f => f.type === 'recurrence'), done = e.fields.find(f => f.key === e.completedBy);
    const rule = ruleField && next[ruleField.id] as RecurrenceRule | undefined;
    if (done && values[done.key] === true && old[done.id] !== true && rule && ruleField?.type === 'recurrence') {
      const date = e.fields.find(f => f.key === ruleField.of)!, previousDate = next[date.id];
      if (typeof previousDate !== 'string') throw validation(`Set ${date.key} to start recurring before completing this Record`);
      if (!opts.ifValues || !Object.hasOwn(opts.ifValues, date.key)) throw validation('To complete a recurring Record, read the Record, then send ifValues with its date');
      opts.onRecurringCompletion?.();
      let nextDate: string | null;
      try { nextDate = nextOccurrence({ rule, date: previousDate, now: c.now, timezone: c.tz }); }
      catch (error) { throw validation(error instanceof Error ? error.message : 'Invalid Recurrence'); }
      recurrence = { field: date.key, previousDate, nextDate };
      if (nextDate !== null) { next[date.id] = nextDate; normalized.set(date.id, nextDate); next[done.id] = false; normalized.set(done.id, false); }
    }
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
    let expr = 'data';
    const params: string[] = [];
    for (const [fid, v] of normalized) {
      if (v === undefined && e.fields.find((f) => f.id === fid)!.required) throw validation(`"${e.fields.find((f) => f.id === fid)!.key}" is required`);
      if (JSON.stringify(old[fid]) === JSON.stringify(v)) continue;
      if (old[fid] !== undefined) before[fid] = old[fid];
      if (v !== undefined) after[fid] = v;
      if (v === undefined) { expr = `json_remove(${expr}, ?)`; params.push(`$.${fid}`); }
      else { expr = `json_set(${expr}, ?, json(?))`; params.push(`$.${fid}`, JSON.stringify(v)); }
    }
    assertRecord(c, e, next, new Set([...normalized.keys()].map(id => e.fields.find(f => f.id === id)!.key)));
    if (!params.length) return opts.storedOnly ? toRec(c, row) : present(c, [row])[0]!;
    db.prepare(`UPDATE record SET data = ${expr}, updated_at = ? WHERE id = ?`).run(...params, new Date().toISOString(), recordId);
    __testHooks.afterUpdate?.();
    event(c, recordId, 'update', before, after, row.visibility, row.created_by);
    reconcileReminders(db, recordId);
    emit(appId, recordId, { visibilityBefore: row.visibility, visibilityAfter: row.visibility, createdBy: row.created_by });
    return { ...presentOne(c, recordId, opts), ...(recurrence && { recurrence }) };
  });
}

export function setVisibility(db: Database, actor: Actor, appId: string, recordId: string, v: Visibility, opts: WriteOptions = {}): RecordOut {
  if (v !== 'shared' && v !== 'private') throw validation('visibility must be shared or private');
  return runCommitted(db, () => {
    const c = load(db, actor, appId, opts.budget, opts.now);
    const row = visibleRow(c, recordId);
    mayEdit(c, row);
    if (row.created_by !== actor.personId) throw forbidden('Only the creator can change visibility');
    if (v === row.visibility) return opts.storedOnly ? toRec(c, row) : present(c, [row])[0]!;
    if (v === 'private' && !c.spec.entities.find((x) => x.id === row.entity_id)?.allowPrivate) throw validation('This Entity does not allow private Records');
    db.prepare('UPDATE record SET visibility = ?, updated_at = ? WHERE id = ?').run(v, new Date().toISOString(), recordId);
    event(c, recordId, 'visibility', JSON.parse(row.data), JSON.parse(row.data), row.visibility, row.created_by, v);
    reconcileReminders(db, recordId);
    emit(appId, recordId, { visibilityBefore: row.visibility, visibilityAfter: v, createdBy: row.created_by });
    return presentOne(c, recordId, opts);
  });
}

function moveTrash(db: Database, actor: Actor, appId: string, ids: string[], restore: boolean, opts: WriteOptions): RecordOut[] {
  ids = [...new Set(ids)];
  if (ids.length > MAX_BATCH) throw validation(`At most ${MAX_BATCH} Records per call`);
  return runCommitted(db, () => {
    const c = load(db, actor, appId, opts.budget, opts.now);
    const rows = ids.map((id) => { const r = visibleRow(c, id, restore); mayEdit(c, r); return r; });
    if (restore) checkRecordQuota(db, appId, rows.length);
    const now = new Date().toISOString();
    for (const r of rows) {
      db.prepare('UPDATE record SET deleted_at = ? WHERE id = ?').run(restore ? null : now, r.id);
      event(c, r.id, restore ? 'restore' : 'delete', restore ? null : JSON.parse(r.data), restore ? JSON.parse(r.data) : null, r.visibility, r.created_by);
      reconcileReminders(db, r.id);
      emit(appId, r.id, { visibilityBefore: r.visibility, visibilityAfter: r.visibility, createdBy: r.created_by, liveChanged: true });
    }
    return restore ? written(c, rows.map((r) => db.prepare('SELECT * FROM record WHERE id = ?').get(r.id) as Row), opts) : [];
  });
}

export function deleteRecords(db: Database, actor: Actor, appId: string, ids: string[], budget?: EvaluationBudget): void {
  moveTrash(db, actor, appId, ids, false, { budget });
}
export const restoreRecords = (db: Database, actor: Actor, appId: string, ids: string[], opts: WriteOptions = {}): RecordOut[] => moveTrash(db, actor, appId, ids, true, opts);

/** Owner-only permanent delete of explicitly listed Trash Records (web "Empty Trash"); agents never hold record.purge. */
export function purgeTrash(db: Database, actor: Actor, appId: string, ids: string[]): void {
  ids = [...new Set(ids)];
  if (ids.length > MAX_BATCH) throw validation(`At most ${MAX_BATCH} Records per call`);
  runCommitted(db, () => {
    const c = load(db, actor, appId);
    if (!can(actor, 'record.purge', c.role)) throw forbidden('Only the App owner can permanently delete Records');
    for (const id of ids) visibleRow(c, id, true);
    for (const id of ids) { db.prepare('DELETE FROM record_event WHERE record_id = ?').run(id); db.prepare('DELETE FROM record WHERE id = ?').run(id); }
  });
}

export function listTrash(db: Database, actor: Actor, appId: string): RecordOut[] {
  const c = load(db, actor, appId);
  const rows = db.prepare(`SELECT r.* FROM record r WHERE r.app_id = :app AND r.deleted_at IS NOT NULL AND ${visibleSql('r')} ORDER BY r.deleted_at DESC, r.rowid DESC`)
    .all({ app: appId, me: actor.personId, role: c.role }) as Row[];
  return rows.filter((r) => c.spec.entities.some((e) => e.id === r.entity_id)).map((r) => toRec(c, r));
}
