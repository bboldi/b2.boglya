import { Ajv2020 } from "ajv/dist/2020.js";
import { duplicateElementIdIssues } from "./ids.ts";
import type { SpecIssue } from "./issues.ts";
import { limitIssues, schemaIssues, tooDeep, type Branch, type Limits, type SchemaDialect } from "./schemaIssues.ts";
import { fieldTy, filterIssues, numeric, opKind, opsFor } from "./typing.ts";
import { normalizeInput } from "./values.ts";
import type { AppSpec, Brief, DataBlock, DetailLayout, Entity, FieldRef, Field, Filter, FormLayout, QueryAggregate, Sort, View } from "./types.ts";
import { blocksOf, isControl, isDataBlock, isObj, modelOf, refKey, rowPartsOf, type Add } from "./model.ts";
import { settingDisplayIssue, settingField, settingFieldIssue, settingKey, mapBlockTexts, interpolateSettings } from "./settings.ts";
import { checkExpressions } from "./check.ts";
import { defaultBlockFields } from "./defaults.ts";
import { featureIssues, type Feature } from "./features.ts";
import { adviceFor, openQuestions, type OpenQuestion } from "./questions.ts";

import schema from "../schema/app-spec.schema.json" with { type: "json" };
import briefSchema from "../schema/brief.schema.json" with { type: "json" };

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const schemaCheck = ajv.compile(schema);
/** Compiled Brief schema; brief.ts maps its errors with the same plain-language rules. */
export const briefSchemaCheck = ajv.compile(briefSchema);
const SCHEMA_ID = (schema as { $id: string }).$id;

export interface ValidateOptions {
  features: ReadonlySet<Feature>;
  limits: Limits;
  /** The Brief gathered so far. Two open-question rules read it (README.md §12). */
  brief?: Brief;
}
export interface SpecFeedback { advice: SpecIssue[]; questions: OpenQuestion[] }
export type ValidateResult =
  | ({ ok: true; spec: AppSpec } & SpecFeedback)
  | ({ ok: false; issues: SpecIssue[] } & Partial<SpecFeedback>);

/** The one App Spec version this platform runs. */
export const DSL_VERSION = "2";

/** At most this many Blocks per View, counting the Blocks inside sections. */
export const MAX_BLOCKS_PER_VIEW = 24;

/**
 * Validates an App Spec: limits, structure (JSON Schema), enabled features, the rules of README.md
 * and the expression type checker. After schema success, independent `advice` and `questions` accompany errors too.
 */
export function validateSpec(input: unknown, opts: ValidateOptions): ValidateResult {
  const fail = (issues: SpecIssue[]): ValidateResult => ({ ok: false, issues });
  const deep = [{ path: "/", message: "App Spec is nested too deeply" }];
  if (tooDeep(input)) return fail(deep);
  try {
    const lim = limitIssues(input, opts.limits);
    if (lim.length) return fail(lim);
    const version = isObj(input) ? input.dslVersion : undefined;
    if (version !== undefined && version !== DSL_VERSION)
      return fail([{ path: "/dslVersion", message: `dslVersion must be "${DSL_VERSION}", and this App Spec says ${JSON.stringify(version)}. This is the only App Spec version Boglya accepts: describe the App with Views made of Blocks (boglya://guide)` }]);
    if (!schemaCheck(input)) return fail(schemaIssues(schemaCheck.errors ?? [], input, "", DIALECT));
    const spec = input as unknown as AppSpec;
    const duplicates = duplicateElementIdIssues(spec);
    const gated = featureIssues(spec, opts.features);
    const semantic = [...structureIssues(spec), ...checkExpressions(spec).issues];
    // Keep feature errors ahead of semantic validation, but use both to guard feedback prerequisites.
    const issues = [...gated, ...duplicates, ...(gated.length ? [] : semantic)];
    const blockers = [...gated, ...duplicates, ...semantic];
    const feedback: SpecFeedback = { advice: adviceFor(spec, blockers), questions: openQuestions(spec, opts.brief, blockers) };
    if (issues.length) return { ok: false, issues, ...feedback };
    return { ok: true, spec, ...feedback };
  } catch (e) { if (e instanceof RangeError) return fail(deep); throw e; }
}

