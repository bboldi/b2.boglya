import { useEffect, useId, useRef, useState } from 'react';
import type { ViewVariable } from '@boglya/app-spec/types';
import { t, useLocale } from '../i18n';
import { addDays, localDay, useNow } from './days';
import { useSearch } from './query';
import type { App } from '../runtime';
import { boundDays, periodOf, shiftPeriod, stripDays, validDay, type Period } from './variables';
import { CalendarDaysIcon, ChevronLeftIcon, ChevronRightIcon, SearchIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

type Value = string | Period | undefined;
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
export const todayOf = (app: App, now: number) => localDay(app.expanded.spec.timezone ?? 'UTC', now);
/** The day a day variable starts on when the URL holds none and its bounds exclude the server's start value (the Runtime clamps, README.md §4 rule 2). */
export function clampedStart(variable: Extract<ViewVariable, { type: 'day' }>, today: string): string | undefined {
  const start = addDays(today, variable.default === 'yesterday' ? -1 : variable.default === 'tomorrow' ? 1 : 0);
  const first = boundDays(variable.min, today)?.first, last = boundDays(variable.max, today)?.last;
  return first && start < first ? first : last && start > last ? last : undefined;
}

/** Seven days as large buttons; the chosen one is filled. Calendar dots mark Records; other day selectors mark today. Shared by the day variable and the calendar Block. */
export function DayStrip({ day, today, first, last, label, markers, onPick }: { markers?: { day: string; count: number }[]; day: string; today: string; first?: string; last?: string; label: string; onPick(day: string): void }) {
  const locale = useLocale();
  return <div className="agenda-week day-strip" role="group" aria-label={label}>{stripDays(day, first, last).map(date => {
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' }).format(noon(date)), number = noon(date).getUTCDate();
    return <button type="button" key={date} aria-pressed={date === day} disabled={(!!first && date < first) || (!!last && date > last)} aria-label={`${weekday} ${number}: ${new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'full' }).format(noon(date))}${markers?.some(marker => marker.day === date && marker.count > 0) ? `: ${t('agenda.hasRecords')}` : ''}`} onClick={() => onPick(date)}><span>{weekday}</span>{' '}<strong>{number}</strong>{date === today && <span className="sr-only">{t('agenda.today')}</span>}{(markers ? markers.some(marker => marker.day === date && marker.count > 0) : date === today) && <><span className="agenda-today-dot" aria-hidden="true" />{markers && <span className="sr-only">{t('agenda.hasRecords')}</span>}</>}</button>;
  })}</div>;
}
/** A day with its full date, a way back to today, a date field for any day, and the strip (or previous/next for the picker form). */
export function DayPicker({ day, today, first, last, strip, label, markers, month, onMonth, onPick }: { markers?: { day: string; count: number }[]; month?: string; onMonth?(day: string): void; day: string | undefined; today: string; first?: string; last?: string; strip: boolean; label?: string; onPick(day: string): void }) {
  const locale = useLocale(), input = useRef<HTMLInputElement>(null), [open, setOpen] = useState(false);
  const allowed = (date: string) => (!first || date >= first) && (!last || date <= last);
  const full = day ? new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', ...(day.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) }).format(noon(day)) : '';
  return <div className="var-day" role="group" aria-label={label ?? t('agenda.nav')}>
    {label && <span className="selector-label">{label}</span>}
    <div className="var-day-head">
      <p className="var-day-title" aria-live="polite">{full}</p>
      {day && day !== today && allowed(today) && <Button variant="tonal" size="sm" onClick={() => onPick(today)}>{t('agenda.today')}</Button>}
      {day && !strip && <><Button variant="quiet" size="icon" disabled={!allowed(addDays(day, -1))} onClick={() => onPick(addDays(day, -1))} aria-label={t('agenda.prev')}><ChevronLeftIcon aria-hidden="true" /></Button><Button variant="quiet" size="icon" disabled={!allowed(addDays(day, 1))} onClick={() => onPick(addDays(day, 1))} aria-label={t('agenda.next')}><ChevronRightIcon aria-hidden="true" /></Button></>}
      {/* Any day: the button opens the platform's date picker, which is anchored to a date field that is not drawn. */}
      <span className="var-day-pick"><Button variant="quiet" size="icon" aria-label={t('agenda.pick')} onClick={() => { if (markers && day) { setOpen(!open); return; } try { input.current?.showPicker(); } catch { input.current?.focus(); } }}><CalendarDaysIcon aria-hidden="true" /></Button>
        <input ref={input} type="date" tabIndex={-1} aria-hidden="true" className="var-day-input" value={day ?? ''} min={first} max={last} onChange={event => { if (validDay(event.target.value) && allowed(event.target.value)) onPick(event.target.value); }} /></span>
    </div>
    {open && day && <MonthPicker month={month ?? day} day={day} markers={markers ?? []} first={first} last={last} onMonth={next => onMonth?.(next)} onPick={next => { onPick(next); setOpen(false); }} />}
    {strip && day && <DayStrip day={day} today={today} first={first} last={last} label={t('agenda.week')} markers={markers} onPick={onPick} />}
  </div>;
}

/** The platform selector of one View Variable. `value` is what the View uses now (from the URL, else the server's start value); `onChange(undefined)` returns to the start value. */
export function Selector({ app, variable, value, onChange }: { app: App; variable: ViewVariable; value: Value; onChange(value: Value): void }) {
  useLocale();
  const label = variableLabel(app, variable);
  return <div className="view-selector">{(variable.type === 'period' || variable.type === 'option') && <span className="selector-label">{label}</span>}<SelectorInput app={app} variable={variable} value={value} onChange={onChange} label={label} /></div>;
}
export function variableLabel(app: App, variable: ViewVariable): string {
  if (variable.label) return variable.label;
  const entity = 'entity' in variable ? app.expanded.spec.entities.find(candidate => candidate.key === variable.entity) : undefined;
  if (variable.type === 'option') return entity?.fields.find(field => field.key === variable.field)?.label ?? t('variable.option');
  if (variable.type === 'record') return entity?.label ?? t('variable.record');
  if (variable.type === 'period') return t(`period.${variable.unit}`);
  return t(variable.type === 'day' ? 'variable.day' : variable.type === 'person' ? 'variable.person' : 'view.search');
}
function SelectorInput({ app, variable, value, onChange, label: caption }: { app: App; variable: ViewVariable; value: Value; onChange(value: Value): void; label: string }) {
  const locale = useLocale(), today = todayOf(app, useNow()), id = useId();
  if (variable.type === 'day') {
    const start = clampedStart(variable, today) ?? addDays(today, variable.default === 'yesterday' ? -1 : variable.default === 'tomorrow' ? 1 : 0);
    return <DayPicker label={caption} day={typeof value === 'string' ? value : undefined} today={today} first={boundDays(variable.min, today)?.first} last={boundDays(variable.max, today)?.last} strip={variable.selector !== 'picker'} onPick={day => onChange(day === start ? undefined : day)} />;
  }
  if (variable.type === 'period') {
    const period = typeof value === 'object' ? value : undefined, current = periodOf(variable.unit, today);
    const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options });
    const label = !period ? '' : variable.unit === 'year' ? period.start.slice(0, 4) : variable.unit === 'month' ? format({ month: 'long', year: 'numeric' }).format(noon(period.start)) : format({ dateStyle: 'medium' }).formatRange(noon(period.start), noon(addDays(period.end, -1)));
    const step = (steps: number) => { if (!period) return; const next = shiftPeriod(variable.unit, period.start, steps); onChange(next.start === current.start ? undefined : next); };
    return <div className="var-period" role="group" aria-label={caption}>
      <Button variant="quiet" size="icon" disabled={!period} onClick={() => step(-1)} aria-label={t('period.previous')}><ChevronLeftIcon aria-hidden="true" /></Button>
      <p className="var-period-label" aria-live="polite">{label}</p>
      <Button variant="quiet" size="icon" disabled={!period} onClick={() => step(1)} aria-label={t('period.next')}><ChevronRightIcon aria-hidden="true" /></Button>
      {period && period.start !== current.start && <Button variant="tonal" size="sm" onClick={() => onChange(undefined)}>{t(`period.this.${variable.unit}`)}</Button>}
    </div>;
  }
  if (variable.type === 'person') return <div className="var-person"><label className="selector-label" htmlFor={id}>{caption}</label><NativeSelect id={id} size="sm" wrapperClassName="w-auto" value={typeof value === 'string' ? value : ''} onChange={event => onChange(event.target.value || undefined)}>{typeof value !== 'string' && <option value="">{t('loading')}</option>}{app.members.map(member => <option key={member.personId} value={member.personId}>{member.name}</option>)}</NativeSelect></div>;
  if (variable.type === 'option') {
    const field = app.expanded.spec.entities.find(entity => entity.key === variable.entity)?.fields.find(candidate => candidate.key === variable.field);
    if (field?.type !== 'choice') return null;
    return <div className="filter-chips" role="group" aria-label={caption}>{field.options.map(option => <button type="button" key={option.key} className="filter-chip var-chip" aria-pressed={value === option.key} onClick={() => onChange(value === option.key ? undefined : option.key)}>{option.label}</button>)}</div>;
  }
  if (variable.type === 'text') return <TextSelector value={typeof value === 'string' ? value : ''} onChange={onChange} label={caption} />;
  return null;
}
function TextSelector({ value, onChange, label }: { value: string; onChange(value: Value): void; label: string }) {
  const search = useSearch(value), id = useId();
  useEffect(() => { if (search.query !== value) onChange(search.query || undefined); }, [search.query]);
  return <div className="collection-search"><label className="selector-label" htmlFor={id}>{label}</label><div className="search-bar"><SearchIcon aria-hidden="true" /><input id={id} placeholder={t('view.search')} type="search" maxLength={100} value={search.text} onChange={event => search.setText(event.target.value)} />{search.text && <Button variant="ghost" size="sm" onClick={() => search.setText('')}>{t('clear')}</Button>}</div></div>;
}

