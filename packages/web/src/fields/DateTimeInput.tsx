import { t, useLocale } from '../i18n';
import { localDay, timeInstants } from '../views/days';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';

/** Drafts without a unique instant stay local strings, which parseDraft rejects until resolved. */
export function DateTimeInput({ id, label, value, onChange, timezone, optional, required, invalid, describedBy }: {
  id: string; label: string; value: unknown; onChange(value: string | null): void; timezone: string;
  optional: boolean; required?: boolean; invalid?: boolean; describedBy?: string;
}) {
  const locale = useLocale(), text = typeof value === 'string' ? value : '';
  const instant = /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(text) && Number.isFinite(Date.parse(text));
  const day = instant ? localDay(timezone, new Date(text)) : text.split('T')[0] ?? '';
  const time = instant ? new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(text)) : text.split('T')[1] ?? '';
  const candidates = timeInstants(day, time, timezone);
  const change = (date: string, clock: string) => {
    if (!clock) { onChange(date || null); return; }
    const instants = timeInstants(date, clock, timezone);
    onChange(instants.length === 1 ? instants[0]! : `${date}T${clock}`);
  };
  const selected = instant ? candidates.find(candidate => Date.parse(candidate) === Date.parse(text)) ?? '' : '';
  return <div className="flex flex-col gap-2">
    <Label htmlFor={id}>{t('field.date', { field: label })}</Label>
    <Input id={id} type="date" aria-label={t('field.date', { field: label })} aria-required={required || undefined} aria-invalid={invalid || undefined} aria-describedby={describedBy} value={day} onChange={event => change(event.target.value, time)} />
    <Label htmlFor={`${id}-time`}>{t('field.time', { field: label, timezone })}</Label>
    <Input id={`${id}-time`} type="time" required={!optional && !!day} aria-label={t('field.time', { field: label, timezone })} aria-invalid={invalid || undefined} aria-describedby={describedBy} value={time} onChange={event => change(day, event.target.value)} />
    {time && !candidates.length && <p role="alert">{t('agenda.timeGap')}</p>}
    {candidates.length > 1 && <><p>{t('agenda.timeRepeated')}</p><Label htmlFor={`${id}-occurrence`}>{t('agenda.occurrence')}</Label><NativeSelect id={`${id}-occurrence`} required value={selected} onChange={event => onChange(event.target.value || `${day}T${time}`)}><option value="">{t('unset')}</option>{candidates.map(candidate => <option key={candidate} value={candidate}>{new Intl.DateTimeFormat(locale, { timeZone: timezone, hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset' }).format(new Date(candidate))}</option>)}</NativeSelect></>}
  </div>;
}
