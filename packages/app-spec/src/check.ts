// Type checker for expressions and filters in their context (README.md §5.3 and §6 to §10).

import { PLATFORM_ICONS } from "./icons.ts";
import type { SpecIssue } from "./issues.ts";
import { fieldTy, filterIssues, fnTy, numeric, opKind, opsFor, same, SPECIAL_OPS, type Ty } from "./typing.ts";
import { settingField, settingFieldIssue } from "./settings.ts";
import { normalizeInput } from "./values.ts";
import type {
  Action, ActionNeed, AppSpec, Condition, Control, Entity, Expression, Field, Filter, PeriodUnit, StepValues, VariableType, View,
} from "./types.ts";
import {
  swipeItemsOf, blocksOf, boundField, conditionsOf, controlExprs, controlsOf, eventsOf, isDataBlock, isObj, linkOf, modelOf, rowExprs,
  walkExpr, type Add, type ControlSite, type Rooted,
} from "./model.ts";

/** The limits of README.md §10. Starting values for the benchmark task, not final numbers. */
export const BUDGETS = {
  expressionDepth: 8,
  expressionNodes: 50,
  aggregatesPerEntity: 8,
  aggregatesPerRow: 4,
  rollupChainDepth: 3,
  streakLookBack: 400,
  /** Enforced by the server when it pages a Block with per-row aggregates; nothing in a Spec sets a page size. */
  rowsPerPageWithAggregates: 50,
  actionSteps: 5,
  /** Enforced by the server when an Action runs. */
  recordsPerWhereTarget: 50,
  variablesPerView: 4,
} as const;

/** What a View Variable (or an Action's need) holds. */
export interface VarInfo { type: VariableType; entity?: string; field?: string; unit?: PeriodUnit }

export interface ActionInfo {
  action: Action;
  path: string;
  needs: Map<string, VarInfo>;
  /** True when a step reads or changes the Record the Action runs on. */
  usesRecord: boolean;
}

/** Where an expression stands: which Record, View Variables and aggregates it may use. */
interface Scope {
  /** The Record in scope; absent when there is none. */
  entity?: Entity;
  noRecord: string;
  /** The View Variables readable here; absent when none are. */
  vars?: Map<string, VarInfo>;
  /** Why a `view.*` variable cannot be read, or how to declare one. */
  noVar: (name: string) => string;
  /** Counts the aggregates and streaks; absent where they are not allowed. */
  agg?: { n: number };
  noAgg: string;
  /** Why a Rollup Field cannot be read here; absent where it can. */
  noRollup?: string;
  sameRecord?: boolean;
  /** Names of the View Variables read. */
  used: Set<string>;
  /** Set when the Record in scope is read. */
  touched: { record: boolean };
}

const VAR_TY: Record<Exclude<VariableType, "period">, (v: VarInfo) => Ty> = {
  day: () => "date", person: () => "person", option: () => "text", record: (v) => `record:${v.entity}`, text: () => "text",
};
const describeVar = (v: VarInfo) => `${v.type}${v.type === "option" ? ` of ${v.entity}.${v.field}` : v.type === "record" ? ` of ${v.entity}` : ""}`;
const sameVar = (a: VarInfo, b: VarInfo) => a.type === b.type && (a.entity ?? "") === (b.entity ?? "") && (a.field ?? "") === (b.field ?? "");
const hasDefault = (f: Field) =>
  ("default" in f && f.default !== undefined) || ("defaultToday" in f && !!f.defaultToday) || ("defaultNow" in f && !!f.defaultNow)
  || ("defaultCurrentPerson" in f && !!f.defaultCurrentPerson);
const list = (keys: Iterable<string>) => { const a = [...keys]; return a.length ? a.join(", ") : "none"; };

const describeTy = (t: Ty) => (t.startsWith("record:") ? `a Record of ${t.slice(7)}` : t === "multi" ? "a list of options" : t);

export interface CheckResult { issues: SpecIssue[]; actions: Map<string, Map<string, ActionInfo>> }

/**
 * Type-checks every expression and filter of a schema-valid Spec in its context: derived Fields, Actions, Controls,
 * conditional presentation and Block filters, with the budgets of README.md §10. References the structural rules
 * own (an unknown Block Entity, say) are skipped here, not reported twice.
 */
