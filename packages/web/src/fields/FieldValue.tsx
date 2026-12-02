import type { StoredField, App } from '../runtime';
import { Link } from 'react-router';
import { hiddenRelation, relationId } from '../runtime';
import { t, useLocale } from '../i18n';
import { TILE } from '../AppIcon';
import { Badge } from '@/components/ui/badge';
import { fieldDisplay } from '@boglya/app-spec/display';
import { localDay, useNow } from '../views/days';
import { formatDate, formatNumber, relativeDate } from '../format';
import { validContact } from '@boglya/app-spec/formats';
import { normalizeRecurrence } from '@boglya/app-spec/recurrence';
import { recurrenceSummary } from './RecurrenceInput';
import { Rating } from './Rating';
import { ExternalLinkIcon, MailIcon, PhoneIcon } from 'lucide-react';
export function removedLabel(value: unknown): string | undefined { return typeof value === 'object' && value !== null && 'removedOption' in value ? String(value.removedOption) : undefined; }
/** A value as a person reads it. A derived Field (Computed, Rollup) is shown as the type of its result. */
export function FieldValue({ field, value, app, dates = 'absolute', overdue = false, links = true, compact = false, origin = {} }: { field: StoredField; value: unknown; app: App; dates?: 'relative' | 'absolute'; overdue?: boolean; links?: boolean; compact?: boolean; origin?: Record<string, string> }) {
  const now = useNow();
  const locale = useLocale(), type = field.type === 'computed' || field.type === 'rollup' ? field.resultType : field.type;
  if (field.type === 'recurrence' && value) {
    const rule = normalizeRecurrence(value);
    if (rule.ok) {
      const full = recurrenceSummary(rule.value, locale);
      const entity = app.expanded.spec.entities.find(e => e.fields.some(f => f.id === field.id));
      const linked = entity?.fields.find(f => f.key === field.of);
      return <span title={full}>{recurrenceSummary(rule.value, locale, compact)}{compact && <span className="sr-only"> · {t(rule.value.basis === 'completion' ? 'recurrence.completion' : 'recurrence.due')}{rule.value.until ? ` · ${t('recurrence.until')}: ${rule.value.until}` : ''}</span>}{!rule.value.anchor && <span> · {t('recurrence.dormant', { field: linked?.label ?? field.of })}</span>}</span>;
    }
  }
  if (value == null) return <span className="muted">—</span>;
  if (field.type === 'text' && field.format && typeof value === 'string' && validContact(field.format, value) && links) {
    const format = field.format;
    const link = { className: `text-link contact-link${compact ? ' compact' : ''}`, ...(compact && { 'aria-label': `${field.label}: ${value}` }) };
    if (format === 'url') {
      const url = new URL(value), path = url.pathname === '/' ? '' : url.pathname;
      const readable = `${url.host}${path}`, short = readable.length > 60 ? `${readable.slice(0, 59)}…` : readable;
      return <a {...link} href={value} target="_blank" rel="noopener noreferrer" title={value}>{compact ? <ExternalLinkIcon aria-hidden="true" /> : short}</a>;
    }
    const href = format === 'email' ? `mailto:${encodeURIComponent(value).replace(/%40/g, '@')}` : `tel:${value.replace(/[ ()-]/g, '')}`;
    return <a {...link} href={href}>{compact ? format === 'email' ? <MailIcon aria-hidden="true" /> : <PhoneIcon aria-hidden="true" /> : value}</a>;
  }
  if (field.type === 'number' && field.display === 'rating') return <Rating value={value} label={field.label} />;
  if (field.type === 'relation') {
    if (hiddenRelation(value)) return <Badge variant="outline">{t('relation.hidden')}</Badge>;
    const id = relationId(value);
    if (!id || typeof value !== 'object' || !('title' in value)) return <span className="muted">—</span>;
    if (!links) return <>{String(value.title)}</>;
    const query = new URLSearchParams(origin).toString();
    return <Link className="text-link" to={`/a/${app.slug}/r/${id}${query ? `?${query}` : ''}`}>{String(value.title)}</Link>;
  }
  const removed = removedLabel(value);
  if (removed !== undefined) return <span className="muted" title={t('option.removed')}>{removed}</span>;
  if (Array.isArray(value)) return <>{value.map((item, index) => <span key={index}>{index > 0 && ', '}<FieldValue field={field} value={item} app={app} origin={origin} links={links} /></span>)}</>;
  if (field.type === 'choice' || field.type === 'multiChoice') {
    const option = field.options.find(candidate => candidate.key === value);
    return option?.color ? <Badge variant="tone" className={`choice-badge ${TILE[option.color]}`}>{option.label}</Badge> : <>{option?.label ?? String(value)}</>;
  }
  if (field.type === 'person') return <>{app.members.find(member => member.personId === value)?.name ?? app.historicalIdentities?.find(person => person.personId === value)?.name ?? String(value)}</>;
  if (type === 'boolean' && typeof value === 'boolean') return <>{value ? t('yes') : t('no')}</>;
  if ((type === 'date' || type === 'dateTime') && typeof value === 'string') {
    const absolute = formatDate(value, type, locale, app.expanded.spec.timezone);
    const relative = dates === 'relative' && type === 'date' && absolute !== value;
    if (!relative) return <time dateTime={value}>{absolute}</time>;
    const text = relativeDate(value, localDay(app.expanded.spec.timezone ?? 'UTC', now), locale, overdue);
    return <time dateTime={value} title={absolute}>{text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)}<span className="sr-only"> ({absolute})</span></time>;
  }
  if (type === 'number' || type === 'decimal') {
    const spec = app.expanded.spec, entity = spec.entities.find(candidate => candidate.fields.some(f => f === field || (field.id !== undefined && f.id === field.id)));
    return <>{formatNumber(value, locale, entity ? fieldDisplay(field, entity, spec) : field.type === 'decimal' ? { scale: field.scale ?? 2, currency: field.currency, unit: field.unit } : field.type === 'number' ? { unit: field.unit } : {}, app.settings?.values)}</>;
  }
  return <>{String(value)}</>;
}
export function FieldWarning({ record, field }: { record: { flags: { grandfathered: string[] } }; field: StoredField }) {
  return record.flags.grandfathered.includes(field.key) ? <span className="hint">{t('field.grandfathered')}</span> : null;
}
