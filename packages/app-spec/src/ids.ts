import type { SpecIssue } from "./issues.ts";
import type { AppSpec } from "./types.ts";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Server-assigned element id: kind prefix, "_", 10 random [0-9a-z] characters. */
export function newElementId(kind: "e" | "f" | "o" | "v" | "a" | "s"): string {
  let s = "";
  while (s.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 252 && s.length < 10) s += ALPHABET[b % 36]; // reject >=252: no modulo bias
    }
  }
  return `${kind}_${s}`;
}

/** Explicit IDs in one App Spec are unique across all elements. New elements can omit their ID. */
export function duplicateElementIdIssues(spec: AppSpec): SpecIssue[] {
  const issues: SpecIssue[] = [];
  const seen = new Map<string, string>();
  const check = (element: { id?: string; key: string }, siblings: string, index: number) => {
    const { id, key } = element;
    if (id === undefined) return;
    const first = seen.get(id);
    if (first === undefined) seen.set(id, siblings);
    else issues.push({ path: `${siblings}/${index}`,
      message: `Element "${key}" uses the same id (${id}) as another ${first === siblings ? "sibling" : "element"}.` });
  };
  spec.entities.forEach((entity, ei) => {
    check(entity, "/entities", ei);
    const path = `/entities/${ei}`;
    entity.fields.forEach((field, fi) => {
      check(field, `${path}/fields`, fi);
      if ("options" in field) field.options.forEach((option, oi) => check(option, `${path}/fields/${fi}/options`, oi));
    });
    entity.actions?.forEach((action, ai) => check(action, `${path}/actions`, ai));
  });
  spec.views?.forEach((view, vi) => check(view, "/views", vi));
  spec.settings?.forEach((setting, si) => {
    check(setting, "/settings", si);
    if ("options" in setting) setting.options.forEach((option, oi) => check(option, `/settings/${si}/options`, oi));
  });
  return issues;
}
