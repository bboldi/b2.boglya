import { normalizeRecurrence, type RecurrenceRule } from "./recurrence.ts";
import { TZDate } from "@date-fns/tz";
import type { StoredField } from "./types.ts";
import { isDateOnly } from "./dates.ts";
import { formatMessage, validContact, validRating, type ValueFormat } from "./formats.ts";

/** Stored form: a choice is its option id, a multiChoice is an array of option ids. */
export type Stored = string | number | boolean | string[] | RecurrenceRule;
type Res<T> = { ok: true; value: T } | { ok: false; message: string };
const good = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });

const DECIMAL = /^-?\d{1,15}(\.\d+)?$/;
const RECORD_ID = /^r_[0-9a-z]{16}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Comparison/expression instant; stored/API values keep their original date-only form. */
export function dateTimeInstant(value: string, tz: string): string {
  if (!isDateOnly(value)) return value;
  const [y, m, d] = value.split("-").map(Number);
  const local = new TZDate(y!, m! - 1, d!, tz);
  if (y! < 100) local.setFullYear(y!);
  return new Date(local.getTime()).toISOString();
}

export function dateTimeKey(value: unknown, tz: string): string | null {
  if (typeof value !== "string") return null;
  const instant = dateTimeInstant(value, tz);
  const normalized = /[+-]\d{2}:\d{2}$/.test(instant) ? parseDateTime(instant) : good(instant);
  return normalized.ok ? normalized.value.replace(/Z$/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;
}

export { isDateOnly };

const DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

const show = (v: unknown) => {
  let s: string;
  try { s = typeof v === "string" ? JSON.stringify(v.slice(0, 81)) : JSON.stringify(v) ?? String(v); } catch { s = String(v); }
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
};

function utcMs(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number | undefined {
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, s, 0);
  const ok = dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
    && h < 24 && mi < 60 && s < 60;
  return ok ? dt.getTime() : undefined;
}

function parseDate(v: string): Res<string> {
  const m = DATE.exec(v);
  if (!m || utcMs(+m[1]!, +m[2]!, +m[3]!) === undefined) return bad(`${show(v)} is not a valid date (YYYY-MM-DD)`);
  return good(v);
}

function parseDateTime(v: string): Res<string> {
  const m = DATETIME.exec(v);
  const msg = `${show(v)} is not a valid date and time (RFC 3339 with offset, e.g. 2026-11-04T10:00:00+01:00)`;
  if (!m) return bad(msg);
  const ms = utcMs(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  if (ms === undefined) return bad(msg);
  let off = 0;
  if (m[8] !== "Z") {
    const oh = +m[8]!.slice(1, 3), om = +m[8]!.slice(4, 6);
    if (oh > 23 || om > 59) return bad(msg);
    off = (oh * 60 + om) * 60000 * (m[8]![0] === "-" ? -1 : 1);
  }
  const iso = new Date(ms - off);
  if (Number.isNaN(iso.getTime()) || iso.getUTCFullYear() < 0 || iso.getUTCFullYear() > 9999) return bad(msg);
  // Keep fractional digits as text: Date only preserves millisecond precision.
  const fraction = (m[7] ?? "").replace(/0+$/, "");
  return good(iso.toISOString().replace(".000Z", `${fraction ? `.${fraction}` : ""}Z`));
}

function parseDecimal(scale: number, v: string): Res<string> {
  if (!DECIMAL.test(v)) return bad(`${show(v)} is not a decimal number (digits with an optional fraction, no exponent)`);
  const neg = v[0] === "-";
  const [int0, frac = ""] = (neg ? v.slice(1) : v).split(".");
  const int = int0!.replace(/^0+(?=\d)/, "");
  if (frac.length > scale) return bad(`${show(v)} has more than ${scale} decimal places`);
  const out = scale === 0 ? int! : `${int}.${frac.padEnd(scale, "0")}`;
  return good(neg && /[1-9]/.test(out) ? `-${out}` : out);
}

function parseNumber(integer: boolean | undefined, v: unknown): Res<number> {
  if (typeof v !== "number" || !Number.isFinite(v)) return bad(`${show(v)} is not a finite number`);
  if (integer && !Number.isInteger(v)) return bad(`${show(v)} is not a whole number`);
  if (Math.abs(v) > Number.MAX_SAFE_INTEGER) return bad(`${show(v)} is too large (at most ${Number.MAX_SAFE_INTEGER} in either direction)`);
  return good(v);
}

/** Compare two normalised-or-not decimal strings exactly. */
function cmpDecimal(a: string, b: string): number {
  const sc = (s: string) => (s.split(".")[1] ?? "").length;
  const w = Math.max(sc(a), sc(b));
  const big = (s: string) => { const n = s[0] === "-"; const [i, f = ""] = s.replace("-", "").split("."); const x = BigInt(i + f.padEnd(w, "0")); return n ? -x : x; };
  const x = big(a), y = big(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const activeOption = (f: Extract<StoredField, { options: unknown[] }>, key: unknown) =>
  typeof key === "string" ? f.options.find((o) => o.key === key) : undefined;

export function normalizeInput(
  field: StoredField, value: unknown, ctx: { memberIds: ReadonlySet<string> },
): { ok: true; value: Stored | undefined } | { ok: false; message: string; format?: ValueFormat } {
  if (field.type === "computed") return bad(`"${field.key}" is computed and read-only`);
  if (field.type === "rollup") return bad(`"${field.key}" is a Rollup Field and read-only`);
  if (field.type === "file") return bad("files are uploaded in the web app");
  if (field.type === "recurrence") return value === null || value === undefined ? good(undefined) : normalizeRecurrence(value);
  if (value === null || value === undefined || value === "") return good(undefined);
  const label = `"${field.key}"`;
  switch (field.type) {
    case "text": case "longText": {
      if (typeof value !== "string") return bad(`${label} must be a string, got ${show(value)}`);
      const max = field.maxLength ?? (field.type === "text" ? 200 : 5000);
      if (value.length > max * 2 || [...value].length > max) return bad(`${label} is longer than ${max} characters`);
      if (field.type === "text" && field.format && !validContact(field.format, value))
        return { ok: false, message: `${label}: ${formatMessage(field.format)}`, format: field.format };
      return good(value);
    }
    case "number": {
      if (field.display === "rating" && !validRating(value))
        return { ok: false, message: `${label}: ${formatMessage("rating")}`, format: "rating" };
      const r = parseNumber(field.integer, value);
      if (!r.ok) return bad(`${label}: ${r.message}`);
      if (field.min !== undefined && r.value < field.min) return bad(`${label}: ${r.value} is below the minimum ${field.min}`);
      if (field.max !== undefined && r.value > field.max) return bad(`${label}: ${r.value} is above the maximum ${field.max}`);
      return r;
    }
    case "decimal": {
      if (typeof value !== "string") return bad(`${label} must be a decimal string like "12.50", got ${show(value)}`);
      const r = parseDecimal(field.scale ?? 2, value);
      if (!r.ok) return bad(`${label}: ${r.message}`);
      if (field.min !== undefined && cmpDecimal(r.value, field.min) < 0) return bad(`${label}: ${r.value} is below the minimum ${field.min}`);
      if (field.max !== undefined && cmpDecimal(r.value, field.max) > 0) return bad(`${label}: ${r.value} is above the maximum ${field.max}`);
      return r;
    }
    case "boolean":
      return typeof value === "boolean" ? good(value) : bad(`${label} must be true or false, got ${show(value)}`);
    case "date": {
      const r = typeof value === "string" ? parseDate(value) : bad(`${show(value)} is not a valid date (YYYY-MM-DD)`);
      return r.ok ? r : bad(`${label}: ${r.message}`);
    }
    case "dateTime": {
      const r = typeof value === "string" ? (field.time === "optional" && isDateOnly(value) ? parseDate(value) : parseDateTime(value)) : bad(`${show(value)} is not a valid date and time`);
      return r.ok ? r : bad(`${label}: ${r.message}`);
    }
    case "choice": {
      const o = activeOption(field, value);
      return o ? good(o.id) : bad(`${label}: ${show(value)} is not an option (${field.options.map((x) => x.key).join(", ")})`);
    }
    case "multiChoice": {
      if (!Array.isArray(value)) return bad(`${label} must be an array of option keys`);
      const ids: string[] = [];
      for (const k of value) {
        const o = activeOption(field, k);
        if (!o) return bad(`${label}: ${show(k)} is not an option (${field.options.map((x) => x.key).join(", ")})`);
        if (ids.includes(o.id)) return bad(`${label}: option ${show(k)} is listed more than once`);
        ids.push(o.id);
      }
      return good(ids.length ? ids : undefined);
    }
    case "person":
      return typeof value === "string" && ctx.memberIds.has(value) ? good(value) : bad(`${label}: ${show(value)} is not a member of this App`);
    case "relation":
      return typeof value === "string" && RECORD_ID.test(value) ? good(value) : bad(`${label}: ${show(value)} is not a Record id`);
  }
}

export function toOutput(
  field: StoredField, stored: Stored, ctx?: { removedOptionLabels?: ReadonlyMap<string, string> },
): unknown {
  if (field.type === "decimal" && typeof stored === "string") {
    // A restored Spec may meet values stored at another scale: show the Field's current scale when that loses nothing.
    const scale = field.scale ?? 2, [i, f = ""] = stored.split(".");
    if (f.length <= scale) return scale ? `${i}.${f.padEnd(scale, "0")}` : i;
    return /[^0]/.test(f.slice(scale)) ? stored : scale ? `${i}.${f.slice(0, scale)}` : i;
  }
  if (field.type !== "choice" && field.type !== "multiChoice") return stored;
  const one = (id: string) =>
    field.options.find((o) => o.id === id)?.key ?? { removedOption: ctx?.removedOptionLabels?.get(id) ?? id };
  return Array.isArray(stored) ? stored.map(one) : one(stored as string);
}

type Conv = { ok: true; value: Stored } | { ok: false };
const FAIL: Conv = { ok: false };
const lift = <T extends Stored>(r: Res<T>): Conv => (r.ok ? r : FAIL);
const NUM = /^-?\d+(\.\d+)?$/;

/** `ctx.tz` is the App timezone (IANA name); date <-> dateTime conversions are local to it. */
export function convertValue(from: StoredField, to: StoredField, stored: Stored, ctx: { tz: string }): Conv {
  const f = from.type, t = to.type;
  const isText = (x: string) => x === "text" || x === "longText";
  if (isText(t)) {
    if (isText(f)) return good(stored);
    switch (f) {
      case "number": case "decimal": case "boolean": return good(String(stored));
      case "date": case "dateTime": return good(stored);
      case "choice": {
        const o = (from as { options: { id: string; label: string }[] }).options.find((x) => x.id === stored);
        return o ? good(o.label) : FAIL;
      }
      case "multiChoice": {
        const opts = (from as { options: { id: string; label: string }[] }).options;
        const labels = (stored as string[]).map((id) => opts.find((x) => x.id === id)?.label);
        return labels.every((l) => l !== undefined) ? good(labels.join(", ")) : FAIL;
      }
      default: return FAIL;
    }
  }
  if (isText(f)) {
    const s = (stored as string).trim();
    switch (t) {
      case "number": return NUM.test(s) ? lift(parseNumber((to as { integer?: boolean }).integer, Number(s))) : FAIL;
      case "decimal": return lift(parseDecimal((to as { scale?: number }).scale ?? 2, s));
      case "boolean": { const l = s.toLowerCase(); return l === "true" || l === "false" ? good(l === "true") : FAIL; }
      case "date": return lift(parseDate(s));
      case "dateTime": return lift(to.type === "dateTime" && to.time === "optional" && isDateOnly(s) ? parseDate(s) : parseDateTime(s));
      case "choice": case "multiChoice": {
        const l = s.toLowerCase();
        const os = (to as { options: { id: string; key: string; label: string }[] }).options;
        const o = os.find((x) => x.key.toLowerCase() === l) ?? os.find((x) => x.label.toLowerCase() === l);
        return o ? good(t === "choice" ? o.id : [o.id]) : FAIL;
      }
      default: return FAIL;
    }
  }
  if (f === "decimal" && t === "number") {
    const n = Number(stored);
    return lift(parseNumber((to as { integer?: boolean }).integer, n));
  }
  if (f === "number" && t === "decimal") {
    const s = String(stored);
    return /e/i.test(s) ? FAIL : lift(parseDecimal((to as { scale?: number }).scale ?? 2, s));
  }
  if (f === "date" && t === "dateTime") {
    if (to.type === "dateTime" && to.time === "optional") return lift(parseDate(stored as string));
    const [y, m, d] = (stored as string).split("-").map(Number);
    const ms = new TZDate(y!, m! - 1, d!, ctx.tz).getTime();
    return Number.isNaN(ms) ? FAIL : good(new Date(ms).toISOString().replace(".000Z", "Z"));
  }
  if (f === "dateTime" && t === "date") {
    if (isDateOnly(stored)) return lift(parseDate(stored));
    const l = new TZDate(Date.parse(stored as string), ctx.tz);
    if (Number.isNaN(l.getTime())) return FAIL;
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return good(`${p(l.getFullYear(), 4)}-${p(l.getMonth() + 1)}-${p(l.getDate())}`);
  }
  if (f === "dateTime" && t === "dateTime" && to.type === "dateTime") return lift(to.time === "optional" && isDateOnly(stored) ? parseDate(stored) : parseDateTime(stored as string));
  if (f === "choice" && t === "multiChoice") return good([stored as string]);
  if (f === "multiChoice" && t === "choice") return (stored as string[]).length === 1 ? good((stored as string[])[0]!) : FAIL;
  return FAIL;
}
