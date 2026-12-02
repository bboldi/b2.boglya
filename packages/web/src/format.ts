import type { AppSetting } from '@boglya/app-spec/types';
import { settingKey, settingValue } from '@boglya/app-spec/settings';
import { t } from './i18n';
import type { NumberDisplay } from '@boglya/app-spec/display';

/** Locale separators, grouping and currency placement, preserving every digit of an exact decimal string. */
export function formatNumber(value: unknown, locale: string, display: NumberDisplay = {}, appValues: Readonly<Record<string, unknown>> = {}): string {
  const label = (value: NumberDisplay['currency']) => {
    const key = settingKey(value), resolved = key === undefined ? value : settingValue(appValues, key);
    return typeof resolved === 'string' && resolved ? resolved : undefined;
  };
  const code = label(display.currency), unit = label(display.unit);
  const currency = code && /^[A-Z]{3}$/.test(code) ? code : undefined;
  if (value === null || value === undefined) return '—';
  const options: Intl.NumberFormatOptions = { useGrouping: 'always', ...(currency && { style: 'currency', currency: currency, currencyDisplay: 'narrowSymbol' }) };
  let text: string;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) {
    const [whole, fraction = ''] = value.split('.') as [string, string?];
    const places = Math.max(display.scale ?? (currency ? new Intl.NumberFormat(locale, options).resolvedOptions().minimumFractionDigits : 0) ?? 0, fraction.length);
    const integer = BigInt(whole), signed = integer === 0n && whole.startsWith('-') ? -0 : integer;
    const parts = new Intl.NumberFormat(locale, { ...options, minimumFractionDigits: places, maximumFractionDigits: places }).formatToParts(signed);
    text = parts.map(part => part.type === 'fraction' ? fraction.padEnd(places, '0') : part.value).join('');
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    const tiny = value !== 0 && Math.abs(value) < 1e-20;
    text = new Intl.NumberFormat(locale, { ...options, minimumFractionDigits: display.scale, maximumFractionDigits: 20, ...(tiny && { maximumSignificantDigits: 21 }) }).format(value);
  } else return String(value);
  return unit ? `${text} ${unit}` : text;
}

/** Shared date formatting for Fields and Setting placeholders. Calendar days never shift with timezone. */
export function formatDate(value: string, type: 'date' | 'dateTime', locale: string, timezone = 'UTC'): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) type = 'date';
  const date = new Date(type === 'date' ? `${value}T00:00:00Z` : value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale, { timeZone: type === 'date' ? 'UTC' : timezone, dateStyle: 'medium', ...(type === 'dateTime' && { timeStyle: 'short' }) }).format(date) : value;
}

export function formatSetting(setting: AppSetting, value: unknown, locale: string, members: readonly { personId: string; name: string }[]): string {
  if (value === null || value === undefined || value === '') return '—';
  if (setting.type === 'integer') return formatNumber(value, locale, { unit: setting.unit });
  if (setting.type === 'decimal') return formatNumber(value, locale, { scale: setting.scale ?? 2, currency: setting.currency, unit: setting.unit });
  if (setting.type === 'date' && typeof value === 'string') return formatDate(value, 'date', locale);
  if (setting.type === 'boolean') return value ? t('yes') : t('no');
  if (setting.type === 'person') return members.find(m => m.personId === value)?.name ?? String(value);
  if (setting.type === 'choice') return setting.options.find(o => o.key === value)?.label ?? (typeof value === 'object' && 'removedOption' in value ? String(value.removedOption) : String(value));
  return String(value);
}

/** Relative days use calendar arithmetic, so a 23-hour day still counts as one day. */
export function relativeDate(day: string, today: string, locale: string, overdue = false): string {
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  if (overdue && days < 0) return locale.startsWith('hu') ? `${Math.abs(days)} napja késik` : `${Math.abs(days)} ${days === -1 ? 'day' : 'days'} late`;
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
}
