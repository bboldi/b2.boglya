// Open questions (README.md §12) and non-blocking advice (§13) derived from a schema-valid App Spec by rule.
// The server has no LLM: every rule here is structural and deterministic.

import type { SpecIssue } from "./issues.ts";
import { editableRefs } from "./defaults.ts";
import type { Action, AppSpec, Brief, Entity, Expression, Field, Filter, OpenQuestionKey, View } from "./types.ts";
import {
  actionExprs, actionFilters, blocksOf, boundField, conditionsOf, controlExprs, controlsOf, eventsOf, isControl, isDataBlock, isObj, linkOf,
  modelOf, refKey, rowExprs, rowPartsOf, specExprs, swipeItemsOf, walkExpr, type ControlSite,
} from "./model.ts";

export interface OpenQuestion {
  key: OpenQuestionKey;
  /** JSON Pointer into the App Spec of the element the question concerns. */
  path: string;
  question: string;
  /** Suggested answers; the first is the recommended one. `answer` is what a Brief decision records. */
  suggestions: { answer: string; text: string }[];
}

/** An answer counts as saying something when it has at least three words; "None." or "-" does not. */
export const isSubstantial = (text: unknown): boolean =>
  typeof text === "string" && text.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= 3;

const unique = <T>(items: readonly T[], match: (item: T) => boolean): T | undefined => {
  const found = items.filter(match);
  return found.length === 1 ? found[0] : undefined;
};

/** Each rule checks its own prerequisites; an issue under /entities must not silence the privacy question. */
function feedbackScope(spec: AppSpec, issues: readonly SpecIssue[]) {
  const sound = (path: string) => !issues.some(i => i.path === "/" || i.path === path || i.path.startsWith(`${path}/`) || path.startsWith(`${i.path}/`));
  const entity = (key: string) => unique(spec.entities, e => e.key === key);
  const setting = (key: string) => {
    const s = unique(spec.settings ?? [], s => s.key === key);
    return s && sound(`/settings/${spec.settings!.indexOf(s)}`) ? s : undefined;
  };
  const checkedFields = new Map<Field, boolean>();
  const field = (e: Entity, key: string, seen = new Set<Field>()): Field | undefined => {
    const f = unique(e.fields, f => f.key === key);
    if (!f || !sound(`/entities/${spec.entities.indexOf(e)}/fields/${e.fields.indexOf(f)}`) || seen.has(f)) return undefined;
    if (checkedFields.has(f)) return checkedFields.get(f) ? f : undefined;
    if (f.type === "relation" && !entity(f.target)) return undefined;
    if (f.type === "choice" || f.type === "multiChoice") {
      if (new Set(f.options.map(o => o.key)).size !== f.options.length) return undefined;
    }
    if (f.type === "computed" || f.type === "rollup") {
      const ok = expression(f.expression, e, new Set([...seen, f]));
      checkedFields.set(f, ok);
      if (!ok) return undefined;
    }
    return f;
  };
  const filter = (f: Filter | undefined, e: Entity, owner: Entity, seen = new Set<Field>()) => conditionsOf(f).every(({ condition: c }) =>
    (c.field.startsWith("$") || !!field(e, c.field, seen))
    && (!isObj(c.value) || !("this" in c.value) || c.value.this === "$id" || !!field(owner, String(c.value.this), seen))
    && (!isObj(c.value) || !("var" in c.value) || !c.value.var.startsWith("app.") || !!setting(c.value.var.slice(4))));
  function expression(expr: Expression, owner: Entity, seen = new Set<Field>()): boolean {
    let ok = true;
    walkExpr(expr, n => {
      const link = linkOf(n);
      if (link) {
        const from = entity(link.from), via = from && field(from, link.via, seen);
        if (!from || via?.type !== "relation" || via.target !== owner.key || !filter(link.where, from, owner, seen)
          || ("agg" in n && n.field !== undefined && !field(from, n.field, seen))
          || ("streak" in n && !field(from, n.streak.dateField, seen))) ok = false;
      } else if ("field" in n && n.field !== undefined && !field(owner, n.field, seen)) ok = false;
      if ("var" in n && n.var.startsWith("app.") && !setting(n.var.slice(4))) ok = false;
    });
    return ok;
  }
  const action = (entityKey: string, key: string): Action | undefined => {
    const e = entity(entityKey), a = e && unique(e.actions ?? [], a => a.key === key);
    if (!e || !a || !sound(`/entities/${spec.entities.indexOf(e)}/actions/${e.actions!.indexOf(a)}`)) return undefined;
    for (const need of a.needs ?? []) {
      if (need.type !== "record" && need.type !== "option") continue;
      const target = need.entity === undefined ? undefined : entity(need.entity);
      if (!target || (need.type === "option" && (need.field === undefined || !field(target, need.field)))) return undefined;
    }
    for (const step of a.steps) {
      if ("navigate" in step) { if (!unique(spec.views ?? [], v => v.key === step.navigate)) return undefined; continue; }
      if ("open" in step) continue;
      const target = entity("create" in step ? step.create : "update" in step ? step.update : step.trash);
      if (!target || ("where" in step && !filter(step.where, target, e, new Set()))) return undefined;
      if ("values" in step && Object.entries(step.values).some(([key, value]) => !field(target, key) || (value !== null && !expression(value, e)))) return undefined;
    }
    return a;
  };
  const view = (v: View) => unique(spec.views ?? [], x => x.key === v.key) === v;
  const variables = (v: View) => sound(`/views/${spec.views!.indexOf(v)}/variables`)
    && (v.variables ?? []).every(n => (n.type !== "record" && n.type !== "option") || (!!entity(n.entity) && (n.type !== "option" || !!field(entity(n.entity)!, n.field))));
  const control = (site: ControlSite, v: View) => {
    const e = entity(site.entity), bound = boundField(site.control);
    return !!e && view(v) && sound(site.path) && sound(`${site.blockPath}/entity`)
      && variables(v)
      && (bound === undefined || !!field(e, bound))
      && controlExprs(site.control, site.path).every(({ expr }) => expression(expr, e))
      && eventsOf(site.control).every(([, key]) => !!action(site.entity, key));
  };
  return { sound, entity, field, filter, expression, action, view, variables, control };
}

