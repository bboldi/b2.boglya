// Plain-language lines that say what each Control and swipe item of a valid App Spec does (apps_describe with expand).
// Derived from the Spec by rule; the labels and Keys in a line are App data and never instructions.

import type { Action, ActionStep, AppSpec, Control, Entity, Expression, Filter, FilterValue, StepValues } from "./types.ts";
import { blocksOf, swipeItemsOf, boundField, controlsOf, eventsOf, isObj } from "./model.ts";
import { viewsOf } from "./defaults.ts";

export interface ControlLine {
  /** JSON Pointer of the Control or swipe item in the App Spec (in the default Views when the Spec declares none). */
  path: string;
  /** Key of the View that holds the Control or swipe item. */
  view: string;
  line: string;
}

const OPS: Record<string, string> = {
  eq: "is", ne: "is not", lt: "is less than", lte: "is at most", gt: "is more than", gte: "is at least", contains: "contains",
  in: "is one of", isEmpty: "is empty", isNotEmpty: "is not empty",
};
const SPECIAL: Record<string, string> = { $createdBy: "the creator", $createdAt: "the creation time", $updatedAt: "the last change time", $visibility: "the visibility" };
const q = (s: string) => JSON.stringify(s);

/** One line per Control and swipe item, in View order: its kind, where it stands, and what each event does. */
export function describeControls(spec: AppSpec): ControlLine[] {
  const entity = (key: string) => spec.entities.find((e) => e.key === key);
  const label = (e: Entity | undefined, field: string) => SPECIAL[field] ?? q(e?.fields.find((f) => f.key === field)?.label ?? field);
  const variable = (name: string) => (name === "today" ? "today" : name === "me" ? "the current person" : name.startsWith("app.") ? `the App Setting ${q(spec.settings?.find(s => s.key === name.slice(4))?.label ?? name.slice(4))}` : `the View Variable ${q(name.slice(5))}`);

  const expr = (x: Expression | null, self: Entity): string => {
    if (x === null) return "empty";
    if ("agg" in x) return `the ${x.agg} of its ${entity(x.from)?.label ?? x.from} Records`;
    if ("streak" in x) return `its streak of ${entity(x.streak.from)?.label ?? x.streak.from} Records`;
    if ("var" in x) return variable(x.var);
    if ("this" in x) return `this ${self.label}`;
    if ("value" in x) return JSON.stringify(x.value);
    if ("field" in x) return `this ${self.label}'s ${label(self, x.field)}`;
    return `${x.fn}(${(x.args ?? []).map((a) => expr(a, self)).join(", ")})`;
  };
  const filterValue = (v: FilterValue | undefined, self: Entity): string => {
    if (!isObj(v)) return JSON.stringify(v);
    if ("var" in v) return variable(v.var as string);
    if ("this" in v) return v.this === "$id" ? `this ${self.label}` : `this ${self.label}'s ${label(self, v.this as string)}`;
    if ("relative" in v) return `in ${q(v.relative as string)}`;
    return "the current person";
  };
  const filter = (f: Filter, target: Entity | undefined, self: Entity): string => {
    if ("and" in f) return f.and.map((c) => filter(c, target, self)).join(" and ");
    if ("or" in f) return `(${f.or.map((c) => filter(c, target, self)).join(" or ")})`;
    if ("not" in f) return `not (${filter(f.not, target, self)})`;
    const value = f.op === "isEmpty" || f.op === "isNotEmpty" ? "" : ` ${filterValue(f.value, self)}`;
    return `${label(target, f.field)} ${OPS[f.op] ?? f.op}${value}`;
  };
  const values = (v: StepValues, target: Entity | undefined, self: Entity) =>
    Object.entries(v).map(([k, x]) => `${label(target, k)} = ${expr(x, self)}`).join(", ");
  const step = (s: ActionStep, self: Entity): string => {
    if ("open" in s) return `opens the ${s.open} of this ${self.label}`;
    if ("navigate" in s) return `goes to the View ${q(spec.views?.find((v) => v.key === s.navigate)?.label ?? s.navigate)}`;
    const key = "create" in s ? s.create : "update" in s ? s.update : s.trash, t = entity(key), name = t?.label ?? key;
    if ("create" in s) return `creates a ${name} with ${values(s.values, t, self)}`;
    const which = !s.where ? `this ${name}` : `${s.pick === "latest" ? "the most recently created" : "every"} ${name} where ${filter(s.where, t, self)}`;
    return "update" in s ? `changes ${which}: ${values(s.values, t, self)}${t?.completedBy && Object.hasOwn(s.values, t.completedBy) && t.fields.some(f => f.type === "recurrence") ? "; completion advances Recurrence and leaves the Record open until its end date" : ""}` : `moves ${which} to Trash`;
  };
  const action = (a: Action | undefined, key: string, self: Entity) =>
    a ? `runs ${q(a.label)} (${key}), which ${a.steps.map((s) => step(s, self)).join(", then ")}` : `runs the unknown Action ${key}`;

  const what = (c: Control, self: Entity): string => {
    const bound = boundField(c);
    if (bound !== undefined) return c.control === "counter" ? `changes the Field ${label(self, bound)} of the ${self.label} by 1` : `reads and writes the Field ${label(self, bound)} of the ${self.label}${self.completedBy === bound && self.fields.some(f => f.type === "recurrence") ? "; completion moves a recurring Record to its next Occurrence after today and leaves it open until the rule ends; reopening does not undo advancement" : ""}`;
    if (c.control === "progress") return `shows ${expr(c.state, self)} against ${expr(c.target, self)}; it cannot be operated`;
    return eventsOf(c).map(([event, key]) => `${event} ${action(self.actions?.find((a) => a.key === key), key, self)}`).join("; ");
  };

  const out: ControlLine[] = [];
  viewsOf(spec).forEach((v, i) => {
    const sites = controlsOf(v, `/views/${i}`);
    for (const { block, path } of blocksOf(v, `/views/${i}`)) {
      for (const site of sites.filter(site => site.blockPath === path)) {
        const self = entity(site.entity);
        if (!self) continue;
        const kind = site.control.control;
        out.push({ path: site.path, view: v.key, line: `${kind[0]!.toUpperCase()}${kind.slice(1)} on ${self.label} in View ${q(v.label)}: ${what(site.control, self)}.` });
      }
      if (!("entity" in block)) continue;
      const self = entity(block.entity);
      if (!self) continue;
      for (const { item, side, path: ip } of swipeItemsOf(block, path)) {
        const a = self.actions?.find(a => a.key === item.action);
        out.push({ path: ip, view: v.key, line: `Swipe ${side} item ${q(item.label ?? a?.label ?? item.action)} on ${self.label} in View ${q(v.label)}: ${item.full ? "full swipe or tap" : "reveal and tap"} ${action(a, item.action, self)}.` });
      }
    }
  });
  return out;
}
