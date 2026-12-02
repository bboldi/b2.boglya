import type { AppSetting, AppSettingRef, AppSpec, Block, Field, StoredField, StoredSetting } from "./types.ts";

export const settingValue = (values: Readonly<Record<string, unknown>> | undefined, key: string): unknown =>
  values && Object.hasOwn(values, key) ? values[key] : undefined;

export const settingKey = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && "var" in value && typeof value.var === "string" && value.var.startsWith("app.") ? value.var.slice(4) : undefined;

/** Share Field inputs and value validation without giving Settings Record semantics. */
export function settingField(setting: StoredSetting): StoredField;
export function settingField(setting: AppSetting): Field;
export function settingField(setting: AppSetting): Field {
  const { default: value, ...rest } = setting;
  if (setting.type === "integer") return { ...rest, type: "number", integer: true } as Field;
  if (setting.type === "date" || setting.type === "person") return rest as Field;
  return { ...rest, ...(value !== undefined ? { default: value } : {}) } as Field;
}

/** Double braces escape a placeholder. Replacements are plain text and are never expanded again. */
export function interpolateSettings(text: string, value: (key: string) => string): string {
  return text.replace(/\{\{app\.([a-z][a-z0-9_]{0,39})\}\}|\{app\.([a-z][a-z0-9_]{0,39})\}/g,
    (_match, escaped: string | undefined, key: string | undefined) => escaped ? `{app.${escaped}}` : value(key!));
}

/** Only Block text and labels are templates; Record data and Field labels stay literal. */
export function mapBlockTexts<T extends Block>(block: T, map: (text: string) => string): T {
  const out = { ...block };
  if ("text" in out) out.text = map(out.text);
  if ("label" in out && out.label !== undefined) out.label = map(out.label);
  if (out.type === "metric" && out.compare) out.compare = { ...out.compare, label: map(out.compare.label) };
  if (out.type === "section") out.blocks = out.blocks.map(b => mapBlockTexts(b, map));
  if ("leading" in out && typeof out.leading === "object" && "control" in out.leading && out.leading.label !== undefined) out.leading = { ...out.leading, label: map(out.leading.label) };
  if ("trailing" in out && typeof out.trailing === "object" && "control" in out.trailing && out.trailing.label !== undefined) out.trailing = { ...out.trailing, label: map(out.trailing.label) };
  if ((out.type === "list" || out.type === "calendar") && out.swipe) {
    out.swipe = { ...out.swipe };
    for (const side of ["start", "end"] as const) if (out.swipe[side]) out.swipe[side] = out.swipe[side].map(item => item.label === undefined ? item : { ...item, label: map(item.label) });
  }
  if ("supporting" in out && out.supporting) out.supporting = out.supporting.map(p => typeof p === "object" && "control" in p && p.label !== undefined ? { ...p, label: map(p.label) } : p);
  return out;
}

export type SettingDefault = string | number | boolean | string[] | AppSettingRef | undefined;
export function resolveDefault(value: SettingDefault, values: Readonly<Record<string, unknown>>): unknown {
  const key = settingKey(value);
  return key === undefined ? value : settingValue(values, key);
}

/** Whether a Setting's value can fill a Field, as a Field default or a Block's creation value. */
export function settingFieldIssue(s: AppSetting, f: Field): string | undefined {
  const type = s.type === "integer" ? "number" : s.type;
  const fits = type === f.type || (type === "text" && f.type === "longText") || ((type === "number" || type === "decimal") && (f.type === "number" || f.type === "decimal"));
  if (!fits) return `App Setting "${s.key}" is ${s.type}, which cannot fill a ${f.type} Field`;
  if (f.type === "choice" && s.type === "choice" && s.options.some(o => !f.options.some(x => x.key === o.key))) return `App Setting "${s.key}" has options outside this choice Field`;
}

/** Currency/unit references constrain the label a text Setting may hold; suggestions remain optional. */
export function settingDisplayIssue(spec: AppSpec, key: string, value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return;
  for (const e of spec.entities) for (const f of e.fields) {
    if (f.type !== "decimal" && f.type !== "computed" && f.type !== "rollup") continue;
    if (settingKey(f.currency) === key && (typeof value !== "string" || !/^[A-Z]{3}$/.test(value))) return `App Setting "${key}" must be a three-letter uppercase currency code because a Field uses it as currency`;
    if (settingKey(f.unit) === key && (typeof value !== "string" || !value.trim() || [...value].length > 16)) return `App Setting "${key}" must be a visible unit of at most 16 characters because a Field uses it as unit`;
  }
}