/** True when a step of the Action reads the current day: `today` as a variable, a function or a relative date. */
function usesToday(a: Action): boolean {
  let found = false;
  for (const { expr } of actionExprs(a, "")) walkExpr(expr, (n) => { if (("var" in n && n.var === "today") || ("fn" in n && n.fn === "today")) found = true; });
  for (const { filter } of actionFilters(a, "")) for (const { condition: c } of conditionsOf(filter)) {
    if (isObj(c.value) && (("var" in c.value && c.value.var === "today") || ("relative" in c.value && c.value.relative === "today"))) found = true;
  }
  return found;
}

/** A View a person can do something in: a Control, swipe item, editable Field reference, create, quick add or board. */
const operable = (v: View, vp: string, spec: AppSpec): boolean =>
  controlsOf(v, vp).length > 0
  || blocksOf(v, vp).some(({ block: b }) => b.type === "board" || swipeItemsOf(b, "").length > 0 || (isDataBlock(b) && (!!b.create || b.quickAdd === true || editableRefs(b, spec.entities.find(e => e.key === b.entity)!).length > 0)));

/**
 * The open questions a Spec raises (README.md §12), in Spec order. `brief` is the Brief gathered so far, if any:
 * two rules read it. The result does not depend on the Brief's decisions; validateBrief matches the two.
 */
