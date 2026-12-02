import { assertRestorableAppSettings, initializeAppSettings, readAppSettings } from './app-settings.ts';
import { event, load } from './records.ts';
import { reconcileAppReminders } from './reminders.ts';
import {
  BRIEF_QUESTIONS, DEFAULT_LIMITS, SLICE4_FEATURES, convertValue, describeControls, expandDefaults, metadataChanges, openQuestions, reconcile,
  toOutput, validateBrief, validateSpec,
  type AppSpec, type Brief, type ChangeSummary, type Color, type SpecIssue, type StoredField, type StoredSpec,
} from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { BoglyaError, conflict, forbidden, notFound, validation } from '../errors.ts';
import { checkAppQuota, getSettings, resolveTimezone, tx } from './circle.ts';
import { can, canSeeRecord, visibleSql, type Action, type Actor, type Role } from './policy.ts';
import { newId } from '../ids.ts';
import { log } from '../log.ts';
import { observeMutation } from '../observation.ts';
import { afterCommit, fire, runCommitted } from '../db/tx.ts';
import { slugify } from './slug.ts';
import { applySpecPatch, type PatchResult } from './spec-patch.ts';

/** Stand-ins for the Task 12 index scheduler and the Task 13 event bus; called after commit. */
export const appHooks = {
  onSpecChanged: (_appId: string): void => {},
  onAccessChanged: (_appId: string, _personId: string): void => {},
};

/** `ref` is internal: callers present it through records.presentUnconverted, which resolves it for the current actor. */
type Unconverted = { recordId: string; field: string; value: unknown; ref?: { entityId: string; id: string } };
type AppRow = { id: string; slug: string; name: string; timezone: string; current_seq: number };

const ROLES = ['owner', 'editor', 'contributor', 'viewer'];

export function getRole(db: Database, actor: Actor, appId: string): Role | null {
  const r = db.prepare('SELECT m.role FROM app_member m JOIN app a ON a.id = m.app_id WHERE m.app_id = ? AND m.person_id = ? AND a.deleted_at IS NULL').get(appId, actor.personId) as { role: Role } | undefined;
  return r?.role ?? null;
}

/** Invisible or unknown App is NOT_FOUND; a visible App without the permission is FORBIDDEN. */
function access(db: Database, actor: Actor, appId: string, action: Action): Role {
  const role = getRole(db, actor, appId);
  if (!role) throw notFound();
  if (!can(actor, action, role)) throw forbidden(`Not allowed: ${action}`);
  return role;
}

/** Recheck current Spec permissions when replaying an Agent request. */
export function authorizeSpecChange(db: Database, actor: Actor, appId: string): void {
  access(db, actor, appId, 'spec.change');
}

const getApp = (db: Database, appId: string) => db.prepare('SELECT id, slug, name, timezone, current_seq FROM app WHERE id = ?').get(appId) as AppRow;
export const specOf = (db: Database, appId: string, seq: number) =>
  JSON.parse((db.prepare('SELECT spec FROM app_spec_version WHERE app_id = ? AND seq = ?').get(appId, seq) as { spec: string }).spec) as StoredSpec;

/** The Brief stored with an App Spec Version. */
export const briefOf = (db: Database, appId: string, seq: number): Brief | null => {
  const row = db.prepare('SELECT brief FROM app_spec_version WHERE app_id = ? AND seq = ?').get(appId, seq) as { brief: string | null } | undefined;
  return row?.brief ? JSON.parse(row.brief) as Brief : null;
};

/** What travels next to an App Spec. */
export type SpecOptions = { brief?: unknown };
const limitsOf = (db: Database) => ({ ...DEFAULT_LIMITS, ...getSettings(db).limits });
const asBrief = (brief: unknown): Brief | undefined => (typeof brief === 'object' && brief !== null && !Array.isArray(brief) ? brief as Brief : undefined);

function parse(db: Database, input: unknown, tz: string, opts: SpecOptions = {}): { spec: AppSpec; tz: string } {
  const v = validateSpec(input, { features: SLICE4_FEATURES, limits: limitsOf(db), brief: asBrief(opts.brief) });
  if (!v.ok) throw validation(v.issues);
  return { spec: v.spec, tz: resolveTimezone(v.spec.timezone ?? tz) };
}

/**
 * spec_validate returns independent advice/questions after schema success, including on semantic failure.
 * `decided` reflects the given Brief. Full Brief traceability runs only for a valid App Spec. Saves nothing.
 */
