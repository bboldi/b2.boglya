import { normalizeRecurrence } from '@boglya/app-spec/recurrence';
import { relationId, type StoredField } from '../runtime';
import { t } from '../i18n';
import { validContact, validRating } from '@boglya/app-spec/formats';
/** Client-side draft → API value. The server stays the authority; this only catches obvious mistakes early and keeps decimals exact. */
export type Parsed = { ok: true; value: unknown } | { ok: false; message: string };
const DECIMAL = /^-?\d+(\.\d+)?$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;
export function parseDraft(field: StoredField, draft: unknown): Parsed {
  if (draft === undefined || draft === null || draft === '' || (Array.isArray(draft) && !draft.length)) return field.required ? { ok: false, message: t('error.required', { field: field.label }) } : { ok: true, value: null };
  if (field.type === 'recurrence') { const rule = normalizeRecurrence(draft); return rule.ok ? { ok: true, value: rule.value } : { ok: false, message: t('error.validation') }; }
  if (field.type === 'relation' && relationId(draft)) return { ok: true, value: relationId(draft) };
  if (field.type === 'text' && field.format && typeof draft === 'string' && !validContact(field.format, draft)) return { ok: false, message: t(`error.format.${field.format}`) };
  if (field.type === 'number' && field.display === 'rating' && !validRating(typeof draft === 'string' ? Number(draft) : draft)) return { ok: false, message: t('error.format.rating') };
  if (typeof draft !== 'string') return { ok: true, value: draft };
  let text = field.type === 'text' || field.type === 'longText' ? draft : draft.trim();
  // Hungarian (and most European) input uses a decimal comma; with no thousands separators it is unambiguous.
  if ((field.type === 'number' || field.type === 'decimal') && /^-?\d+,\d+$/.test(text)) text = text.replace(',', '.');
  const f = field as StoredField & { min?: number | string; max?: number | string; integer?: boolean; maxLength?: number; scale?: number };
  if (field.type === 'number') {
    const value = Number(text);
    if (!text || !Number.isFinite(value)) return { ok: false, message: t('error.number') };
    if (f.integer && !Number.isInteger(value)) return { ok: false, message: t('error.integer', { field: field.label }) };
    if (f.min !== undefined && value < Number(f.min)) return { ok: false, message: t('error.min', { field: field.label, min: String(f.min) }) };
    if (f.max !== undefined && value > Number(f.max)) return { ok: false, message: t('error.max', { field: field.label, max: String(f.max) }) };
    return { ok: true, value };
  }
  if (field.type === 'decimal') {
    const scale = (text.split('.')[1] ?? '').length;
    if (!DECIMAL.test(text) || scale > (typeof f.scale === 'number' ? f.scale : 2)) return { ok: false, message: t('error.decimal') };
    // Exact comparison of decimal strings for bounds (no float rounding).
    if (f.min !== undefined && cmpDecimal(text, String(f.min)) < 0) return { ok: false, message: t('error.min', { field: field.label, min: String(f.min) }) };
    if (f.max !== undefined && cmpDecimal(text, String(f.max)) > 0) return { ok: false, message: t('error.max', { field: field.label, max: String(f.max) }) };
    return { ok: true, value: text };
  }
  if (field.type === 'dateTime') return (DATE_TIME.test(text) || (field.time === 'optional' && /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text)) ? { ok: true, value: text } : { ok: false, message: t('error.datetime') };
  if ((field.type === 'text' || field.type === 'longText') && [...text].length > (f.maxLength ?? (field.type === 'text' ? 200 : 5000))) return { ok: false, message: t('error.maxLength', { field: field.label, max: f.maxLength ?? (field.type === 'text' ? 200 : 5000) }) };
  return { ok: true, value: text };
}
/** Sign-aware comparison of plain decimal strings. */
export function cmpDecimal(a: string, b: string): number {
  const scale = Math.max((a.split('.')[1] ?? '').length, (b.split('.')[1] ?? '').length);
  const big = (x: string) => { const [i, d = ''] = x.replace(/^-/, '').split('.'); const v = BigInt((i || '0') + d.padEnd(scale, '0')); return x.startsWith('-') ? -v : v; };
  const [x, y] = [big(a), big(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}
/** Same value as stored? Compares parsed drafts, so number "1.050" equals 1.05. */
export function sameValue(a: unknown, b: unknown) {
  const canonical = (value: unknown) => { if (value && typeof value === 'object' && 'unit' in value) { const rule = normalizeRecurrence(value); if (rule.ok) return rule.value; } return relationId(value) ?? value ?? null; };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Equality for a one-Field edit: decimals stay exact and all-day dates remain distinct from timed midnight. */
export function sameFieldValue(field: StoredField, a: unknown, b: unknown): boolean {
  if (sameValue(a, b)) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (field.type === 'decimal' && DECIMAL.test(a) && DECIMAL.test(b)) return cmpDecimal(a, b) === 0;
  if (field.type !== 'dateTime') return false;
  const instant = (value: string) => {
    const match = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/i.exec(value);
    if (!match) return undefined;
    const seconds = Date.parse(`${match[1]}${match[3]}`);
    // Compare the fraction as text: Date truncates sub-millisecond precision.
    return Number.isFinite(seconds) ? `${seconds}/${(match[2] ?? '').replace(/0+$/, '')}` : undefined;
  };
  const left = instant(a), right = instant(b);
  return left !== undefined && left === right;
}
