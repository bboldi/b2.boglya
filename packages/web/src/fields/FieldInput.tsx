import type { StoredField, App } from '../runtime';
import { t } from '../i18n';
import { RelationInput } from './RelationInput';
import { FieldValue, removedLabel } from './FieldValue';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { DateTimeInput } from './DateTimeInput';
import { RecurrenceInput } from './RecurrenceInput';
import { Rating } from './Rating';
/** A yes/no Field is a two-state switch. Only a required one without a default keeps three states: the form then needs a deliberate answer. */
const twoState = (field: StoredField) => field.type === 'boolean' && (field.default !== undefined || !field.required);
/** `note`: extra hint (e.g. a default set when saved); `invalid`: marks the input after a failed save; `error`: its message, shown under the input. */
export function FieldInput({ field, value, onChange, app, note, invalid, error, nullable = false }: { field: StoredField; value: unknown; onChange(value: unknown): void; app: App; note?: string; invalid?: boolean; error?: string; nullable?: boolean }) {
  const id = `field-${field.key}`;
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const bounds = 'min' in field || 'max' in field ? [(field as { min?: unknown }).min, (field as { max?: unknown }).max] : undefined;
  const range = bounds && (bounds[0] !== undefined || bounds[1] !== undefined) ? `${bounds[0] ?? '…'}–${bounds[1] ?? '…'}` : undefined;
  const extra = note || range ? `${id}-note` : undefined;
  const problem = invalid && error ? `${id}-error` : undefined;
  const common = { id, 'aria-label': field.label, 'aria-required': field.required || undefined, 'aria-invalid': invalid || undefined, 'aria-describedby': [extra, problem].filter(Boolean).join(' ') || undefined };
  const switched = !nullable && twoState(field);
  let input;
  if (field.type === 'recurrence') {
    input = <RecurrenceInput id={id} label={field.label} value={value} onChange={onChange} timezone={app.expanded.spec.timezone ?? 'UTC'} invalid={invalid} describedBy={common['aria-describedby']} />;
  } else if (field.type === 'relation') {
    input = <RelationInput field={field} app={app} value={value} onChange={onChange} id={id} describedBy={[extra, problem].filter(Boolean).join(' ') || undefined} invalid={invalid} />;
  } else if (field.type === 'multiChoice') {
    const items = Array.isArray(value) ? value : [];
    const checked = new Set(items.filter((x): x is string => typeof x === 'string'));
    // Like the former multi-select, an edit keeps only active option keys; removed options are shown, not resent.
    const toggle = (key: string, on: boolean) => { const keys = [...checked].filter(x => x !== key); onChange(on ? [...keys, key] : keys); };
    input = <fieldset className="field-options" id={id} aria-describedby={common['aria-describedby']} aria-required={common['aria-required']}>
      <legend>{field.label}{field.required && <span aria-hidden="true"> *</span>}</legend>
      {field.options.map(option => <label key={option.key} className="field-option"><input type="checkbox" className="check-native" checked={checked.has(option.key)} onChange={e => toggle(option.key, e.target.checked)} />{option.label}</label>)}
      {items.some(item => removedLabel(item) !== undefined) && <FieldDescription><FieldValue field={field} app={app} value={items.filter(item => removedLabel(item) !== undefined)} /> — {t('option.removed')}</FieldDescription>}
    </fieldset>;
  } else if (field.type === 'choice' || field.type === 'person') {
    const options = field.type === 'person' ? app.members.map(member => ({ key: member.personId, label: member.name })) : field.options;
    input = <><NativeSelect {...common} value={text} onChange={e => onChange(e.target.value || null)}><option value="">{t('unset')}</option>{options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</NativeSelect>{removedLabel(value) !== undefined && <FieldDescription><FieldValue field={field} app={app} value={value} /> — {t('option.removed')}</FieldDescription>}</>;
  } else if (switched) {
    // Untouched, it sends nothing: a Record without a value stays without one and reads as off, as it does in a list.
    input = <Checkbox toggle {...common} checked={value === true} onCheckedChange={checked => onChange(checked)} />;
  } else if (field.type === 'boolean') {
    // Three states on purpose: unset, yes, no.
    input = <NativeSelect {...common} value={typeof value === 'boolean' ? String(value) : ''} onChange={e => onChange(e.target.value === '' ? null : e.target.value === 'true')}><option value="">{t('unset')}</option><option value="true">{t('yes')}</option><option value="false">{t('no')}</option></NativeSelect>;
  } else if (field.type === 'number' && field.display === 'rating') {
    input = <Rating value={typeof value === 'string' ? Number(value) : value} label={field.label} onChange={onChange} id={id} invalid={invalid} describedBy={common['aria-describedby']} required={field.required} />;
  } else if (field.type === 'dateTime') {
    input = <DateTimeInput id={id} label={field.label} value={value} onChange={onChange} timezone={app.expanded.spec.timezone ?? 'UTC'} optional={field.time === 'optional'} required={field.required} invalid={invalid} describedBy={common['aria-describedby']} />;
  } else if (field.type === 'longText') {
    input = <Textarea {...common} value={text} rows={4} onChange={e => onChange(e.target.value || null)} />;
  } else {
    const numeric = field.type === 'number' || field.type === 'decimal';
    const format = field.type === 'text' ? field.format : undefined, suggestions = field.type === 'text' ? field.suggestions : undefined;
    input = <><Input {...common} className={numeric ? 'tabular-nums' : undefined} type={format === 'phone' ? 'tel' : format ?? (field.type === 'date' ? 'date' : 'text')} inputMode={format === 'phone' ? 'tel' : format ?? (numeric ? 'decimal' : undefined)} autoComplete={format === 'phone' ? 'tel' : format} list={suggestions?.length ? `${id}-suggestions` : undefined} value={text} onChange={e => onChange(e.target.value === '' ? null : e.target.value)} />{suggestions?.length ? <datalist id={`${id}-suggestions`}>{suggestions.map(s => <option key={s} value={s} />)}</datalist> : null}</>;
  }
  // Relations keep Clear even when empty (explicit Clear drops a remembered target) and show it disabled when required.
  const clear = (field.type === 'relation' || (!switched && (!field.required || nullable) && value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length))) && <button disabled={field.type === 'relation' && field.required} type="button" className="field-clear self-start" onClick={() => onChange(null)} aria-label={t('field.clear', { field: field.label })}>{t('clear')}</button>;
  if (switched) return <Field invalid={invalid}>
    <div className="switch-row"><Label htmlFor={id} className="text-base font-normal text-on-surface">{field.label}</Label>{input}</div>
    {problem && <FieldError id={problem} role="alert">{error}</FieldError>}
    {field.description && <FieldDescription>{field.description}</FieldDescription>}
    {extra && <FieldDescription id={extra}>{note}</FieldDescription>}
  </Field>;
  return <Field invalid={invalid}>
    {field.type !== 'multiChoice' && <div className="field-head"><Label htmlFor={id}>{field.label}{field.required && <span aria-hidden="true"> *</span>}</Label>{clear}</div>}
    {input}
    {problem && <FieldError id={problem} role="alert">{error}</FieldError>}
    {field.description && <FieldDescription>{field.description}</FieldDescription>}
    {extra && <FieldDescription id={extra}>{[range && t('field.range', { range }), note].filter(Boolean).join(' · ')}</FieldDescription>}
    {field.type === 'multiChoice' && clear}
  </Field>;
}