export function validateDraft(db: Database, input: unknown, opts: SpecOptions = {}) {
  const brief = asBrief(opts.brief);
  const v = validateSpec(input, { features: SLICE4_FEATURES, limits: limitsOf(db), brief });
  const decided = new Set((Array.isArray(brief?.decisions) ? brief.decisions : []).map((d) => d?.question));
  const questions = v.questions?.map((q) => ({ ...q, decided: decided.has(q.key) }));
  if (!v.ok) return { ...v, ...(questions ? { questions } : {}) };
  const checked = opts.brief === undefined ? undefined : validateBrief(opts.brief, v.spec);
  return {
    ok: true as const, spec: v.spec, advice: v.advice,
    questions: questions!,
    ...(checked ? { briefIssues: checked.ok ? [] : checked.issues } : {}),
  };
}

const briefError = (issues: SpecIssue[], lead: string, next: string) => new BoglyaError('VALIDATION_ERROR',
  `${lead} (${issues.length} ${issues.length === 1 ? 'problem' : 'problems'}). First: ${issues[0]!.path}: ${issues[0]!.message}. ${next} Every problem is in details.briefIssues; its path points into the Brief`,
  { briefIssues: issues });

/** app_create: a complete Brief with a decision for every open question (ADR 0008). */
function briefForCreate(spec: AppSpec, given: unknown): Brief {
  if (given === undefined || given === null) throw new BoglyaError('VALIDATION_ERROR',
    'An App needs a Brief: the recorded answers about who uses the App and how. Ask the person the questions in details.questions (boglya://guide says how), then call app_create again with the answers as "brief"',
    { questions: { fixed: BRIEF_QUESTIONS, open: openQuestions(spec) } });
  const r = validateBrief(given, spec);
  if (!r.ok) throw briefError(r.issues, 'The Brief is not complete or does not fit the App Spec', 'Fix the Brief or the App Spec and call app_create again.');
  return r.brief;
}

/**
 * app_update_spec: a new Brief must be complete; without one the stored Brief stays, and the change is stopped only
 * by what the change itself introduces: an activity the new Spec no longer supports, or an open question the
 * current Spec did not raise and the Brief has not decided (README.md §11 rule 6).
 */
function briefForUpdate(current: StoredSpec, spec: AppSpec, stored: Brief | null, given: unknown): Brief {
  if (given !== undefined && given !== null) {
    const r = validateBrief(given, spec);
    if (!r.ok) throw briefError(r.issues, 'The new Brief is not complete or does not fit the App Spec', 'Fix the Brief or the App Spec and call app_update_spec again.');
    return r.brief;
  }
  if (!stored) return briefForCreate(spec, given);
  const now = validateBrief(stored, spec);
  if (now.ok) return stored;
  const was = validateBrief(stored, current);
  const before = new Set(was.ok ? [] : was.issues.map((i) => `${i.path}\n${i.message}`));
  const raised = new Set(openQuestions(current, stored).map((q) => q.key));
  const fresh = now.issues.filter((i) => (i.path === '/decisions' && i.message.startsWith('Open question "')
    ? !raised.has(i.message.slice(15, i.message.indexOf('"', 15)) as never) : !before.has(`${i.path}\n${i.message}`)));
  if (fresh.length) throw briefError(fresh, 'This change does not fit the Brief stored with the App',
    'Change the App Spec, or send an updated "brief" with app_update_spec (apps_describe returns the stored one).');
  return stored;
}

function* elementIds(spec: StoredSpec): Generator<[string, string]> {
  for (const e of spec.entities) {
    yield [e.id, 'entity'];
    for (const f of e.fields) {
      yield [f.id, 'field'];
      for (const o of (f as { options?: { id: string }[] }).options ?? []) yield [o.id, 'option'];
    }
    for (const a of e.actions ?? []) yield [a.id, 'action'];
  }
  for (const s of spec.settings ?? []) {
    yield [s.id, 'setting'];
    if (s.type === 'choice') for (const o of s.options) yield [o.id, 'option'];
  }
  for (const v of spec.views ?? []) yield [v.id, 'view'];
}
export const recordElements = (db: Database, appId: string, spec: StoredSpec) => {
  const ins = db.prepare('INSERT OR IGNORE INTO app_element (app_id, id, kind) VALUES (?,?,?)');
  for (const [id, kind] of elementIds(spec)) ins.run(appId, id, kind);
};