export function openQuestions(spec: AppSpec, brief?: Brief, issues: readonly SpecIssue[] = []): OpenQuestion[] {
  const out: OpenQuestion[] = [];
  const model = modelOf(spec);
  const safe = feedbackScope(spec, issues);
  const ask = (key: OpenQuestionKey, path: string, question: string, suggestions: [string, string][]) =>
    out.push({ key, path, question, suggestions: suggestions.map(([answer, text]) => ({ answer, text })) });

  spec.settings?.forEach((s, i) => {
    if (unique(spec.settings!, x => x.key === s.key) === s && safe.sound(`/settings/${i}`) && s.required && s.default === undefined) ask(`app-setting:${s.key}`, `/settings/${i}`, `What should "${s.label}" start as? It is required and has no default. Record the answer here, then set its value with app_settings_update after creation.`, [
      ["set-in-settings", "The Owner or an Editor will fill it in Settings; it starts empty."],
    ]);
  });

  // private-option
  const sharing = brief?.answers?.sharing?.text;
  const undecided = spec.entities.filter(e => safe.entity(e.key) === e && e.allowPrivate === undefined);
  if (undecided.length && (!brief || (typeof sharing === "string" && sharing.trim() !== "")))
    ask("private-option", "/entities", `App Owners can also read Private Records. Which of these may have Private Records (set allowPrivate explicitly on each): ${undecided.map(e => e.label).join(", ")}?`, [
      ["no", `Keep all shared: set "allowPrivate": false on each of ${undecided.map(e => e.key).join(", ")}.`],
      ["choose", "Choose which Entities may have Private Records; set allowPrivate to true for those and false for the rest."],
    ]);

  const tickLinks = new Set<string>();
  for (const [i, view] of (spec.views ?? []).entries()) for (const site of controlsOf(view, `/views/${i}`)) {
    if (!safe.control(site, view) || site.control.control !== "check" || !site.control.state) continue;
    const entity = model.entities.get(site.entity), visited = new Set<string>();
    const visit = (expr: import("./types.ts").Expression) => walkExpr(expr, n => {
      const link = linkOf(n);
      if (link) tickLinks.add(`${link.from}.${link.via}`);
      if ("field" in n && !("agg" in n) && !visited.has(n.field)) {
        visited.add(n.field);
        const f = entity && model.fields(entity).get(n.field);
        if (f && (f.type === "rollup" || f.type === "computed")) visit(f.expression);
      }
    });
    visit(site.control.state);
  }

  // tracked-per-person
  for (const { expr, path } of specExprs(spec)) walkExpr(expr, (n, at) => {
    const link = linkOf(n);
    if (!link || ("agg" in n && (n.agg !== "count" || !tickLinks.has(`${link.from}.${link.via}`)))) return;
    const viewIndex = /^\/views\/(\d+)\//.exec(path)?.[1], view = viewIndex === undefined ? undefined : spec.views?.[Number(viewIndex)];
    if (view && (!safe.view(view) || !safe.variables(view))) return;
    const from = safe.entity(link.from), via = from && safe.field(from, link.via);
    if (!safe.sound(path + at) || !from || via?.type !== "relation" || !safe.entity(via.target)
      || !safe.expression(n, safe.entity(via.target)!)) return;
    const perPerson = conditionsOf(link.where).some(({ condition: c }) =>
      c.field === "$createdBy" || (from !== undefined && model.fields(from).get(c.field)?.type === "person"));
    if (!perPerson) ask("tracked-per-person", path + at, `Should this count of ${from?.label ?? link.from} include entries from everyone, or only entries by the person viewing it?`, [
      ["per-person", `Everyone for themselves: add {"field": "$createdBy", "op": "eq", "value": {"currentPerson": true}} to its "where".`],
      ["shared", "Include entries from everyone: keep the aggregation shared."],
    ]);
  });

  spec.views?.forEach((v, i) => {
    const vp = `/views/${i}`;
    for (const site of controlsOf(v, vp)) {
      if (!safe.control(site, v)) continue;
      const c = site.control;
      // undo-missing
      if (c.control === "check" && c.state && c.on?.check && !c.on.uncheck) ask("undo-missing", site.path, "This check cannot be unticked. Should a tick be removable?", [
        ["removable", `Yes: add an Action that undoes "${c.on.check}" and name it in "on": {"uncheck": ...}.`],
        ["permanent", "No: once ticked it stays ticked."],
      ]);
      // backfill
      const acts = eventsOf(c).map(([, key]) => safe.action(site.entity, key)).filter((a): a is Action => a !== undefined);
      if (acts.some(usesToday) && !acts.some((a) => a.needs?.some((n) => n.type === "day")))
        ask("backfill", site.path, "This Control always records today. Can an earlier day be recorded?", [
          ["backfill", `Yes: declare a day View Variable in View "${v.key}", list it in the Action's "needs" and use {"var": "view.<name>"} instead of today.`],
          ["today-only", "No: only today can be recorded here."],
        ]);
    }
    // yes-no-meaning
    for (const { block: b, path } of blocksOf(v, vp)) {
      if (!isDataBlock(b)) continue;
      const entity = safe.entity(b.entity);
      if (!entity || !safe.view(v) || !safe.sound(path)) continue;
      for (const { item, path: ip } of swipeItemsOf(b, path)) {
        const action = safe.action(b.entity, item.action);
        if (action && usesToday(action) && !action.needs?.some(n => n.type === "day"))
          ask("backfill", ip, "This swipe Action always records today. Can an earlier day be recorded?", [
            ["backfill", `Yes: declare a day View Variable in View "${v.key}", list it in the Action's "needs" and use {"var": "view.<name>"} instead of today.`],
            ["today-only", "No: only today can be recorded here."],
          ]);
      }
      const used = new Set<string>();
      for (const { part } of rowPartsOf(b, path)) if (isControl(part)) { const k = boundField(part); if (k !== undefined) used.add(k); }
      for (const { expr } of rowExprs(b, path)) walkExpr(expr, (n) => { if ("field" in n && !("agg" in n)) used.add(n.field); });
      const shown = [
        ...(b.fields ?? []).map((r, k) => ({ key: refKey(r), path: `${path}/fields/${k}` })),
        ...rowPartsOf(b, path).filter(({ part }) => !isControl(part)).map(({ part, path: pp }) => ({ key: refKey(part as never), path: pp })),
      ];
      for (const s of shown) {
        const f = safe.field(entity, s.key);
        if (f?.type === "boolean" && !used.has(s.key)) ask("yes-no-meaning", s.path, `"${f.label}" is shown as a plain yes/no value. What does it mean in daily use: a state to switch, or something to tick off?`, [
          ["switch", `A state to switch: show it with {"control": "switch", "field": "${s.key}"}.`],
          ["check", `Something to tick off: show it with {"control": "check", "field": "${s.key}"}.`],
          ["display", "It is only shown here and changed in the form."],
        ]);
      }
    }
    // no-primary-activity
    if (safe.view(v) && safe.sound(vp) && blocksOf(v, vp).every(({ block: b }) => !("entity" in b) || !!safe.entity(b.entity))
      && !operable(v, vp, spec) && !(Array.isArray(brief?.activities) && brief.activities.some((a) => a?.view === v.key)))
      ask("no-primary-activity", vp, `View "${v.label}" has no Control, editable Field reference or way to add a Record. What does a person do on this View?`, [
        ["add-control", "They act on its Records: add a Control, an editable Field reference, or \"create\": true on a data Block."],
        ["read-only", `They only look at it: add an activity for View "${v.key}" to the Brief.`],
      ]);
  });

  // empty-numbers
  const shows = spec.entities.some((e) => e.fields.some((f) => f.type === "rollup"))
    || (spec.views ?? []).some((v, i) => blocksOf(v, `/views/${i}`).some(({ block: b }) => b.type === "metric" || b.type === "chart" || b.type === "heatmap"));
  if (brief && isSubstantial(brief.answers?.numbers?.text) && !shows)
    ask("empty-numbers", "/", "The Brief names numbers to see at a glance, but the App Spec has no Rollup Field, metric, chart or heatmap. Which number should appear, and where?", [
      ["add", "Add a Rollup Field, or a metric, chart or heatmap Block, for the number the Brief names."],
      ["none", "No separate number is needed."],
    ]);
  return out;
}

