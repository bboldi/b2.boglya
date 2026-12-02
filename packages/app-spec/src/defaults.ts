// Derived defaults (README.md §14): what the Runtime shows for the parts an App Spec leaves out. Pure functions,
// so the Runtime, the Brief check and apps_describe all derive the same thing. Nothing here is stored.

import type { AppSpec, DataBlock, Entity, Field, FieldRef, View } from "./types.ts";
import { blocksOf, isControl, isDataBlock, rowPartsOf } from "./model.ts";
import { fieldDisplay } from "./display.ts";

/** An Entity whose Records each belong to a Record of another Entity: it has a required Relation to another Entity. */
const isLog = (e: Entity): boolean => e.fields.some((f) => f.type === "relation" && f.required === true && f.target !== e.key);

/**
 * The Views of a Spec that declares none: one View per Entity that is not only a log of another, in Entity order.
 * Its Key and label are the Entity's, and it holds one list Block with the primary create control that a person
 * can filter and sort (`refine`). When every
 * Entity is a log of another, each gets a View. A Spec that declares `views` has no default Views.
 */
export function defaultViews(spec: AppSpec): View[] {
  if (spec.views) return [];
  const own = spec.entities.filter((e) => !isLog(e));
  return (own.length ? own : spec.entities).map((e) => ({ key: e.key, label: e.label, blocks: [{ type: "list", entity: e.key, create: true, refine: true }] }));
}

/** The Views a person sees: the declared ones, or the default ones. */
export const viewsOf = (spec: AppSpec): View[] => spec.views ?? defaultViews(spec);

/**
 * The Fields a data Block shows when it names no `fields` and no row parts, next to the title: up to three, choice
 * and date Fields first, then the others, each group in Spec order. Long text and file Fields never fit a row.
 */
export function defaultBlockFields(entity: Entity): string[];
export function defaultBlockFields(entity: Entity, type: DataBlock["type"]): FieldRef[];
export function defaultBlockFields(entity: Entity, type?: DataBlock["type"]): FieldRef[] {
  const others = entity.fields.filter((f) => f.key !== entity.titleField && f.type !== "longText" && f.type !== "file");
  const preferred = (f: Field) => f.type === "choice" || f.type === "date" || f.type === "dateTime";
  return [...others.filter(preferred), ...others.filter((f) => !preferred(f))].slice(0, 3)
    .map((f) => type === "table" && (f.type === "number" || f.type === "decimal" || f.type === "choice") ? { field: f.key, editable: true } : f.key);
}

const derivedField = (f: Field) => f.type === "computed" || f.type === "rollup";
/** The default detail: every Field in Spec order. */
export const defaultDetail = (entity: Entity): { fields: string[] } => ({ fields: entity.fields.map((f) => f.key) });
/** The default form: every Field a person can fill in, in Spec order. */
export const defaultForm = (entity: Entity): { fields: string[] } => ({ fields: entity.fields.filter((f) => !derivedField(f)).map((f) => f.key) });

const bare = (b: DataBlock) => b.fields === undefined && b.leading === undefined && b.supporting === undefined && b.trailing === undefined;

/** Field references a data Block offers to edit, including the defaults of a bare table. */
export function editableRefs(block: DataBlock, entity: Entity): Extract<FieldRef, object>[] {
  const refs = [...(bare(block) ? defaultBlockFields(entity, block.type) : block.fields ?? []),
    ...rowPartsOf(block, "").flatMap(({ part }) => isControl(part) ? [] : [part])];
  return refs.filter((ref): ref is Extract<FieldRef, object> => typeof ref === "object" && ref.editable === true);
}

/**
 * A copy of the Spec with every default filled in, and the JSON Pointers of the parts that were derived (`/views`,
 * `/views/0/blocks/1/fields`, `/entities/0/detail`, `/entities/0/form`). An Agent can copy a derived part into its
 * next submission and refine it. Does not mutate its input.
 */
export function expandDefaults<S extends AppSpec>(spec: S): { spec: S; derived: string[] } {
  const out = structuredClone(spec) as S, derived: string[] = [];
  if (!out.views) { out.views = defaultViews(out); derived.push("/views"); }
  out.entities.forEach((e, i) => {
    if (!e.detail) { e.detail = defaultDetail(e); derived.push(`/entities/${i}/detail`); }
    if (!e.form) { e.form = defaultForm(e); derived.push(`/entities/${i}/form`); }
    e.fields.forEach((f, j) => {
      if (!derivedField(f) || ("currency" in f && f.currency !== undefined) || ("unit" in f && f.unit !== undefined)) return;
      const display = fieldDisplay(f, e, out);
      for (const key of ["currency", "unit"] as const) if (display[key] !== undefined) {
        Object.assign(f, { [key]: display[key] }); derived.push(`/entities/${i}/fields/${j}/${key}`);
      }
    });
  });
  out.views!.forEach((v, i) => {
    for (const { block, path } of blocksOf(v, `/views/${i}`)) {
      const e = isDataBlock(block) ? out.entities.find((x) => x.key === block.entity) : undefined;
      if (e && isDataBlock(block) && bare(block)) { block.fields = defaultBlockFields(e, block.type); derived.push(`${path}/fields`); }
    }
  });
  return { spec: out, derived };
}