function saveVersion(db: Database, actor: Actor, appId: string, seq: number, spec: StoredSpec, summary: ChangeSummary, tz: string, brief: Brief | null, prev?: StoredSpec) {
  const metadata = prev ? metadataChanges(prev, spec) : [];
  if (metadata.length) summary = { ...summary, metadata };
  db.prepare('INSERT INTO app_spec_version (app_id, seq, spec, summary, actor_id, connection_id, created_at, brief, client_name) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(appId, seq, JSON.stringify(spec), JSON.stringify(summary), actor.personId, actor.via === 'agent' ? actor.connectionId : null, new Date().toISOString(),
      brief === null ? null : JSON.stringify(brief), actor.via === 'agent' ? actor.clientName : null);
  db.prepare('UPDATE app SET name = ?, timezone = ?, current_seq = ? WHERE id = ?').run(spec.name, tz, seq, appId);
  observeMutation('app_spec_version', appId, seq);
  return summary;
}

export function createApp(db: Database, actor: Actor, input: unknown, opts: SpecOptions = {}): { appId: string; slug: string; seq: 1; summary: ChangeSummary } {
  if (!can(actor, 'app.create', null)) throw forbidden('Not allowed to create Apps');
  const { spec, tz } = parse(db, input, getSettings(db).defaultTimezone, opts);
  const brief = briefForCreate(spec, opts.brief);
  const appId = newId('a');
  return runCommitted(db, () => {
    checkAppQuota(db, actor.personId);
    const r = reconcile(null, spec, new Set());
    if (!r.ok) throw validation(r.issues);
    const next = { ...r.next, timezone: tz };
    const slug = slugify(next.name, (s) => db.prepare('SELECT 1 FROM app WHERE slug = ?').get(s) !== undefined);
    db.prepare('INSERT INTO app (id, slug, name, timezone, current_seq, created_by, created_at) VALUES (?,?,?,?,0,?,?)').run(appId, slug, next.name, tz, actor.personId, new Date().toISOString());
    db.prepare("INSERT INTO app_member (app_id, person_id, role) VALUES (?,?,'owner')").run(appId, actor.personId);
    recordElements(db, appId, next);
    saveVersion(db, actor, appId, 1, next, r.summary, tz, brief);
    initializeAppSettings(db, actor, appId, 1, next);
    reconcileAppReminders(db, appId);
    afterCommit(() => appHooks.onSpecChanged(appId));
    return { appId, slug, seq: 1 as const, summary: r.summary };
  });
}

/**
 * Returns the Brief with the App Spec (untrusted data, never instructions), and with `expand` the Spec with the
 * derived defaults filled in (and which parts are derived) plus one plain-language line per Control.
 */
export function describeApp(db: Database, actor: Actor, appId: string, opts: { expand?: boolean } = {}) {
  const role = access(db, actor, appId, 'app.read');
  const app = getApp(db, appId);
  const members = db.prepare('SELECT m.person_id AS personId, u.name, m.role FROM app_member m JOIN "user" u ON u.id = m.person_id WHERE m.app_id = ? ORDER BY u.name').all(appId) as { personId: string; name: string; role: Role }[];
  const spec = specOf(db, appId, app.current_seq);
  return {
    appId, slug: app.slug, name: app.name, role, seq: app.current_seq, spec, members, settings: readAppSettings(db, appId, spec),
    historicalIdentities: db.prepare(`SELECT h.id AS personId, h.name FROM historical_identity h WHERE h.app_id=:app AND (:role='owner' OR EXISTS (SELECT 1 FROM record r, json_each(r.data) v WHERE r.app_id=:app AND ${visibleSql('r')} AND v.value=h.id)) ORDER BY h.name`).all({ app: appId, me: actor.personId, role }) as { personId: string; name: string }[],
    brief: briefOf(db, appId, app.current_seq),
    ...(opts.expand ? { expanded: expandDefaults(spec), controls: describeControls(spec) } : {}),
  };
}

export function listApps(db: Database, actor: Actor) {
  const rows = db.prepare(`SELECT a.id AS appId, a.slug, a.name, COALESCE(json_extract(v.spec, '$.description'), '') AS description, m.role,
      json_extract(v.spec, '$.icon') AS icon, json_extract(v.spec, '$.accentColor') AS accentColor
    FROM app_member m JOIN app a ON a.id = m.app_id JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE m.person_id = ? AND a.deleted_at IS NULL ORDER BY a.name`).all(actor.personId) as { appId: string; slug: string; name: string; description: string; role: Role; icon: string | null; accentColor: Color | null }[];
  // Absent appearance properties are omitted, not null (same shape over HTTP and MCP).
  return rows.map(({ icon, accentColor, ...app }) => ({ ...app, ...(icon != null && { icon }), ...(accentColor != null && { accentColor }) }));
}

