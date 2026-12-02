import { useEffect, type ReactNode } from 'react';
import type { ChartBlock, Color, HeatmapBlock, MetricBlock } from '@boglya/app-spec/types';
import { t, useLocale } from '../i18n';
import { QueryFailure } from '../screens/Feedback';
import { useRuntime, type App, type StoredEntity, type StoredField } from '../runtime';
import { FieldValue } from '../fields/FieldValue';
import { TILE } from '../AppIcon';
import { useBlock } from './DataBlock';
import { addDays } from './days';
import { EmphasisLabels } from './EmphasisLabels';
import { emphasisClass, type BlockOut, type Group } from './model';
import type { Values } from './variables';
import { formatNumber } from '../format';
import { fieldDisplay } from '@boglya/app-spec/display';

type Props<B> = { block: B; path: string; viewKey: string; values: Values; onResolved(variables: BlockOut['variables']): void };
const loading = <p role="status"><span className="spinner" aria-hidden="true" /> {t('loading')}</p>;

/** The Block's query, reported to the View like the other Blocks, and its frame: label, emphasis, failure and loading. */
function useNumbers(app: App, { path, viewKey, values, onResolved }: Props<unknown>) {
  const query = useBlock(app, viewKey, path, values), out = query.data?.pages[0];
  useEffect(() => { if (out && !query.isPlaceholderData) onResolved(out.variables); }, [out, query.isPlaceholderData]);
  return { query, out };
}
function Frame({ kind, label, out, error, retry, children }: { kind: string; label?: string; out?: BlockOut; error: unknown; retry(): void; children: ReactNode }) {
  if (error) return <QueryFailure error={error} retry={retry} />;
  if (out && !out.block.visible) return null;
  return <section className={`numbers-block block-${kind} ${emphasisClass(out?.block.emphasis)}`} aria-label={label}>
    <EmphasisLabels labels={out?.block.labels} />{label && <h3 className="block-label">{label}</h3>}
    {out ? children : loading}
  </section>;
}

/** A value of the aggregate: a count as a number, otherwise in the form of the aggregated Field (currency, unit, date). */
function Value({ app, field, value }: { app: App; field?: StoredField; value: unknown }) {
  const locale = useLocale();
  if (value === null || value === undefined) return <span className="muted">—</span>;
  if (!field) return <>{formatNumber(value, locale)}</>;
  return <FieldValue app={app} field={field} value={value} />;
}
const valueField = (entity: StoredEntity | undefined, key: string | undefined) => key === undefined ? undefined : entity?.fields.find(field => field.key === key);

export function MetricBlockView(props: Props<MetricBlock>) {
  const { app } = useRuntime(), { block } = props, { query, out } = useNumbers(app, props);
  const entity = app.expanded.spec.entities.find(candidate => candidate.key === block.entity), field = valueField(entity, block.value.field);
  const m = out?.metric;
  return <Frame kind="metric" label={block.label} out={out} error={query.error} retry={() => void query.refetch()}>
    {m && <><p className="metric-value"><Value app={app} field={field} value={m.value} /></p>
      {block.compare && m.compare && <p className="metric-compare">{block.compare.label}: <Value app={app} field={field} value={m.compare.value} /></p>}</>}
  </Frame>;
}

/** Label of a group: the empty group, yes and no in the person's language, a date bucket as a date; others as the server names them. */
function groupLabel(group: Group, field: StoredField | undefined, bucket: ChartBlock['groupBy']['bucket'], locale: string): string {
  if (group.key === null) return t('chart.empty');
  if (typeof group.key === 'boolean') return group.key ? t('yes') : t('no');
  if (bucket && typeof group.key === 'string') {
    const date = new Date(`${group.key}T00:00:00Z`);
    const options: Intl.DateTimeFormatOptions = bucket === 'year' ? { year: 'numeric' } : bucket === 'month' ? { year: 'numeric', month: 'short' } : { month: 'short', day: 'numeric' };
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(date);
  }
  if (field?.type === 'choice') return field.options.find(option => option.key === group.key)?.label ?? group.label;
  return group.label;
}
const amount = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : 0;
const COLORS: Color[] = ['green', 'blue', 'orange', 'purple', 'teal', 'pink', 'yellow', 'red', 'gray'];

