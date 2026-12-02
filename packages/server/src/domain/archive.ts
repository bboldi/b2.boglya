import * as z from 'zod/v4';
import { normalizeInput, normalizeRecurrence, type RecurrenceRule, settingField, toOutput, type Stored, type StoredEntity, type StoredField, type StoredSpec } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { afterCommit, runCommitted } from '../db/tx.ts';
import { BoglyaError, forbidden, notFound, validation } from '../errors.ts';
import { newId } from '../ids.ts';
import { appHooks, createApp, getRole, recordElements, validateDraft } from './apps.ts';
import { checkRecordQuota, resolveTimezone } from './circle.ts';
import { personName } from './history.ts';
import { can, type Actor } from './policy.ts';
import { reconcileAppReminders } from './reminders.ts';
import { mapSpecReferences } from './archiveReferences.ts';

// An uncompressed JSON archive has no paths to extract and no expansion beyond its byte limit.
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const id = z.string().min(1).max(200), instant = z.iso.datetime({ offset: true });
const recurrenceValue = z.custom<RecurrenceRule>(value => normalizeRecurrence(value).ok).transform(value => {
  const rule = normalizeRecurrence(value);
  return rule.ok ? rule.value : value;
});
const values = z.record(z.string().regex(/^f_[a-z0-9]{6,16}$/), z.union([z.string().max(10000), z.number().finite(), z.boolean(), z.array(z.string().max(200)).max(100), recurrenceValue]));
const visibility = z.enum(['private', 'shared']), role = z.enum(['owner', 'editor', 'contributor', 'viewer']);
const archiveSchema = z.strictObject({
  boglyaArchive: z.literal(1), exportedAt: instant,
  app: z.strictObject({ name: z.string().min(1).max(200), timezone: z.string().max(100), current_seq: z.number().int().positive() }),
  people: z.array(z.strictObject({ id, name: z.string().min(1).max(1000) })).max(10000),
  members: z.array(z.strictObject({ personId: id, role })).max(10000),
  versions: z.array(z.strictObject({ seq: z.number().int().positive(), spec: z.record(z.string(), z.unknown()), brief: z.unknown(), summary: z.unknown(), actor_id: id, client_name: z.string().max(1000).nullable(), created_at: instant })).min(1).max(500),
  records: z.array(z.strictObject({ id: z.string().regex(/^r_[a-z0-9]{16}$/), entity_id: z.string().regex(/^e_[a-z0-9]{6,16}$/), visibility,
    created_by: id, created_at: instant, updated_at: instant, deleted_at: instant.nullable(), data: values })).max(50000),
  history: z.array(z.strictObject({ seq: z.number().int().positive(), record_id: id, kind: z.enum(['create', 'update', 'delete', 'restore', 'visibility']),
    actor_id: id, connection_id: id.nullable(), client_name: z.string().max(1000).nullable(), at: instant,
    before: values.nullable(), after: values.nullable(), visibility_then: visibility.nullable(), visibility_after: visibility.nullable(), creator: id.nullable(),
    spec_seq: z.number().int().positive().nullable(), action_id: id.nullable(), action_key: id.nullable(), run_id: id.nullable() })).max(200000),
  // App Setting values and their history (ADR 0009). Absent in archives made before App Settings.
  settings: z.strictObject({ revision: z.number().int().min(0), data: z.record(z.string().regex(/^s_[a-z0-9]{6,16}$/), z.strictObject({ type: z.string(), value: z.unknown().optional() })) }).optional(),
  settingHistory: z.array(z.strictObject({ seq: z.number().int().positive(), spec_seq: z.number().int().positive(), kind: z.enum(['initialize', 'update', 'reset']),
    actor_id: id, connection_id: id.nullable(), client_name: z.string().max(1000).nullable(), at: instant,
    before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) })).max(200000).optional(),
});
type Archive = z.infer<typeof archiveSchema>;

const webOnly = (actor: Actor) => { if (actor.via !== 'web') throw forbidden('App export and import happen only in the web app'); };
function fieldVersions(archive: Archive) {
  const entities = new Map<string, StoredEntity[]>();
  for (const v of archive.versions) for (const e of (v.spec as unknown as StoredSpec).entities) entities.set(e.id, [...entities.get(e.id) ?? [], e]);
  return entities;
}

