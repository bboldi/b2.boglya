// Typing rules shared by the type checker, the validator and records_query: what a Field holds inside an
// expression, the functions (README.md §6.1), and which operators and literal values a filter condition takes (§7).

import type { Condition, Field, Filter } from "./types.ts";
import { normalizeInput } from "./values.ts";

/** Value type of an expression. `record:<entity key>` is a Record of that Entity. */
export type Ty = "number" | "decimal" | "text" | "boolean" | "date" | "dateTime" | "person" | "multi" | `record:${string}`;
export const numeric = (t: Ty | null) => t === "number" || t === "decimal";
export const same = (a: Ty, b: Ty) => a === b || (numeric(a) && numeric(b));

/** Value type of a Field inside an expression; null for file, relation and Recurrence Fields. */
export function fieldTy(f: Field): Ty | null {
  switch (f.type) {
    case "text": case "longText": case "choice": return "text";
    case "number": case "decimal": case "boolean": case "date": case "dateTime": return f.type;
    case "multiChoice": return "multi";
    case "person": return "person";
    case "computed": case "rollup": return f.resultType;
    default: return null;
  }
}

const ORDERED = ["eq", "ne", "in", "lt", "lte", "gt", "gte", "isEmpty", "isNotEmpty"];
const BASIC = ["eq", "ne", "in", "isEmpty", "isNotEmpty"];
export const opsFor = (kind: string): string[] => ({
  text: [...BASIC, "contains"], choice: BASIC, multi: [...BASIC, "contains"], ordered: ORDERED, basic: BASIC,
  relation: ["eq", "in", "isEmpty", "isNotEmpty"], file: ["isEmpty", "isNotEmpty"], recurrence: ["isEmpty", "isNotEmpty"],
}[kind] as string[]);
export function opKind(f: Field): string {
  if (f.type === "relation" || f.type === "file" || f.type === "recurrence") return f.type;
  if (f.type === "choice") return "choice";
  const t = fieldTy(f);
  return t === "text" ? "text" : t === "multi" ? "multi" : t === "number" || t === "decimal" || t === "date" || t === "dateTime" ? "ordered" : "basic";
}
// A Map, not an object: filter fields come from Agent input ("constructor" must not hit Object.prototype).
export const SPECIAL_OPS = new Map<string, string[]>([
  ["$createdBy", BASIC], ["$visibility", BASIC], ["$createdAt", ORDERED], ["$updatedAt", ORDERED],
]);

/** Result type of a function call (README §5); reports wrong argument counts and types through `add`. */
export function fnTy(fn: string, t: (Ty | null)[], n: number, path: string, add: (path: string, message: string) => void): Ty | null {
  const count = (lo: number, hi = lo) => {
    if (n >= lo && n <= hi) return true;
    add(path, `${fn} takes ${lo === hi ? lo : `${lo} to ${hi}`} argument${hi === 1 ? "" : "s"}, got ${n}`);
    return false;
  };
  const all = (want: Ty, from = 0) => {
    t.forEach((x, k) => { if (k >= from && x && !(want === "number" ? numeric(x) : x === want)) add(`${path}/args/${k}`, `${fn} argument ${k + 1} must be ${want}, got ${x}`); });
  };
  const alike = () => {
    const f = t.find((x) => x);
    t.forEach((x, k) => { if (f && x && !same(f, x)) add(`${path}/args/${k}`, `${fn} arguments must all have the same type, got ${f} and ${x}`); });
    return f && numeric(f) && t.includes("decimal") ? "decimal" : f ?? null;
  };
  switch (fn) {
    case "add": case "sub": case "mul": case "div":
      if (!count(2)) return null; all("number");
      return t.includes("decimal") ? "decimal" : "number";
    case "round":
      if (!count(1, 2)) return null; all("number", 1);
      if (t[0] && !numeric(t[0])) add(`${path}/args/0`, "round argument 1 must be number");
      return t[0] ?? null;
    case "eq": case "ne": case "lt": case "lte": case "gt": case "gte":
      if (count(2)) alike(); return "boolean";
    case "and": case "or": if (count(2, 8)) all("boolean"); return "boolean";
    case "not": if (count(1)) all("boolean"); return "boolean";
    case "if": {
      if (!count(3)) return null;
      if (t[0] && t[0] !== "boolean") add(`${path}/args/0`, `if condition must be boolean, got ${t[0]}`);
      const [, a, b] = t;
      if (a && b && !same(a, b)) add(`${path}/args/2`, `if branches must have the same type, got ${a} and ${b}`);
      return numeric(a ?? null) && numeric(b ?? null) && (a === "decimal" || b === "decimal") ? "decimal" : a ?? b ?? null;
    }
    case "coalesce": return count(2, 8) ? alike() : null;
    case "isEmpty": count(1); return "boolean";
    case "today": count(0); return "date";
    case "now": count(0); return "dateTime";
    case "daysBetween": if (count(2)) all("date"); return "number";
    case "addDays":
      if (count(2)) { if (t[0] && t[0] !== "date") add(`${path}/args/0`, `addDays argument 1 must be date, got ${t[0]}`); if (t[1] && !numeric(t[1])) add(`${path}/args/1`, `addDays argument 2 must be number, got ${t[1]}`); }
      return "date";
    case "concat": if (count(2, 8)) all("text"); return "text";
    case "lower": case "upper": if (count(1)) all("text"); return "text";
    case "length": if (count(1)) all("text"); return "number";
  }
  return null;
}

