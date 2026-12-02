import { isDateOnly } from '@boglya/app-spec/dates';
import type { ReactNode } from 'react';
import { useLocale } from '../i18n';
import type { StoredField } from '../runtime';
import { localDay } from './days';
import type { RowModel } from './model';

/** The server pages in date order; merge loaded pages into nonempty App-local day groups. */
export function Agenda({ rows, field, timezone, render }: { rows: RowModel[]; field: StoredField; timezone: string; render(row: RowModel): ReactNode }) {
  const locale = useLocale(), groups = new Map<string, RowModel[]>();
  for (const row of rows) {
    const value = row.record.values[field.key];
    const day = field.type === 'dateTime' && !isDateOnly(value) ? localDay(timezone, new Date(String(value))) : String(value);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day)!.push(row);
  }
  return <div className="agenda-days">{[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([day, entries]) => <section key={day} aria-label={day}>
    <h4><time dateTime={day}>{new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'full' }).format(new Date(`${day}T12:00:00Z`))}</time></h4>
    <ul className="record-list">{entries.sort((a, b) => Number(isDateOnly(b.record.values[field.key])) - Number(isDateOnly(a.record.values[field.key]))).map(render)}</ul>
  </section>)}</div>;
}
