import type { ReactNode } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChartBlock, MetricBlock } from '@boglya/app-spec/types';
import { setLocale } from '../i18n';
import { RuntimeContext } from '../runtime';
import { FieldValue } from '../fields/FieldValue';
import { testApp } from '../test-app';
import { ChartBlockView, MetricBlockView } from './Numbers';
import { ControlView } from './ControlDisplay';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', () => ({ api }));
const app = testApp({ dslVersion: '2', name: 'Amounts', entities: [{ key: 'expense', label: 'Expense', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'amount', label: 'Amount', type: 'decimal', scale: 2, currency: 'EUR' },
  { key: 'copy', label: 'Copy', type: 'computed', resultType: 'decimal', scale: 2, expression: { field: 'amount' } },
  { key: 'category', label: 'Category', type: 'choice', options: [{ key: 'food', label: 'Food' }] },
] }] });
const entity = app.expanded.spec.entities[0]!, view = app.expanded.spec.views![0]!;
const amount = '999999999999999.123456', en = '€999,999,999,999,999.123456', hu = '999 999 999 999 999,123456 €';
const spaces = (text: string | null | undefined) => text?.replace(/[\u00a0\u202f]/g, ' ');
const props = { path: '/blocks/0', viewKey: view.key, values: {}, onResolved: vi.fn() };
function show(child: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><RuntimeContext.Provider value={{ app, personId: 'me' }}>{child}</RuntimeContext.Provider></QueryClientProvider>);
}
beforeEach(() => { setLocale('en'); api.mockReset(); });

it('shares exact formatting between a Field, inherited Computed result and metric, and reacts to language changes', async () => {
  api.mockResolvedValue({ variables: {}, block: { visible: true }, metric: { value: amount, records: 1 } });
  const block: MetricBlock = { type: 'metric', entity: 'expense', label: 'Total', value: { agg: 'sum', field: 'amount' } };
  const { container } = show(<><span data-testid="stored"><FieldValue field={entity.fields[1]!} value={amount} app={app} /></span><span data-testid="derived"><FieldValue field={entity.fields[2]!} value={amount} app={app} /></span><MetricBlockView block={block} {...props} /></>);
  expect(await within(screen.getByRole('region', { name: 'Total' })).findByText(en)).toBeTruthy();
  expect(screen.getAllByText(en)).toHaveLength(3);
  act(() => setLocale('hu'));
  expect(spaces(container.querySelector('.metric-value')?.textContent)).toBe(hu);
});
it.each(['bar', 'line', 'pie'] as const)('formats %s labels, tooltips and the screen reader table identically', async chart => {
  setLocale('hu');
  api.mockResolvedValue({ variables: {}, block: { visible: true }, chart: { groups: [{ key: 'food', label: 'Food', value: amount, records: 1 }], truncated: false } });
  const block: ChartBlock = { type: 'chart', chart, label: 'By category', entity: 'expense', groupBy: { field: 'category' }, value: { agg: 'sum', field: 'amount' } };
  const { container } = show(<ChartBlockView block={block} {...props} />);
  const table = await screen.findByRole('table');
  expect(spaces(table.querySelector('td')?.textContent)).toBe(hu);
  const visible = container.querySelector(chart === 'pie' ? '.chart-legend' : chart === 'bar' ? '.chart-bars' : '.chart-axis');
  expect(spaces(visible?.textContent)).toContain(hu);
  const tooltip = chart === 'bar' ? container.querySelector('li[title]')?.getAttribute('title') : container.querySelector('svg title')?.textContent;
  expect(spaces(tooltip)).toBe(`Food: ${hu}`);
});
it('uses exact values and inherited units in progress text and its accessible value', () => {
  setLocale('hu');
  const { container } = show(<ControlView scope={{ app, entity, view, variables: {}, can: { create: false, actions: {} } }} control={{ control: 'progress', state: { field: 'amount' }, target: { value: 10000 } }} shown={{ visible: true, emphasis: 'neutral', state: '9700.01', target: '10000.00' }} editable={false} report={vi.fn()} />);
  expect(spaces(screen.getByRole('progressbar').getAttribute('aria-valuetext'))).toBe('9 700,01 € / 10 000,00 €');
  expect(spaces(container.querySelector('.progress-text')?.textContent)).toBe('9 700,01 € / 10 000,00 €');
});