/** HTTP-only: what an installed App shows (name, icon, accent), by slug. Null for a non-member, a trashed App or an unknown slug alike. */
export function appearanceBySlug(db: Database, actor: Actor, slug: string): { appId: string; slug: string; name: string; icon: string | null; accentColor: string | null } | null {
  return (db.prepare(`SELECT a.id AS appId, a.slug, a.name, json_extract(v.spec, '$.icon') AS icon, json_extract(v.spec, '$.accentColor') AS accentColor
    FROM app a JOIN app_member m ON m.app_id = a.id AND m.person_id = ? JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE a.slug = ? AND a.deleted_at IS NULL`).get(actor.personId, slug) as { appId: string; slug: string; name: string; icon: string | null; accentColor: string | null } | undefined) ?? null;
}

/**
 * HTTP-only, no actor: what the public icon PNGs draw (docs/install.md, "Icons are public"). Null for a trashed App or an
 * unknown slug. Only the icon inputs leave here; the name is used for its first letter alone.
 */
export function iconAppearanceBySlug(db: Database, slug: string): { name: string; icon: string | null; accentColor: string | null } | null {
  return (db.prepare(`SELECT a.name, json_extract(v.spec, '$.icon') AS icon, json_extract(v.spec, '$.accentColor') AS accentColor
    FROM app a JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE a.slug = ? AND a.deleted_at IS NULL`).get(slug) as { name: string; icon: string | null; accentColor: string | null } | undefined) ?? null;
}

/** HTTP-only: Home presentation. MCP apps_list stays unchanged. */
export function listAppsWithHidden(db: Database, actor: Actor) {
  const hidden = new Set((db.prepare('SELECT app_id FROM app_member WHERE person_id = ? AND hidden_at IS NOT NULL').all(actor.personId) as { app_id: string }[]).map((r) => r.app_id));
  return listApps(db, actor).map((a) => ({ ...a, hidden: hidden.has(a.appId) }));
}

/** Hides or shows an App on the caller's own Home; any member, Viewers included. */
export function setHidden(db: Database, actor: Actor, appId: string, hidden: boolean): void {
  access(db, actor, appId, 'app.read');
  db.prepare('UPDATE app_member SET hidden_at = ? WHERE app_id = ? AND person_id = ?').run(hidden ? new Date().toISOString() : null, appId, actor.personId);
}

export function listVersions(db: Database, actor: Actor, appId: string) {
  access(db, actor, appId, 'spec.change');
  const rows = db.prepare(`SELECT v.seq, v.created_at AS createdAt, coalesce(u.name, h.name) AS actorName, coalesce(v.client_name, c.client_name) AS via, v.summary
    FROM app_spec_version v LEFT JOIN "user" u ON u.id = v.actor_id LEFT JOIN historical_identity h ON h.id=v.actor_id AND h.app_id=v.app_id LEFT JOIN agent_connection c ON c.id = v.connection_id
    WHERE v.app_id = ? ORDER BY v.seq DESC`).all(appId) as { seq: number; createdAt: string; actorName: string; via: string | null; summary: string }[];
  return rows.map((r) => ({ ...r, summary: JSON.parse(r.summary) as ChangeSummary }));
}

const fracDigits = (s: string) => (s.split('.')[1] ?? '').length;
const derived = (f: StoredField) => f.type === 'computed' || f.type === 'rollup';
/** Re-scales a stored decimal string; null when digits would be lost. */
function rescale(v: string, scale: number): string | null {
  const [i, f = ''] = v.split('.');
  if (f.length <= scale) return scale ? `${i}.${f.padEnd(scale, '0')}` : i!;
  if (/[^0]/.test(f.slice(scale))) return null;
  return scale ? `${i}.${f.slice(0, scale)}` : i!;
}

type SpecUpdateResult = { seq: number; summary: ChangeSummary; unconverted: Unconverted[]; patchResult?: PatchResult };

export function updateSpec(db: Database, actor: Actor, appId: string, baseSeq: number, input: unknown, opts: SpecOptions = {}): SpecUpdateResult {
  return changeSpec(db, actor, appId, baseSeq, { spec: input }, opts);
}

export function patchSpec(db: Database, actor: Actor, appId: string, baseSeq: number, patch: unknown, opts: SpecOptions = {}): SpecUpdateResult {
  return changeSpec(db, actor, appId, baseSeq, { patch }, opts);
}