// ---- Schema errors in plain English: which branch a oneOf instance aims at ----

const EXPR_KEYS = ["agg", "streak", "var", "this", "fn", "value", "field"] as const;
const EXPR_REF: Record<(typeof EXPR_KEYS)[number], string> = {
  agg: "exprAgg", streak: "exprStreak", var: "exprVar", this: "exprThis", fn: "exprCall", value: "exprValue", field: "exprField",
};
const STEP_VERBS = ["create", "update", "trash", "open", "navigate"];
const CONTROL = "Control (check, switch, counter, rating, button or progress)";

function branchOf(path: string, v: any): Branch {
  const obj = isObj(v);
  const type = obj && typeof v.type === "string" ? v.type : undefined;
  const kind = obj && typeof v.control === "string" ? v.control : undefined;
  if (/^\/settings\/\d+$/.test(path)) return { noun: "App Setting", typed: true, ref: type && `$defs/${type}Setting` };
  if (/^\/entities\/\d+\/fields\/\d+$/.test(path)) return { noun: "Field", typed: true, ref: type && `$defs/${type}Field` };
  if (/\/blocks\/\d+$/.test(path)) {
    if (type === "section" && /\/blocks\/\d+\/blocks\/\d+$/.test(path)) return { noun: "Block here: a section cannot contain another section" };
    if (type === "control") return { noun: CONTROL, ref: kind && `$defs/${kind}ControlBlock` };
    return { noun: "Block", typed: true, ref: type && `$defs/${type}Block` };
  }
  if (/\/variables\/\d+$/.test(path)) return { noun: "View Variable", typed: true, ref: type && `$defs/${type}Variable` };
  if (/\/steps\/\d+$/.test(path)) {
    const verb = obj ? STEP_VERBS.find((k) => k in v) : undefined;
    return { noun: "Action step (create, update, trash, open or navigate)", ref: verb && `$defs/${verb}Step` };
  }
  if (/\/(leading|trailing|supporting\/\d+)$/.test(path)) {
    if (kind !== undefined || (obj && "control" in v)) return { noun: CONTROL, ref: kind && `$defs/${kind}Control` };
    return { noun: "row part (a Field key, a Field reference or a Control)", ref: obj ? "$defs/fieldRefObject" : typeof v === "string" ? "$defs/key" : undefined };
  }
  if (/\/values\/[^/]+$/.test(path) || /\/(state|target|expression|visibleWhen|when|args\/\d+)$/.test(path)) {
    const k = obj ? EXPR_KEYS.find((x) => x in v) : undefined;
    return { noun: "expression", ref: k && `$defs/${EXPR_REF[k]}` };
  }
  if (/\/fields\/\d+$/.test(path)) return { noun: "Field reference (a Field key, or {\"field\": key} with visibleWhen or emphasis)", ref: obj ? "$defs/fieldRefObject" : typeof v === "string" ? "$defs/key" : undefined };
  if (/\/(emphasis|rowEmphasis)$/.test(path)) return { noun: "emphasis (a value, or a list of {\"when\", \"use\"} rules)", ref: Array.isArray(v) ? "$defs/emphasisRules" : typeof v === "string" ? "$defs/emphasisValue" : undefined };
  if (/\/value$/.test(path)) return { noun: "filter value (a string, number, boolean, list, {\"relative\": ...}, {\"currentPerson\": true}, {\"var\": ...} or {\"this\": ...})" };
  const i = !obj ? -1 : "and" in v ? 0 : "or" in v ? 1 : "not" in v ? 2 : 3;
  return { noun: "filter", ref: i < 0 ? undefined : i === 3 ? "$defs/condition" : `$defs/filter/oneOf/${i}` };
}

const DIALECT: SchemaDialect = {
  getSchema: (ref) => ajv.getSchema(`${SCHEMA_ID}#/${ref}`),
  branchOf: (path, v) => branchOf(path, v),
  patterns: {
    "^(today|me|(view|app)\\.[a-z][a-z0-9_]{0,39})$": `must be "today", "me", "view.<name>" or "app.<key>"`,
    "^([a-z][a-z0-9_]{0,39}|\\$id)$": `must be a Field key, or "$id" for the Record itself`,
  },
};