export function ChartBlockView(props: Props<ChartBlock>) {
  const { app } = useRuntime(), locale = useLocale(), { block } = props, { query, out } = useNumbers(app, props);
  const entity = app.expanded.spec.entities.find(candidate => candidate.key === block.entity);
  const field = valueField(entity, block.value.field), by = valueField(entity, block.groupBy.field);
  const groups = (out?.chart?.groups ?? []).map((group, index) => {
    const option = by?.type === 'choice' ? by.options.find(candidate => candidate.key === group.key) : undefined;
    // A pie needs a colour per slice; bars and lines are one series, coloured only by a choice option's own colour.
    const color = option?.color ?? (block.chart === 'pie' ? COLORS[index % COLORS.length]! : 'green');
    const name = groupLabel(group, by, block.groupBy.bucket, locale);
    const tooltip = `${name}: ${formatNumber(group.value, locale, field && entity ? fieldDisplay(field, entity, app.expanded.spec) : {}, app.settings?.values)}`;
    return { ...group, name, tooltip, color, size: amount(group.value) };
  });
  const hi = Math.max(0, ...groups.map(group => group.size)), lo = Math.min(0, ...groups.map(group => group.size)), span = hi - lo || 1, zero = hi / span * 100;
  const pieInvalid = groups.some(group => group.value == null || group.size <= 0);
  const total = groups.reduce((sum, group) => sum + group.size, 0);
  // The numbers are always in a table for screen readers; the drawing is decorative.
  const table = <table className="sr-only"><thead><tr><th scope="col">{by?.label}</th><th scope="col">{field?.label ?? t('chart.records')}</th></tr></thead>
    <tbody>{groups.map(group => <tr key={String(group.key)}><th scope="row">{group.name}</th><td><Value app={app} field={field} value={group.value} /></td></tr>)}</tbody></table>;
  return <Frame kind="chart" label={block.label} out={out} error={query.error} retry={() => void query.refetch()}>
    {!groups.length ? <p className="muted">{t('chart.none')}</p> : <>
      {table}
      {block.chart === 'bar' && <ul className="chart-bars" aria-hidden="true">{groups.map(group => <li key={String(group.key)} title={group.tooltip}>
        <span className="chart-bar-label">{group.name}</span>
        <span className="chart-bar-track"><span className="chart-zero" style={{ top: `${zero}%` }} /><span className={`chart-bar ${TILE[group.color]}`} data-sign={group.size < 0 ? 'negative' : 'positive'} style={{ top: `${(hi - Math.max(0, group.size)) / span * 100}%`, height: `${Math.abs(group.size) / span * 100}%` }} /></span>
        <span className="chart-bar-value"><Value app={app} field={field} value={group.value} /></span>
      </li>)}</ul>}
      {block.chart === 'line' && <LineChart points={groups.map(group => ({ label: group.name, tooltip: group.tooltip, size: group.value == null ? null : amount(group.value), value: <Value app={app} field={field} value={group.value} /> }))} />}
      {block.chart === 'pie' && pieInvalid && <p role="status">{t('chart.pieInvalid')}</p>}
      {block.chart === 'pie' && <div className="chart-pie" aria-hidden="true">{!pieInvalid && <Pie slices={groups} total={total} />}
        <ul className="chart-legend">{groups.map(group => <li key={String(group.key)}><span className={`chart-swatch ${TILE[group.color]}`} />{group.name}<span className="chart-bar-value"><Value app={app} field={field} value={group.value} /></span></li>)}</ul></div>}
      {out?.chart?.truncated && <p className="hint">{out.chart.omitted ? t('chart.more', { count: out.chart.omitted }) : t('chart.truncated')}</p>}
    </>}
  </Frame>;
}
/**
 * One series over its groups, drawn in a fixed-ratio SVG so points stay round. The scale starts at 0 unless every value is far
 * from it (a weight of 81 to 83 kg), so a small change stays visible; the first and last values are written under the line.
 */
