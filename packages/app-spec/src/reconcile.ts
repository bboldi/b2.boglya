import { duplicateElementIdIssues, newElementId } from "./ids.ts";
import type { SpecIssue } from "./issues.ts";
import type { AppSetting, AppSpec, FieldType, StoredSpec } from "./types.ts";

export interface TypeChange { entityId: string; oldFieldId: string; newFieldId: string; from: FieldType; to: FieldType }
/**
 * Paths: `entity`, `entity.field`, `entity.field.option`, `view:key` and `action:entity.key`.
 * Blocks and View Variables have no ids and are not tracked: a change to them is a change to their View.
 */
export interface ChangeSummary {
  added: string[];
  removed: string[];
  renamed: { id: string; from: string; to: string }[];
  typeChanged: TypeChange[];
  /** Only present on historical summaries saved before App Setting types became immutable. */
  settingTypeChanged?: { id: string; key: string; from: AppSetting["type"]; to: AppSetting["type"] }[];
  /** Changed top-level App properties (METADATA_KEYS). Absent in summaries stored before it existed. */
  metadata?: string[];
}
export type ReconcileResult =
  | { ok: true; next: StoredSpec; summary: ChangeSummary }
  | { ok: false; issues: SpecIssue[] };

export const METADATA_KEYS = ["name", "description", "icon", "accentColor", "timezone", "reminderTime", "theme", "navigation"] as const;
/** Top-level App properties that differ between two Specs; missing and undefined compare equal, `theme` by content. */
export const metadataChanges = (from: Partial<Record<string, unknown>> | null, to: Partial<Record<string, unknown>>): string[] =>
  from ? METADATA_KEYS.filter((k) => JSON.stringify(from[k] ?? null) !== JSON.stringify(to[k] ?? null)) : [];

type Kind = "e" | "f" | "o" | "v" | "a" | "s";
// Loose structural shape: all element kinds share id/key.
type El = { id?: string; key: string; [k: string]: any };
type Cur = El & { id: string };

/**
 * Matches a submission against the current stored version and assigns ids to Entities, Fields, options, Views and
 * Actions (README.md §2): by id, else by Key among active siblings, else new. Actions are matched within their
 * Entity. A changed Field type creates a new Field. Does not mutate its inputs.
 */