// ---- Structural rules (README.md §2 to §5): Keys, references, layouts, View Variables, Blocks ----

const hasDefault = (f: Field) =>
  ("default" in f && f.default !== undefined) || ("defaultToday" in f && !!f.defaultToday) || ("defaultNow" in f && !!f.defaultNow)
  || ("defaultCurrentPerson" in f && !!f.defaultCurrentPerson);
const derived = (f: Field) => f.type === "computed" || f.type === "rollup";

function structureIssues(spec: AppSpec): SpecIssue[] {
  const out: SpecIssue[] = [];
  const add: Add = (path, message) => out.push({ path, message });
  const { entities, fields } = modelOf(spec);

  const dup = (keys: string[], base: string, what: string) => {
    const seen = new Set<string>();
    keys.forEach((k, i) => { if (seen.has(k)) add(`${base}/${i}`, `Duplicate ${what} "${k}"`); seen.add(k); });
  };
  dup(spec.entities.map((e) => e.key), "/entities", "Entity key");
  dup((spec.views ?? []).map((v) => v.key), "/views", "View key");

  dup((spec.settings ?? []).map(s => s.key), "/settings", "App Setting key");
  const settings = new Map((spec.settings ?? []).map(s => [s.key, s]));
  spec.settings?.forEach((s, i) => {
    const p = `/settings/${i}`, f = settingField(s);
    if (s.type === "choice") dup(s.options.map(o => o.key), `${p}/options`, "option key");
    if ("currency" in s && s.currency !== undefined && "unit" in s && s.unit !== undefined) add(p, "Give either currency or unit, not both");
    if ("unit" in s && s.unit !== undefined && !s.unit.trim()) add(`${p}/unit`, "A unit must have a visible label");
    if (s.default !== undefined) {
      // App membership is checked by the server when a default is first stored.
      const r = normalizeInput(f as never, s.default, { memberIds: new Set(s.type === "person" ? [String(s.default)] : []) });
      if (!r.ok) add(`${p}/default`, `Default is invalid: ${r.message}`);
      const displayIssue = settingDisplayIssue(spec, s.key, s.default);
      if (displayIssue) add(`${p}/default`, displayIssue);
    }
  });
  spec.views?.forEach((v, i) => v.blocks.forEach((b, j) => mapBlockTexts(b, text => {
    interpolateSettings(text, key => { if (!settings.has(key)) add(`/views/${i}/blocks/${j}`, `Text refers to unknown App Setting "${key}"`); return ""; });
    return text;
  })));

  spec.entities.forEach((e, i) => {
    const ep = `/entities/${i}`, byKey = fields(e);
    dup(e.fields.map((f) => f.key), `${ep}/fields`, "Field key");
    dup((e.actions ?? []).map((a) => a.key), `${ep}/actions`, "Action key");
    const title = byKey.get(e.titleField);
    if (!title) add(`${ep}/titleField`, `titleField "${e.titleField}" is not a Field of this Entity`);
    else if (!(title.type === "text" || title.type === "choice" || title.type === "date" || (title.type === "computed" && title.resultType === "text")))
      add(`${ep}/titleField`, `titleField "${e.titleField}" must be a text, choice, date or text computed Field`);
    if (e.assigneeField !== undefined && byKey.get(e.assigneeField)?.type !== "person")
      add(`${ep}/assigneeField`, `assigneeField "${e.assigneeField}" must be a person Field of this Entity`);
    if (e.completedBy !== undefined && byKey.get(e.completedBy)?.type !== "boolean")
      add(`${ep}/completedBy`, "completedBy must name a stored boolean Field of this Entity");
    if (e.fields.filter(f => f.type === "recurrence").length > 1) add(`${ep}/fields`, "At most one Recurrence Field is allowed per Entity");
    e.fields.forEach((f, j) => {
      const p = `${ep}/fields/${j}`;
      if (f.type === "recurrence") {
        if (!e.completedBy) add(p, "A Recurrence Field requires Entity completedBy");
        const linked = byKey.get(f.of);
        if (linked?.type !== "date" && linked?.type !== "dateTime") add(`${p}/of`, "Recurrence of must name a stored date or dateTime Field of this Entity");
      }
      if (f.type === "number" && f.display === "rating" && (f.integer !== true || f.min !== 1 || f.max !== 5 || f.unit !== undefined))
        add(`${p}/display`, "A rating needs integer: true, min: 1 and max: 5, without a unit");
      if ("unit" in f && typeof f.unit === "string" && !f.unit.trim()) add(`${p}/unit`, "A unit must have a visible label");
      if ("currency" in f && f.currency !== undefined && "unit" in f && f.unit !== undefined)
        add(p, "Give either currency or unit, not both");
      if (f.type === "computed" || f.type === "rollup") {
        const metadata = f.currency !== undefined || f.unit !== undefined;
        if (metadata && f.resultType !== "number" && f.resultType !== "decimal") add(p, "currency and unit describe only number or decimal results");
        if (metadata && "agg" in f.expression && f.expression.agg === "count") add(p, "A count has no currency or unit");
      }
      if (f.type === "choice" || f.type === "multiChoice") dup(f.options.map((o) => o.key), `${p}/options`, "option key");
      if (f.type === "relation" && !entities.has(f.target)) add(`${p}/target`, `Relation target "${f.target}" is not an Entity of this App`);
      // Same rules as writing a Record, so validator and values.ts cannot drift.
      if ("default" in f && f.default !== undefined && settingKey(f.default) === undefined) {
        const r = normalizeInput(f as never, f.default, { memberIds: new Set() });
        if (!r.ok) add(`${p}/default`, `Default is invalid: ${r.message}`);
      }
      if ("default" in f && settingKey(f.default) !== undefined) {
        if (("defaultToday" in f && f.defaultToday) || ("defaultCurrentPerson" in f && f.defaultCurrentPerson)) add(`${p}/default`, "Give only one default source for this Field");
        const key = settingKey(f.default)!, s = settings.get(key);
        if (!s) add(`${p}/default`, `Unknown App Setting "${key}"`);
        else {
          const issue = settingFieldIssue(s, f);
          if (issue) add(`${p}/default`, issue);
        }
      }
      for (const prop of ["currency", "unit"] as const) if (prop in f) {
        const key = settingKey((f as { currency?: unknown; unit?: unknown })[prop]);
        if (key === undefined) continue;
        const s = settings.get(key);
        if (!s) add(`${p}/${prop}`, `Unknown App Setting "${key}"`);
        else if (s.type !== "text") add(`${p}/${prop}`, `${prop} needs a text App Setting, but "${key}" is ${s.type}`);
      }
      if ((f.type === "date" || f.type === "dateTime") && f.remind?.unless) unless(f.remind.unless, `${p}/remind/unless`, byKey);
    });
    if (e.detail) layout(e, e.detail, `${ep}/detail`, false);
    if (e.form) layout(e, e.form, `${ep}/form`, true);
  });

  /**
   * `remind.unless` (README.md §3.4) is decided when the Record is written, with nobody reading. So it may compare
   * only what the Record itself stores, with literal values: nothing that changes with the day or the reader.
   */
  function unless(root: Filter, p: string, byKey: Map<string, Field>) {
    filterIssues(root, p, byKey, add, (c, path) => {
      const f = byKey.get(c.field);
      if (c.field.startsWith("$")) add(`${path}/field`, `"unless" compares Fields of the Record; "${c.field}" is not a Field`);
      else if (f && (derived(f) || f.type === "relation" || f.type === "file")) add(`${path}/field`, `"unless" cannot read the ${f.type} Field "${c.field}"; use a Field the Record stores, such as a yes/no or choice Field`);
      else if (isObj(c.value) && settingKey(c.value) === undefined) add(`${path}/value`, `"unless" takes literal values only; ${JSON.stringify(c.value)} changes with the day or the reader`);
      else if (settingKey(c.value) !== undefined) {
        if (!f) { add(`${path}/field`, `Filter refers to unknown Field "${c.field}"`); return true; }
        if (!opsFor(opKind(f)).includes(c.op)) add(`${path}/op`, `Operator ${c.op} is not allowed on ${f.type} Field "${c.field}"`);
        if (c.op === "in" || c.op === "isEmpty" || c.op === "isNotEmpty") add(`${path}/value`, `${c.op} does not take an App Setting value; use a comparison such as eq`);
        const s = settings.get(settingKey(c.value)!);
        if (!s) add(`${path}/value`, `Unknown App Setting "${settingKey(c.value)}"`);
        else if (f.type === "choice" && (s.type !== "choice" || s.options.some(o => !f.options.some(x => x.key === o.key)))) add(`${path}/value`, "App Setting options do not match the Reminder Field");
        else if (fieldTy(settingField(s)) !== fieldTy(f) && !(numeric(fieldTy(settingField(s))) && numeric(fieldTy(f)))) add(`${path}/value`, "App Setting type does not match the Reminder Field");
      } else return false;
      return true;
    });
  }

  function suppliedByCreates(e: Entity, key: string): boolean {
    const creates = (spec.views ?? []).flatMap(v => blocksOf(v, "")).map(b => b.block)
      .filter(b => isDataBlock(b) && b.entity === e.key && (b.create || b.quickAdd));
    return creates.length > 0 && creates.every(b => isDataBlock(b) && typeof b.create === "object" && Object.hasOwn(b.create.values, key));
  }

  /** A detail or form names its Fields in one flat list or in groups; a form holds what a person can type in. */
  function layout(e: Entity, l: DetailLayout | FormLayout, p: string, form: boolean) {
    if ((l.fields === undefined) === (l.groups === undefined)) { add(p, `Give either "fields" (one list) or "groups" (labelled lists), not ${l.fields ? "both" : "neither"}`); return; }
    const lists: [FieldRef[], string][] = l.fields ? [[l.fields, `${p}/fields`]] : l.groups!.map((g, k) => [g.fields, `${p}/groups/${k}/fields`]);
    const seen = new Set<string>(), byKey = fields(e);
    for (const [refs, lp] of lists) refs.forEach((r, k) => {
      const key = refKey(r), f = byKey.get(key), at = `${lp}/${k}`;
      if (!form && typeof r === "object" && r.editable === true) add(`${at}/editable`, "One-Field editing belongs in data Blocks; Entity detail layouts cannot use editable: true");
      if (!f) add(at, `Field "${key}" is not a Field of ${e.key}`);
      else if (seen.has(key)) add(at, `Field "${key}" appears twice in this ${form ? "form" : "detail"}`);
      else if (form && derived(f)) add(at, `"${key}" is a ${f.type} Field: read-only, so it cannot be in a form. It is shown in the detail`);
      seen.add(key);
    });
    if (form) for (const f of e.fields) {
      if (f.required && !hasDefault(f) && !seen.has(f.key) && !suppliedByCreates(e, f.key)) add(p, `The form leaves out the required Field "${f.key}", which has no default, so no Record could be saved. Add it to the form`);
    }
  }

  spec.views?.forEach((v, i) => view(v, `/views/${i}`));

  function view(v: View, vp: string) {
    const vars = new Map((v.variables ?? []).map((x) => [x.name, x]));
    dup((v.variables ?? []).map((x) => x.name), `${vp}/variables`, "View Variable");
    const blocks = blocksOf(v, vp);
    if (blocks.length > MAX_BLOCKS_PER_VIEW) add(`${vp}/blocks`, `View "${v.key}" has ${blocks.length} Blocks counting those inside sections; at most ${MAX_BLOCKS_PER_VIEW} are allowed`);
    const primaries = blocks.filter(({ block: b }) => isDataBlock(b) && typeof b.create === "object" && b.create.primary);
    if (primaries.length > 1) add(`${vp}/blocks`, "A View may declare only one primary create destination");
    const selected = new Set(blocks.flatMap(({ block: b }) => (isDataBlock(b) && b.select !== undefined ? [b.select] : [])));
    v.variables?.forEach((x, k) => {
      const p = `${vp}/variables/${k}`;
      if (x.type !== "option" && x.type !== "record") return;
      const e = entities.get(x.entity);
      if (!e) { add(`${p}/entity`, `"${x.entity}" is not an Entity of this App`); return; }
      if (x.type === "option" && fields(e).get(x.field)?.type !== "choice") add(`${p}/field`, `An option variable needs a choice Field; "${x.field}" is not a choice Field of ${e.key}`);
      if (x.type === "record" && !selected.has(x.name)) add(p, `Nothing sets the record variable "${x.name}". Add "select": "${x.name}" to a data Block of ${e.key} in this View`);
    });

    for (const { block: b, path } of blocks) {
      if (!("entity" in b)) continue;
      const e = entities.get(b.entity);
      if (!e) { add(`${path}/entity`, `Block entity "${b.entity}" is not an Entity of this App`); continue; }
      const byKey = fields(e);
      const need = (key: string, at: string, what: string, ok: (f: Field) => boolean = () => true) => {
        const f = byKey.get(key);
        if (!f) add(at, `${what} "${key}" is not a Field of ${e.key}`);
        else if (!ok(f)) add(at, `${what} "${key}" has the wrong type (${f.type})`);
        return f;
      };
      const dated = (f: Field) => f.type === "date" || f.type === "dateTime";
      const recordVar = (name: string, at: string, what: string) => {
        const x = vars.get(name);
        if (x?.type !== "record") add(at, `${what} "${name}" must name a record View Variable of this View`);
        else if (x.entity !== e.key) add(at, `${what} "${name}" holds a Record of ${x.entity}, but this Block works on ${e.key}`);
      };
      if (b.type === "control") { if (b.record !== undefined) recordVar(b.record, `${path}/record`, "record"); continue; }
      if (b.type === "metric" || b.type === "chart") aggregate(b.value, `${path}/value`, e);
      if (b.type === "chart") {
        const f = need(b.groupBy.field, `${path}/groupBy/field`, "groupBy", (x) => derived(x) || ["choice", "boolean", "person", "relation", "date", "dateTime"].includes(x.type));
        const date = f && (dated(f) || ((f.type === "computed" || f.type === "rollup") && f.resultType === "date"));
        if (f && !!date !== (b.groupBy.bucket !== undefined))
          add(`${path}/groupBy${date ? "" : "/bucket"}`, date ? `Grouping by the date Field "${f.key}" needs a "bucket" (day, week, month or year)` : "bucket is only allowed on date and dateTime Fields");
      }
      if (b.type === "heatmap") need(b.dateField, `${path}/dateField`, "dateField", dated);
      if (!isDataBlock(b)) continue;
      if (b.type === "board") {
        need(b.groupBy, `${path}/groupBy`, "groupBy", (f) => f.type === "choice");
        if (b.sum !== undefined) need(b.sum, `${path}/sum`, "sum", (f) => f.type === "number" || f.type === "decimal");
      }
      if (b.type === "calendar") {
        need(b.dateField, `${path}/dateField`, "dateField", dated);
        if (b.day !== undefined && vars.get(b.day)?.type !== "day") add(`${path}/day`, `day "${b.day}" must name a day View Variable of this View`);
      }
      if (b.overdue !== undefined) need(b.overdue, `${path}/overdue`, "overdue", f => f.type === "date");
      if (b.select !== undefined) recordVar(b.select, `${path}/select`, "select");
      b.sort?.forEach((s, k) => {
        // Cursors carry raw sort values: a Relation sort would expose hidden target ids.
        if (s.field !== "$createdAt" && s.field !== "$updatedAt") need(s.field, `${path}/sort/${k}/field`, "Sort Field", (f) => f.type !== "relation" && f.type !== "recurrence");
      });
      rowFields(b, path, need);
      if (b.type === "table" && b.totals) {
        const parts = rowPartsOf(b, path).flatMap(({ part }) => isControl(part) ? [] : [refKey(part)]);
        const defaults = b.fields === undefined && b.leading === undefined && b.supporting === undefined && b.trailing === undefined ? defaultBlockFields(e, b.type).map(refKey) : [];
        const columns = new Set([e.titleField, ...(b.fields ?? []).map(refKey), ...parts, ...defaults]);
        for (const key of Object.keys(b.totals)) {
          const at = `${path}/totals/${key}`;
          need(key, at, "Total Field", f => numeric(fieldTy(f)));
          if (byKey.has(key) && !columns.has(key)) add(at, `Total Field "${key}" must be shown as a column of this table. Add it to "fields" or a Field row part`);
        }
      }
      if (b.quickAdd) {
        const title = byKey.get(e.titleField);
        if (title && title.type !== "text") add(`${path}/quickAdd`, `quickAdd fills the title Field with typed text, but "${e.titleField}" is a ${title.type} Field`);
        for (const f of e.fields) if (f.required && !hasDefault(f) && f.key !== e.titleField && !(typeof b.create === "object" && Object.hasOwn(b.create.values, f.key)))
          add(`${path}/quickAdd`, `quickAdd fills only the title Field, but "${f.key}" is required and has no default. Give it a default or use "create": true`);
      }
    }
  }

  /** The Fields a row shows (in `fields` and as row parts) must exist, each at most once. */
  function rowFields(b: DataBlock, path: string, need: (key: string, at: string, what: string) => Field | undefined) {
    const seen = new Set<string>();
    const ref = (r: FieldRef, at: string) => {
      const key = refKey(r);
      const field = need(key, at, "Field");
      if (field && seen.has(key)) add(at, `Field "${key}" is shown twice in this row`);
      if (field && typeof r === "object" && r.editable === true && !["text", "number", "decimal", "choice", "date", "dateTime"].includes(field.type))
        add(`${at}/editable`, `One-Field editing supports stored text, number, decimal, choice, date and dateTime Fields; "${key}" is a ${field.type} Field. Use a Control for boolean Fields`);
      seen.add(key);
    };
    b.fields?.forEach((r, k) => ref(r, `${path}/fields/${k}`));
    for (const { part, path: pp } of rowPartsOf(b, path)) if (!isControl(part)) ref(part, pp);
  }

  /** The aggregate of a metric or chart: over stored and Computed Fields of the Block's Entity. */
  function aggregate(a: QueryAggregate, p: string, e: Entity) {
    if (a.agg === "count") { if (a.field !== undefined) add(`${p}/field`, `count takes no field; remove "field"`); return; }
    if (a.field === undefined) { add(p, `${a.agg} needs a "field" of ${e.key} to aggregate`); return; }
    const f = fields(e).get(a.field);
    if (!f) { add(`${p}/field`, `${a.agg} field "${a.field}" is not a Field of ${e.key}`); return; }
    const t = fieldTy(f), dates = a.agg === "min" || a.agg === "max";
    if (!(numeric(t) || (dates && (t === "date" || t === "dateTime"))))
      add(`${p}/field`, `${a.agg} needs a number or decimal Field${dates ? " (or a date Field)" : ""}; "${a.field}" is a ${f.type} Field`);
  }

  return out;
}

