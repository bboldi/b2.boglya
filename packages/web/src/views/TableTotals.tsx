import { formatNumber } from '../format';
import { t, useLocale } from '../i18n';
import { useRuntime } from '../runtime';
import type { BlockOut } from './model';

type Column = { key: string; label: string; field?: string };

/** Both layouts use the server's complete totals, even while only the first page is loaded. */
export function TableTotals({ totals, columns, summary = false }: { totals: NonNullable<BlockOut['totals']>; columns: Column[]; summary?: boolean }) {
  const locale = useLocale(), { app } = useRuntime();
  const value = (column: Column) => {
    const total = column.field && Object.hasOwn(totals, column.field) ? totals[column.field] : undefined;
    return total && <><span className="table-total-operation">{t(`table.total.${total.agg}`)}</span> <strong>{formatNumber(total.value, locale, total.display, app.settings?.values)}</strong></>;
  };
  if (summary) return <div className="table-totals-summary" role="group" aria-label={t('table.total')}><strong>{t('table.total')}</strong>{columns.filter(column => column.field && Object.hasOwn(totals, column.field)).map(column => <span key={column.key}>{column.label}: {value(column)}</span>)}</div>;
  return <tfoot aria-label={t('table.total')}><tr>{columns.map(column => column.key === 'title'
    ? <th key={column.key} scope="row">{t('table.total')}</th>
    : <td key={column.key} className="numeric">{value(column)}</td>)}</tr></tfoot>;
}