export function checkExpressions(spec: AppSpec): CheckResult {
  const issues: SpecIssue[] = [];
  const add: Add = (path, message) => issues.push({ path, message });
  const model = modelOf(spec);
  const { entities, fields } = model;

  const setting = (name: string, path: string) => {
    const s = spec.settings?.find(s => s.key === name.slice(4));
    if (!s) add(path, `Unknown App Setting "${name.slice(4)}"`);
    return s;
  };

  // ---- Expressions ----

  function expr(root: Expression, p: string, sc: Scope): Ty | null {
    let nodes = 0, maxDepth = 0;
    const walk = (n: Expression, path: string, d: number): Ty | null => {
      nodes++; maxDepth = Math.max(maxDepth, d);
      if ("agg" in n) return aggregate(n.agg, n.from, n.via, path, sc, (from) => {
        if (n.where) filter(n.where, `${path}/where`, from, sc, true);
        if (n.agg === "count") { if (n.field !== undefined) add(`${path}/field`, `count takes no field; remove "field"`); return "number"; }
        if (n.field === undefined) { add(path, `${n.agg} needs a "field" of ${from.key} to aggregate`); return null; }
        const f = fields(from).get(n.field);
        if (!f) { add(`${path}/field`, `${n.agg} field "${n.field}" is not a Field of ${from.key}`); return null; }
        const t = derivedTy(f);
        const ok = numeric(t) || ((n.agg === "min" || n.agg === "max") && t === "date");
        if (!ok) { add(`${path}/field`, `${n.agg} needs a number or decimal Field${n.agg === "min" || n.agg === "max" ? " (or a date Field)" : ""}; "${n.field}" is a ${f.type} Field`); return null; }
        return t;
      });
      if ("streak" in n) return aggregate("streak", n.streak.from, n.streak.via, path, sc, (from) => {
        if (n.streak.where) filter(n.streak.where, `${path}/streak/where`, from, sc, true);
        const f = fields(from).get(n.streak.dateField);
        if (f?.type !== "date" && f?.type !== "dateTime") add(`${path}/streak/dateField`, `streak dateField "${n.streak.dateField}" must be a date or dateTime Field of ${from.key}`);
        return "number";
      });
      if ("var" in n) {
        if (n.var === "today") return "date";
        if (n.var === "me") { if (sc.sameRecord) add(path, "This expression cannot depend on the reader"); return "person"; }
        if (n.var.startsWith("app.")) { const s = setting(n.var, path); return s ? fieldTy(settingField(s)) : null; }
        const v = variable(n.var.slice(5), path, sc);
        if (!v) return null;
        if (v.type === "period") { add(path, `"${n.var}" is a period variable: a range, not one value. Use it as a filter value, e.g. {"field": "day", "op": "eq", "value": {"var": "${n.var}"}}`); return null; }
        return VAR_TY[v.type](v);
      }
      if ("this" in n) {
        if (sc.sameRecord) add(path, "This expression reads only same-record Field values, not Record identity");
        if (!sc.entity) { add(path, `{"this": "$id"} needs a Record, and there is none here. ${sc.noRecord}`); return null; }
        sc.touched.record = true;
        return `record:${sc.entity.key}`;
      }
      if ("value" in n) {
        if (n.type) {
          const r = normalizeInput({ id: "", key: "literal", label: "Literal", type: n.type, ...(n.type === "decimal" ? { scale: 6 } : {}) }, n.value, { memberIds: new Set() });
          if (!r.ok) add(path, r.message);
          return n.type;
        }
        return typeof n.value === "number" ? "number" : typeof n.value === "boolean" ? "boolean" : "text";
      }
      if ("fn" in n) {
        const args = n.args ?? [];
        return fnTy(n.fn, args.map((a, k) => walk(a, `${path}/args/${k}`, d + 1)), args.length, path, add);
      }
      if (!sc.entity) { add(path, `{"field": "${n.field}"} needs a Record, and there is none here. ${sc.noRecord}`); return null; }
      sc.touched.record = true;
      const f = fields(sc.entity).get(n.field);
      if (!f) { add(path, `Expression refers to unknown Field "${n.field}" of ${sc.entity.key}`); return null; }
      if (f.type === "file" || f.type === "recurrence") { add(path, `Field "${n.field}" is a ${f.type} Field and cannot be used in an expression`); return null; }
      if (sc.sameRecord && f.type === "relation") add(path, "This expression cannot read a Relation: resolving it reads another Record");
      if (f.type === "rollup" && sc.noRollup) add(path, `Rollup Field "${n.field}" cannot be read here. ${sc.noRollup}`);
      return derivedTy(f);
    };
    const rootTy = walk(root, p, 1);
    if (nodes > BUDGETS.expressionNodes) add(p, `Expression has ${nodes} nodes; at most ${BUDGETS.expressionNodes} are allowed`);
    if (maxDepth > BUDGETS.expressionDepth) add(p, `Expression is ${maxDepth} levels deep; at most ${BUDGETS.expressionDepth} are allowed`);
    return rootTy;
  }

  /** Type of a Field's value inside an expression; a Relation is a Record of its target. */
  const derivedTy = (f: Field): Ty | null =>
    f.type === "relation" ? `record:${f.target}` : f.type === "rollup" ? f.resultType : fieldTy(f);

  /** The shared `from`/`via` rules of agg and streak (one hop), then the form's own rules through `rest`. */
  function aggregate(what: string, from: string, via: string, path: string, sc: Scope, rest: (from: Entity) => Ty | null): Ty | null {
    const at = what === "streak" ? `${path}/streak` : path;
    if (!sc.agg) { add(path, `${what === "streak" ? "A streak" : "An aggregate"} is not allowed here. ${sc.noAgg}`); return null; }
    sc.agg.n++;
    if (!sc.entity) { add(path, `An aggregate needs a Record to start from, and there is none here. ${sc.noRecord}`); return null; }
    sc.touched.record = true;
    const fromE = entities.get(from);
    if (!fromE) { add(`${at}/from`, `"from" names "${from}", which is not an Entity of this App`); return null; }
    const here = sc.entity.key;
    const f = fields(fromE).get(via);
    if (f?.type !== "relation" || f.target !== here) {
      const fit = [...fields(fromE).values()].filter((x) => x.type === "relation" && x.target === here).map((x) => x.key);
      const why = !f ? `is not a Field of ${from}` : f.type !== "relation" ? `is a ${f.type} Field` : `points to ${f.target}`;
      add(`${at}/via`, `"via" must be a Relation Field of ${from} that points to ${here}, but "${via}" ${why}. `
        + (fit.length ? `Use ${list(fit)}.` : `${from} has no Relation to ${here}: an aggregate reaches one Relation away, so add one or chain Rollup Fields.`));
      return null;
    }
    return rest(fromE);
  }

  function variable(name: string, path: string, sc: Scope): VarInfo | null {
    const v = sc.vars?.get(name);
    if (!v) { add(path, sc.noVar(name)); return null; }
    sc.used.add(name);
    return v;
  }

  // ---- Filters ----

  /** What a Field holds, for comparing it with a `var` or `this` filter value. */
  const holds = (e: Entity, key: string, f: Field | undefined): string | null => {
    if (!f) return key === "$createdBy" ? "person" : key === "$createdAt" || key === "$updatedAt" ? "instant" : null;
    switch (f.type) {
      case "text": case "longText": return "text";
      case "number": case "decimal": return "number";
      case "dateTime": return "instant";
      case "choice": return `option of ${e.key}.${f.key}`;
      case "multiChoice": return `options of ${e.key}.${f.key}`;
      case "relation": return `Record of ${f.target}`;
      case "computed": return f.resultType === "decimal" ? "number" : f.resultType;
      case "file": case "rollup": case "recurrence": return null;
      default: return f.type;
    }
  };

  /**
   * Checks a filter over the Records of `target`. Literal values follow typing.ts; `var` and `this` values are checked
   * here. `outer` says whether {"this": ...} may read the Record in scope.
   */
  function filter(root: Filter, p: string, target: Entity, sc: Scope, outer: boolean) {
    const tf = fields(target);
    const pre = (c: Condition, path: string): boolean => {
      const fd = tf.get(c.field);
      if (fd?.type === "rollup" && outer) {
        add(`${path}/field`, `Rollup Field "${c.field}" cannot be used in a where filter. Use it in a Block filter or records_query instead`);
        return true;
      }
      const v = (c as { value?: unknown }).value;
      if (!isObj(v) || !("var" in v || "this" in v)) return false;
      const allowed = fd ? opsFor(opKind(fd)) : SPECIAL_OPS.get(c.field);
      if (!allowed) { add(`${path}/field`, `Filter refers to unknown Field "${c.field}"`); return true; }
      if (!allowed.includes(c.op)) { add(`${path}/op`, `Operator ${c.op} is not allowed on ${fd ? `${fd.type} Field` : "special field"} "${c.field}"`); return true; }
      if (c.op === "isEmpty" || c.op === "isNotEmpty") { add(`${path}/value`, `${c.op} takes no value; remove "value"`); return true; }
      if (c.op === "in") { add(`${path}/op`, `in takes a list of literal values; with ${JSON.stringify(v)} use eq`); return true; }
      const want = fd?.type === "rollup" ? fd.resultType === "decimal" ? "number" : fd.resultType : holds(target, c.field, fd);
      let got: string | null = null;
      if ("var" in v) {
        const name = v.var as string;
        if ("offset" in v && (v.offset !== -1 || !name.startsWith("view.") || sc.vars?.get(name.slice(5))?.unit === undefined)) {
          add(`${path}/value/offset`, "offset: -1 is only allowed on a declared period View Variable, not on App Settings or Action needs");
          return true;
        }
        if (name === "today") got = "day";
        else if (name === "me") got = "person";
        else if (name.startsWith("app.")) {
          const s = setting(name, `${path}/value`);
          if (!s) return true;
          const sf = settingField(s);
          got = sf.type === "choice" && fd?.type === "choice" && s.type === "choice" && s.options.every(o => fd.options.some(x => x.key === o.key)) ? holds(target, c.field, fd) : sf.type === "number" || sf.type === "decimal" ? "number" : sf.type;
        } else {
          const info = variable(name.slice(5), `${path}/value`, sc);
          if (!info) return true;
          got = info.type === "option" ? `option of ${info.entity}.${info.field}` : info.type === "record" ? `Record of ${info.entity}` : info.type;
        }
      } else {
        const key = v.this as string;
        if (!outer || !sc.entity) { add(`${path}/value`, `{"this": "${key}"} needs a Record, and there is none here. ${sc.noRecord}`); return true; }
        sc.touched.record = true;
        if (key === "$id") got = `Record of ${sc.entity.key}`;
        else {
          const of = fields(sc.entity).get(key);
          if (!of) { add(`${path}/value`, `{"this": "${key}"} refers to unknown Field "${key}" of ${sc.entity.key}`); return true; }
          got = of.type === "multiChoice" ? null : holds(sc.entity, key, of);
          if (!got) { add(`${path}/value`, `{"this": "${key}"}: a ${of.type} Field cannot be used as a filter value`); return true; }
        }
      }
      // A day or a period is a range of instants, so it also fits a dateTime Field (as {"relative": ...} does).
      const fits = got === want || ((got === "day" || got === "period") && (want === "date" || want === "instant"));
      if (!fits) add(`${path}/value`, `Filter value for "${c.field}": ${JSON.stringify(v)} is ${got === "instant" ? "a date and time" : `a ${got}`}, which cannot be compared with ${fd ? `the ${fd.type} Field` : "the special field"} "${c.field}"`);
      else if (c.op === "contains" && want !== "text") add(`${path}/op`, `contains with ${JSON.stringify(v)} works only on text Fields`);
      return true;
    };
    filterIssues(root, p, tf, add, pre);
  }

  // ---- Conditional presentation ----

  const bool = (e: Expression, path: string, sc: Scope, what: string) => {
    const t = expr(e, path, sc);
    if (t && t !== "boolean") add(path, `${what} must be a boolean expression, but this one produces ${t}`);
  };
  const num = (e: Expression, path: string, sc: Scope, what: string) => {
    const t = expr(e, path, sc);
    if (t && !numeric(t)) add(path, `${what} must be a number expression, but this one produces ${t}`);
  };
  /** Conditional presentation roots end in /visibleWhen or /when; state and target are typed by the Control. */
  const presentation = (roots: Rooted[], sc: Scope) => {
    for (const r of roots) if (/\/(visibleWhen|when)$/.test(r.path)) bool(r.expr, r.path, sc, r.path.endsWith("/when") ? "emphasis when" : "visibleWhen");
  };

  // ---- Derived Fields (Computed and Rollup) ----

  const scope = (s: Partial<Scope> & Pick<Scope, "noRecord" | "noVar" | "noAgg">): Scope => ({ used: new Set(), touched: { record: false }, ...s });
  const NO_VIEW = (what: string) => (name: string) => `${what} cannot read the View Variable "${name}", because it is read outside any View`;

  spec.entities.forEach((e, i) => {
    const ep = `/entities/${i}`, counter = { n: 0 };
    e.fields.forEach((f, j) => {
      if (f.type !== "computed" && f.type !== "rollup") return;
      const p = `${ep}/fields/${j}`, kind = f.type === "computed" ? "Computed" : "Rollup";
      if (f.resultType === "decimal" && f.scale === undefined) add(`${p}/scale`, `A decimal ${f.type} Field must set scale`);
      const before = counter.n;
      const t = expr(f.expression, `${p}/expression`, scope({
        entity: e, noRecord: "", noVar: NO_VIEW(`A ${kind} Field`),
        sameRecord: f.type === "computed",
        noRollup: f.type === "computed" ? "A Computed Field sees only its own Record." : undefined,
        agg: f.type === "rollup" ? counter : undefined,
        noAgg: `A Computed Field sees only its own Record; make this a Rollup Field ("type": "rollup") to aggregate related Records.`,
      }));
      if (f.type === "rollup" && counter.n === before)
        add(`${p}/expression`, `Rollup Field "${f.key}" has no aggregate or streak. A Field that reads only its own Record is "type": "computed"`);
      if (t && (!same(t, f.resultType) || (f.type === "computed" && t === "decimal" && f.resultType === "number"))) add(p, `${kind} Field "${f.key}" has resultType ${f.resultType} but its expression produces ${t}`);
      if (f.type === "computed" && f.integer !== undefined && f.resultType !== "number") add(`${p}/integer`, "integer describes only number results");
      if (f.type === "computed" && f.scale !== undefined && f.resultType !== "decimal") add(`${p}/scale`, "scale describes only decimal results");
    });
    e.assert?.forEach((a, j) => bool(a.when, `${ep}/assert/${j}/when`, scope({
      entity: e, sameRecord: true, noRecord: "", noVar: NO_VIEW("An Entity assertion"),
      noRollup: "An assertion sees only its own Record.", noAgg: "An assertion sees only its own Record.",
    }), "assertion when"));
    if (counter.n > BUDGETS.aggregatesPerEntity)
      add(`${ep}/fields`, `The Rollup Fields of ${e.key} hold ${counter.n} aggregates and streaks; at most ${BUDGETS.aggregatesPerEntity} per Entity are allowed`);
    const detail = scope({
      entity: e, noRecord: "", noVar: NO_VIEW("A Record's detail"),
      noAgg: "A Record's detail cannot aggregate; declare a Rollup Field and read it with {\"field\": ...}.",
    });
    const refs = (l: unknown[] | undefined, p: string) => l?.forEach((r, k) => {
      if (isObj(r)) presentation(specRoots(r as never, `${p}/${k}`), detail);
    });
    refs(e.detail?.fields, `${ep}/detail/fields`);
    e.detail?.groups?.forEach((g, k) => refs(g.fields, `${ep}/detail/groups/${k}/fields`));
  });
  chains();

  function specRoots(o: { visibleWhen?: Expression; emphasis?: unknown }, path: string): Rooted[] {
    const out: Rooted[] = [];
    if (o.visibleWhen) out.push({ expr: o.visibleWhen, path: `${path}/visibleWhen` });
    if (Array.isArray(o.emphasis)) o.emphasis.forEach((r: { when: Expression }, i: number) => out.push({ expr: r.when, path: `${path}/emphasis/${i}/when` }));
    return out;
  }

  /** Derived Fields must not depend on themselves, and a chain may cross at most three aggregates. */
  function chains() {
    type Node = { key: string; path: string; label: string; own: number; deps: string[] };
    const nodes = new Map<string, Node>();
    const derived = (e: Entity | undefined, k: string | undefined): string[] => {
      const f = e && k !== undefined ? fields(e).get(k) : undefined;
      return f && (f.type === "computed" || f.type === "rollup") ? [`${e!.key}.${k}`] : [];
    };
    spec.entities.forEach((e, i) => e.fields.forEach((f, j) => {
      if ((f.type !== "computed" && f.type !== "rollup") || nodes.has(`${e.key}.${f.key}`) || entities.get(e.key) !== e) return;
      const deps: string[] = []; let own = 0;
      walkExpr(f.expression, (n) => {
        const link = linkOf(n);
        if (link) {
          own = 1;
          const from = entities.get(link.from);
          deps.push(...derived(from, "agg" in n ? n.field : "streak" in n ? n.streak.dateField : undefined));
          for (const { condition: c } of conditionsOf(link.where)) {
            deps.push(...derived(from, c.field));
            if (isObj(c.value) && "this" in c.value) deps.push(...derived(e, c.value.this as string));
          }
        } else if ("field" in n) deps.push(...derived(e, n.field));
      });
      nodes.set(`${e.key}.${f.key}`, { key: f.key, path: `/entities/${i}/fields/${j}`, label: f.type === "computed" ? "Computed" : "Rollup", own, deps });
    }));
    const state = new Map<string, 1 | 2>(), cyclic = new Set<string>();
    const visit = (k: string) => {
      state.set(k, 1);
      for (const d of nodes.get(k)!.deps) {
        if (state.get(d) === 1) { const n = nodes.get(d)!; cyclic.add(d); add(n.path, `${n.label} Field "${n.key}" depends on itself through a cycle`); }
        else if (!state.has(d)) visit(d);
      }
      state.set(k, 2);
    };
    for (const k of nodes.keys()) if (!state.has(k)) visit(k);
    if (cyclic.size) return;
    const memo = new Map<string, number>();
    const depth = (k: string): number => {
      let d = memo.get(k);
      if (d === undefined) { const n = nodes.get(k)!; d = n.own + Math.max(0, ...n.deps.map(depth)); memo.set(k, d); }
      return d;
    };
    for (const [k, n] of nodes) {
      // Report the Field where the chain first gets too long, not every Field above it.
      if (depth(k) > BUDGETS.rollupChainDepth && n.deps.every((d) => depth(d) <= BUDGETS.rollupChainDepth))
        add(n.path, `Rollup Field "${n.key}" sits on a chain of ${depth(k)} aggregates; at most ${BUDGETS.rollupChainDepth} are allowed`);
    }
  }

  // ---- Actions ----

  const actions = new Map<string, Map<string, ActionInfo>>();
  const viewKeys = new Set((spec.views ?? []).map((v) => v.key));

  spec.entities.forEach((e, i) => {
    if (entities.get(e.key) !== e) return;
    const infos = new Map<string, ActionInfo>();
    actions.set(e.key, infos);
    e.actions?.forEach((a, j) => { const info = action(e, a, `/entities/${i}/actions/${j}`); if (!infos.has(a.key)) infos.set(a.key, info); });
  });

  function action(e: Entity, a: Action, ap: string): ActionInfo {
    const needs = new Map<string, VarInfo>();
    a.needs?.forEach((n, k) => {
      const np = `${ap}/needs/${k}`;
      if (needs.has(n.name)) add(np, `Duplicate needs name "${n.name}"`);
      else needs.set(n.name, { type: n.type, entity: n.entity, field: n.field });
      needIssues(n, np);
    });
    const sc = scope({
      entity: e, noRecord: "", vars: needs,
      noVar: (name) => `This Action reads view.${name} but does not list it in "needs". Add {"name": "${name}", "type": ...} so every Control that triggers it, and action_run, must supply it`,
      noAgg: "An Action step cannot aggregate: what a tap does must be readable at a glance.",
      noRollup: "An Action step reads stored and Computed Fields only.",
    });
    a.steps.forEach((s, k) => {
      const sp = `${ap}/steps/${k}`, last = k === a.steps.length - 1;
      if ("open" in s) { sc.touched.record = true; if (!last) add(sp, `"open" may only be the last step of an Action`); return; }
      if ("navigate" in s) {
        if (!last) add(sp, `"navigate" may only be the last step of an Action`);
        if (!viewKeys.has(s.navigate)) add(`${sp}/navigate`, `"${s.navigate}" is not a View of this App (Views: ${list(viewKeys)})`);
        return;
      }
      const verb = "create" in s ? "create" : "update" in s ? "update" : "trash";
      const targetKey = "create" in s ? s.create : "update" in s ? s.update : s.trash;
      const target = entities.get(targetKey);
      if (!target) { add(`${sp}/${verb}`, `"${targetKey}" is not an Entity of this App`); return; }
      if ("pick" in s && s.pick !== undefined && !("where" in s && s.where))
        add(`${sp}/pick`, `"pick" chooses one of the Records a "where" matches; this step has no "where" and already acts on one Record. Remove "pick" or add a "where"`);
      if ("where" in s && s.where) filter(s.where, `${sp}/where`, target, sc, true);
      else if (verb !== "create") {
        sc.touched.record = true;
        if (target !== e) add(sp, `${verb} without "where" changes the Record the Action runs on, so it must name this Entity ("${e.key}"). To ${verb} Records of ${targetKey}, add a "where" that selects them`);
      }
      if ("values" in s) values(target, s.values, `${sp}/values`, sc, verb === "create");
    });
    a.needs?.forEach((n, k) => {
      if (!sc.used.has(n.name)) add(`${ap}/needs/${k}`, `"needs" lists "${n.name}" but no step reads view.${n.name}; remove it`);
    });
    return { action: a, path: ap, needs, usesRecord: sc.touched.record };
  }

  function needIssues(n: ActionNeed, np: string) {
    if (n.type === "option" || n.type === "record") {
      const ent = n.entity === undefined ? undefined : entities.get(n.entity);
      if (!ent) { add(np, `A ${n.type} need must name its Entity in "entity"${n.entity === undefined ? "" : `; "${n.entity}" is not an Entity of this App`}`); return; }
      if (n.type === "record") { if (n.field !== undefined) add(`${np}/field`, `A record need takes no "field"`); return; }
      if (n.field === undefined || fields(ent).get(n.field)?.type !== "choice") add(np, `An option need must name a choice Field of ${ent.key} in "field"`);
    } else if (n.entity !== undefined || n.field !== undefined) add(np, `A ${n.type} need takes no "entity" or "field"`);
  }

  function values(target: Entity, vals: StepValues, vp: string, sc: Scope, creating: boolean) {
    const tf = fields(target);
    for (const [k, v] of Object.entries(vals)) {
      const p = `${vp}/${k}`, f = tf.get(k);
      if (!f) { add(p, `"${k}" is not a Field of ${target.key}`); continue; }
      if (f.type === "computed" || f.type === "rollup" || f.type === "file" || f.type === "multiChoice" || f.type === "recurrence") {
        add(p, `"${k}" is a ${f.type} Field and cannot be set by an Action`);
        continue;
      }
      if (v === null) {
        if (creating) add(p, `null clears a Field and is only allowed in "update"; leave "${k}" out instead`);
        else if (f.required) add(p, `"${k}" is required and cannot be cleared`);
        continue;
      }
      const t = expr(v, p, sc);
      if (t) assign(target, f, v, t, p, sc);
    }
    if (creating) for (const f of tf.values()) {
      if (f.required && !hasDefault(f) && !Object.hasOwn(vals, f.key)) add(vp, `create ${target.key} must set the required Field "${f.key}"`);
    }
  }

  /** A step value must fit the Field it is written to, as far as that can be known without running it. */
  function assign(target: Entity, f: Field, v: Expression, t: Ty, p: string, sc: Scope) {
    if (f.type === "choice") {
      const keys = f.options.map((o) => o.key);
      // The values an if or coalesce can produce; anything else is a leaf.
      const leaves = (e: Expression, at: string): [Expression, string][] =>
        "fn" in e && (e.fn === "if" || e.fn === "coalesce")
          ? (e.args ?? []).flatMap((a, k) => (e.fn === "if" && k === 0 ? [] : leaves(a, `${at}/args/${k}`)))
          : [[e, at]];
      for (const [leaf, at] of leaves(v, "")) {
        if ("value" in leaf) { if (typeof leaf.value !== "string" || !keys.includes(leaf.value)) add(p + at, `${JSON.stringify(leaf.value)} is not an option of "${f.key}" (${keys.join(", ")})`); continue; }
        const sameField = "field" in leaf && !("agg" in leaf) && leaf.field === f.key && sc.entity === target;
        const info = "var" in leaf && leaf.var.startsWith("view.") ? sc.vars?.get(leaf.var.slice(5)) : undefined;
        const sameOption = info?.type === "option" && info.entity === target.key && info.field === f.key;
        const app = "var" in leaf && leaf.var.startsWith("app.") ? spec.settings?.find(s => s.key === leaf.var.slice(4)) : undefined;
        const appOption = app?.type === "choice" && app.options.every(o => keys.includes(o.key));
        if (!sameField && !sameOption && !appOption) add(p + at, `This value cannot be proven to be an option of "${f.key}". Use option keys (${keys.join(", ")}), combined with if or coalesce where needed`);
      }
      return;
    }
    const want: Ty = f.type === "relation" ? `record:${f.target}` : (fieldTy(f as Field) as Ty);
    if ("value" in v) {
      // A literal is checked as the same input would be in records_create: a date or decimal is written as a string.
      if (typeof v.value === "number" && f.type === "decimal") return;
      if (f.type === "person" || f.type === "relation") { add(p, `"${f.key}" cannot be set to a literal; use an expression that produces a ${f.type === "person" ? "person, e.g. {\"var\": \"me\"}" : `Record of ${f.target}`}`); return; }
      const r = normalizeInput(f as never, v.value, { memberIds: new Set() });
      if (!r.ok) add(p, `Value is invalid: ${r.message}`);
      return;
    }
    if (!same(t, want)) add(p, `"${f.key}" is a ${f.type} Field${f.type === "relation" ? ` pointing to ${f.target}` : ""}, but this expression produces ${describeTy(t)}`);
  }

  // ---- Views: Blocks, Controls, View Variables ----

  spec.views?.forEach((v, i) => view(v, `/views/${i}`));

  function view(v: View, vp: string) {
    const vars = new Map<string, VarInfo>();
    for (const x of v.variables ?? []) if (!vars.has(x.name)) vars.set(x.name, { type: x.type, entity: "entity" in x ? x.entity : undefined, field: "field" in x ? x.field : undefined, ...(x.type === "period" && { unit: x.unit }) });
    const used = new Set<string>();
    const noVar = (name: string) => `View Variable "${name}" is not declared in View "${v.key}" (declared: ${list(vars.keys())}). Add it to this View's "variables"`;
    const blockScope = () => scope({
      vars, used, noVar,
      noRecord: "A Block has no Record of its own; per-row expressions belong in row parts (leading, supporting, trailing) or rowEmphasis.",
      noAgg: "An aggregate starts from a Record; use it in a row part or rowEmphasis, or use a metric Block for a number over all Records.",
    });
    const rowScope = (e: Entity, agg: { n: number }) => scope({ entity: e, vars, used, noVar, noRecord: "", agg, noAgg: "" });
    const overBudget = (n: number, path: string) => {
      if (n > BUDGETS.aggregatesPerRow) add(path, `This Block evaluates ${n} aggregates and streaks per row; at most ${BUDGETS.aggregatesPerRow} are allowed. Show Rollup Fields instead of repeating aggregates`);
    };
    const sites = controlsOf(v, vp);

    for (const { block: b, path } of blocksOf(v, vp)) {
      const e = "entity" in b ? entities.get(b.entity) : undefined;
      if (b.type === "control") {
        if (!e) continue;
        const agg = { n: 0 };
        if (b.record !== undefined) used.add(b.record);
        const sc = b.record !== undefined ? rowScope(e, agg) : scope({
          vars, used, noVar,
          noRecord: `This Control has no Record. Add "record" naming a record View Variable so it works on the selected Record.`,
          noAgg: `This Control has no Record to aggregate from. Add "record" naming a record View Variable.`,
        });
        control(sites.find((s) => s.path === path)!, e, sc);
        overBudget(agg.n, path);
        continue;
      }
      presentation(specRoots(b, path), blockScope());
      if (!e) continue;
      if ("filter" in b && b.filter) filter(b.filter, `${path}/filter`, e, blockScope(), false);
      if (b.type === "metric" && b.compare) filter(b.compare.filter, `${path}/compare/filter`, e, blockScope(), false);
      if (!isDataBlock(b)) continue;
      if (typeof b.create === "object") for (const [key, value] of Object.entries(b.create.values)) {
        const at = `${path}/create/values/${key}`, f = fields(e).get(key);
        if (!f) { add(at, `"${key}" is not a Field of ${e.key}`); continue; }
        if (f.type === "computed" || f.type === "rollup" || f.type === "file") { add(at, `"${key}" is read-only`); continue; }
        if (isObj(value) && (value.var as string).startsWith("app.")) {
          const set = setting(value.var as string, at);
          const issue = set && settingFieldIssue(set, f);
          if (issue) add(at, issue);
        } else if (isObj(value)) {
          const info = variable((value.var as string).slice(5), at, blockScope());
          if (!info) continue;
          const fits = f.type === "relation" ? info.type === "record" && info.entity === f.target
            : f.type === "choice" ? info.type === "option" && info.entity === e.key && info.field === key
            : info.type !== "period" && same(VAR_TY[info.type](info), fieldTy(f) as Ty);
          if (!fits) add(at, `View Variable ${value.var} (${describeVar(info)}) does not match the ${f.type} Field "${key}"`);
        } else {
          const r = normalizeInput(("options" in f ? { ...f, options: f.options.map(o => ({ ...o, id: o.key })) } : f) as never, value, { memberIds: new Set(typeof value === "string" ? [value] : []) });
          if (!r.ok || r.value === undefined || (Array.isArray(r.value) && !r.value.length && f.required)) add(at, `Creation value is invalid: ${r.ok ? "must not be empty" : r.message}`);
        }
      }
      // A calendar that shows a day variable reads it: the day is its filter.
      if (b.type === "calendar" && b.day !== undefined) used.add(b.day);
      const agg = { n: 0 }, sc = rowScope(e, agg);
      // Controls type their own state and target; everything else per row is conditional presentation.
      const own = new Set(sites.filter((s) => s.blockPath === path).flatMap((s) => controlExprs(s.control, s.path).map((r) => r.path)));
      presentation(rowExprs(b, path).filter((r) => !own.has(r.path)), sc);
      for (const s of sites) if (s.blockPath === path) control(s, e, sc);
      for (const { item, side, index, path: ip } of swipeItemsOf(b, path)) {
        actionBinding(e, item.action, `${ip}/action`, true);
        const action = e.actions?.find(a => a.key === item.action);
        if (item.full && index !== 0) add(`${ip}/full`, 'Only item 0 of a swipe side may set "full": true');
        if (item.full && action?.steps.some(step => "trash" in step)) add(`${ip}/full`, `Action "${item.action}" contains a trash step and must be revealed and tapped; remove "full"`);
        if (item.icon !== undefined && !(PLATFORM_ICONS as readonly string[]).includes(item.icon)) add(`${ip}/icon`, `"${item.icon}" is not a platform icon; choose a name from the icon catalog`);
        if ((b.type === "list" || b.type === "calendar") && b.swipe?.[side]?.slice(0, index).some(other => other.action === item.action)) add(`${ip}/action`, `Action "${item.action}" appears more than once on the ${side} swipe side`);
      }
      overBudget(agg.n, path);
    }
    v.variables?.forEach((x, k) => {
      if (!used.has(x.name) && vars.get(x.name)?.type === x.type)
        add(`${vp}/variables/${k}`, `View Variable "${x.name}" is declared but nothing in this View reads it. Use it in a filter, a Control or an Action, or remove it`);
    });

    function control(site: ControlSite, e: Entity, sc: Scope) {
      const c: Control = site.control, p = site.path;
      presentation(controlExprs(c, p), sc);
      const bound = boundField(c), state = "state" in c ? c.state : undefined, on = "on" in c ? c.on : undefined;
      if (c.control === "progress") { num(c.state, `${p}/state`, sc, "progress state"); num(c.target, `${p}/target`, sc, "progress target"); return; }
      if ("target" in c && c.target) num(c.target, `${p}/target`, sc, "counter target");
      if (c.control === "rating") {
        const f = fields(e).get(c.field);
        if (!site.hasRecord) add(`${p}/field`, `A rating Control needs a Record. ${sc.noRecord}`);
        if (f?.type !== "number" || f.display !== "rating") add(`${p}/field`, "A rating Control needs a number Field with display: rating");
        return;
      }
      if (bound !== undefined) {
        if (state) add(`${p}/state`, `Give either "state" or "field", not both. With "field" the Control reads and writes that Field`);
        if (on) add(`${p}/on`, `A Control bound to a Field needs no Actions; remove "on"`);
        if (!site.hasRecord) { add(`${p}/field`, `A Control bound to a Field needs a Record. ${sc.noRecord}`); return; }
        const f = fields(e).get(bound), want = c.control === "counter" ? "number" : "boolean";
        if (!f) add(`${p}/field`, `"${bound}" is not a Field of ${e.key}`);
        else if (f.type !== want) add(`${p}/field`, `A ${c.control} can be bound to a ${want === "boolean" ? "yes/no (boolean)" : "number"} Field, but "${bound}" is a ${f.type} Field. Use "state" with Actions instead`);
        return;
      }
      if (c.control !== "button") {
        if (!state) { add(p, `A ${c.control} needs "state" (an expression, with "on") or "field" (a Field it reads and writes)`); return; }
        if (c.control === "counter") num(state, `${p}/state`, sc, "counter state"); else bool(state, `${p}/state`, sc, `${c.control} state`);
        if (!on) add(p, `A ${c.control} with "state" needs "on" naming an Action for at least one event; to only show a value, use a Field or a progress Control`);
      }
      for (const [event, key] of eventsOf(c)) actionBinding(e, key, `${p}/on/${event}`, site.hasRecord);
    }

    // Controls and swipe items obey the same Entity, Record and View Variable rules.
    function actionBinding(e: Entity, key: string, ep: string, hasRecord: boolean) {
      const infos = actions.get(e.key), info = infos?.get(key);
      if (!info) { add(ep, `"${key}" is not an Action of ${e.key} (Actions: ${list(infos?.keys() ?? [])})`); return; }
      if (info.usesRecord && !hasRecord) add(ep, `Action "${key}" works on a Record, but this Control has none. Add "record" naming a record View Variable`);
      for (const [name, need] of info.needs) {
        const have = vars.get(name);
        if (!have) add(ep, `Action "${key}" needs the View Variable "${name}" (${describeVar(need)}), which View "${v.key}" does not declare. Add it to this View's "variables"`);
        else {
          used.add(name);
          if (!sameVar(have, need)) add(ep, `Action "${key}" needs "${name}" as ${describeVar(need)}, but View "${v.key}" declares it as ${describeVar(have)}`);
        }
      }
    }
  }

  return { issues, actions };
}