export function reconcile(current: StoredSpec | null, submitted: AppSpec, everUsedIds: ReadonlySet<string>): ReconcileResult {
  const issues = duplicateElementIdIssues(submitted);
  if (issues.length) return { ok: false, issues };
  const summary: ChangeSummary = { added: [], removed: [], renamed: [], typeChanged: [] };
  const taken = new Set(everUsedIds);
  const fresh = (kind: Kind) => {
    let id: string;
    do id = newElementId(kind); while (taken.has(id));
    taken.add(id);
    return id;
  };

  // Pairs each submitted sibling with its current element: by id, else by key among active siblings.
  const match = (kind: Kind, cur: Cur[], sub: El[], ptr: string): (Cur | undefined)[] => {
    const claimed = new Set<string>();
    const found: (Cur | undefined)[] = sub.map(() => undefined);
    // Pass 1: ids claim first, so a renamed element frees its old key for a new sibling.
    sub.forEach((s, i) => {
      if (s.id === undefined) return;
      const at = `${ptr}/${i}`;
      const m = cur.find((c) => c.id === s.id);
      if (!m) {
        const why = !s.id.startsWith(`${kind}_`) ? "has the wrong kind of id for this element"
          : everUsedIds.has(s.id) ? "uses an id that is not active here; ids are never reused"
          : "has an unknown id";
        issues.push({ path: at, message: `Element "${s.key}" ${why} (${s.id}).` });
      } else { claimed.add(m.id); found[i] = m; }
    });
    // Pass 2: id-less elements match by key among current elements no id claimed.
    sub.forEach((s, i) => {
      if (s.id !== undefined) return;
      const m = cur.find((c) => c.key === s.key && !claimed.has(c.id));
      if (m) { claimed.add(m.id); found[i] = m; }
    });
    return found;
  };

  const sweep = (cur: Cur[], matched: (Cur | undefined)[], path: (c: Cur) => string) => {
    for (const c of cur) if (!matched.includes(c)) summary.removed.push(path(c));
  };

  const options = (cur: Cur[], sub: El[], ptr: string, oldP: string, newP: string, report: boolean): El[] => {
    const m = match("o", cur, sub, ptr);
    if (report) sweep(cur, m, (c) => `${oldP}.${c.key}`);
    return sub.map((s, i) => {
      const c = m[i];
      if (report) note(c, s, c ? `${oldP}.${c.key}` : "", `${newP}.${s.key}`);
      return { ...s, id: c?.id ?? fresh("o") };
    });
  };

  const note = (c: Cur | undefined, s: El, from: string, to: string) => {
    if (!c) summary.added.push(to);
    else if (c.key !== s.key) summary.renamed.push({ id: c.id, from, to });
  };

  const curEntities = (current?.entities ?? []) as unknown as Cur[];
  const subEntities = submitted.entities as unknown as El[];
  const em = match("e", curEntities, subEntities, "/entities");
  sweep(curEntities, em, (c) => c.key);

  const entities = subEntities.map((se, ei) => {
    const ce = em[ei];
    note(ce, se, ce?.key ?? "", se.key);
    const entityId = ce?.id ?? fresh("e");
    const eptr = `/entities/${ei}/fields`;
    const curFields = (ce?.fields ?? []) as Cur[];
    const fm = match("f", curFields, se.fields, eptr);
    sweep(curFields, fm, (c) => `${ce!.key}.${c.key}`);
    const fields = (se.fields as El[]).map((sf, fi) => {
      const cf = fm[fi];
      const oldP = cf ? `${ce!.key}.${cf.key}` : "";
      const newP = `${se.key}.${sf.key}`;
      const typeChanged = !!cf && cf.type !== sf.type;
      const id = !cf || typeChanged ? fresh("f") : cf.id;
      if (typeChanged) summary.typeChanged.push({ entityId, oldFieldId: cf.id, newFieldId: id, from: cf.type, to: sf.type });
      note(cf, sf, oldP, newP); // cf is set whenever it matters: reports a rename even with a type change
      const out: El = { ...sf, id };
      if (Array.isArray(sf.options)) {
        // choice <-> multiChoice keeps option ids so stored values can be mapped
        out.options = options((cf?.options ?? []) as Cur[], sf.options, `${eptr}/${fi}/options`, oldP, newP, !!cf && (!typeChanged || Array.isArray(cf.options)));
      }
      return out;
    });
    // A surviving Recurrence identity must keep the same linked date identity and representation.
    fields.forEach((f, fi) => {
      const old = curFields.find(c => c.id === f.id);
      if (f.type !== "recurrence" || old?.type !== "recurrence") return;
      const before = curFields.find(c => c.key === old.of), after = fields.find(c => c.key === f.of);
      if (!before || !after || before.id !== after.id || before.type !== after.type || before.time !== after.time)
        issues.push({ path: `${eptr}/${fi}/of`, message: "Replace the Recurrence Field when changing its linked date identity or type" });
    });
    if (!Array.isArray(se.actions)) return { ...se, id: entityId, fields };
    const curActions = (ce?.actions ?? []) as Cur[];
    const am = match("a", curActions, se.actions, `/entities/${ei}/actions`);
    sweep(curActions, am, (c) => `action:${ce!.key}.${c.key}`);
    const actions = (se.actions as El[]).map((sa, ai) => {
      note(am[ai], sa, am[ai] ? `action:${ce!.key}.${am[ai]!.key}` : "", `action:${se.key}.${sa.key}`);
      return { ...sa, id: am[ai]?.id ?? fresh("a") };
    });
    return { ...se, id: entityId, fields, actions };
  });

  const curViews = (current?.views ?? []) as unknown as Cur[];
  const subViews = (submitted.views ?? []) as unknown as El[];
  const vm = match("v", curViews, subViews, "/views");
  sweep(curViews, vm, (c) => `view:${c.key}`);
  const views = subViews.map((sv, i) => {
    note(vm[i], sv, vm[i] ? `view:${vm[i]!.key}` : "", `view:${sv.key}`);
    return { ...sv, id: vm[i]?.id ?? fresh("v") };
  });

  const curSettings = (current?.settings ?? []) as unknown as Cur[];
  const subSettings = (submitted.settings ?? []) as unknown as El[];
  const sm = match("s", curSettings, subSettings, "/settings");
  sweep(curSettings, sm, (c) => `setting:${c.key}`);
  const settings = subSettings.map((s, i) => {
    const c = sm[i];
    if (c && c.type !== s.type) issues.push({ path: `/settings/${i}/type`,
      message: `App Setting "${s.key}" cannot change type from ${c.type} to ${s.type}. Create a distinct App Setting with a new Key instead.` });
    note(c, s, c ? `setting:${c.key}` : "", `setting:${s.key}`);
    return { ...s, id: c?.id ?? fresh("s"), ...(Array.isArray(s.options) ? {
      options: options(c?.options ?? [], s.options, `/settings/${i}/options`, `setting:${c?.key}`, `setting:${s.key}`, !!c),
    } : {}) };
  });

  if (issues.length) return { ok: false, issues };
  const next = structuredClone({ ...submitted, entities, ...(submitted.settings ? { settings } : {}), ...(submitted.views ? { views } : {}) }) as unknown as StoredSpec;
  return { ok: true, next, summary };
}