/** Person-typed App Setting values (current and in history) reference people like person Fields do. */
function settingPeople(versions: Archive['versions'], data: Record<string, { type: string; value?: unknown }>, history: { before: Record<string, unknown>; after: Record<string, unknown> }[]) {
  const personSettings = new Set(versions.flatMap(v => ((v.spec as unknown as StoredSpec).settings ?? []).filter(s => s.type === 'person').map(s => s.id)));
  const ids = Object.entries(data).filter(([id, e]) => personSettings.has(id) && e.type === 'person' && typeof e.value === 'string').map(([, e]) => e.value as string);
  for (const e of history) for (const side of [e.before, e.after]) for (const [id, value] of Object.entries(side)) if (personSettings.has(id) && typeof value === 'string') ids.push(value);
  return ids;
}

export function exportApp(db: Database, actor: Actor, appId: string): string {
  webOnly(actor);
  return runCommitted(db, () => {
    const role = getRole(db, actor, appId);
    if (!role) throw notFound();
    if (role !== 'owner') throw forbidden('Only an Owner can export an App');
    const app = db.prepare('SELECT name, timezone, current_seq FROM app WHERE id=?').get(appId) as Archive['app'];
    // Bound counts before loading JSON values into memory.
    for (const [table, max] of [['record', 50000], ['record_event', 200000], ['app_spec_version', 500]] as const)
      if ((db.prepare(`SELECT count(*) AS n FROM ${table} WHERE app_id=?`).get(appId) as { n: number }).n > max) throw validation(`App archive exceeds the ${table} limit (${max})`);
    const bytes = db.prepare(`SELECT
      (SELECT coalesce(sum(length(CAST(data AS BLOB))),0) FROM record WHERE app_id=:app) +
      (SELECT coalesce(sum(coalesce(length(CAST(before AS BLOB)),0)+coalesce(length(CAST(after AS BLOB)),0)),0) FROM record_event WHERE app_id=:app) +
      (SELECT coalesce(sum(length(CAST(spec AS BLOB))+coalesce(length(CAST(brief AS BLOB)),0)),0) FROM app_spec_version WHERE app_id=:app) AS n`).get({ app: appId }) as { n: number };
    if (bytes.n > MAX_ARCHIVE_BYTES) throw validation('App archive exceeds 20 MiB');
    const versions = (db.prepare(`SELECT v.seq, v.spec, v.brief, v.summary, v.actor_id, coalesce(v.client_name, c.client_name) AS client_name, v.created_at
      FROM app_spec_version v LEFT JOIN agent_connection c ON c.id=v.connection_id WHERE v.app_id=? ORDER BY v.seq`).all(appId) as { seq: number; spec: string; brief: string | null; summary: string | null; actor_id: string; client_name: string | null; created_at: string }[])
      .map(v => ({ ...v, spec: JSON.parse(v.spec), brief: v.brief ? JSON.parse(v.brief) : null, summary: v.summary ? JSON.parse(v.summary) : null }));
    const records = (db.prepare('SELECT id, entity_id, visibility, created_by, created_at, updated_at, deleted_at, data FROM record WHERE app_id=? ORDER BY rowid').all(appId) as (Omit<Archive['records'][number], 'data'> & { data: string })[]).map(r => ({ ...r, data: JSON.parse(r.data) }));
    const history = (db.prepare(`SELECT e.*, coalesce(e.client_name, c.client_name) AS client_name FROM record_event e
      LEFT JOIN agent_connection c ON c.id=e.connection_id WHERE e.app_id=? ORDER BY e.seq`).all(appId) as ({ app_id: string; before: string | null; after: string | null } & Omit<Archive['history'][number], 'before' | 'after'>)[])
      .map(({ app_id: _app, before, after, ...e }) => ({ ...e, before: before ? JSON.parse(before) : null, after: after ? JSON.parse(after) : null }));
    const members = db.prepare('SELECT person_id AS personId, role FROM app_member WHERE app_id=?').all(appId) as Archive['members'];
    const settingRow = db.prepare('SELECT revision, data FROM app_setting_values WHERE app_id=?').get(appId) as { revision: number; data: string } | undefined;
    const settings = settingRow ? { revision: settingRow.revision, data: JSON.parse(settingRow.data) as NonNullable<Archive['settings']>['data'] } : undefined;
    const settingHistory = (db.prepare(`SELECT e.seq, e.spec_seq, e.kind, e.actor_id, e.connection_id, coalesce(e.client_name, c.client_name) AS client_name, e.at, e.before, e.after FROM app_setting_event e
      LEFT JOIN agent_connection c ON c.id=e.connection_id WHERE e.app_id=? ORDER BY e.seq`).all(appId) as (Omit<NonNullable<Archive['settingHistory']>[number], 'before' | 'after'> & { before: string; after: string })[])
      .map(e => ({ ...e, before: JSON.parse(e.before), after: JSON.parse(e.after) }));
    const people = new Set([...settingHistory.map(e => e.actor_id), ...settingPeople(versions as unknown as Archive['versions'], settings?.data ?? {}, settingHistory), ...members.map(m => m.personId), ...versions.map(v => v.actor_id), ...records.map(r => r.created_by), ...history.flatMap(e => [e.actor_id, ...(e.creator ? [e.creator] : [])])]);
    const entities = fieldVersions({ versions } as Archive);
    for (const v of versions) mapSpecReferences(v.spec as StoredSpec, (type, id) => { if (type === 'person') people.add(id); return id; });
    const personFields = new Map([...entities].map(([id, versions]) => [id, new Set(versions.flatMap(e => e.fields.filter(f => f.type === 'person').map(f => f.id)))]));
    const collect = (entityId: string, data: Record<string, Stored>) => {
      for (const id of personFields.get(entityId) ?? []) if (typeof data[id] === 'string') people.add(data[id] as string);
    };
    for (const r of records) collect(r.entity_id, r.data);
    const byId = new Map(records.map(r => [r.id, r]));
    for (const e of history) { const r = byId.get(e.record_id); if (r) { collect(r.entity_id, e.before ?? {}); collect(r.entity_id, e.after ?? {}); } }
    if (people.size > 10000 || members.length > 10000) throw validation('App archive exceeds 10000 person references');
    const output = JSON.stringify({ boglyaArchive: 1, exportedAt: new Date().toISOString(), app, versions, records, history, members, ...(settings ? { settings } : {}), settingHistory,
      people: [...people].map(id => ({ id, name: personName(db, appId, id) })) });
    if (Buffer.byteLength(output) > MAX_ARCHIVE_BYTES) throw validation('App archive exceeds 20 MiB');
    return output;
  });
}

