// Read-only walkers over an App Spec, shared by the type checker, the validator and the open-question rules.

import type {
  Action, AppSpec, Block, Condition, Control, DataBlock, Emphasis, Entity, Expression, FieldRef, Field, Filter,
  LeafBlock, RowPart, SwipeItem, View,
} from "./types.ts";

export type Add = (path: string, message: string) => void;

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Model {
  entities: Map<string, Entity>;
  /** Pointer of each Entity, e.g. /entities/0. */
  paths: Map<string, string>;
  fields: (entity: Entity) => Map<string, Field>;
}

/** Lookup tables for a Spec. With duplicate Keys the first element wins. */
export function modelOf(spec: AppSpec): Model {
  const entities = new Map<string, Entity>(), paths = new Map<string, string>(), cache = new Map<Entity, Map<string, Field>>();
  spec.entities.forEach((e, i) => { if (!entities.has(e.key)) { entities.set(e.key, e); paths.set(e.key, `/entities/${i}`); } });
  const fields = (e: Entity) => {
    let m = cache.get(e);
    if (!m) { m = new Map(); for (const f of e.fields) if (!m.has(f.key)) m.set(f.key, f); cache.set(e, m); }
    return m;
  };
  return { entities, paths, fields };
}

export const DATA_BLOCKS = ["list", "cards", "table", "board", "calendar"] as const;
export const isDataBlock = (b: Block): b is DataBlock => (DATA_BLOCKS as readonly string[]).includes(b.type);
export const isControl = (p: RowPart): p is Control => typeof p === "object" && "control" in p;
export const refKey = (r: FieldRef): string => (typeof r === "string" ? r : r.field);

/** Every Block of a View with its pointer; a section is followed by the Blocks inside it. */
export function blocksOf(view: View, vp: string): { block: Block; path: string }[] {
  const out: { block: Block; path: string }[] = [];
  view.blocks.forEach((b, i) => {
    out.push({ block: b, path: `${vp}/blocks/${i}` });
    if (b.type === "section") b.blocks.forEach((c: LeafBlock, j) => out.push({ block: c, path: `${vp}/blocks/${i}/blocks/${j}` }));
  });
  return out;
}

/** The per-row parts of a data Block (`leading`, `supporting`, `trailing`) with their pointers. */
export function rowPartsOf(b: DataBlock, bp: string): { part: RowPart; path: string }[] {
  const out: { part: RowPart; path: string }[] = [];
  if (b.leading !== undefined) out.push({ part: b.leading, path: `${bp}/leading` });
  b.supporting?.forEach((p, i) => out.push({ part: p, path: `${bp}/supporting/${i}` }));
  if (b.trailing !== undefined) out.push({ part: b.trailing, path: `${bp}/trailing` });
  return out;
}

/** Swipe items in logical-side and declaration order, with their JSON Pointers. */
export function swipeItemsOf(b: Block, bp: string): { item: SwipeItem; side: "start" | "end"; index: number; path: string }[] {
  if (b.type !== "list" && b.type !== "calendar") return [];
  return (["start", "end"] as const).flatMap(side => (b.swipe?.[side] ?? []).map((item, index) => ({ item, side, index, path: `${bp}/swipe/${side}/${index}` })));
}

export interface ControlSite {
  control: Control;
  path: string;
  /** Key of the Entity whose Actions and Fields the Control uses. */
  entity: string;
  block: Block;
  blockPath: string;
  /** False only for a stand-alone Control with no `record`. */
  hasRecord: boolean;
}

/** Every Control of a View: per-row parts of data Blocks and stand-alone control Blocks. */
export function controlsOf(view: View, vp: string): ControlSite[] {
  const out: ControlSite[] = [];
  for (const { block, path } of blocksOf(view, vp)) {
    if (block.type === "control") out.push({ control: block, path, entity: block.entity, block, blockPath: path, hasRecord: block.record !== undefined });
    else if (isDataBlock(block))
      for (const { part, path: pp } of rowPartsOf(block, path))
        if (isControl(part)) out.push({ control: part, path: pp, entity: block.entity, block, blockPath: path, hasRecord: true });
  }
  return out;
}

/** The [event, Action Key] pairs of a Control. */
export const eventsOf = (c: Control): [string, string][] =>
  "on" in c && c.on ? (Object.entries(c.on) as [string, string | undefined][]).filter((e): e is [string, string] => typeof e[1] === "string") : [];

/** The Field a Control is bound to by the shorthand, if any. */
export const boundField = (c: Control): string | undefined => ("field" in c ? c.field : undefined);