/** Checks a filter over the Fields in `byKey`. `pre` takes over a condition (returns true when it has checked it). */
export function filterIssues(
  root: Filter, p: string, byKey: Map<string, Field>, add: (path: string, message: string) => void,
  pre?: (c: Condition, path: string) => boolean,
) {
  let conditions = 0, maxDepth = 0;
  const walk = (f: Filter, path: string, d: number) => {
    maxDepth = Math.max(maxDepth, d);
    if ("and" in f || "or" in f) { const l = "and" in f ? f.and : f.or; l.forEach((c, k) => walk(c, `${path}/${"and" in f ? "and" : "or"}/${k}`, d + 1)); return; }
    if ("not" in f) { walk(f.not, `${path}/not`, d + 1); return; }
    conditions++;
    if (pre?.(f, path)) return;
    const fd = byKey.get(f.field);
    const allowed = fd ? opsFor(opKind(fd)) : SPECIAL_OPS.get(f.field);
    if (!allowed) add(`${path}/field`, `Filter refers to unknown Field "${f.field}"`);
    else if (!allowed.includes(f.op)) add(`${path}/op`, `Operator ${f.op} is not allowed on ${fd ? `${fd.type} Field` : "special field"} "${f.field}"`);
    else if (f.op === "contains" && Array.isArray(f.value)) add(path, `Filter value for "${f.field}": contains takes one value, not a list`);
    else if (f.op !== "isEmpty" && f.op !== "isNotEmpty" && f.value !== undefined) {
      const m = valueIssue(fd, f.field, f.value);
      if (m) add(path, `Filter value for "${f.field}": ${m}`);
    }
  };
  walk(root, p, 1);
  if (maxDepth > 5) add(p, `Filter is ${maxDepth} levels deep; at most 5 are allowed`);
  if (conditions > 50) add(p, `Filter has ${conditions} conditions; at most 50 are allowed`);
}

/** Returns a problem with a filter value for this Field (or special field), or undefined when it fits. */
export function valueIssue(fd: Field | undefined, key: string, value: unknown): string | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const ft: string | undefined = fd && (fd.type === "computed" || fd.type === "rollup" ? fd.resultType : fd.type);
    const dated = fd ? ft === "date" || ft === "dateTime" : key === "$createdAt" || key === "$updatedAt";
    const person = fd ? fd.type === "person" : key === "$createdBy";
    return ("relative" in value && dated) || ("currentPerson" in value && person) ? undefined : `${JSON.stringify(value)} is not allowed here`;
  }
  if (Array.isArray(value)) return value.map((v) => valueIssue(fd, key, v)).find((m) => m);
  if (!fd) {
    if (key === "$visibility") return value === "shared" || value === "private" ? undefined : `must be "shared" or "private"`;
    if (key === "$createdBy") return typeof value === "string" ? undefined : "must be a person id";
    if (value === "") return "must not be empty";
    return normalizeInput({ key, label: key, type: "dateTime" } as never, value, { memberIds: new Set() }).ok ? undefined : "must be a date and time like 2026-11-04T10:00:00Z";
  }
  const type = fd.type === "computed" || fd.type === "rollup" ? fd.resultType : fd.type;
  if (type === "choice" || type === "multiChoice") {
    const keys = (fd as { options?: { key: string }[] }).options?.map((o) => o.key) ?? [];
    return typeof value === "string" && keys.includes(value) ? undefined : `${JSON.stringify(value)} is not an option (${keys.join(", ")})`;
  }
  if (type === "text" || type === "longText" || type === "person") return typeof value === "string" ? undefined : "must be a string";
  if (value === "") return "must not be empty";
  // number/decimal/date/dateTime/boolean/relation: values.ts rules, minus range limits that only apply to stored data
  const probe = { ...fd, type, ...((fd.type === "computed" || fd.type === "rollup") && type === "decimal" ? { scale: 6 } : {}), min: undefined, max: undefined } as never;
  const r = normalizeInput(probe, value, { memberIds: new Set() });
  return r.ok ? undefined : r.message.replace(/^"[^"]*"[:]? ?/, "");
}