export function validateArchive(db: Database, text: string): Archive {
  if (Buffer.byteLength(text) > MAX_ARCHIVE_BYTES) throw validation('App archive exceeds 20 MiB');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw validation('Malformed App archive JSON'); }
  const pending: [unknown, number][] = [[raw, 0]]; let nodes = 0;
  while (pending.length) {
    const [value, depth] = pending.pop()!;
    if (++nodes > 1000000 || depth > 40) throw validation('App archive exceeds its nesting or value limit');
    if (value && typeof value === 'object') for (const child of Object.values(value)) pending.push([child, depth + 1]);
  }
  const parsed = archiveSchema.safeParse(raw);
  if (!parsed.success) throw validation(`Invalid App archive: ${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message}`);
  const a = parsed.data;
  resolveTimezone(a.app.timezone);
  const unique = (ids: (string | number)[], name: string) => { if (new Set(ids).size !== ids.length) throw validation(`Duplicate ${name} in App archive`); };
  unique(a.people.map(p => p.id), 'person'); unique(a.records.map(r => r.id), 'Record'); unique(a.history.map(e => e.seq), 'History event'); unique(a.versions.map(v => v.seq), 'App Spec Version'); unique(a.members.map(m => m.personId), 'member');
  if (!a.versions.some(v => v.seq === a.app.current_seq)) throw validation('Missing current App Spec Version');
  if (a.app.current_seq !== Math.max(...a.versions.map(v => v.seq))) throw validation('Current App Spec Version must be the latest version');
  const people = new Set(a.people.map(p => p.id));
  const person = (id: string) => { if (!people.has(id)) throw validation('Unknown person reference in App archive'); };
  const elementKinds = new Map<string, string>();
  for (const v of a.versions) {
    const valid = validateDraft(db, v.spec, { brief: v.brief });
    if (!valid.ok) throw new BoglyaError('VALIDATION_ERROR', `App Spec Version ${v.seq} does not validate`, { issues: valid.issues });
    if (valid.briefIssues?.length) throw validation(`App Spec Version ${v.seq} does not validate`);
    const spec = v.spec as unknown as StoredSpec;
    mapSpecReferences(spec, (type, id) => { if (type === 'person') person(id); return id; });
    const element = (id: string, kind: string, context = kind) => {
      if (typeof id !== 'string' || !id.startsWith(`${kind}_`) || elementKinds.has(id) && elementKinds.get(id) !== context) throw validation('Invalid stable element identity in App archive');
      elementKinds.set(id, context);
    };
    for (const e of spec.entities) {
      element(e.id, 'e');
      for (const f of e.fields) { element(f.id, 'f', `${e.id}:${f.type}`); if ('options' in f) for (const o of f.options) element(o.id, 'o', `${e.id}:option`); }
      for (const action of e.actions ?? []) element(action.id, 'a', `${e.id}:action`);
    }
    for (const view of spec.views ?? []) element(view.id, 'v');
    person(v.actor_id);
  }
  const entities = fieldVersions(a), records = new Map(a.records.map(r => [r.id, r]));
  const fields = new Map<string, { entityId: string; definitions: StoredField[] }>();
  for (const [entityId, versions] of entities) for (const e of versions) for (const f of e.fields) {
    const entry = fields.get(f.id) ?? { entityId, definitions: [] }; entry.definitions.push(f); fields.set(f.id, entry);
  }
  const checkValues = (entityId: string, data: Record<string, Stored>) => {
    const versions = entities.get(entityId);
    if (!versions) throw validation('Unknown Entity in App archive');
    for (const [id, value] of Object.entries(data)) {
      const field = fields.get(id);
      if (!field || field.entityId !== entityId || !field.definitions.some(f => {
        if (f.type === 'person') person(String(value));
        if (f.type === 'relation' && records.has(String(value))) {
          const targets = a.versions.flatMap(v => (v.spec as unknown as StoredSpec).entities.filter(e => e.key === f.target));
          if (!targets.some(t => t.id === records.get(String(value))!.entity_id)) return false;
        }
        const n = normalizeInput(f, toOutput(f, value), { memberIds: people });
        return n.ok && n.value !== undefined;
      })) throw validation(`Invalid stored value for Field ${id} in App archive`);
    }
  };
  for (const r of a.records) {
    person(r.created_by); checkValues(r.entity_id, r.data);
    const versions = entities.get(r.entity_id)!;
    const required = new Set(versions.flatMap(e => e.fields.filter(f => f.required).map(f => f.id)));
    for (const id of required) if (versions.every(e => e.fields.some(f => f.id === id && f.required)) && !Object.hasOwn(r.data, id)) throw validation(`Missing required Field ${id} in App archive`);
  }
  for (const e of a.history) {
    const r = records.get(e.record_id); if (!r) throw validation('History references a missing Record');
    if (e.creator !== r.created_by || e.visibility_then === null) throw validation('Invalid History visibility or creator');
    if (e.spec_seq !== null && !a.versions.some(v => v.seq === e.spec_seq)) throw validation('History references a missing App Spec Version');
    if (e.action_id && !entities.get(r.entity_id)?.some(entity => entity.actions?.some(action => action.id === e.action_id))) throw validation('History references a missing Action');
    person(e.actor_id); checkValues(r.entity_id, e.before ?? {}); checkValues(r.entity_id, e.after ?? {});
  }
  for (const m of a.members) person(m.personId);
  const declared = new Map(a.versions.flatMap(v => ((v.spec as unknown as StoredSpec).settings ?? []).map(s => [s.id, s] as const)));
  const checkSetting = (id: string, value: unknown, type?: string) => {
    const s = declared.get(id);
    if (!s || (type !== undefined && type !== s.type)) throw validation(`Unknown App Setting ${id} in App archive`);
    if (value === undefined) return;
    if (s.type === 'person') person(String(value));
    const n = normalizeInput(settingField(s), toOutput(settingField(s), value as Stored), { memberIds: people });
    if (!n.ok) throw validation(`Invalid stored value for App Setting ${id} in App archive`);
  };
  for (const [id, e] of Object.entries(a.settings?.data ?? {})) checkSetting(id, e.value, e.type);
  for (const e of a.settingHistory ?? []) {
    person(e.actor_id);
    if (!a.versions.some(v => v.seq === e.spec_seq)) throw validation('App Setting history references a missing App Spec Version');
    for (const side of [e.before, e.after]) for (const [id, value] of Object.entries(side)) checkSetting(id, value);
  }
  return a;
}