/**
 * Checks a records query (`filter`, `sort`) against one Entity: the filter and sort structure of the schema, then the
 * rules of README.md §7 for literal values. `var` and `this` values belong to an App Spec and are rejected here.
 */
export function queryIssues(entity: Entity, q: { filter?: unknown; sort?: unknown }): SpecIssue[] {
  if (tooDeep(q)) return [{ path: "/", message: "Query is nested too deeply" }];
  const out: SpecIssue[] = [];
  for (const k of ["filter", "sort"] as const) {
    const check = ajv.getSchema(`${SCHEMA_ID}#/$defs/${k}`)!;
    if (q[k] !== undefined && !check(q[k])) out.push(...schemaIssues(check.errors ?? [], q[k], `/${k}`, DIALECT));
  }
  if (out.length) return out;
  const add: Add = (path, message) => out.push({ path, message });
  const byKey = new Map<string, Field>();
  for (const f of entity.fields) if (!byKey.has(f.key)) byKey.set(f.key, f);
  if (q.filter !== undefined) filterIssues(q.filter as Filter, "/filter", byKey, add);
  (q.sort as Sort | undefined)?.forEach((s, j) => {
    if (s.field !== "$createdAt" && s.field !== "$updatedAt" && !byKey.has(s.field)) add(`/sort/${j}/field`, `Sort refers to unknown Field "${s.field}"`);
    else if (byKey.get(s.field)?.type === "recurrence") add(`/sort/${j}/field`, `Sorting by Recurrence "${s.field}" is not supported`);
    else if (byKey.get(s.field)?.type === "relation") add(`/sort/${j}/field`, `Sorting by the Relation "${s.field}" is not supported`);
  });
  return out;
}
