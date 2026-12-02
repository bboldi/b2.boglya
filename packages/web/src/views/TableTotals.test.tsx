import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TestRouter } from '../test-router';
import { testApp, testBlock, testRecord } from '../test-app';
import { RuntimeContext } from '../runtime';
import { setLocale } from '../i18n';
import { DataBlockView } from './DataBlock';
import type { DataBlock } from '@boglya/app-spec/types';
import type { BlockOut } from './model';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', () => ({ api }));
const app = testApp({ dslVersion: '2', name: 'Totals', entities: [
  { key: 'item', label: 'Item', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'amount', label: 'Amount', type: 'decimal', currency: 'EUR' },
    { key: 'hours', label: 'Hours', type: 'number', unit: 'h' },
    { key: 'constructor', label: 'Other number', type: 'number' },
    { key: 'copy', label: 'Copy', type: 'computed', resultType: 'decimal', scale: 2, expression: { field: 'amount' } },
    { key: 'children', label: 'Children', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'item' } },
  ] },
  { key: 'child', label: 'Child', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }, { key: 'item', label: 'Item', type: 'relation', target: 'item' }] },
], views: [{ key: 'all', label: 'All', blocks: [{ type: 'table', entity: 'item', fields: ['amount', 'hours', 'copy', 'children'], totals: { amount: 'sum', hours: 'avg', copy: 'min', children: 'count' } }] }] });
const view = app.expanded.spec.views![0]!, body = { view: view.key, block: '/blocks/0' };
const totals: BlockOut['totals'] = {
  amount: { agg: 'sum', value: '9007199254740.000001', records: 73, display: { scale: 2, currency: 'EUR' } },
  hours: { agg: 'avg', value: 2.5, records: 73, display: { unit: 'h' } },
  copy: { agg: 'min', value: null, records: 73, display: { scale: 2, currency: 'EUR' } },
  children: { agg: 'count', value: 70, records: 73, display: {} },
};
function show(block = view.blocks[0] as DataBlock) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(<QueryClientProvider client={client}><TestRouter><RuntimeContext.Provider value={{ app, personId: 'me' }}><DataBlockView view={view} block={block} path="/blocks/0" values={{}} fab={false} onResolved={vi.fn()} onSelect={vi.fn()} /></RuntimeContext.Provider></TestRouter></QueryClientProvider>) };
}
beforeEach(() => { setLocale('en'); api.mockReset(); });

it('formats server totals exactly, labels their operations and aligns stored, Computed and Rollup headings and cells', async () => {
  api.mockResolvedValue({ ...testBlock(app, body, [testRecord('first', 'item', { title: 'First', amount: '1.00', hours: 1, copy: '1.00', children: 1 })]), totals });
  const { container } = show();
  await screen.findByRole('link', { name: 'First' });
  const footer = container.querySelector('tfoot')!;
  expect(footer.getAttribute('aria-label')).toBe('Total'); expect(screen.getByRole('rowheader', { name: 'Total' })).toBeTruthy();
  expect(footer.textContent).toContain('€9,007,199,254,740.000001');
  expect(footer.textContent).toContain('Average 2.5 h'); expect(footer.textContent).toContain('Minimum —'); expect(footer.textContent).toContain('Count 70');
  expect(container.querySelectorAll('thead th.numeric')).toHaveLength(4);
  expect(container.querySelectorAll('tbody td.numeric')).toHaveLength(4);
  expect(container.querySelectorAll('.table-cell-label')).toHaveLength(4);
  const summary = container.querySelector('.table-totals-summary')!;
  expect(summary.getAttribute('aria-label')).toBe('Total'); expect(summary.textContent).toContain('Amount: Sum €9,007,199,254,740.000001');
  act(() => setLocale('hu'));
  expect(footer.getAttribute('aria-label')).toBe('Összesen');
  expect(footer.textContent?.replace(/\s/g, ' ')).toContain('9 007 199 254 740,000001 €');
  expect(summary.textContent).toContain('Átlag 2,5 h');
});

it('keeps the full-query total while loading more and removes stale totals when refresh fails', async () => {
  api.mockImplementation((_url, options) => {
    const next = !!JSON.parse(options.body).cursor;
    return { ...testBlock(app, body, [testRecord(next ? 'second' : 'first', 'item', { title: next ? 'Second' : 'First', amount: '1' })], 'me', next ? null : 'next'), totals };
  });
  const { container, client } = show();
  await screen.findByRole('link', { name: 'First' });
  const before = container.querySelector('tfoot')!.textContent;
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByRole('link', { name: 'Second' });
  expect(container.querySelector('tfoot')!.textContent).toBe(before);
  api.mockRejectedValue({ code: 'EVALUATION_BUDGET_EXCEEDED' });
  await act(async () => { await client.invalidateQueries({ queryKey: ['records'] }); });
  await screen.findByRole('alert');
  expect(container.querySelector('tfoot')).toBeNull(); expect(container.querySelector('.table-totals-summary')).toBeNull();
});

it('renders zero and unavailable empty-set totals beside the empty state', async () => {
  api.mockResolvedValue({ ...testBlock(app, body, []), totals: { amount: { ...totals.amount!, value: '0.00', records: 0 }, hours: { ...totals.hours!, value: null, records: 0 } } });
  const { container } = show();
  await waitFor(() => expect(container.querySelector('tfoot')?.textContent).toContain('€0.00'));
  expect(container.querySelector('.empty-state')).toBeTruthy(); expect(container.querySelector('tfoot')?.textContent).toContain('Average —');
});

it('aligns and totals numeric Field row parts in their actual column order', async () => {
  api.mockResolvedValue({ ...testBlock(app, body, [testRecord('first', 'item', { title: 'First', amount: '1.00', hours: 1, copy: '1.00', children: 1 })]), totals });
  const { container } = show({ ...view.blocks[0] as DataBlock, type: 'table', fields: ['hours'], leading: 'copy', supporting: ['amount'], trailing: 'children' });
  await screen.findByRole('link', { name: 'First' });
  expect(Array.from(container.querySelectorAll('thead th.numeric')).map(node => node.textContent)).toEqual(['Copy', 'Hours', 'Amount', 'Children']);
  expect(container.querySelectorAll('tbody td.numeric')).toHaveLength(4);
  const cells = container.querySelectorAll('tfoot td');
  expect(cells[0]!.textContent).toBe('Minimum —');
  expect(cells[1]!.textContent).toBe('Average 2.5 h');
  expect(cells[2]!.textContent).toBe('Sum €9,007,199,254,740.000001');
  expect(cells[3]!.textContent).toBe('Count 70');
});

it('does not invent totals for a column whose Key matches an object property', async () => {
  api.mockResolvedValue({ ...testBlock(app, body, [testRecord('first', 'item', { title: 'First', constructor: 2, hours: 1 })]), totals: { hours: totals.hours } });
  const { container } = show({ type: 'table', entity: 'item', fields: ['constructor', 'hours'], totals: { hours: 'avg' } });
  await screen.findByRole('link', { name: 'First' });
  expect(container.querySelector('tfoot td')!.textContent).toBe('');
  expect(container.querySelector('.table-totals-summary')!.textContent).toBe('TotalHours: Average 2.5 h');
});