/** All people become non-login identities. Explicit mappings affect Assignee values only, never authorship. */
export function importApp(db: Database, actor: Actor, text: string, assignees: Record<string, string> = {}) {
  webOnly(actor);
  if (!can(actor, 'app.create', null)) throw forbidden('Only a Builder can import an App');
  const a = validateArchive(db, text);
  const identities = new Map(a.people.map(p => [p.id, `historical_${newId('i')}`]));
  for (const [source, target] of Object.entries(assignees)) if (!identities.has(source) || !db.prepare('SELECT 1 FROM "user" WHERE id=? AND removedAt IS NULL').get(target)) throw validation('Assignee mapping must name an archive person and a Circle member');
  const entities = fieldVersions(a), recordIds = new Map(a.records.map(r => [r.id, newId('r')]));
  const fields = new Map([...entities.values()].flatMap(versions => versions.flatMap(e => e.fields.map(f => [f.id, f.type] as const))));
  const recordId = (id: string) => { if (!recordIds.has(id)) recordIds.set(id, newId('r')); return recordIds.get(id)!; };
  const remap = (data: Record<string, Stored>) => Object.fromEntries(Object.entries(data).map(([id, value]) => {
    return [id, fields.get(id) === 'relation' ? recordId(String(value)) : fields.get(id) === 'person' ? identities.get(String(value))! : value];
  }));
  const versions = a.versions.map(v => ({ ...v, spec: mapSpecReferences(v.spec as unknown as StoredSpec, (type, id) => type === 'person' ? identities.get(id)! : recordId(id)) }));
  return runCommitted(db, () => {
    const current = versions.find(v => v.seq === a.app.current_seq)!;
    // createApp enforces the Builder quota, Brief and ordinary App validation before anything activates.
    const stripId = <T extends { id: string }>({ id: _id, ...rest }: T) => rest;
    const submission = { ...current.spec, entities: current.spec.entities.map(e => ({ ...stripId(e),
      fields: e.fields.map(f => ({ ...stripId(f), ...('options' in f ? { options: f.options.map(stripId) } : {}) })),
      ...(e.actions ? { actions: e.actions.map(stripId) } : {}) })),
      ...(current.spec.views ? { views: current.spec.views.map(stripId) } : {}),
      ...(current.spec.settings ? { settings: current.spec.settings.map(s => ({ ...stripId(s), ...('options' in s ? { options: s.options.map(stripId) } : {}) })) } : {}) };
    const created = createApp(db, actor, submission, { brief: current.brief });
    const { appId } = created;
    checkRecordQuota(db, appId, a.records.filter(r => !r.deleted_at).length);
    for (const p of a.people) db.prepare('INSERT INTO historical_identity(id, app_id, name) VALUES (?,?,?)').run(identities.get(p.id)!, appId, p.name);
    db.prepare('DELETE FROM app_element WHERE app_id=?').run(appId);
    db.prepare('DELETE FROM app_spec_version WHERE app_id=?').run(appId);
    for (const v of versions) {
      db.prepare('INSERT INTO app_spec_version(app_id,seq,spec,brief,summary,actor_id,created_at,client_name) VALUES (?,?,?,?,?,?,?,?)')
        .run(appId, v.seq, JSON.stringify(v.spec), JSON.stringify(v.brief), JSON.stringify(v.summary), identities.get(v.actor_id)!, v.created_at, v.client_name);
      recordElements(db, appId, v.spec as unknown as StoredSpec);
    }
    db.prepare('UPDATE app SET current_seq=?, name=?, timezone=? WHERE id=?').run(a.app.current_seq, current.spec.name, a.app.timezone, appId);
    for (const r of a.records) {
      const data = remap(r.data);
      const activeEntity = (current.spec as unknown as StoredSpec).entities.find(e => e.id === r.entity_id);
      const assignee = activeEntity?.fields.find(f => f.key === activeEntity.assigneeField);
      if (assignee && typeof r.data[assignee.id] === 'string' && Object.hasOwn(assignees, String(r.data[assignee.id]))) data[assignee.id] = assignees[String(r.data[assignee.id])]!;
      db.prepare('INSERT INTO record(id,app_id,entity_id,visibility,created_by,created_at,updated_at,deleted_at,data) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(recordId(r.id), appId, r.entity_id, r.visibility, identities.get(r.created_by)!, r.created_at, r.updated_at, r.deleted_at, JSON.stringify(data));
    }
    const connections = new Map<string, string>(), runs = new Map<string, string>();
    for (const e of [...a.history].sort((x, y) => x.seq - y.seq)) {
      if (e.connection_id && !connections.has(e.connection_id)) connections.set(e.connection_id, `historical_${newId('c')}`);
      if (e.run_id && !runs.has(e.run_id)) runs.set(e.run_id, newId('u'));
      db.prepare(`INSERT INTO record_event(app_id,record_id,kind,actor_id,connection_id,client_name,at,before,after,visibility_then,visibility_after,creator,spec_seq,action_id,action_key,run_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(appId, recordId(e.record_id), e.kind, identities.get(e.actor_id)!, e.connection_id ? connections.get(e.connection_id)! : null,
          e.client_name, e.at, e.before ? JSON.stringify(remap(e.before)) : null, e.after ? JSON.stringify(remap(e.after)) : null,
          e.visibility_then, e.visibility_after, identities.get(e.creator!)!, e.spec_seq, e.action_id, e.action_key, e.run_id ? runs.get(e.run_id)! : null);
    }
    // createApp initialized the Settings under fresh ids; the archive's values and history replace that.
    db.prepare('DELETE FROM app_setting_values WHERE app_id=?').run(appId);
    db.prepare('DELETE FROM app_setting_event WHERE app_id=?').run(appId);
    const settingId = (side: Record<string, unknown>) => Object.fromEntries(Object.entries(side).map(([id, value]) => [id, declaredType(id) === 'person' ? identities.get(String(value))! : value]));
    const declaredType = (id: string) => versions.flatMap(v => (v.spec as unknown as StoredSpec).settings ?? []).find(s => s.id === id)?.type;
    if (a.settings) db.prepare('INSERT INTO app_setting_values(app_id, revision, data) VALUES (?,?,?)').run(appId, a.settings.revision,
      JSON.stringify(Object.fromEntries(Object.entries(a.settings.data).map(([id, e]) => [id, e.value !== undefined && e.type === 'person' ? { ...e, value: identities.get(String(e.value))! } : e]))));
    for (const e of a.settingHistory ?? []) {
      if (e.connection_id && !connections.has(e.connection_id)) connections.set(e.connection_id, `historical_${newId('c')}`);
      db.prepare('INSERT INTO app_setting_event(app_id, spec_seq, kind, actor_id, connection_id, client_name, at, before, after) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(appId, e.spec_seq, e.kind, identities.get(e.actor_id)!, e.connection_id ? connections.get(e.connection_id)! : null, e.client_name, e.at, JSON.stringify(settingId(e.before)), JSON.stringify(settingId(e.after)));
    }
    reconcileAppReminders(db, appId);
    afterCommit(() => appHooks.onSpecChanged(appId));
    return { appId, slug: created.slug };
  });
}