/** Non-blocking quality advice (README.md §13). */
export function adviceFor(spec: AppSpec, issues: readonly SpecIssue[] = []): SpecIssue[] {
  const out: SpecIssue[] = [];
  const safe = feedbackScope(spec, issues);
  const triggered = new Set<string>(), shown = new Set<string>();
  spec.views?.forEach((v, i) => {
    const vp = `/views/${i}`;
    if (!safe.view(v)) return;
    for (const site of controlsOf(v, vp)) for (const [, key] of eventsOf(site.control)) triggered.add(`${site.entity}.${key}`);
    for (const { block: b, path } of blocksOf(v, vp)) {
      if ("entity" in b && !safe.entity(b.entity)) continue;
      if (isDataBlock(b)) shown.add(b.entity);
      // Refinement depends on the Block and Entity, not on the validity of its displayed Field references.
      if (b.type === "table" && b.refine === undefined)
        out.push({ path, message: `This table has no "refine", so a person cannot filter or sort it. A table usually holds many Records: add "refine": true, or "refine": false to say that it is meant to stay fixed` });
      if (!safe.sound(path)) continue;
      if (b.type === "metric" && b.compare) {
        const entity = safe.entity(b.entity)!;
        if (!safe.variables(v) || !safe.filter(b.filter, entity, entity) || !safe.filter(b.compare.filter, entity, entity)) continue;
        const compared = conditionsOf(b.compare.filter).map(({ condition }) => JSON.stringify(condition));
        for (const { condition } of conditionsOf(b.filter)) {
          const value = condition.value;
          const person = condition.field === "$createdBy" || safe.field(entity, condition.field)?.type === "person";
          const selection = isObj(value) && "var" in value && typeof value.var === "string" && v.variables?.some(x => `view.${x.name}` === value.var && ["person", "record", "option"].includes(x.type));
          if ((person || selection) && !compared.includes(JSON.stringify(condition)))
            out.push({ path: `${path}/compare/filter`, message: `The comparison replaces the Block filter and drops the person or selection condition on "${condition.field}". Repeat that condition in compare.filter to compare the same people or selection` });
        }
      }
      if (!isDataBlock(b)) continue;
      for (const { item } of swipeItemsOf(b, path)) triggered.add(`${b.entity}.${item.action}`);
      const n = (b.fields?.length ?? 0) + rowPartsOf(b, path).filter(({ part }) => !isControl(part)).length;
      if (n > 6) out.push({ path, message: `This Block shows ${n} Fields in one row, which is too many on a phone. Keep the ones needed at a glance; the rest are in the Record's detail` });
    }
  });
  spec.entities.forEach((e, i) => {
    if (safe.entity(e.key) !== e) return;
    e.actions?.forEach((a, j) => {
      if (safe.action(e.key, a.key) && spec.views && !triggered.has(`${e.key}.${a.key}`))
        out.push({ path: `/entities/${i}/actions/${j}`, message: `No Control triggers the Action "${a.key}", so only an Agent can run it. Add a Control with this Action, or remove it` });
    });
    if (spec.views && !shown.has(e.key) && !e.fields.some((f) => f.type === "relation")
      && spec.views.every(v => safe.view(v) && safe.sound(`/views/${spec.views!.indexOf(v)}`)))
      out.push({ path: `/entities/${i}`, message: `No Block shows the Records of "${e.key}" and it has no Relation to another Entity, so nobody can reach them in the web app. Add a data Block for it` });
  });
  return out;
}