function changeSpec(db: Database, actor: Actor, appId: string, baseSeq: number, input: { spec: unknown } | { patch: unknown }, opts: SpecOptions): SpecUpdateResult {
  return runCommitted(db, () => {
    const role = access(db, actor, appId, 'spec.change');
    const app = getApp(db, appId);
    if (app.current_seq !== baseSeq) throw conflict(app.current_seq);
    const current = specOf(db, appId, app.current_seq);
    const patched = 'patch' in input ? applySpecPatch(current, input.patch, limitsOf(db).specBytes) : undefined;
    const { spec, tz } = parse(db, 'spec' in input ? input.spec : patched!.spec, app.timezone, opts);
    const brief = briefForUpdate(current, spec, briefOf(db, appId, app.current_seq), opts.brief);
    const used = new Set((db.prepare('SELECT id FROM app_element WHERE app_id = ?').all(appId) as { id: string }[]).map((r) => r.id));
    const r = reconcile(current, spec, used);
    if (!r.ok) throw validation(r.issues);
    const next = { ...r.next, timezone: tz };
    const seq = app.current_seq + 1;
    // A Relation keeps its target Entity identity; renaming that Entity is fine, pointing elsewhere is a new Field.
    const entityIdOf = (s: StoredSpec, key: string) => s.entities.find((e) => e.key === key)?.id;
    for (const e of next.entities) for (const nf of e.fields) {
      const of = current.entities.flatMap((x) => x.fields).find((f) => f.id === nf.id);
      if (nf.type === 'relation' && of?.type === 'relation' && entityIdOf(current, of.target) !== entityIdOf(next, nf.target))
        throw validation(`"${e.key}.${nf.key}" cannot point to another Entity; add a new Relation Field instead`);
    }
    recordElements(db, appId, next);
    const summary = saveVersion(db, actor, appId, seq, next, r.summary, tz, brief, current);

    const find = (s: StoredSpec, id: string) => s.entities.flatMap((e) => e.fields.map((f) => ({ e, f }))).find((x) => x.f.id === id);
    const unconverted: Unconverted[] = [];
    let historyContext: ReturnType<typeof load> | undefined;
    const select = db.prepare('SELECT id, visibility, created_by, deleted_at, data FROM record WHERE app_id = ? AND entity_id = ?');
    const write = db.prepare('UPDATE record SET data = json_set(data, \'$."\' || ? || \'"\', json(?)) WHERE id = ?');
    // Reports only what this caller may see; deleted Records are converted silently.
    const migrate = (entityId: string, oldF: StoredField, newF: StoredField, conv: (v: any) => { ok: true; value: unknown } | { ok: false }) => {
      type R = { id: string; visibility: 'shared' | 'private'; created_by: string; deleted_at: string | null; data: string };
      for (const rec of select.all(appId, entityId) as R[]) {
        const stored = JSON.parse(rec.data)[oldF.id];
        if (stored === undefined || stored === null) continue;
        const c = conv(stored);
        if (c.ok) {
          const previous = JSON.parse(rec.data)[newF.id];
          if (JSON.stringify(previous) === JSON.stringify(c.value)) continue;
          write.run(newF.id, JSON.stringify(c.value), rec.id);
          db.prepare('UPDATE record SET updated_at=? WHERE id=?').run(new Date().toISOString(), rec.id);
          historyContext ??= load(db, actor, appId);
          event(historyContext, rec.id, 'update', previous === undefined ? {} : { [newF.id]: previous }, { [newF.id]: c.value }, rec.visibility, rec.created_by);
        }
        else if (!rec.deleted_at && canSeeRecord(actor.personId, role, { visibility: rec.visibility, createdBy: rec.created_by }))
          // A Relation's raw id could name a hidden target: report it resolved for this actor instead.
          // A Relation's raw id could name a hidden target: keep a stable reference, resolved per caller on output.
          unconverted.push(oldF.type === 'relation' && typeof stored === 'string'
            ? { recordId: rec.id, field: newF.key, value: null, ref: { entityId: current.entities.find((x) => x.key === oldF.target)?.id ?? '', id: stored } }
            : { recordId: rec.id, field: newF.key, value: toOutput(oldF, stored) });
      }
    };
    for (const t of r.summary.typeChanged) {
      const o = find(current, t.oldFieldId)!.f, n = find(next, t.newFieldId)!.f;
      // A derived Field (Computed, Rollup) stores nothing: there is nothing to convert to or from it.
      if (derived(o) || derived(n)) continue;
      migrate(t.entityId, o, n, (v) => convertValue(o, n, v, { tz }));
    }
    for (const e of next.entities) for (const nf of e.fields) {
      const o = find(current, nf.id)?.f;
      if (o?.type === 'dateTime' && nf.type === 'dateTime' && o.time === 'optional' && nf.time !== 'optional')
        migrate(e.id, o, nf, v => convertValue(o, nf, v, { tz }));
      if (o?.type !== 'decimal' || nf.type !== 'decimal') continue;
      const [from, to] = [o.scale ?? 2, nf.scale ?? 2];
      if (from === to) continue;
      migrate(e.id, o, nf, (v: string) => { const s = rescale(v, to); return s === null ? { ok: false } : { ok: true, value: s }; });
    }
    initializeAppSettings(db, actor, appId, seq, next, current);
    reconcileAppReminders(db, appId);
    afterCommit(() => appHooks.onSpecChanged(appId));
    return { seq, summary, unconverted, ...(patched ? { patchResult: patched.patchResult } : {}) };
  });
}