function MonthPicker({ month, day, markers, first, last, onMonth, onPick }: { month: string; day: string; markers: { day: string; count: number }[]; first?: string; last?: string; onMonth(day: string): void; onPick(day: string): void }) {
  const locale = useLocale(), start = `${month.slice(0, 7)}-01`, date = noon(start);
  const shift = (n: number) => { const next = noon(start); next.setUTCMonth(next.getUTCMonth() + n); onMonth(next.toISOString().slice(0, 10)); };
  const gridStart = addDays(start, -((date.getUTCDay() + 6) % 7));
  return <div className="month-picker" role="group" aria-label={t('agenda.month')}>
    <div className="var-period"><Button variant="quiet" size="icon" aria-label={t('period.previous')} onClick={() => shift(-1)}><ChevronLeftIcon /></Button><strong>{new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(date)}</strong><Button variant="quiet" size="icon" aria-label={t('period.next')} onClick={() => shift(1)}><ChevronRightIcon /></Button></div>
    <div className="month-days">{Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)).map(value => {
      const count = markers.find(marker => marker.day === value)?.count ?? 0;
      return <button type="button" key={value} aria-pressed={value === day} disabled={!!first && value < first || !!last && value > last} className={value.slice(0, 7) !== start.slice(0, 7) ? 'muted' : undefined} onClick={() => onPick(value)} aria-label={`${new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'full' }).format(noon(value))}${count ? `: ${t('agenda.hasRecords')}` : ''}`}>{noon(value).getUTCDate()}{count > 0 && <span className="agenda-today-dot" aria-hidden="true" />}</button>;
    })}</div>
  </div>;
}