it('draws refunds below a zero line and retains their signed labels', async () => {
  api.mockResolvedValue({ variables: {}, block: { visible: true }, chart: { groups: [
    { key: 'food', label: 'Food', value: '6.00', records: 1 }, { key: 'refund', label: 'Refund', value: '-2.00', records: 1 },
  ], truncated: false } });
  const block: ChartBlock = { type: 'chart', chart: 'bar', entity: 'expense', groupBy: { field: 'category' }, value: { agg: 'sum', field: 'amount' } };
  const { container } = show(<ChartBlockView block={block} {...props} />);
  await screen.findByRole('table');
  const negative = container.querySelector<HTMLElement>('[data-sign="negative"]')!;
  expect(negative.style.top).toBe('75%'); expect(negative.style.height).toBe('25%');
  expect(container.querySelector<HTMLElement>('.chart-zero')!.style.top).toBe('75%');
  expect(negative.closest('li')?.textContent).toContain('-€2.00');
});
it.each(['-2.00', '0.00', null])('explains a pie with %s, retains every legend value and reports omitted groups', async value => {
  api.mockResolvedValue({ variables: {}, block: { visible: true }, chart: { groups: [
    { key: 'food', label: 'Food', value: '6.00', records: 1 }, { key: 'refund', label: 'Refund', value, records: 1 },
  ], truncated: true, omitted: 3 } });
  const block: ChartBlock = { type: 'chart', chart: 'pie', entity: 'expense', groupBy: { field: 'category' }, value: { agg: 'sum', field: 'amount' } };
  const { container } = show(<ChartBlockView block={block} {...props} />);
  expect(await screen.findByText(/which a pie cannot show/)).toBeTruthy();
  expect(container.querySelector('.chart-donut')).toBeNull();
  expect(container.querySelectorAll('.chart-legend li')).toHaveLength(2);
  expect(screen.getByText(/\+3 more groups omitted/)).toBeTruthy();
});
it('breaks a weight line at missing observations instead of drawing a zero or connecting across the gap', async () => {
  api.mockResolvedValue({ variables: {}, block: { visible: true }, chart: { groups: [
    { key: 'one', label: 'One', value: 81, records: 1 }, { key: 'two', label: 'Two', value: null, records: 0 }, { key: 'three', label: 'Three', value: 82, records: 1 },
  ], truncated: false } });
  const block: ChartBlock = { type: 'chart', chart: 'line', entity: 'expense', groupBy: { field: 'category' }, value: { agg: 'avg', field: 'amount' } };
  const { container } = show(<ChartBlockView block={block} {...props} />);
  await screen.findByRole('table');
  expect(container.querySelectorAll('polyline')).toHaveLength(2);
  expect(container.querySelectorAll('circle')).toHaveLength(2);
  expect(container.querySelectorAll('polyline')[0]!.getAttribute('points')?.split(' ')).toHaveLength(1);
});

it.each(['en', 'hu'] as const)('shows a friendly derived-query bound error inside the metric in %s', async locale => {
  setLocale(locale);
  api.mockRejectedValue(Object.assign(new Error('Too many items'), { code: 'DERIVED_QUERY_LIMIT_EXCEEDED', details: { label: 'Need water' } }));
  const block: MetricBlock = { type: 'metric', entity: 'expense', label: 'Need water', value: { agg: 'count' } };
  const { container } = show(<MetricBlockView block={block} {...props} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Need water');
  expect(screen.getByRole('alert').textContent).toContain(locale === 'en' ? 'Narrow the filter' : 'Szűkítsd a szűrést');
  expect(container.querySelector('.metric-value')).toBeNull();
});