function LineChart({ points }: { points: { label: string; tooltip: string; size: number | null; value: ReactNode }[] }) {
  const w = 320, h = 120, pad = 8, values = points.flatMap(point => point.size === null ? [] : [point.size]);
  const hi = values.length ? Math.max(...values) : 0, lo0 = values.length ? Math.min(...values) : 0, spread = hi - lo0;
  const lo = lo0 > spread ? lo0 - spread * 0.25 - (spread ? 0 : Math.abs(lo0) * 0.05) : Math.min(0, lo0);
  const y = (v: number) => hi === lo ? h / 2 : pad + (h - 2 * pad) * (1 - (v - lo) / (hi - lo));
  const x = (index: number) => points.length > 1 ? pad + index * ((w - 2 * pad) / (points.length - 1)) : w / 2;
  return <figure className="chart-line" aria-hidden="true"><svg viewBox={`0 0 ${w} ${h}`}>
    {points.reduce<{ size: number; index: number }[][]>((segments, point, index) => { if (point.size === null) segments.push([]); else segments.at(-1)!.push({ size: point.size, index }); return segments; }, [[]]).filter(segment => segment.length).map((segment, index) => <polyline key={index} points={segment.map(point => `${x(point.index)},${y(point.size)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />)}
    {points.map((point, index) => point.size === null ? null : <circle key={index} cx={x(index)} cy={y(point.size)} r="3.5" fill="currentColor"><title>{point.tooltip}</title></circle>)}
  </svg><figcaption className="chart-axis"><span>{points[0]?.label}<b>{points[0]?.value}</b></span>{points.length > 1 && <span>{points.at(-1)?.label}<b>{points.at(-1)?.value}</b></span>}</figcaption></figure>;
}
function Pie({ slices, total }: { slices: { key: unknown; tooltip: string; color: Color; size: number }[]; total: number }) {
  let start = 0;
  const arc = (from: number, to: number) => {
    const point = (fraction: number) => [50 + 40 * Math.sin(2 * Math.PI * fraction), 50 - 40 * Math.cos(2 * Math.PI * fraction)];
    const [x1, y1] = point(from), [x2, y2] = point(to);
    return `M ${x1} ${y1} A 40 40 0 ${to - from > 0.5 ? 1 : 0} 1 ${x2} ${y2}`;
  };
  return <svg className="chart-donut" viewBox="0 0 100 100">{total > 0 && slices.map(slice => {
    const fraction = slice.size / total, from = start; start += fraction;
    if (fraction >= 0.9999) return <circle key={String(slice.key)} className={`chart-slice ${TILE[slice.color]}`} cx="50" cy="50" r="40"><title>{slice.tooltip}</title></circle>;
    return fraction > 0 ? <path key={String(slice.key)} className={`chart-slice ${TILE[slice.color]}`} d={arc(from, from + fraction)}><title>{slice.tooltip}</title></path> : null;
  })}</svg>;
}

export function HeatmapBlockView(props: Props<HeatmapBlock>) {
  const { app } = useRuntime(), locale = useLocale(), { block } = props, { query, out } = useNumbers(app, props);
  const h = out?.heatmap, counts = new Map((h?.days ?? []).map(day => [day.day, day.count]));
  const days: string[] = [];
  if (h) for (let day = h.from; day <= h.to; day = addDays(day, 1)) days.push(day);
  const max = Math.max(1, ...counts.values()), level = (n: number) => n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4));
  const active = days.filter(day => counts.has(day)).length, records = [...counts.values()].reduce((a, b) => a + b, 0);
  const label = (day: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${day}T00:00:00Z`));
  return <Frame kind="heatmap" label={block.label} out={out} error={query.error} retry={() => void query.refetch()}>
    {h && <>
      <p className="heatmap-summary">{t('heatmap.summary', { records: formatNumber(records, locale), days: formatNumber(active, locale), weeks: formatNumber(block.weeks ?? 26, locale) })}</p>
      <div className="heatmap-grid" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${Math.ceil(days.length / 7)}, minmax(0, 1fr))` }}>{days.map(day => <span key={day} className={`heatmap-cell level-${level(counts.get(day) ?? 0)}`} title={`${label(day)}: ${formatNumber(counts.get(day) ?? 0, locale)}`} />)}</div>
      <ul className="sr-only">{days.filter(day => counts.has(day)).map(day => <li key={day}>{label(day)}: {formatNumber(counts.get(day), locale)}</li>)}</ul>
    </>}
  </Frame>;
}
