import { normalizeInput, settingDisplayIssue, settingField, toOutput, type Stored, type StoredSetting, type StoredSpec } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { afterCommit, runCommitted } from '../db/tx.ts';
import { observeMutation } from '../observation.ts';
import { BoglyaError, forbidden, notFound, validation } from '../errors.ts';
import { getRole, specOf } from './apps.ts';
import { can, type Actor } from './policy.ts';
import { reconcileAppReminders } from './reminders.ts';

type Data = Record<string, { type: StoredSetting['type']; value?: Stored }>;
type State = { revision: number; data: Data };
export const settingHooks = { onChanged: (_appId: string): void => {} };

function storedState(db: Database, appId: string): State {
  const row = db.prepare('SELECT revision, data FROM app_setting_values WHERE app_id = ?').get(appId) as { revision: number; data: string } | undefined;
  return { revision: row?.revision ?? 0, data: row ? JSON.parse(row.data) as Data : {} };
}

/** Internal read after App authorization. Values are keyed by permanent Setting/option IDs on disk. */
export function readAppSettings(db: Database, appId: string, spec: StoredSpec) {
  const state = storedState(db, appId), values: Record<string, unknown> = {};
  for (const s of spec.settings ?? []) {
    const entry = state.data[s.id];
    // Versions saved before types became immutable may have a value stored under another type.
    if (entry?.type === s.type && entry.value !== undefined) values[s.key] = toOutput(settingField(s), entry.value);
  }
  return { revision: state.revision, values };
}

/** A restore bypasses reconciliation and may reactivate an App Setting absent from the current App Spec. */
export function assertRestorableAppSettings(db: Database, appId: string, current: StoredSpec, target: StoredSpec) {
  if (!target.settings?.length) return;
  const stored = storedState(db, appId).data;
  const currentTypes = new Map(current.settings?.map(s => [s.id, s.type]));
  const issues = target.settings.flatMap((s, i) => {
    const from = currentTypes.get(s.id) ?? stored[s.id]?.type;
    return from && from !== s.type ? [{ path: `/settings/${i}/type`,
      message: `Restoring App Setting "${s.key}" would change its type from ${from} to ${s.type}. Create a distinct App Setting with a new Key instead.` }] : [];
  });
  if (issues.length) throw validation(issues);
}

function access(db: Database, actor: Actor, appId: string, write = false) {
  const role = getRole(db, actor, appId);
  if (!role) throw notFound();
  if (!can(actor, write ? 'settings.write' : 'app.read', role)) throw forbidden('Not allowed to change App Settings');
  const { current_seq: seq } = db.prepare('SELECT current_seq FROM app WHERE id = ?').get(appId) as { current_seq: number };
  return { seq, spec: specOf(db, appId, seq) };
}