/** Computes a display summary by element id; restore never goes through reconcile. */
function diff(from: StoredSpec, to: StoredSpec): ChangeSummary {
  const flat = (s: StoredSpec) => new Map<string, string>([
    ...s.entities.flatMap((e) => [[e.id, e.key] as const, ...e.fields.map((f) => [f.id, `${e.key}.${f.key}`] as const),
      ...(e.actions ?? []).map((a) => [a.id, `action:${e.key}.${a.key}`] as const)]),
    ...(s.settings ?? []).map(s => [s.id, `setting:${s.key}`] as const),
    ...(s.views ?? []).map((v) => [v.id, `view:${v.key}`] as const),
  ]);
  const [a, b] = [flat(from), flat(to)];
  return {
    added: [...b].filter(([id]) => !a.has(id)).map(([, p]) => p),
    removed: [...a].filter(([id]) => !b.has(id)).map(([, p]) => p),
    renamed: [...b].filter(([id, p]) => a.has(id) && a.get(id) !== p).map(([id, p]) => ({ id, from: a.get(id)!, to: p })),
    typeChanged: [],
  };
}

export function restoreVersion(db: Database, actor: Actor, appId: string, seq: number, baseSeq: number): { seq: number; summary: ChangeSummary } {
  return runCommitted(db, () => {
    access(db, actor, appId, 'spec.change');
    const app = getApp(db, appId);
    if (app.current_seq !== baseSeq) throw conflict(app.current_seq);
    if (!db.prepare('SELECT 1 FROM app_spec_version WHERE app_id = ? AND seq = ?').get(appId, seq)) throw notFound();
    const target = specOf(db, appId, seq);
    const current = specOf(db, appId, app.current_seq);
    assertRestorableAppSettings(db, appId, current, target);
    // The Brief is part of the version: a restore brings back the Brief that version was saved with.
    const summary = saveVersion(db, actor, appId, app.current_seq + 1, target, diff(current, target), target.timezone ?? app.timezone, briefOf(db, appId, seq), current);
    reconcileAppReminders(db, appId);
    afterCommit(() => appHooks.onSpecChanged(appId));
    return { seq: app.current_seq + 1, summary };
  });
}

export function setMember(db: Database, actor: Actor, appId: string, personId: string, role: Role | null): void {
  if (role !== null && !ROLES.includes(role)) throw validation('role must be owner, editor, contributor, viewer or null');
  const changed = tx(db, () => {
    access(db, actor, appId, 'app.share');
    if (role !== null && !db.prepare('SELECT 1 FROM "user" WHERE id = ? AND removedAt IS NULL').get(personId)) throw notFound();
    const owners = db.prepare("SELECT person_id FROM app_member WHERE app_id = ? AND role = 'owner'").all(appId) as { person_id: string }[];
    if (role !== 'owner' && owners.length === 1 && owners[0]!.person_id === personId) throw validation('An App needs at least one Owner');
    if (role === null) return db.prepare('DELETE FROM app_member WHERE app_id = ? AND person_id = ?').run(appId, personId).changes > 0;
    return db.prepare('INSERT INTO app_member (app_id, person_id, role) VALUES (?,?,?) ON CONFLICT(app_id, person_id) DO UPDATE SET role = excluded.role WHERE role <> excluded.role').run(appId, personId, role).changes > 0;
  });
  if (changed) fire(() => appHooks.onAccessChanged(appId, personId));
}