/** Visits every node of an expression. It does not enter the `where` filter of an aggregate. */
export function walkExpr(e: Expression, visit: (n: Expression, path: string) => void, path = ""): void {
  visit(e, path);
  if ("fn" in e) e.args?.forEach((a, i) => walkExpr(a, visit, `${path}/args/${i}`));
}

/** The `from`, `via` and `where` of an agg or streak node. */
export const linkOf = (n: Expression): { from: string; via: string; where?: Filter; wherePath: string } | undefined =>
  "agg" in n ? { from: n.from, via: n.via, where: n.where, wherePath: "/where" }
    : "streak" in n ? { from: n.streak.from, via: n.streak.via, where: n.streak.where, wherePath: "/streak/where" } : undefined;

export function conditionsOf(f: Filter | undefined, path = ""): { condition: Condition; path: string }[] {
  if (!f) return [];
  if ("and" in f) return f.and.flatMap((c, i) => conditionsOf(c, `${path}/and/${i}`));
  if ("or" in f) return f.or.flatMap((c, i) => conditionsOf(c, `${path}/or/${i}`));
  if ("not" in f) return conditionsOf(f.not, `${path}/not`);
  return [{ condition: f, path }];
}

const emphasisExprs = (em: Emphasis | undefined, path: string): Rooted[] =>
  Array.isArray(em) ? em.map((r, i) => ({ expr: r.when, path: `${path}/${i}/when` })) : [];
const presentationExprs = (o: { visibleWhen?: Expression; emphasis?: Emphasis }, path: string): Rooted[] => [
  ...(o.visibleWhen ? [{ expr: o.visibleWhen, path: `${path}/visibleWhen` }] : []),
  ...emphasisExprs(o.emphasis, `${path}/emphasis`),
];

export interface Rooted { expr: Expression; path: string }

/** The root expressions of a Control: state, target and conditional presentation. */
export function controlExprs(c: Control, path: string): Rooted[] {
  const out = presentationExprs(c, path);
  if ("state" in c && c.state) out.push({ expr: c.state, path: `${path}/state` });
  if ("target" in c && c.target) out.push({ expr: c.target, path: `${path}/target` });
  return out;
}

/** The root expressions evaluated once per row of a data Block. */
export function rowExprs(b: DataBlock, bp: string): Rooted[] {
  const out = emphasisExprs(b.rowEmphasis, `${bp}/rowEmphasis`);
  const ref = (r: FieldRef, p: string) => { if (typeof r === "object") out.push(...presentationExprs(r, p)); };
  b.fields?.forEach((r, i) => ref(r, `${bp}/fields/${i}`));
  for (const { part, path } of rowPartsOf(b, bp)) isControl(part) ? out.push(...controlExprs(part, path)) : ref(part, path);
  return out;
}

/** The root expressions of an Action: its step values. */
export function actionExprs(a: Action, ap: string): Rooted[] {
  return a.steps.flatMap((s, i) => ("values" in s
    ? Object.entries(s.values).flatMap(([k, v]) => (v ? [{ expr: v, path: `${ap}/steps/${i}/values/${k}` }] : [])) : []));
}

/** The filters of an Action: its `where` targets. */
export const actionFilters = (a: Action, ap: string): { filter: Filter; path: string }[] =>
  a.steps.flatMap((s, i) => ("where" in s && s.where ? [{ filter: s.where, path: `${ap}/steps/${i}/where` }] : []));

/** Every root expression of a Spec, wherever it stands. */
export function specExprs(spec: AppSpec): Rooted[] {
  const out: Rooted[] = [];
  spec.entities.forEach((e, i) => {
    const ep = `/entities/${i}`;
    e.assert?.forEach((a, j) => out.push({ expr: a.when, path: `${ep}/assert/${j}/when` }));
    e.fields.forEach((f, j) => { if (f.type === "computed" || f.type === "rollup") out.push({ expr: f.expression, path: `${ep}/fields/${j}/expression` }); });
    const refs = (l: FieldRef[] | undefined, p: string) => l?.forEach((r, k) => { if (typeof r === "object") out.push(...presentationExprs(r, `${p}/${k}`)); });
    refs(e.detail?.fields, `${ep}/detail/fields`);
    e.detail?.groups?.forEach((g, k) => refs(g.fields, `${ep}/detail/groups/${k}/fields`));
    e.actions?.forEach((a, j) => out.push(...actionExprs(a, `${ep}/actions/${j}`)));
  });
  spec.views?.forEach((v, i) => {
    for (const { block, path } of blocksOf(v, `/views/${i}`)) {
      if (block.type === "control") out.push(...controlExprs(block, path));
      else {
        out.push(...presentationExprs(block, path));
        if (isDataBlock(block)) out.push(...rowExprs(block, path));
      }
    }
  });
  return out;
}