function save(db: Database, actor: Actor, appId: string, seq: number, state: State, next: Data, kind: string, before: Record<string, Stored>, after: Record<string, Stored>) {
  if (!Object.keys(before).length && !Object.keys(after).length && JSON.stringify(state.data) === JSON.stringify(next)) return;
  db.prepare(`INSERT INTO app_setting_values(app_id, revision, data) VALUES(?,?,?)
    ON CONFLICT(app_id) DO UPDATE SET revision = excluded.revision, data = excluded.data`).run(appId, state.revision + 1, JSON.stringify(next));
  const { lastInsertRowid } = db.prepare('INSERT INTO app_setting_event(app_id, spec_seq, kind, actor_id, connection_id, client_name, at, before, after) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(appId, seq, kind, actor.personId, actor.via === 'agent' ? actor.connectionId : null, actor.via === 'agent' ? actor.clientName : null, new Date().toISOString(), JSON.stringify(before), JSON.stringify(after));
  observeMutation('app_setting_event', appId, Number(lastInsertRowid));
  afterCommit(() => settingHooks.onChanged(appId));
}

/** A new declaration starts at its default. Removal retains data for restore. */
export function initializeAppSettings(db: Database, actor: Actor, appId: string, seq: number, spec: StoredSpec, previous?: StoredSpec) {
  if (!spec.settings?.length) return;
  const state = storedState(db, appId), next = structuredClone(state.data), before: Record<string, Stored> = {}, after: Record<string, Stored> = {};
  const members = new Set((db.prepare('SELECT person_id FROM app_member WHERE app_id = ?').all(appId) as { person_id: string }[]).map(m => m.person_id));
  for (const s of spec.settings ?? []) {
    if (previous?.settings?.some(old => old.id === s.id)) continue;
    const result = normalizeInput(settingField(s), s.default, { memberIds: members });
    if (!result.ok) throw validation(`App Setting "${s.key}" default: ${result.message}`);
    if (next[s.id]?.value !== undefined) before[s.id] = next[s.id]!.value!;
    next[s.id] = { type: s.type, ...(result.value !== undefined ? { value: result.value } : {}) };
    if (result.value !== undefined) after[s.id] = result.value;
  }
  for (const s of spec.settings ?? []) {
    const entry = next[s.id];
    const issue = settingDisplayIssue(spec, s.key, entry?.type === s.type ? entry.value : undefined);
    if (issue) throw validation(issue);
  }
  save(db, actor, appId, seq, state, next, 'initialize', before, after);
}

/** Patch only named values. Required Settings may be empty; the Runtime asks their editors to fill them. */
export function updateAppSettings(db: Database, actor: Actor, appId: string, input: { values: unknown; baseRevision: number; baseSeq: number }) {
  return runCommitted(db, () => {
    const { seq, spec } = access(db, actor, appId, true), state = storedState(db, appId);
    if (input.baseSeq !== seq || input.baseRevision !== state.revision) throw new BoglyaError('CONFLICT', 'App Settings changed; read them again before saving', { revision: state.revision, currentSeq: seq });
    if (typeof input.values !== 'object' || input.values === null || Array.isArray(input.values)) throw validation('values must be an object keyed by App Setting Key');
    const members = new Set((db.prepare('SELECT person_id FROM app_member WHERE app_id = ?').all(appId) as { person_id: string }[]).map(m => m.person_id));
    const next = structuredClone(state.data), before: Record<string, Stored> = {}, after: Record<string, Stored> = {};
    for (const [key, value] of Object.entries(input.values)) {
      const s = spec.settings?.find(s => s.key === key);
      if (!s) throw validation(`Unknown App Setting "${key}"`);
      const r = normalizeInput(settingField(s), value, { memberIds: members });
      if (!r.ok) throw validation(r.message);
      const displayIssue = settingDisplayIssue(spec, key, r.value);
      if (displayIssue) throw validation(displayIssue);
      const old = next[s.id];
      if (old?.type === s.type && JSON.stringify(old.value) === JSON.stringify(r.value)) continue;
      if (old?.value !== undefined) before[s.id] = old.value;
      next[s.id] = { type: s.type, ...(r.value !== undefined ? { value: r.value } : {}) };
      if (r.value !== undefined) after[s.id] = r.value;
    }
    save(db, actor, appId, seq, state, next, 'update', before, after);
    if (JSON.stringify(next) !== JSON.stringify(state.data)) reconcileAppReminders(db, appId);
    return readAppSettings(db, appId, spec);
  });
}

/** All Settings are shared App data: current members may read their history, including removed declarations. */
export function appSettingsHistory(db: Database, actor: Actor, appId: string) {
  access(db, actor, appId);
  return (db.prepare(`SELECT e.seq, e.spec_seq AS specSeq, e.kind, e.at, e.before, e.after, coalesce(u.name, h.name) AS actorName, coalesce(e.client_name, c.client_name) AS via
    FROM app_setting_event e LEFT JOIN "user" u ON u.id = e.actor_id LEFT JOIN historical_identity h ON h.id = e.actor_id AND h.app_id = e.app_id LEFT JOIN agent_connection c ON c.id = e.connection_id
    WHERE e.app_id = ? ORDER BY e.seq DESC LIMIT 100`).all(appId) as { seq: number; specSeq: number; kind: string; at: string; before: string; after: string; actorName: string | null; via: string | null }[])
    .map(e => ({ ...e, before: JSON.parse(e.before) as Record<string, Stored>, after: JSON.parse(e.after) as Record<string, Stored> }));
}
