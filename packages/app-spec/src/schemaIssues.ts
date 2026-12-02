// Shared by the App Spec validator and the Brief check: size limits, and Ajv errors as plain-language issues.

import type { ErrorObject } from "ajv";
import type { SpecIssue } from "./issues.ts";

export interface Limits { entities: number; fieldsPerEntity: number; views: number; specBytes: number }
export const DEFAULT_LIMITS: Limits = { entities: 20, fieldsPerEntity: 60, views: 30, specBytes: 262144 };

/** Iterative so hostile nesting cannot overflow the stack. Legit specs are under 20 levels. */
export function tooDeep(input: unknown, max = 64): boolean {
  const stack: [unknown, number][] = [[input, 0]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (typeof v !== "object" || v === null) continue;
    if (d >= max) return true;
    for (const c of Object.values(v)) stack.push([c, d + 1]);
  }
  return false;
}

// ---- Schema errors in plain English ----

const KEY_PATTERN = "^[a-z][a-z0-9_]{0,39}$";
const ID_PATTERN = "^[a-z]_[0-9a-z]{6,16}$";
const article = (t: string) => `${/^[aeiou]/.test(t) ? "an" : "a"} ${t}`;

function messageOf(e: ErrorObject, patterns?: Readonly<Record<string, string>>): string {
  const p = e.params as Record<string, any>;
  switch (e.keyword) {
    case "additionalProperties": case "unevaluatedProperties":
      return `unknown property "${p.additionalProperty ?? p.unevaluatedProperty}"`;
    case "required": return `missing required property "${p.missingProperty}"`;
    case "enum": return `must be one of: ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(", ")}`;
    case "const": return `must be ${JSON.stringify(p.allowedValue)}`;
    case "type": return `must be ${([] as string[]).concat(p.type).map(article).join(" or ")}`;
    case "pattern":
      return p.pattern === KEY_PATTERN ? "must be lowercase letters, digits and _ starting with a letter"
        : p.pattern === ID_PATTERN ? "is a server-issued id (like e_a1b2c3d4); omit it on new elements"
        : patterns?.[p.pattern] ?? `has the wrong format (${p.pattern})`;
    case "maxItems": return `must have at most ${p.limit} items`;
    case "minItems": return `must have at least ${p.limit} item${p.limit === 1 ? "" : "s"}`;
    case "maxLength": return `must be at most ${p.limit} characters`;
    case "minLength": return `must be at least ${p.limit} character${p.limit === 1 ? "" : "s"}`;
    case "minimum": case "maximum": return `must be ${e.keyword === "minimum" ? "at least" : "at most"} ${p.limit}`;
    case "minProperties": case "maxProperties":
      return `must have ${e.keyword === "minProperties" ? "at least" : "at most"} ${p.limit} propert${p.limit === 1 ? "y" : "ies"}`;
    case "propertyNames": return `property name ${JSON.stringify(p.propertyName)} is not a valid key`;
    default: return e.message ?? "is invalid";
  }
}

const at = (root: unknown, path: string) =>
  path.split("/").slice(1).reduce<any>((v, k) => v?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], root);

export interface Branch { noun: string; ref?: string; typed?: boolean }
/** The schema a set of Ajv errors came from: its compiled-schema lookup and how to pick the branch a oneOf instance aims at. */
export interface SchemaDialect {
  getSchema: (ref: string) => ((v: unknown) => boolean) & { errors?: ErrorObject[] | null } | undefined;
  /** `path` is the pointer from the validated root; `rel` is relative to the innermost re-checked branch. */
  branchOf: (path: string, v: any, rel: string) => Branch;
  /** Plain-language messages for the dialect's own string patterns, by pattern source. */
  patterns?: Readonly<Record<string, string>>;
}

/** Maps Ajv errors to SpecIssues. A oneOf failure is collapsed to the issues of the one branch the instance aims at. */
export function schemaIssues(errors: ErrorObject[], root: unknown, prefix: string, dialect: SchemaDialect): SpecIssue[] {
  const under = (e: ErrorObject, o: ErrorObject) => e.instancePath === o.instancePath || e.instancePath.startsWith(`${o.instancePath}/`);
  const ones = errors.filter((e) => e.keyword === "oneOf").sort((a, b) => a.instancePath.length - b.instancePath.length);
  const top = ones.filter((o) => !ones.some((p) => p !== o && p.instancePath.length < o.instancePath.length && under(o, p)));
  const out: SpecIssue[] = errors.filter((e) => !top.some((o) => under(e, o)))
    .map((e) => ({ path: prefix + e.instancePath || "/", message: messageOf(e, dialect.patterns) }));
  for (const o of top) {
    const v = at(root, o.instancePath);
    const { noun, ref, typed } = dialect.branchOf(prefix + o.instancePath, v, o.instancePath);
    const check = ref ? dialect.getSchema(ref) : undefined;
    if (check && !check(v)) { out.push(...schemaIssues(check.errors ?? [], v, prefix + o.instancePath, dialect)); continue; }
    const t = typed && v?.type !== undefined ? ` ${typeof v.type === "string" ? "type " : ""}${JSON.stringify(v.type)}` : "";
    out.push({ path: prefix + o.instancePath || "/", message: typed ? `unknown or invalid ${noun}${t}` : `is not a valid ${noun}` });
  }
  const seen = new Set<string>();
  return out.filter((i) => { const k = `${i.path}\0${i.message}`; return !seen.has(k) && !!seen.add(k); });
}

// ---- Limits (checked before the schema so the message names the limit) ----

export function limitIssues(input: unknown, l: Limits): SpecIssue[] {
  const out: SpecIssue[] = [];
  const bytes = new TextEncoder().encode(JSON.stringify(input) ?? "").length;
  if (bytes > l.specBytes) out.push({ path: "/", message: `The App Spec is ${bytes} bytes; at most ${l.specBytes} are allowed` });
  const s = input as { entities?: { fields?: unknown[] }[]; views?: unknown[] } | null;
  if (Array.isArray(s?.entities) && s.entities.length > l.entities)
    out.push({ path: "/entities", message: `At most ${l.entities} Entities are allowed` });
  if (Array.isArray(s?.views) && s.views.length > l.views)
    out.push({ path: "/views", message: `At most ${l.views} Views are allowed` });
  if (Array.isArray(s?.entities)) s.entities.forEach((e, i) => {
    if (Array.isArray(e?.fields) && e.fields.length > l.fieldsPerEntity)
      out.push({ path: `/entities/${i}/fields`, message: `At most ${l.fieldsPerEntity} Fields per Entity are allowed` });
  });
  return out;
}
