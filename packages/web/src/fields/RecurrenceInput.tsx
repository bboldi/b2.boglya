import type { ReactNode } from 'react';
import { WEEKDAYS, type RecurrenceRule, type Weekday } from '@boglya/app-spec/recurrence';
import { t, type Locale } from '../i18n';
import { localDay } from '../views/days';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Label } from '@/components/ui/label';

export function recurrenceSummary(rule: RecurrenceRule, locale: Locale, compact = false): string {
  const days = (rule.weekdays ?? []).map(day => t(`recurrence.weekday.short.${day}`)).join(', ');
  let text: string;
  if (rule.unit === 'week' && rule.every === 1) {
    const onDays = (rule.weekdays ?? []).map(day => t(`recurrence.weekday.on.${day}`));
    const joined = locale === 'hu' && onDays.length > 1 ? t('recurrence.summary.joinTwo', { first: onDays.slice(0, -1).join(', '), last: onDays.at(-1)! }) : onDays.join(', ');
    text = t('recurrence.summary.week.one', { days: joined });
  } else text = t(rule.every === 1 ? `recurrence.summary.${rule.unit}.one` : `recurrence.summary.${rule.unit}`, { every: rule.every, days, day: rule.monthDay === 'last' ? t('recurrence.last') : String(rule.monthDay ?? '') });
  if (!compact) text += ` · ${t(rule.basis === 'completion' ? 'recurrence.completion' : 'recurrence.due')}${rule.until ? ` · ${t('recurrence.until')}: ${rule.until}` : ''}`;
  return text;
}
/** The anchor belongs to the server and is never offered as an editable selector. */
export function RecurrenceInput({ id, label: fieldLabel, value, onChange, timezone, invalid, describedBy }: { id: string; label: string; value: unknown; onChange(value: unknown): void; timezone: string; invalid?: boolean; describedBy?: string }) {
  const rule = value && typeof value === 'object' && 'unit' in value ? value as RecurrenceRule : undefined;
  const today = localDay(timezone, new Date()), day = Number(today.slice(8, 10));
  const weekday = WEEKDAYS[(new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7]!;
  const set = (change: Partial<RecurrenceRule>) => { const { anchor: _, ...current } = rule ?? { every: 1, unit: 'day', basis: 'due' }; onChange({ ...current, ...change }); };
  const unit = (next: RecurrenceRule['unit']) => {
    const { weekdays: _, monthDay: __, anchor: ___, ...current } = rule!;
    onChange({ ...current, unit: next, ...(next === 'week' ? { weekdays: [weekday] } : next === 'month' ? { monthDay: day } : {}) });
  };
  const label = (suffix: string, text: string, control: ReactNode) => <div className="flex flex-col gap-1.5"><Label htmlFor={`${id}-${suffix}`}>{text}</Label>{control}</div>;
  return <div className="flex flex-col gap-3" aria-invalid={invalid || undefined} aria-describedby={describedBy}>
    <NativeSelect id={id} aria-label={fieldLabel} value={rule ? 'yes' : ''} onChange={e => onChange(e.target.value ? { every: 1, unit: 'day', basis: 'due' } : null)}><option value="">{t('recurrence.none')}</option><option value="yes">{t('recurrence.recurring')}</option></NativeSelect>
    {rule && <>
      {label('every', t('recurrence.every'), <Input id={`${id}-every`} type="number" min={1} max={999} step={1} value={rule.every} onChange={e => set({ every: Number(e.target.value) })} />)}
      {label('unit', t('recurrence.unit'), <NativeSelect id={`${id}-unit`} value={rule.unit} onChange={e => unit(e.target.value as RecurrenceRule['unit'])}>{(['day', 'week', 'month', 'year'] as const).map(value => <option key={value} value={value}>{t(`recurrence.${value}`)}</option>)}</NativeSelect>)}
      {rule.unit === 'week' && <fieldset className="field-options"><legend>{t('recurrence.weekdays')}</legend>{WEEKDAYS.map(day => <label key={day} className="field-option"><input className="check-native" type="checkbox" checked={rule.weekdays?.includes(day) ?? false} onChange={e => set({ weekdays: WEEKDAYS.filter(d => d === day ? e.target.checked : rule.weekdays?.includes(d)) as Weekday[] })} />{t(`recurrence.weekday.${day}`)}</label>)}</fieldset>}
      {rule.unit === 'month' && label('monthDay', t('recurrence.monthDay'), <NativeSelect id={`${id}-monthDay`} value={rule.monthDay} onChange={e => set({ monthDay: e.target.value === 'last' ? 'last' : Number(e.target.value) })}>{Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}<option value="last">{t('recurrence.last')}</option></NativeSelect>)}
      {label('basis', t('recurrence.basis'), <NativeSelect id={`${id}-basis`} value={rule.basis ?? 'due'} onChange={e => set({ basis: e.target.value as RecurrenceRule['basis'] })}><option value="due">{t('recurrence.due')}</option><option value="completion">{t('recurrence.completion')}</option></NativeSelect>)}
      {label('until', t('recurrence.until'), <Input id={`${id}-until`} type="date" value={rule.until ?? ''} onChange={e => { const { until: _, anchor: __, ...rest } = rule; onChange({ ...rest, ...(e.target.value && { until: e.target.value }) }); }} />)}
    </>}
  </div>;
}
